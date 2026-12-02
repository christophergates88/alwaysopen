// Sealed records (Dec 2 2026): every consent, every notice Max gave, every opt-out and every call placed is written to one
// hash-chained table and signed, so that if a complaint ever comes, Christopher can show exactly what happened and that
// the record wasn't changed afterwards.
//
//   seal_log    one row per event: seq, at, kind, client_id, phone10, body (what happened, as JSON), prev (the row before
//               it's hash), hash (SHA-256 of this row's canonical form), sig (Ed25519 over hash, with the SEAL_KEY secret)
//   seal_roots  one row per day: the Merkle root of that day's hashes, signed; a copy goes to Gates HQ's own private
//               database (hq_kv 'seal-root:<day>'), so a change to one database alone shows
//
// Changing, removing or reordering a row breaks the chain at that row, and verify() says where. Nothing in this code ever
// deletes from these tables (test/ledger.test.js reads every file to make sure), so the records stay for good, well past
// the TCPA's 4-year lookback. A day's root can also be anchored with OpenTimestamps (only the 32-byte root leaves, and
// only when switched on: lab_kv 'seal' {ots: true}).
//
// The signing key is a Worker secret (SEAL_KEY, an Ed25519 private key, PKCS#8, base64) made by the "Make the seal key"
// workflow; it is never printed or stored anywhere else. Without it rows are still chained, and marked unsigned.
export const KINDS = ['consent_form', 'consent_text_yes', 'consent_spoken', 'disclosure_spoken', 'optout', 'call_placed', 'transcript_trimmed'];

const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const unhex = h => Uint8Array.from((String(h).match(/../g) || []).map(x => parseInt(x, 16)));
const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u)));
const unb64 = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4)), c => c.charCodeAt(0));
export async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', typeof s === 'string' ? enc.encode(s) : s)); }
// The canonical form a hash is taken over: keys sorted, no spaces (the same in the worker and in tools/sealverify.mjs).
export function canon(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x === undefined ? null : x);
  if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
  return '{' + Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => JSON.stringify(k) + ':' + canon(x[k])).join(',') + '}';
}
const p10 = s => { let d = String(s == null ? '' : s).replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d.length === 10 ? d : ''; };

const ready = new WeakSet();
export async function ensureLedger(env) {
  if (ready.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS seal_log (seq INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, client_id TEXT DEFAULT '', phone10 TEXT DEFAULT '', body TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL, sig TEXT DEFAULT '', key_id TEXT DEFAULT '')"),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS seal_log_phone ON seal_log (phone10, at)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS seal_log_at ON seal_log (at)'),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS seal_roots (day TEXT PRIMARY KEY, root TEXT NOT NULL, count INTEGER NOT NULL, first_seq INTEGER, last_seq INTEGER, at TEXT, sig TEXT DEFAULT '', pk TEXT DEFAULT '', ots TEXT DEFAULT '')")
  ]);
  ready.add(env.DB);
}

// ---------- the key ----------
const KEYS = new Map();
async function keyOf(env) {
  const raw = String(env.SEAL_KEY || '').trim();
  if (!raw) return null;
  if (KEYS.has(raw)) return KEYS.get(raw);
  try {
    const der = raw.includes('BEGIN') ? unb64(raw.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')) : unb64(raw);
    const priv = await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, true, ['sign']);
    const jwk = await crypto.subtle.exportKey('jwk', priv);
    const pub = unb64(jwk.x);
    const k = { priv, pk: hex(pub), id: (await sha256(pub)).slice(0, 16) };
    KEYS.set(raw, k);
    return k;
  } catch (e) { return null; }
}
export async function publicKey(env) { const k = await keyOf(env); return k ? k.pk : ''; }
async function sign(k, hashHex) { return hex(await crypto.subtle.sign({ name: 'Ed25519' }, k.priv, unhex(hashHex))); }
export async function verifySig(pkHex, hashHex, sigHex) {
  try {
    const pub = await crypto.subtle.importKey('raw', unhex(pkHex), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, pub, unhex(sigHex), unhex(hashHex));
  } catch (e) { return false; }
}

// ---------- writing a record ----------
// What a row's hash covers: everything but the hash and the signature.
export function rowBody(r) { return canon({ seq: r.seq, at: r.at, kind: r.kind, client_id: r.client_id || '', phone10: r.phone10 || '', body: r.body, prev: r.prev }); }
// o: { kind, client_id, phone, body: {...}, at }. Returns the row, or null if it couldn't be written (never throws: a
// record failing must never stop the call or the text it records).
// Writers in one worker take turns (a chain has one end); writers in two workers that pick the same next number find
// out from the database and read again.
let turn = Promise.resolve();
export function sealRecord(env, o) {
  const run = turn.then(() => sealOne(env, o), () => sealOne(env, o));
  turn = run.catch(() => null);
  return run;
}
async function sealOne(env, o) {
  try {
    if (!env || !env.DB || !KINDS.includes(o.kind)) return null;
    await ensureLedger(env);
    const k = await keyOf(env);
    const body = canon(o.body || {}).slice(0, 4000);
    for (let tries = 0; tries < 12; tries++) {
      if (tries) await new Promise(r => setTimeout(r, 5 + Math.random() * 40));
      const last = await env.DB.prepare('SELECT seq, hash FROM seal_log ORDER BY seq DESC LIMIT 1').first();
      const r = { seq: (last ? last.seq : 0) + 1, at: new Date(o.at || Date.now()).toISOString(), kind: o.kind, client_id: String(o.client_id || '').slice(0, 60), phone10: p10(o.phone), body, prev: last ? last.hash : '0'.repeat(64) };
      r.hash = await sha256(rowBody(r));
      r.sig = k ? await sign(k, r.hash) : '';
      r.key_id = k ? k.id : '';
      try {
        await env.DB.prepare('INSERT INTO seal_log (seq, at, kind, client_id, phone10, body, prev, hash, sig, key_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)')
          .bind(r.seq, r.at, r.kind, r.client_id, r.phone10, r.body, r.prev, r.hash, r.sig, r.key_id).run();
        return r;
      } catch (e) { if (!/UNIQUE|constraint/i.test(String(e && e.message))) return null; }   // another writer took this seq: read again
    }
    return null;
  } catch (e) { return null; }
}

// ---------- checking it ----------
// Walks the chain (in pages, so a large table is fine). pk: the public key the rows must be signed with (pinned in the
// private repo); without one, the key in use now. Returns { ok, count, signed, unsigned, bad_at, why }.
export async function verify(env, o) {
  o = o || {};
  await ensureLedger(env);
  const pk = o.pk || await publicKey(env), kid = pk ? (await sha256(unhex(pk))).slice(0, 16) : '';
  let prev = '0'.repeat(64), seq = 0, n = 0, signed = 0, unsigned = 0;
  for (;;) {
    const rows = ((await env.DB.prepare('SELECT * FROM seal_log WHERE seq > ?1 ORDER BY seq LIMIT 500').bind(seq).all()).results) || [];
    if (!rows.length) break;
    for (const r of rows) {
      n++;
      if (r.seq !== seq + 1) return { ok: false, count: n, signed, unsigned, bad_at: r.seq, why: 'a record is missing before this one' };
      if (r.prev !== prev) return { ok: false, count: n, signed, unsigned, bad_at: r.seq, why: 'the chain is broken here (a record before it was changed or removed)' };
      if (await sha256(rowBody(r)) !== r.hash) return { ok: false, count: n, signed, unsigned, bad_at: r.seq, why: 'this record was changed after it was written' };
      if (r.sig) {
        if (!pk || r.key_id !== kid || !(await verifySig(pk, r.hash, r.sig))) return { ok: false, count: n, signed, unsigned, bad_at: r.seq, why: 'the signature does not match' };
        signed++;
      } else unsigned++;
      prev = r.hash; seq = r.seq;
    }
  }
  return { ok: true, count: n, signed, unsigned, bad_at: null, why: null };
}

// ---------- daily roots ----------
export async function merkle(hashes) {
  let level = hashes.map(unhex);
  if (!level.length) return '0'.repeat(64);
  while (level.length > 1) {
    if (level.length % 2) level.push(level[level.length - 1]);
    const next = [];
    for (let i = 0; i < level.length; i += 2) { const b = new Uint8Array(65); b[0] = 1; b.set(level[i], 1); b.set(level[i + 1], 33); next.push(unhex(await sha256(b))); }
    level = next;
  }
  return hex(level[0]);
}
// Seals every finished day (UTC) that has no root yet, oldest first, a few per run. hq: Gates HQ's environment, where a
// copy of each root is kept. Returns the days sealed.
export async function sealDays(env, hq, now) {
  await ensureLedger(env);
  now = now || Date.now();
  const today = new Date(now).toISOString().slice(0, 10), done = [];
  const k = await keyOf(env);
  const days = ((await env.DB.prepare("SELECT substr(at, 1, 10) AS day, COUNT(*) AS n, MIN(seq) AS a, MAX(seq) AS b FROM seal_log WHERE substr(at, 1, 10) < ?1 AND substr(at, 1, 10) NOT IN (SELECT day FROM seal_roots) GROUP BY day ORDER BY day LIMIT 5").bind(today).all()).results) || [];
  for (const d of days) {
    const hs = ((await env.DB.prepare('SELECT hash FROM seal_log WHERE substr(at, 1, 10) = ?1 ORDER BY seq').bind(d.day).all()).results || []).map(r => r.hash);
    const root = await merkle(hs);
    const sig = k ? await sign(k, await sha256(canon({ day: d.day, root, count: hs.length }))) : '';
    let ots = '';
    try { const s = await env.DB.prepare("SELECT v FROM lab_kv WHERE k = 'seal'").first(); if (s && JSON.parse(s.v || '{}').ots) ots = await anchor(root); } catch (e) { ots = ''; }
    await env.DB.prepare('INSERT OR IGNORE INTO seal_roots (day, root, count, first_seq, last_seq, at, sig, pk, ots) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
      .bind(d.day, root, hs.length, d.a, d.b, new Date(now).toISOString(), sig, k ? k.pk : '', ots).run();
    if (hq && hq.DB && hq.DB !== env.DB) {
      try {
        await hq.DB.prepare('CREATE TABLE IF NOT EXISTS hq_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run();
        await hq.DB.prepare('INSERT OR IGNORE INTO hq_kv (k, at, v) VALUES (?1, ?2, ?3)').bind('seal-root:' + (env.SEAL_NAME || 'ao') + ':' + d.day, new Date(now).toISOString(), JSON.stringify({ root, count: hs.length, first_seq: d.a, last_seq: d.b, sig, pk: k ? k.pk : '' })).run();
      } catch (e) { /* the root is still in seal_roots; the next run doesn't redo it, the verify reports the missing copy */ }
    }
    done.push(d.day);
  }
  return done;
}
// OpenTimestamps: the 32-byte root goes to a public calendar, which commits it to Bitcoin within hours. What comes back
// (an incomplete proof) is kept; `ots upgrade` and `ots verify` finish and check it later (tools/sealverify.mjs says how).
async function anchor(rootHex) {
  try {
    const r = await fetch('https://a.pool.opentimestamps.org/digest', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/vnd.opentimestamps.v1' }, body: unhex(rootHex) });
    return r.ok ? b64(await r.arrayBuffer()) : '';
  } catch (e) { return ''; }
}
// Checks every day's root against its rows, and the copy in Gates HQ's database.
export async function verifyRoots(env, hq) {
  await ensureLedger(env);
  const roots = ((await env.DB.prepare('SELECT * FROM seal_roots ORDER BY day').all()).results) || [];
  let ok = 0;
  for (const r of roots) {
    const hs = ((await env.DB.prepare('SELECT hash FROM seal_log WHERE substr(at, 1, 10) = ?1 ORDER BY seq').bind(r.day).all()).results || []).map(x => x.hash);
    if (await merkle(hs) !== r.root) return { ok: false, days: roots.length, bad_day: r.day, why: 'that day’s records no longer match its sealed root' };
    if (hq && hq.DB && hq.DB !== env.DB) {
      const c = await hq.DB.prepare('SELECT v FROM hq_kv WHERE k = ?1').bind('seal-root:' + (env.SEAL_NAME || 'ao') + ':' + r.day).first().catch(() => null);
      if (!c || JSON.parse(c.v).root !== r.root) return { ok: false, days: roots.length, bad_day: r.day, why: 'the copy in Gates HQ’s database is missing or different' };
    }
    ok++;
  }
  return { ok: true, days: ok };
}

// The nightly check (from the 10-minute cron, once a day): chain, signatures, roots. Written to lab_kv 'seal-verify' for
// the Lab tile in Always Open HQ.
export async function nightly(env, hq, now) {
  now = now || Date.now();
  try {
    await env.DB.prepare('CREATE TABLE IF NOT EXISTS lab_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run();
    const last = await env.DB.prepare("SELECT at FROM lab_kv WHERE k = 'seal-verify'").first();
    if (last && now - Date.parse(last.at) < 20 * 3600e3) return null;
    const sealed = await sealDays(env, hq, now);
    const chain = await verify(env), roots = await verifyRoots(env, hq);
    const v = { ok: chain.ok && roots.ok, chain, roots, sealed, pk: await publicKey(env) };
    await env.DB.prepare("INSERT OR REPLACE INTO lab_kv (k, at, v) VALUES ('seal-verify', ?1, ?2)").bind(new Date(now).toISOString(), JSON.stringify(v)).run();
    return v;
  } catch (e) { return null; }
}
