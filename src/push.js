// Pushes to Christopher's phone (the ntfy app, the same topic Gates HQ uses).
//
// ntfy.sh limits its free tier by the sender's internet address, and every Cloudflare Worker sends from one shared pool
// of addresses, so a push straight from here is sometimes refused (429, someone else used up the day's quota) or never
// connects (522). So a push that doesn't go through waits in push_queue:
//   1. The Gates HQ agent on the Mac asks for waiting pushes every couple of minutes (/ops/push-queue, with the key),
//      sends them to ntfy from the Mac's own address, and says which went.
//   2. Every 10 minutes the cron tries one waiting push straight to ntfy again; if that works, it sends the rest.
//   3. An important push (high priority) still waiting after 10 minutes goes out as a text from the Always Open number
//      instead, once, between 8 AM and 9 PM.
// Pushes never carry keys or customer card details; they're the same short notes that already went by push and email.
//
// With a paid ntfy account (NTFY_TOKEN, an access token), ntfy counts our pushes against our account instead of the
// shared Cloudflare address, which is what gets refused. A token ntfy turns down never makes things worse: that push
// goes again at once without it, and the hourly check says so.
//
// Night, 10 PM to 7 AM Eastern: every push arrives silently (ntfy priority "low": no sound, no buzz) unless it is marked
// loud. Problems still go by email and are listed in the 7 AM push (ops.js, morning.js). Loud at night is kept for the
// few things where callers can reach nobody at all: a number that no longer points at us, or Twilio out of money.

import { hqEnv } from './hqdb.js';
const TIMEOUT_MS = 8000;
const LEASE_MS = 5 * 60e3;            // a push handed to the Mac and not confirmed comes back after this
const TEXT_AFTER_MS = 10 * 60e3;      // important pushes still waiting this long become a text
const DROP_AFTER_MS = 24 * 3600e3;    // anything still waiting after a day is dropped (the email went)
const KEEP_MS = 14 * 24 * 3600e3;
const HIGH = new Set(['high', 'urgent', 'max', '4', '5']);
const NIGHT_FROM = 22, NIGHT_TO = 7;
export function isNight(now) {
  const h = +new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/New_York' }).format(new Date(now || Date.now()));
  return h >= NIGHT_FROM || h < NIGHT_TO;
}

const ready = new WeakSet();
export async function ensurePush(env) {
  if (ready.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS push_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, title TEXT, body TEXT, priority TEXT DEFAULT 'default', tags TEXT DEFAULT '', click TEXT DEFAULT '', status TEXT DEFAULT 'queued', out_at TEXT DEFAULT '', done_at TEXT DEFAULT '', via TEXT DEFAULT '', why TEXT DEFAULT '')"),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS push_meta (k TEXT PRIMARY KEY, at TEXT, v TEXT)')
  ]);
  // The priority asked for and whether it may ring at night, kept so a retry decides quiet or loud when it is SENT.
  for (const c of ["orig TEXT DEFAULT ''", 'loud INTEGER DEFAULT 0']) { try { await env.DB.prepare('ALTER TABLE push_queue ADD COLUMN ' + c).run(); } catch (e) { /* already there */ } }
  ready.add(env.DB);
}
const ascii = s => String(s == null ? '' : s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x20-\x7E]/g, '').slice(0, 120);
const note = (env, k, v, at) => env.DB.prepare('INSERT OR REPLACE INTO push_meta (k, at, v) VALUES (?1, ?2, ?3)').bind(k, new Date(at || Date.now()).toISOString(), String(v || '').slice(0, 200)).run().catch(() => {});

// Straight to ntfy. Returns '' when it went, or why it didn't.
async function direct(env, p, h) {
  const f = (h && h.fetch) || fetch;
  const headers = { Title: ascii(p.title), Priority: p.priority || 'default' };
  if (p.tags) headers.Tags = ascii(p.tags);
  if (p.click) headers.Click = String(p.click).slice(0, 500);
  const body = String(p.body || '').slice(0, 3000);
  const send = hd => f(env.NTFY_URL, { method: 'POST', headers: hd, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
  try {
    const token = String(env.NTFY_TOKEN || '').trim();
    let r = await send(token ? Object.assign({ Authorization: 'Bearer ' + token }, headers) : headers);
    if (token && (r.status === 401 || r.status === 403)) {
      try { await note(env, 'token', 'refused ' + r.status); } catch (e) { /* only a note */ }
      r = await send(headers);
    } else if (token && r.ok) { try { await note(env, 'token', 'ok'); } catch (e) { /* only a note */ } }
    return r.ok ? '' : 'ntfy answered ' + r.status;
  } catch (e) { return /abort|timeout/i.test(String(e && (e.name || e.message))) ? 'ntfy did not answer in time' : 'ntfy could not be reached'; }
}

// The priority a waiting push goes out with: what was asked for, but quiet if it is night now (unless it may ring).
export function sendPriority(r, now) {
  const asked = r.orig || r.priority || 'default';
  return !+r.loud && isNight(now) ? 'low' : asked;
}
// p: { title, body, priority, tags, click, chased }. Returns 'sent' (ntfy accepted it, which is not the same as his phone
// having it), 'queued' or 'off'. chased: critical.js follows this one to the phone and sends its own text, so none here.
export async function push(env, p, h) {
  if (!env.NTFY_URL) return 'off';
  p = p || {};
  const orig = p.priority || 'default';
  if (!p.loud && isNight(h && h.now)) p = Object.assign({}, p, { priority: 'low' });
  const why = await direct(env, p, h);
  try { await ensurePush(env); await note(env, 'direct', why ? 'failed: ' + why : 'ok'); } catch (e) { /* the push itself is what matters */ }
  if (!why) return 'sent';
  try {
    await env.DB.prepare("INSERT INTO push_queue (at, title, body, priority, tags, click, status, why, orig, loud, via) VALUES (?1,?2,?3,?4,?5,?6,'queued',?7,?8,?9,?10)")
      .bind(new Date().toISOString(), String(p.title || '').slice(0, 200), String(p.body || '').slice(0, 3000), String(p.priority || 'default').slice(0, 12), String(p.tags || '').slice(0, 120), String(p.click || '').slice(0, 500), why, String(orig).slice(0, 12), p.loud ? 1 : 0, p.chased ? 'chased' : '').run();
    return 'queued';
  } catch (e) { return 'off'; }
}

// Since the database split (Nov 21, 2026), Gates HQ's pushes (its brain's, its Failsafe's) wait in Gates HQ's own queue
// (hqdb.js), and Always Open's in its own. The Mac takes both in one list; Gates HQ's ids reach it with HQ_ID added,
// so its reports land in the right queue. The 10-minute job drains both the same way.
export const HQ_ID = 1e9;
const sides = env => { const h = hqEnv(env); return h === env ? [[env, 0]] : [[env, 0], [h, HQ_ID]]; };
// GET /ops/push-queue: the Mac takes what's waiting. POST /ops/push-queue {done:[ids], failed:[ids]}: what went.
export async function relayTake(env, now) {
  const items = [];
  for (const [e, add] of sides(env)) {
    try { for (const r of (await takeOne(e, now)).items) items.push(Object.assign(r, { id: r.id + add })); }
    catch (x) { if (!add) throw x; }   // Gates HQ's queue failing never keeps Always Open's from the Mac
  }
  return { ok: true, items };
}
async function takeOne(env, now) {
  now = now || Date.now();
  await ensurePush(env);
  await note(env, 'relay', 'asked', now);
  const stale = new Date(now - LEASE_MS).toISOString();
  const rows = (((await env.DB.prepare("SELECT id, at, title, body, priority, tags, click, orig, loud FROM push_queue WHERE status = 'queued' OR (status = 'out' AND out_at < ?1) ORDER BY id LIMIT 20").bind(stale).all()).results) || [])
    .map(r => ({ id: r.id, at: r.at, title: r.title, body: r.body, priority: sendPriority(r, now), tags: r.tags, click: r.click }));
  if (rows.length) await env.DB.batch(rows.map(r => env.DB.prepare("UPDATE push_queue SET status = 'out', out_at = ?1 WHERE id = ?2").bind(new Date(now).toISOString(), r.id)));
  return { ok: true, items: rows };
}
export async function relayDone(env, b, now) {
  const all = sides(env), out = { ok: true, done: 0, failed: 0 };
  for (const [e, add] of all) {
    const pick = x => (Array.isArray(x) ? x : []).map(n => parseInt(n, 10)).filter(n => n > 0 && (all.length === 1 || (add ? n >= HQ_ID : n < HQ_ID))).map(n => n - add);
    const r = await doneOne(e, { done: pick(b && b.done), failed: pick(b && b.failed) }, now);
    out.done += r.done; out.failed += r.failed;
  }
  return out;
}
async function doneOne(env, b, now) {
  now = now || Date.now();
  await ensurePush(env);
  await note(env, 'relay', 'reported', now);
  const ids = x => (Array.isArray(x) ? x : []).map(n => parseInt(n, 10)).filter(n => n > 0).slice(0, 50);
  const done = ids(b && b.done), failed = ids(b && b.failed), at = new Date(now).toISOString();
  const st = done.map(id => env.DB.prepare("UPDATE push_queue SET status = 'done', done_at = ?1, via = 'mac' WHERE id = ?2 AND status IN ('out', 'queued')").bind(at, id))
    .concat(failed.map(id => env.DB.prepare("UPDATE push_queue SET status = 'queued', why = 'the Mac could not send it either' WHERE id = ?1 AND status = 'out'").bind(id)));
  if (st.length) await env.DB.batch(st);
  return { ok: true, done: done.length, failed: failed.length };
}

// Every 10 minutes, for both queues. h: { fetch, text(body) -> {ok, retry} } for tests.
export async function pushCron(env, now, h) {
  let out = null;
  for (const [e, add] of sides(env)) {
    try {
      const r = await cronOne(e, now, h);
      if (!out) out = r;
      else if (r && !r.off) for (const k of ['sent', 'texted', 'dropped']) if (typeof r[k] === 'number') out[k] = (out[k] || 0) + r[k];
    } catch (x) { if (!add) throw x; }
  }
  return out;
}
async function cronOne(env, now, h) {
  now = now || Date.now();
  h = h || {};
  if (!env.NTFY_URL) return { off: true };
  await ensurePush(env);
  const iso = t => new Date(t).toISOString();
  const waiting = ((await env.DB.prepare("SELECT * FROM push_queue WHERE status IN ('queued', 'out') ORDER BY id LIMIT 50").all()).results) || [];
  let sent = 0, texted = 0, dropped = 0;
  // 1. ntfy straight again: one first, the rest only if that one goes.
  const fresh = waiting.filter(r => r.status === 'queued');
  for (const r of fresh) {
    const why = await direct(env, Object.assign({}, r, { priority: sendPriority(r, now) }), h);
    if (why) { await note(env, 'direct', 'failed: ' + why, now); break; }
    await env.DB.prepare("UPDATE push_queue SET status = 'done', done_at = ?1, via = 'direct' WHERE id = ?2").bind(iso(now), r.id).run();
    await note(env, 'direct', 'ok', now);
    r.status = 'done'; sent++;
  }
  // 2. Important ones still waiting: one text for all of them.
  // one the Mac relay took within its lease is on its way there (it reports back), so it isn't texted as well
  const onMac = r => r.status === 'out' && r.out_at && now - Date.parse(r.out_at) < LEASE_MS;
  const late = waiting.filter(r => r.status !== 'done' && r.via !== 'chased' && !onMac(r) && HIGH.has(String(r.orig || r.priority).toLowerCase()) && now - Date.parse(r.at) >= TEXT_AFTER_MS);
  const to = env.OPS_TEXT_TO || '';
  const hour = +new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/New_York' }).format(new Date(now));
  const textable = late.filter(r => +r.loud || (hour >= 8 && hour < 21));   // a loud one (Max unreachable, money out) at any hour
  late.length = 0; late.push(...textable);
  if (late.length && to) {
    const lines = late.slice(0, 4).map(r => ascii(r.title) + (r.body ? ': ' + String(r.body).replace(/\s+/g, ' ').slice(0, late.length === 1 ? 300 : 90) : ''));
    const body = 'Always Open: ' + (late.length === 1 ? '' : late.length + ' alerts didn’t reach your phone app.\n') + lines.join('\n') + (late.length > 4 ? '\n+' + (late.length - 4) + ' more by email.' : '');
    let r = { ok: false };
    try { r = h.text ? await h.text(body) : await (await import('./sms.js')).sendText(env, { clientId: 'always-open', to, body, kind: 'ops', tz: 'America/New_York' }); } catch (e) { r = { ok: false }; }
    if (r && r.ok) {
      await env.DB.batch(late.map(x => env.DB.prepare("UPDATE push_queue SET status = 'done', done_at = ?1, via = 'text' WHERE id = ?2").bind(iso(now), x.id)));
      texted = late.length;
      late.forEach(x => { x.status = 'done'; });
    }
  }
  // 3. Anything a day old is dropped (it also went by email); old rows are cleared.
  // A critical alert's copy goes after 10 minutes: critical.js has reached him another way or is still trying, and a
  // "has stopped" turning up hours later would be a false alarm.
  const old = waiting.filter(r => r.status !== 'done' && !onMac(r) && now - Date.parse(r.at) >= (r.via === 'chased' ? TEXT_AFTER_MS : DROP_AFTER_MS));
  if (old.length) { await env.DB.batch(old.map(x => env.DB.prepare("UPDATE push_queue SET status = 'dropped', done_at = ?1 WHERE id = ?2").bind(iso(now), x.id))); dropped = old.length; }
  await env.DB.prepare("DELETE FROM push_queue WHERE status IN ('done', 'dropped') AND at < ?1").bind(iso(now - KEEP_MS)).run();
  return { waiting: waiting.length - sent - texted - dropped, sent, texted, dropped };
}

// For the hourly health check: are pushes reaching the phone, one way or another?
export async function pushHealth(env, now, h) {
  now = now || Date.now();
  if (!env.NTFY_URL) return { ok: false, why: 'no push topic set: nothing reaches your phone' };
  await ensurePush(env);
  const tk = env.NTFY_TOKEN ? await env.DB.prepare("SELECT v FROM push_meta WHERE k = 'token'").first().catch(() => null) : null;
  // How many pushes the account has left today is read fresh at least hourly (it sends no push), so the number shown
  // is today's, never a stale one (Nov 21, 2026: a "0 of 250" from Nov 12 was still showing).
  const acct = env.NTFY_TOKEN ? await env.DB.prepare("SELECT at FROM push_meta WHERE k = 'account'").first().catch(() => null) : null;
  const acctOld = !acct || !acct.at || now - Date.parse(acct.at) > 60 * 60e3;
  // A refused token may have been replaced since (Set ntfy token): ask ntfy about the account, which sends no push.
  // The account answering is not enough (a valid token can still lack permission on the topic): the account's
  // grants must include this topic for writing, or "refused" stays until a real push with the token goes through.
  if (tk && (/^refused/.test(tk.v || '') || acctOld)) {
    try {
      const f = (h && h.fetch) || fetch;
      const r = await f(String(env.NTFY_URL).replace(/^(https?:\/\/[^/]+).*$/, '$1') + '/v1/account', { headers: { Authorization: 'Bearer ' + String(env.NTFY_TOKEN).trim() }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const j = r.ok ? await r.json().catch(() => ({})) : null;
      const topic = String(env.NTFY_URL).replace(/^https?:\/\/[^/]+\//, '').split(/[/?#]/)[0];
      // the topic reserved by this account is one it can always write to
      const reserved = !!(j && Array.isArray(j.reservations) && j.reservations.some(g => g && g.topic === topic));
      // On ntfy.sh a topic nobody has reserved can be written by any signed-in account, so an account that answers
      // with its own name (not the anonymous "*") is a token that works. A self-hosted server with locked topics
      // still needs the reservation. What the account has left today is kept, so a 429 can be told from a bad token.
      const named = !!(j && typeof j.username === 'string' && j.username && j.username !== '*' && j.role !== 'anonymous');
      const mayWrite = reserved || (named && /^https:\/\/ntfy\.sh\//.test(String(env.NTFY_URL)));
      if (j && j.stats && j.limits) await note(env, 'account', (j.tier && j.tier.name ? j.tier.name : 'free') + ' account: ' + (+j.stats.messages_remaining || 0) + ' of ' + (+j.limits.messages || 0) + ' pushes left today', now);
      else if (r && !r.ok) await note(env, 'account', 'ntfy answered ' + r.status + ' when asked about the account', now);
      if (mayWrite) { await note(env, 'token', 'ok', now); tk.v = 'ok'; }
    } catch (e) { /* still refused, as far as we know */ }
  }
  if (tk && /^refused/.test(tk.v || '')) return { ok: false, why: 'ntfy turned down the account token (' + tk.v + '), so pushes are going without it, on the free limits. Make a new token at ntfy.sh, Account, Access tokens, and set it with “Set ntfy token” on the Mac' };
  const stuck = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(at) AS first FROM push_queue WHERE status IN ('queued', 'out') AND via != 'chased' AND at < ?1").bind(new Date(now - 15 * 60e3).toISOString()).first();
  const relay = await env.DB.prepare("SELECT at FROM push_meta WHERE k = 'relay'").first().catch(() => null);
  const d = await env.DB.prepare("SELECT at, v FROM push_meta WHERE k = 'direct'").first().catch(() => null);
  const relayMin = relay ? Math.round((now - Date.parse(relay.at)) / 60e3) : null;
  const directOk = d && d.v === 'ok';
  if (stuck && +stuck.n > 0) {
    return { ok: false, why: stuck.n + (stuck.n === 1 ? ' push to your phone is' : ' pushes to your phone are') + ' stuck: ntfy is refusing this server (' + String((d && d.v) || 'no answer').replace(/^failed: /, '') + ') and the Mac relay ' + (relayMin == null ? 'has never checked in' : 'last checked in ' + relayMin + ' minutes ago') + '. Important ones go by text and every alert by email.' };
  }
  // Nothing stuck. Still say so if neither path has worked lately, so a quiet week doesn't hide a broken relay.
  if (d && !directOk && (relayMin == null || relayMin > 30)) return { ok: false, why: 'ntfy is refusing this server and the Gates HQ agent on the Mac has not asked for pushes ' + (relayMin == null ? 'yet' : 'in ' + relayMin + ' minutes') + ': the next push will wait' };
  return { ok: true, why: '' };
}
