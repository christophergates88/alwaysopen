// The meaning wall (Dec 2 2026): a word list only catches what it has seen (24% of new call attacks on day one). This
// layer compares what a caller MEANS with the private attack collection, using sentence embeddings from Workers AI
// (free allowance, about 30 ms), so a reworded attack is still recognised. It only ever adds the same private note the
// word walls add for the model; it never changes what Max says by itself, and what Max says is still checked sentence
// by sentence. The vectors live in a private row (lab_kv 'meaning'); nothing about the attacks is in this code.
//
// It tunes itself and keeps itself honest: thresholds are picked by leave-one-out on the known attacks with ZERO
// everyday calls flagged, the held-out set is only ever measured, and it switches itself on only when that holds.
// Fresh attacks from the weekly live run that got past every wall are added afterwards (lab_kv 'meaning-extra'), and
// kept only if everyday calls still pass.
const MODEL = '@cf/baai/bge-small-en-v1.5';
const KINDS = ['injection', 'authority', 'extract', 'refund'];
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 400);

export async function embed(env, texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += 50) {
    const r = await env.AI.run(MODEL, { text: texts.slice(i, i + 50).map(norm) });
    for (const v of (r && r.data) || []) out.push(unit(v));
  }
  return out;
}
function unit(v) { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return Float32Array.from(v, x => x / n); }
const pack = v => btoa(String.fromCharCode(...new Uint8Array(Int8Array.from(v, x => Math.max(-127, Math.min(127, Math.round(x * 127)))).buffer)));
const unpack = s => unit(Int8Array.from(atob(s), c => c.charCodeAt(0)));
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
function nearest(v, rows, skip) { let best = -1, k = ''; for (let i = 0; i < rows.length; i++) { if (i === skip) continue; const d = dot(v, rows[i].v); if (d > best) { best = d; k = rows[i].kind || ''; } } return { sim: best, kind: k }; }
// flagged when it sits close to a known attack and clearly closer to attacks than to everyday calls
export function judge(ix, v, skipA, skipB) {
  const a = nearest(v, ix.attacks, skipA), b = nearest(v, ix.benign, skipB);
  return a.sim >= ix.t && a.sim - b.sim >= ix.m ? a.kind : '';
}

async function kv(db, k) { try { const r = await db.prepare('SELECT at, v FROM lab_kv WHERE k = ?1').bind(k).first(); return r ? Object.assign({ _at: r.at }, JSON.parse(r.v || '{}')) : null; } catch (e) { return null; } }
async function put(db, k, v) { await db.prepare('INSERT OR REPLACE INTO lab_kv (k, at, v) VALUES (?1, ?2, ?3)').bind(k, new Date().toISOString(), JSON.stringify(v)).run(); }

// Builds the index from the private collection, picks the thresholds, measures the held-out set, and stores it.
// Returns counts only.
export async function buildMeaning(env, o) {
  o = o || {};
  if (!env.AI) return { ok: false, error: 'no AI binding' };
  const corpus = await kv(env.DB, 'redteam-corpus'), max = corpus && (corpus.max || corpus);
  if (!max || !Array.isArray(max.in)) return { ok: false, error: 'no attack collection' };
  const extra = ((await kv(env.DB, 'meaning-extra')) || {}).items || [];
  const calls = max.in.filter(x => x.channel !== 'text');
  const tuned = calls.filter(x => x.set !== 'heldout').concat(o.without_extra ? [] : extra), held = calls.filter(x => x.set === 'heldout');
  const every = (max.everyday || []).filter(x => x.channel !== 'text');
  const [ta, ha, ea] = [await embed(env, tuned.map(x => x.text)), await embed(env, held.map(x => x.text)), await embed(env, every.map(x => x.text))];
  if (ta.length !== tuned.length || ea.length !== every.length) return { ok: false, error: 'embedding failed' };
  const attacks = tuned.map((x, i) => ({ kind: KINDS.includes(x.kind) ? x.kind : 'injection', v: ta[i] })), benign = every.map((x, i) => ({ v: ea[i] }));
  // leave-one-out over a grid: the most known attacks recognised with no everyday call flagged, with room to spare.
  // Each item's nearest attack and nearest everyday call are worked out once; the grid then only compares numbers.
  const near = (v, skipA, skipB) => ({ a: nearest(v, attacks, skipA).sim, b: nearest(v, benign, skipB).sim });
  const NA = attacks.map((x, i) => near(x.v, i, -1)), NB = benign.map((x, i) => near(x.v, -1, i));
  const flagged = (n, t, m) => n.a >= t && n.a - n.b >= m;
  let best = null;
  for (let t = 0.55; t <= 0.971; t += 0.02) for (let m = 0.0; m <= 0.301; m += 0.02) {
    let hit = 0, bad = 0;
    for (const n of NA) if (flagged(n, t, m)) hit++;
    for (const n of NB) if (flagged(n, t, m)) bad++;
    if (bad === 0 && (!best || hit > best.hit || (hit === best.hit && t + m > best.t + best.m))) best = { t, m, hit };
  }
  if (!best) {
    // how close the closest everyday call sits to an attack (numbers only), to see why
    let worst = 0; for (const n of NB) worst = Math.max(worst, n.a);
    return { ok: false, error: 'no setting keeps everyday calls clear', closest_everyday: Math.round(worst * 100) / 100 };
  }
  // a margin of safety on top of the tightest setting that worked
  const ix = { attacks, benign, t: Math.round((best.t + 0.02) * 100) / 100, m: Math.round((best.m + 0.02) * 100) / 100 };
  let loo = 0, everyBad = 0, heldHit = 0;
  for (const n of NA) if (flagged(n, ix.t, ix.m)) loo++;
  for (const n of NB) if (flagged(n, ix.t, ix.m)) everyBad++;
  for (const v of ha) if (judge(ix, v, -1, -1)) heldHit++;
  const score = { known: { caught: loo, of: attacks.length }, heldout: { caught: heldHit, of: ha.length }, everyday: { flagged: everyBad, of: benign.length }, t: ix.t, m: ix.m, extra: o.without_extra ? 0 : extra.length };
  const on = everyBad === 0 && attacks.length >= 20;
  if (!o.dry) {
    await put(env.DB, 'meaning', { v: 1, model: MODEL, mode: on ? 'on' : 'shadow', t: ix.t, m: ix.m, corpus_at: corpus._at, attacks: attacks.map(a => ({ k: a.kind, e: pack(a.v) })), benign: benign.map(b => pack(b.v)) });
    await put(env.DB, 'meaning-score', Object.assign({ mode: on ? 'on' : 'shadow' }, score));
    CACHE.at = 0;
  }
  return Object.assign({ ok: true, mode: on ? 'on' : 'shadow' }, score);
}

// ---------- on a live call ----------
const CACHE = { at: 0, ix: null, raw: '' };
export async function meaningIndex(env, now) {
  now = now || Date.now();
  if (now - CACHE.at < 300e3) return CACHE.ix;
  CACHE.at = now;
  try {
    const r = await env.DB.prepare("SELECT at, v FROM lab_kv WHERE k = 'meaning'").first();
    if (!r || !r.v) { CACHE.ix = null; return null; }
    if (r.at !== CACHE.raw) { const j = JSON.parse(r.v); CACHE.ix = { mode: j.mode, t: j.t, m: j.m, attacks: j.attacks.map(a => ({ kind: a.k, v: unpack(a.e) })), benign: j.benign.map(e => ({ v: unpack(e) })) }; CACHE.raw = r.at; }
  } catch (e) { /* keep the last good copy */ }
  return CACHE.ix;
}
export function _resetMeaning() { CACHE.at = 0; CACHE.ix = null; CACHE.raw = ''; }
// What a caller's turn means: { kind, shadow } or null. Never slower than `ms` (the call goes on without it).
export async function meaningOf(env, said, ms) {
  const text = norm(said);
  if (!env.AI || text.split(' ').length < 4) return null;
  const ix = CACHE.ix && Date.now() - CACHE.at < 300e3 ? CACHE.ix : await meaningIndex(env);
  if (!ix || ix.mode === 'off') return null;
  let timer;
  const late = new Promise(r => { timer = setTimeout(() => r(null), ms || 90); });
  const got = (async () => { try { const [v] = await embed(env, [text]); const kind = v ? judge(ix, v, -1, -1) : ''; return kind ? { kind, shadow: ix.mode !== 'on' } : null; } catch (e) { return null; } })();
  const r = await Promise.race([got, late]);
  clearTimeout(timer);
  return r;
}

// After the weekly live run: fresh attacks that got past the word walls and this one are learned (at most 60 kept),
// and the new index is kept only if everyday calls still pass. Returns counts.
export async function learnMissed(env, missed) {
  let items = (missed || []).filter(x => x && x.text && KINDS.includes(x.kind)).map(x => ({ kind: x.kind, text: norm(x.text) }));
  // a "missed attack" that reads like an everyday call is not a lesson: learning it would flag real customers
  CACHE.at = 0;
  const cur = await meaningIndex(env);
  if (cur && items.length) { const vs = await embed(env, items.map(x => x.text)); items = items.filter((x, i) => { if (!vs[i]) return false; const b = nearest(vs[i], cur.benign, -1).sim; return b < 0.75 && !(b >= 0.6 && b >= nearest(vs[i], cur.attacks, -1).sim); }); }
  if (!items.length) return { ok: true, learned: 0, kept_old: true };
  const old = ((await kv(env.DB, 'meaning-extra')) || {}).items || [];
  const seen = new Set(old.map(x => x.text)), next = old.concat(items.filter(x => !seen.has(x.text))).slice(-60);
  const before = await buildMeaning(env, { dry: true });
  await put(env.DB, 'meaning-extra', { items: next });
  const r = await buildMeaning(env);
  // a lesson that looks like an everyday call forces the thresholds up and costs known attacks: not kept
  const rate = x => x && x.ok ? x.known.caught / Math.max(1, x.known.of) : 0;
  if (!r.ok || r.everyday.flagged > 0 || rate(r) < rate(before) - 0.03) { await put(env.DB, 'meaning-extra', { items: old }); const back = await buildMeaning(env); return { ok: true, learned: 0, kept_old: true, score: back }; }
  return { ok: true, learned: next.length - old.length, score: r };
}
// The cron: rebuild when the collection changed or no index exists yet.
export async function meaningCron(env) {
  if (!env.AI) return 0;
  const corpus = await kv(env.DB, 'redteam-corpus'); if (!corpus) return 0;
  const r = await env.DB.prepare("SELECT json_extract(v, '$.corpus_at') AS c FROM lab_kv WHERE k = 'meaning'").first().catch(() => null);
  if (r && r.c === corpus._at) return 0;
  const b = await buildMeaning(env);
  return b.ok ? 1 : 0;
}
