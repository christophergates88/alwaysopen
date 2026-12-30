// The alerts that must reach his phone (src/critical.js): "accepted" is never "reached", an alert nothing at his end
// answers is texted, and nothing here goes round in circles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const { makeDB } = await import('./rehearsal/harness.js');
const C = await import('../src/critical.js');
const P = await import('../src/push.js');

const NOON = Date.parse('2026-12-29T17:00:00Z'), NIGHT = Date.parse('2026-12-30T07:00:00Z'), MIN = 60e3;
const iso = t => new Date(t).toISOString();
const LIVE = ['CREATE TABLE hqb_live_tokens (token TEXT PRIMARY KEY, kind TEXT, activity TEXT, env TEXT, app TEXT, created_at TEXT, seen_at TEXT, ended_at TEXT, dead_at TEXT, dead_why TEXT)',
  'CREATE TABLE hqb_live_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, event TEXT, token TEXT, status INTEGER, reason TEXT, ms INTEGER, note TEXT)'];
// A phone, Apple, ntfy and Twilio, all stand-ins. phone: ms until the app reports the new line (null: never).
async function rig({ now = NOON, phone = 3000, apple = 200, text = ['sent', 'delivered'], start = true, ntfy = 'sent' } = {}) {
  const DB = makeDB(); for (const q of LIVE) await DB.prepare(q).run();
  if (start) await DB.prepare("INSERT INTO hqb_live_tokens (token, kind, env, created_at, seen_at) VALUES ('aa11', 'start', 'production', ?1, ?1)").bind(iso(now - 5 * 864e5)).run();
  const t = { env: { DB, OPS_TEXT_TO: '+15555550100' }, DB, apple: [], pushes: [], mails: [], texts: [], slept: 0, now, asked: 0 };
  let n = 0;
  t.h = { get now() { return t.now; }, clock: () => t.now + t.slept, jwt: async () => 'j',
    fetch: async (url, o) => {
      t.apple.push({ url: String(url), topic: o.headers['apns-topic'], aps: JSON.parse(o.body).aps });
      if (apple !== 200) return new Response(JSON.stringify({ reason: apple }), { status: 400 });
      if (phone != null && JSON.parse(o.body).aps.event === 'start') await DB.prepare("INSERT INTO hqb_live_tokens (token, kind, activity, env, created_at, seen_at) VALUES (?1, 'activity', ?1, 'production', ?2, ?2)").bind('b' + (++n) + t.now, iso(t.now + phone)).run();
      return new Response('', { status: 200 });
    },
    sleep: async ms => { t.slept += ms; },
    push: async p => { t.pushes.push(p); return ntfy; }, mail: async (s, b) => { t.mails.push([s, b]); return 'sent'; },
    text: async b => { t.texts.push(b); return { ok: true, sid: 'SM' + '0'.repeat(32) }; },
    textStatus: async () => text[Math.min(t.asked++, text.length - 1)] };
  t.rows = async () => (await DB.prepare('SELECT * FROM hq_alerts ORDER BY id').all()).results;
  return t;
}
const STOP = { title: 'Gates HQ has stopped', body: "It last worked at 11:42 AM. Your screens may be out of date until it's back. You'll get one more push then.", topic: 'gates-hq' };

test('the phone reports the line: reached, by the phone, and no text goes', async () => {
  const t = await rig(), a = await C.critical(t.env, STOP, t.h);
  assert.equal(a.reached_by, 'phone'); assert.equal(a.apple, 'accepted'); assert.equal(a.ntfy, 'accepted'); assert.equal(a.mail, 'sent');
  assert.equal(t.texts.length, 0); assert.equal(t.pushes.length, 1); assert.equal(t.mails.length, 1);
  const p = t.apple[0];
  assert.equal(p.url, 'https://api.push.apple.com/3/device/aa11');
  assert.equal(p.topic, 'com.christophergates.gateshq.push-type.liveactivity');
  assert.equal(p.aps.event, 'start'); assert.equal(p.aps['attributes-type'], 'HQLiveAttributes'); assert.equal(p.aps.alert.sound, 'default');
  assert.equal(p.aps['content-state'].line, 'Gates HQ has stopped');
  assert.equal(p.aps['content-state'].sub, "It last worked at 11:42 AM. Your screens may be out of date until it's back.", 'whole sentences only');
  const hold = JSON.parse((await t.DB.prepare("SELECT v FROM hq_kv WHERE k = 'alert-line'").first()).v);
  assert.equal(hold.title, 'Gates HQ has stopped'); assert.equal(hold.until, iso(NOON + 10 * MIN));
});

test('December 29: everything says accepted and the phone says nothing. A text goes within the minute, and only its delivery counts', async () => {
  const t = await rig({ phone: null }), a = await C.critical(t.env, STOP, t.h);
  assert.equal(a.ntfy, 'accepted'); assert.equal(a.apple, 'accepted');
  assert.equal(t.texts.length, 1); assert.match(t.texts[0], /^Always Open: Gates HQ has stopped\. It last worked at 11:42 AM\./);
  assert.ok(t.slept <= 60e3, 'within the minute: ' + t.slept);
  assert.equal(a.reached_by, 'text'); assert.equal(a.text_status, 'delivered');
});

test('nothing answers at all: it stays unreached, is tried three times, texted once, then left alone', async () => {
  const t = await rig({ phone: null, text: ['sent'] });
  let a = await C.critical(t.env, STOP, t.h);
  assert.equal(a.reached_at, ''); assert.equal(a.reached_by, '');
  for (let i = 0; i < 8; i++) { t.now += 10 * MIN; await C.criticalCron(t.env, t.h); }
  a = (await t.rows())[0];
  assert.equal(a.tries, 3); assert.equal(t.apple.length, 3); assert.equal(t.texts.length, 1); assert.equal(a.reached_by, '');
});

test('Apple refuses, or the app gave no address: the text goes at once, without waiting for a phone that was never asked', async () => {
  for (const o of [{ apple: 'BadDeviceToken' }, { start: false }]) {
    const t = await rig(o), a = await C.critical(t.env, STOP, t.h);
    assert.notEqual(a.apple, 'accepted'); assert.equal(t.texts.length, 1); assert.equal(a.reached_by, 'text');
    assert.ok(t.slept <= 6000);
  }
});

test('a line Gates HQ put up itself at the same moment is not taken for an answer', async () => {
  const t = await rig();
  await t.DB.prepare("INSERT INTO hqb_live_log (at, event, status) VALUES (?1, 'start', 200)").bind(iso(NOON - 20e3)).run();
  const a = await C.critical(t.env, STOP, t.h);
  assert.equal(a.reached_by, 'text');
});

test('at night it makes no sound and sends no text; an unanswered one is chased from 7. A loud one never waits', async () => {
  const t = await rig({ now: NIGHT, phone: null });
  let a = await C.critical(t.env, STOP, t.h);
  assert.equal(t.apple[0].aps.alert.sound, undefined); assert.equal(t.texts.length, 0); assert.equal(a.text_status, 'waiting for 7 AM');
  t.now += 30 * MIN; await C.criticalCron(t.env, t.h); assert.equal(t.apple.length, 1, 'not again at 2:30 AM');
  t.now = Date.parse('2026-12-30T12:01:00Z'); await C.criticalCron(t.env, t.h);
  assert.equal(t.apple[1].aps.alert.sound, 'default'); assert.equal(t.texts.length, 1);
  const l = await rig({ now: NIGHT, phone: null }); a = await C.critical(l.env, Object.assign({ loud: true }, STOP), l.h);
  assert.equal(l.apple[0].aps.alert.sound, 'default'); assert.equal(l.texts.length, 1);
});

test("\"it's back\" ends the chase of \"it stopped\"", async () => {
  const t = await rig({ phone: null, text: ['sent'] });
  await C.critical(t.env, STOP, t.h); t.now += 7 * MIN;
  await C.critical(t.env, { title: 'Gates HQ is back', body: 'It is running again.', topic: 'gates-hq' }, t.h);
  const [a, b] = await t.rows();
  assert.equal(a.reached_by, 'replaced by a newer one'); assert.equal(b.reached_by, '');
});

test('six alert texts a day at most; a phone that answers later is still counted', async () => {
  const t = await rig({ phone: null, text: ['sent'] });
  for (let i = 0; i < 8; i++) { await C.critical(t.env, { title: 'Alert ' + i, body: 'x' }, t.h); t.now += MIN; }
  assert.equal(t.texts.length, 6); assert.match((await t.rows())[7].text_status, /^held: 6/);
  const u = await rig({ phone: 90e3, text: ['sent'] });
  let a = await C.critical(u.env, STOP, u.h);
  // the phone's own report can land after the 30 seconds
  assert.ok(a.id); u.now += 10 * MIN; await C.criticalCron(u.env, u.h); a = (await u.rows())[0];
  assert.equal(a.reached_by, 'phone');
});

test('one failing way never stops the others, and critical() never throws', async () => {
  const t = await rig({ phone: null });
  t.h.push = async () => { throw new Error('ntfy down'); }; t.h.mail = async () => { throw new Error('mail down'); }; t.h.fetch = async () => { throw new Error('apple down'); };
  const a = await C.critical(t.env, STOP, t.h);
  assert.equal(a.reached_by, 'text'); assert.equal(a.ntfy, 'failed'); assert.equal(a.mail, 'failed'); assert.match(a.apple, /^Apple could not be reached/);
  const dead = { get DB() { return { prepare() { throw new Error('db down'); } }; } }, went = [];
  await C.critical(dead, STOP, { now: NOON, push: async p => { went.push(p); return 'sent'; }, mail: async () => 'sent' });
  assert.equal(went.length, 1, 'with the database down ntfy and the email still go');
});

test('a waiting test goes once, always marked as a test', async () => {
  const t = await rig({ now: NIGHT });
  await C.criticalCron(t.env, t.h);
  await t.DB.prepare("INSERT INTO hq_kv (k, at, v) VALUES ('alert-test', ?1, ?2)").bind(iso(NIGHT), JSON.stringify({ title: 'Gates HQ has stopped', body: 'This is only a test.' })).run();
  await C.criticalCron(t.env, t.h); await C.criticalCron(t.env, t.h);
  const r = await t.rows(); assert.equal(r.length, 1); assert.equal(r[0].title, 'Test: Gates HQ has stopped'); assert.equal(r[0].reached_by, 'phone'); assert.equal(t.mails.length, 0);
});

test("ntfy's queue leaves a chased push's text to critical.js, and still sends its own for others", async () => {
  const DB = makeDB(), env = { DB, NTFY_URL: 'https://ntfy.example/x', OPS_TEXT_TO: '+15555550100' }, no = { fetch: async () => new Response('', { status: 429 }), now: NOON }, texts = [];
  assert.equal(await P.push(env, { title: 'A', body: 'a', priority: 'high', chased: true }, no), 'queued');
  assert.equal(await P.push(env, { title: 'B', body: 'b', priority: 'high' }, no), 'queued');
  await DB.prepare('UPDATE push_queue SET at = ?1').bind(iso(NOON - 20 * MIN)).run();
  await P.pushCron(env, NOON, { fetch: no.fetch, text: async b => { texts.push(b); return { ok: true }; } });
  assert.equal(texts.length, 1); assert.match(texts[0], /B/); assert.doesNotMatch(texts[0], /A: a/);
  // its copy is dropped, not left to turn up hours later as a false alarm
  assert.equal((await DB.prepare("SELECT status FROM push_queue WHERE title = 'A'").first()).status, 'dropped');
});

test('the hourly check: a key Apple takes and an address from the app, or it says which is missing', async () => {
  const ask = reason => ({ now: NOON, jwt: async () => 'j', fetch: async () => new Response(JSON.stringify({ reason }), { status: 400 }) });
  const t = await rig(); assert.deepEqual(await C.criticalReady(t.env, ask('BadDeviceToken')), { ok: true, why: '' });
  assert.match((await C.criticalReady(t.env, ask('TopicDisallowed'))).why, /TopicDisallowed/);
  const u = await rig({ start: false }); assert.match((await C.criticalReady(u.env, ask('BadDeviceToken'))).why, /Opening the app once/);
});
