// The few alerts that must reach Christopher's phone (Dec 29, 2026). That morning "Gates HQ answers its check again" was
// marked done at 9:52 AM and never reached it: the Mac handed it to ntfy, ntfy answered 200, and that was taken as
// arrived. A 200 only means a push service accepted it. ntfy's own docs say it can keep one from an iPhone without
// telling the sender, and its free 250 a day are counted by internet address, which this server shares with strangers.
//
// So a critical alert goes three ways at once, and is chased until something at his end answers:
//   1. Apple, straight from here to the Gates HQ app: a push that puts a new line on his lock screen, with sound. It
//      needs no Mac, no ntfy and no Gates HQ worker. iOS wakes the app to hand in the new line's token (Gates HQ keeps it
//      in hqb_live_tokens), usually within 6 seconds, app open or not: that is the phone itself saying it has it.
//   2. ntfy, as before (push.js), and 3. an email.
//   4. No word from the phone in 30 seconds: one text from Always Open's number (7 AM to 10 PM, or any hour when loud).
//      Twilio then says whether the phone company delivered it.
// Every alert is a row in hq_alerts (Gates HQ's database), and "accepted" is never written as "reached":
//   apple        what Apple answered        reached_at / reached_by   'phone' (it reported the line), 'text' (delivered)
//   ntfy, mail   what each of those said    text_status               Twilio's own word
// One with neither is tried again by the 10-minute job, three times in all. At most 6 of these texts a day.
// A test: put {"title","body"} in hq_kv 'alert-test'; the 10-minute job sends it once, marked as a test.
import { hqEnv } from './hqdb.js';

export const HQ_APP = 'com.christophergates.gateshq';
const APPLE = { production: 'https://api.push.apple.com', development: 'https://api.sandbox.push.apple.com' };
const WAIT_MS = 30000, STEP_MS = 3000, TEXT_WAIT_MS = 24000;
const REPORT_MS = 5 * 60e3;       // a line reported later than this may be one he opened himself: not counted
const HOLD_MS = 10 * 60e3;        // Gates HQ leaves these words on the line this long (its live.js reads hq_kv 'alert-line')
const TRIES = 3, GIVE_UP_MS = 24 * 3600e3, TEXTS_A_DAY = 6, KEEP_MS = 90 * 864e5;
export const TABLE = "CREATE TABLE IF NOT EXISTS hq_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, topic TEXT DEFAULT '', title TEXT, body TEXT, click TEXT DEFAULT '', loud INTEGER DEFAULT 0, tries INTEGER DEFAULT 0, sent_at TEXT DEFAULT '', apple TEXT DEFAULT '', ntfy TEXT DEFAULT '', mail TEXT DEFAULT '', text_sid TEXT DEFAULT '', text_at TEXT DEFAULT '', text_status TEXT DEFAULT '', reached_at TEXT DEFAULT '', reached_by TEXT DEFAULT '')";

const iso = t => new Date(t).toISOString();
const one = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
// whole sentences that fit, so the line on his lock screen never ends mid-thought
export function fit(s, n) {
  const all = one(s, 2000); let out = '';
  for (const x of all.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || []) { if ((out + x).trim().length > n) break; out += x; }
  return out.trim() || one(all, n);
}
const hourET = t => +new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/New_York' }).format(new Date(t));
const awake = t => { const h = hourET(t); return h >= 7 && h < 22; };
async function ensure(db) { await db.prepare(TABLE).run(); await db.prepare('CREATE TABLE IF NOT EXISTS hq_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run(); }
const set = (db, id, o) => { const k = Object.keys(o); return db.prepare('UPDATE hq_alerts SET ' + k.map((x, i) => x + ' = ?' + (i + 2)).join(', ') + ' WHERE id = ?1').bind(id, ...k.map(x => o[x])).run(); };
const row = (db, id) => db.prepare('SELECT * FROM hq_alerts WHERE id = ?1').bind(id).first();

// ---------- Apple ----------
async function applePost(env, h, t, payload, now) {
  const jwt = await (h.jwt || (async () => (await import('./app.js')).apnsJwt(env)))();
  const r = await (h.fetch || fetch)((APPLE[t.env] || APPLE.production) + '/3/device/' + t.token, { method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(10000),
    headers: { authorization: 'bearer ' + jwt, 'apns-topic': HQ_APP + '.push-type.liveactivity', 'apns-push-type': 'liveactivity', 'apns-priority': '10', 'apns-expiration': String(Math.floor(now / 1000) + 3600), 'content-type': 'application/json' } });
  return r.status === 200 ? '' : (await r.json().catch(() => ({}))).reason || 'HTTP ' + r.status;
}
// The line's own shape is the Gates HQ app's HQLiveAttributes.ContentState (every field optional there).
export function lineFor(p, now) {
  const line = one(p.title, 60), sub = fit(p.body, 90);
  return { tone: 'act', word: 'ALERT', line, sub, safeLine: line, safeSub: sub, tab: 'systems', item: '', at: Math.floor(now / 1000) };
}
async function apple(env, db, h, p, now) {
  if (!h.jwt && !(env.APNS_KEY && env.APNS_KEY_ID)) return 'no Apple key';
  const get = async kind => (await db.prepare("SELECT token, env FROM hqb_live_tokens WHERE kind = ?1 AND dead_at IS NULL AND ended_at IS NULL ORDER BY seen_at DESC LIMIT 1").bind(kind).first().catch(() => null));
  const s = Math.floor(now / 1000), quiet = !p.loud && !awake(now);
  const alert = Object.assign({ title: one(p.title, 120), body: one(p.body, 300) }, quiet ? {} : { sound: 'default' });
  const base = { timestamp: s, 'content-state': lineFor(p, now), 'stale-date': s + 45 * 60, 'relevance-score': 100, alert };
  let why = 'the Gates HQ app has given no address';
  try {
    const start = await get('start');
    if (start) { why = await applePost(env, h, start, { aps: Object.assign({ event: 'start', 'attributes-type': 'HQLiveAttributes', attributes: { name: 'Gates HQ' }, 'input-push-token': 1 }, base) }, now); if (!why) return 'accepted'; }
    // no new line: sound the one that is up. The phone reports nothing back for this one, so the text still goes
    const up = await get('activity');
    if (up) { const w = await applePost(env, h, up, { aps: Object.assign({ event: 'update' }, base) }, now); if (!w) return 'accepted on the old line (' + why + ')'; }
  } catch (e) { why = 'Apple could not be reached: ' + one(e && e.message, 60); }
  return one(why, 120);
}
// Did the phone report the line this alert put up? Only a line whose first report came after the send and within 5
// minutes, and only when Gates HQ did not start one of its own around then (that one would report the same way).
export async function phoneReported(db, sentAt) {
  const from = Date.parse(sentAt); if (!from) return '';
  const r = await db.prepare("SELECT MIN(created_at) AS at FROM hqb_live_tokens WHERE kind = 'activity' AND created_at >= ?1 AND created_at <= ?2").bind(sentAt, iso(from + REPORT_MS)).first().catch(() => null);
  if (!r || !r.at) return '';
  const own = await db.prepare("SELECT 1 AS x FROM hqb_live_log WHERE event = 'start' AND status = 200 AND at >= ?1 AND at <= ?2 LIMIT 1").bind(iso(from - 60e3), r.at).first().catch(() => null);
  return own ? '' : r.at;
}

// ---------- the text ----------
async function textStatus(env, h, sid) {
  if (h.textStatus) return h.textStatus(sid);
  if (!/^SM[0-9a-f]{32}$/i.test(sid) || !env.TWILIO_ACCOUNT_SID) return '';
  try {
    const r = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + env.TWILIO_ACCOUNT_SID + '/Messages/' + sid + '.json', { headers: { Authorization: 'Basic ' + btoa(env.TWILIO_ACCOUNT_SID + ':' + env.TWILIO_AUTH_TOKEN) }, signal: AbortSignal.timeout(8000) });
    return r.ok ? String((await r.json()).status || '') : '';
  } catch (e) { return ''; }
}
async function textHim(env, db, h, a, now) {
  if (!env.OPS_TEXT_TO) return 'no number on file';
  if (!+a.loud && !awake(now)) return 'waiting for 7 AM';
  const n = await db.prepare('SELECT COUNT(*) AS n FROM hq_alerts WHERE text_at > ?1').bind(iso(now - 864e5)).first();
  if (+n.n >= TEXTS_A_DAY) return 'held: ' + TEXTS_A_DAY + ' alert texts today already';
  const body = 'Always Open: ' + one(a.title, 120) + '. ' + fit(a.body, 280) + (/^https:\/\/alwaysopenoffice\.com\//.test(a.click || '') ? ' ' + a.click : '');
  let r; try { r = h.text ? await h.text(body) : await (await import('./sms.js')).sendText(env, { clientId: 'always-open', to: env.OPS_TEXT_TO, body, kind: 'ops', tz: 'America/New_York' }); } catch (e) { r = { ok: false, why: one(e && e.message, 80) }; }
  if (!r || !r.ok) return 'not sent: ' + one(r && r.why, 80);
  await set(db, a.id, { text_sid: r.sid || '', text_at: iso(now), text_status: 'accepted' });
  return 'accepted';
}

// ---------- one try: Apple, then listen for the phone, then the text ----------
async function attempt(env, db, h, id, now) {
  const nap = h.sleep || (ms => new Promise(r => setTimeout(r, ms))), clock = h.clock || (() => (h.now ? now : Date.now()));
  let a = await row(db, id);
  const sentAt = iso(now);
  await set(db, id, { tries: (+a.tries || 0) + 1, sent_at: sentAt });
  // written before the push, so the Gates HQ worker draws these words when the phone reports the new line
  await db.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('alert-line', ?1, ?2)").bind(sentAt, JSON.stringify({ id, title: one(a.title, 60), sub: fit(a.body, 90), until: iso(now + HOLD_MS) })).run();
  const said = await apple(env, db, h, a, now);
  await set(db, id, { apple: said });
  if (said === 'accepted') for (let t = 0; t < WAIT_MS; t += STEP_MS) {
    await nap(STEP_MS);
    const at = await phoneReported(db, sentAt);
    if (at) { await set(db, id, { reached_at: at, reached_by: 'phone' }); return row(db, id); }
  }
  if (!a.text_at) {
    const t = await textHim(env, db, h, a, clock());
    if (t !== 'accepted') await set(db, id, { text_status: t });
    else { a = await row(db, id); for (let i = 0; i < TEXT_WAIT_MS && !(await settle(env, db, h, a, clock())); i += STEP_MS) await nap(STEP_MS); }
  }
  return row(db, id);
}
// Twilio's word on the text. True once it is final.
async function settle(env, db, h, a, now) {
  if (!a.text_sid) return true;
  const s = await textStatus(env, h, a.text_sid); if (!s) return false;
  await set(db, a.id, Object.assign({ text_status: s }, s === 'delivered' || s === 'read' ? { reached_at: iso(now), reached_by: 'text' } : {}));
  return /^(delivered|read|undelivered|failed)$/.test(s);
}

// p: { title, body, tags, click, loud, topic, mail: false when the caller sends its own email }. Returns the alert's row.
// topic: a newer alert about the same thing ends the chase of an older one ("it's back" after "it stopped").
// It never throws: whatever breaks here, ntfy still gets the push.
export async function critical(env, p, h) {
  h = h || {}; p = Object.assign({}, p, { loud: p.loud ? 1 : 0 });
  const now = h.now || Date.now(), db = hqEnv(env).DB;
  const ntfy = (async () => { try { return await (h.push || (async x => (await import('./push.js')).push(env, x)))({ title: p.title, body: p.body, priority: 'high', tags: p.tags || 'warning', click: p.click, loud: !!p.loud, chased: true }); } catch (e) { return 'failed'; } })();
  const mail = p.mail === false ? Promise.resolve('') : (async () => { try { return await (h.mail || (async (s, t) => (await import('./app.js')).mailOwner(env, s, t, null, 'Always Open alerts')))(p.title, p.body); } catch (e) { return 'failed'; } })();
  let id = 0;
  try {
    await ensure(db);
    if (p.topic) await db.prepare("UPDATE hq_alerts SET reached_at = ?2, reached_by = 'replaced by a newer one' WHERE topic = ?1 AND reached_at = ''").bind(p.topic, iso(now)).run();
    const r = await db.prepare('INSERT INTO hq_alerts (at, title, body, loud, topic, click) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(iso(now), String(p.title || '').slice(0, 200), String(p.body || '').slice(0, 1000), p.loud, String(p.topic || '').slice(0, 40), String(p.click || '').slice(0, 300)).run();
    id = r.meta.last_row_id;
    await attempt(env, db, h, id, now);
  } catch (e) { console.error('critical alert', e && e.stack || e); }
  const [n, m] = await Promise.all([ntfy, mail]);
  try { if (id) { await set(db, id, { ntfy: n === 'sent' ? 'accepted' : String(n || ''), mail: one(m, 80) }); return await row(db, id); } } catch (e) { /* the sends are what matter */ }
  return { id, ntfy: n, mail: m, reached_by: '' };
}

// The 10-minute job: a waiting test, then every alert of the last day nothing at his end has answered yet.
export async function criticalCron(env, h) {
  h = h || {};
  const now = h.now || Date.now(), db = hqEnv(env).DB; let did = 0;
  await ensure(db);
  const open = ((await db.prepare("SELECT * FROM hq_alerts WHERE reached_at = '' AND at > ?1 ORDER BY id LIMIT 5").bind(iso(now - GIVE_UP_MS)).all()).results) || [];
  for (const a of open) {
    if (now - Date.parse(a.sent_at || a.at) < 5 * 60e3) continue;   // another run is still on it
    const at = a.apple === 'accepted' ? await phoneReported(db, a.sent_at) : '';
    if (at) { await set(db, a.id, { reached_at: at, reached_by: 'phone' }); did++; continue; }
    if (a.text_sid && await settle(env, db, h, a, now) && (await row(db, a.id)).reached_at) { did++; continue; }
    if (+a.tries >= TRIES || (!+a.loud && !awake(now))) continue;
    if (/^(undelivered|failed)$/.test((await row(db, a.id)).text_status)) await set(db, a.id, { text_at: '', text_sid: '' });
    await attempt(env, db, h, a.id, now); did++;
  }
  const t = await db.prepare("DELETE FROM hq_kv WHERE k = 'alert-test' RETURNING v").first().catch(() => null);
  if (t) {
    let v = {}; try { v = JSON.parse(t.v) || {}; } catch (e) { v = {}; }
    await critical(env, { title: 'Test: ' + one(String(v.title || 'your Gates HQ alert').replace(/^test:\s*/i, ''), 54), body: one(v.body || 'This is only a test. Nothing is wrong.', 300), loud: true, tags: 'white_check_mark', mail: false }, h); did++;
  }
  await db.prepare('DELETE FROM hq_alerts WHERE at < ?1').bind(iso(now - KEEP_MS)).run();
  return did;
}

// Hourly (ops.js slowChecks): could one go out right now? Asked about a made-up phone, so nothing is sent: Apple checks
// the key first, and answers BadDeviceToken when the key may push to the Gates HQ app.
export async function criticalReady(env, h) {
  h = h || {};
  const now = h.now || Date.now(), db = hqEnv(env).DB;
  let why = ''; try { why = await applePost(env, h, { token: '0'.repeat(64), env: 'production' }, { aps: { timestamp: Math.floor(now / 1000), event: 'update', 'content-state': {} } }, now); } catch (e) { return { ok: true, why: '' }; }   // no answer from Apple: a moment, not a broken key
  if (/^(TooMany|InternalServerError|ServiceUnavailable|Shutdown|HTTP 5)/.test(why)) return { ok: true, why: '' };
  if (!/^BadDeviceToken$/.test(why)) return { ok: false, why: 'Apple won’t take alerts for the Gates HQ app from Always Open (' + one(why, 60) + ')' };
  const s = await db.prepare("SELECT seen_at FROM hqb_live_tokens WHERE kind = 'start' AND dead_at IS NULL ORDER BY seen_at DESC LIMIT 1").first().catch(() => null);
  if (!s) return { ok: false, why: 'the Gates HQ app has given Always Open no address for its alerts. Opening the app once fixes it' };
  return { ok: true, why: '' };
}
