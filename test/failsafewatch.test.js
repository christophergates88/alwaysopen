// The Failsafe's backup watch in the cloud (Nov 29, 2026: "If Claude stops for me how do we make sure ... Failsafe ...
// continue to work"). It stands by while the Claude watch runs, takes over when that watch has missed two runs, warns
// and stops by the same rules, finishes any stop that didn't reach his contact, and never sends anything twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const H = await import('./rehearsal/harness.js');
const W = await import('../src/failsafewatch.js');

const HR = 3600e3, NOW = Date.parse('2026-11-29T17:30:00Z');
const iso = t => new Date(t).toISOString();
const CONTACT = { name: 'Pat', email: 'pat@example.com', phone: '5555550100' };
const LETTER = { subject: "Chris's Failsafe went off: your instructions", final_text: 'Pat,\nThis is an automatic email.\n\nWHAT ALREADY STOPPED, BY ITSELF\n- His phone answering texts for him.\n  - Nothing texts as Chris now.\n\nSent automatically by Chris\'s Failsafe.\n' };

async function setup(fs, o = {}) {
  const DB = H.makeDB(), env = { DB, MAIL_TO: 'me@example.com' };
  await DB.exec(`CREATE TABLE IF NOT EXISTS hq_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT);
    CREATE TABLE IF NOT EXISTS hqb_dfy (id TEXT PRIMARY KEY, at TEXT, kind TEXT, title TEXT, detail TEXT, steps TEXT, link_url TEXT, link_label TEXT, copy TEXT, status TEXT, until TEXT);
    CREATE TABLE IF NOT EXISTS hqb_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, actor TEXT, item_id TEXT, what TEXT, undo TEXT, undone_at TEXT);
    CREATE TABLE IF NOT EXISTS hqb_asks (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, q TEXT);
    CREATE TABLE IF NOT EXISTS hq_text_lessons (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, handle TEXT, name TEXT, heard TEXT, ours TEXT DEFAULT '', his TEXT, kind TEXT);
    CREATE TABLE IF NOT EXISTS hq_text_out (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, kind TEXT, handle TEXT, name TEXT, body TEXT, goal TEXT DEFAULT '', status TEXT, token TEXT DEFAULT '', why TEXT DEFAULT '', sent_at TEXT DEFAULT '', err TEXT DEFAULT '', done_at TEXT DEFAULT '', result TEXT DEFAULT '');`);
  await DB.prepare("INSERT INTO hq_kv (k, at, v) VALUES ('failsafe', ?1, ?2)").bind(iso(NOW), JSON.stringify(Object.assign({ v: 1, state: 'armed', days: 5, armed_at: iso(NOW - 300 * HR), warn: {}, katie: CONTACT }, fs))).run();
  if (o.letter !== false) await DB.prepare("INSERT INTO hq_kv (k, at, v) VALUES ('failsafe-letter', ?1, ?2)").bind(iso(NOW), JSON.stringify(LETTER)).run();
  await DB.prepare("INSERT INTO hq_kv (k, at, v) VALUES ('textpilot', ?1, ?2)").bind(iso(NOW), JSON.stringify({ mode: 'on', wait: 5 })).run();
  const mail = [], pushes = [];
  const x = { mail: m => { mail.push(m); return o.mailFails ? 'failed: no' : 'sent'; }, push: p => { pushes.push(p); return 'sent'; } };
  const fs1 = async () => JSON.parse((await DB.prepare("SELECT v FROM hq_kv WHERE k = 'failsafe'").first()).v);
  const tap = t => DB.prepare("INSERT INTO hqb_actions (at, actor, item_id, what) VALUES (?1, 'you', 'x', 'done')").bind(iso(t)).run();
  return { DB, env, x, mail, pushes, fs1, tap };
}
const toContact = t => t.mail.filter(m => m.to === CONTACT.email);
const toMe = t => t.mail.filter(m => m.to === 'me@example.com');

test('stands by while the Claude watch runs: nothing sent, a check-in token made once', async () => {
  const t = await setup({ watch: { at: iso(NOW - 5 * HR) }, checkin_at: iso(NOW - 200 * HR) });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /^standby/);
  const v = await t.fs1();
  assert.equal(v.cloud.mode, 'standby');
  assert.match(v.ci, /^[A-Za-z0-9]{32}$/);
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.equal((await t.fs1()).ci, v.ci, 'the token stays the same');
  assert.equal(v.state, 'armed', 'even 200 quiet hours never trip it while Claude watches');
  assert.deepEqual(t.mail, []); assert.deepEqual(t.pushes, []);
});

test('takes over when the Claude watch missed two runs, and says so once', async () => {
  const t = await setup({ watch: { at: iso(NOW - 27 * HR) } });
  await t.tap(NOW - HR);
  const r = await W.fsWatch(t.env, NOW, t.x);
  assert.match(r, /^watching: Last sign of you/);
  assert.equal(t.pushes.length, 1); assert.match(t.pushes[0].title, /backup is watching/);
  assert.equal(toMe(t).length, 1); assert.equal(toContact(t).length, 0);
  const v = await t.fs1();
  assert.equal(v.cloud.mode, 'watching'); assert.equal(v.cloud.why, 'a tap in Gates HQ 2');
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.equal(t.pushes.length, 1, 'told only the first time');
  // Claude's watch comes back: standing by again
  await t.DB.prepare("UPDATE hq_kv SET v = json_set(v, '$.watch.at', ?1) WHERE k = 'failsafe'").bind(iso(NOW + HR)).run();
  assert.match(await W.fsWatch(t.env, NOW + 2 * HR, t.x), /^standby/);
});

test('warns after 3 and 4 quiet days, once each, with a working check-in link and a Gates HQ 2 card', async () => {
  const t = await setup({ watch: { at: iso(NOW - 80 * HR) }, cloud: { took_over_at: iso(NOW - 50 * HR) } });
  await t.tap(NOW - 73 * HR);
  const r = await W.fsWatch(t.env, NOW, t.x);
  assert.match(r, /WARNING 3 days quiet/);
  const v = await t.fs1();
  assert.ok(v.warn.w1);
  assert.equal(t.pushes.length, 1);
  assert.equal(t.pushes[0].click, 'https://alwaysopenoffice.com/hq/fs/' + v.ci);
  assert.match(t.pushes[0].body, /emails Pat/);
  const card = await t.DB.prepare("SELECT * FROM hqb_dfy WHERE kind = 'failsafe'").first();
  assert.equal(card.status, 'new'); assert.equal(card.link_url, t.pushes[0].click);
  assert.equal(toMe(t).length, 1); assert.equal(toContact(t).length, 0);
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.equal(t.pushes.length, 1, 'never twice');
  assert.match(await W.fsWatch(t.env, NOW + 24 * HR, t.x), /WARNING 4 days quiet/);
  assert.equal(t.pushes.length, 2);
  // he checks in from the link: the clock restarts, the warnings clear, the card closes
  const tok = v.ci;
  const get = await W.handleCheckin(new Request('https://x/hq/fs/' + tok), t.env, tok, NOW + 24 * HR);
  assert.match(await get.text(), /I'M HERE/);
  assert.ok((await t.fs1()).warn.w2, 'opening the link changes nothing');
  const post = await W.handleCheckin(new Request('https://x/hq/fs/' + tok, { method: 'POST' }), t.env, tok, NOW + 25 * HR);
  assert.match(await post.text(), /CHECKED IN/);
  const after = await t.fs1();
  assert.equal(after.checkin_at, iso(NOW + 25 * HR)); assert.deepEqual(after.warn, {});
  assert.equal((await t.DB.prepare("SELECT COUNT(*) AS n FROM hqb_dfy WHERE status = 'new'").first()).n, 0);
  assert.match(await W.fsWatch(t.env, NOW + 26 * HR, t.x), /^watching: Last sign of you about? ?1 hour ago|^watching: Last sign of you/);
  assert.equal((await W.handleCheckin(new Request('https://x/hq/fs/' + 'A'.repeat(32), { method: 'POST' }), t.env, 'A'.repeat(32))).status, 404, 'a wrong token is not found');
});

test('5 quiet days: it stops everything and reaches his contact once, by email and text, and tells him', async () => {
  const t = await setup({ watch: { at: iso(NOW - 130 * HR) }, cloud: { took_over_at: iso(NOW - 100 * HR) }, warn: { w1: iso(NOW - 48 * HR), w2: iso(NOW - 24 * HR) } });
  await t.tap(NOW - 121 * HR);
  const r = await W.fsWatch(t.env, NOW, t.x);
  assert.match(r, /STOP finished here/);
  const v = await t.fs1();
  assert.equal(v.state, 'tripped'); assert.equal(v.trip.by, 'cloud'); assert.equal(v.trip.reason, 'silence');
  assert.equal(v.trip.textpilot_was, 'on');
  assert.equal(JSON.parse((await t.DB.prepare("SELECT v FROM hq_kv WHERE k = 'textpilot'").first()).v).mode, 'off');
  const k = toContact(t);
  assert.equal(k.length, 1);
  assert.equal(k[0].subject, LETTER.subject);
  assert.match(k[0].text, /^Chris hasn't checked in for 5 days\. The last sign of him was /);
  assert.match(k[0].text, /WHAT ALREADY STOPPED/);
  assert.match(k[0].html, /<h3[^>]*>WHAT ALREADY STOPPED, BY ITSELF<\/h3>/);
  assert.equal(k[0].replyTo, 'me@example.com', 'her reply goes to his inbox');
  const txt = await t.DB.prepare("SELECT * FROM hq_text_out WHERE kind = 'failsafe'").all();
  assert.equal(txt.results.length, 1); assert.equal(txt.results[0].handle, '5555550100'); assert.equal(txt.results[0].status, 'approved');
  assert.match(txt.results[0].body, /hasn't checked in for 5 days/);
  assert.ok(v.trip.katie_email_at); assert.equal(v.trip.katie_text_id, String(txt.results[0].id)); assert.ok(v.trip.chris_told_at); assert.ok(v.trip.cloud_done_at);
  assert.ok(t.pushes.some(p => /everything is stopped/.test(p.title)));
  assert.equal(toMe(t).length, 1);
  // again and again: nothing more goes
  const before = t.mail.length + t.pushes.length;
  await W.fsWatch(t.env, NOW + 600e3, t.x); await W.fsWatch(t.env, NOW + 1200e3, t.x);
  assert.equal(t.mail.length + t.pushes.length, before);
  assert.equal((await t.DB.prepare("SELECT COUNT(*) AS n FROM hq_text_out").first()).n, 1);
  const page = await W.handleCheckin(new Request('https://x/hq/fs/' + v.ci, { method: 'POST' }), t.env, v.ci);
  assert.match(await page.text(), /STOPPED/);
  assert.equal((await t.fs1()).state, 'tripped', "I'm here never turns a stop back on");
});

test('a stop from the Claude page gets 30 minutes; then only what it missed is done here', async () => {
  const at = NOW - 10 * 60e3;
  const t = await setup({ state: 'tripped', watch: { at: iso(NOW - 2 * HR) }, trip: { at: iso(at), reason: 'button', by: 'page', katie_email_at: iso(at + 60e3), textpilot_was: 'on' } });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /waiting for it to finish/);
  assert.deepEqual(t.mail, []);
  const r = await W.fsWatch(t.env, at + 31 * 60e3, t.x);
  assert.match(r, /STOP finished here/);
  assert.equal(toContact(t).length, 0, 'her email already went from the page: never a second one');
  assert.equal((await t.DB.prepare("SELECT COUNT(*) AS n FROM hq_text_out WHERE kind = 'failsafe'").first()).n, 1, 'the text the page missed');
  const v = await t.fs1();
  assert.ok(v.trip.chris_told_at);
  assert.equal(v.trip.swept_at, undefined, "the Claude watch's own final check is left to it");
});

test('a stop from Gates HQ 2 is finished at once, and two runs at the same moment send one email', async () => {
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW), reason: 'button', by: 'gateshq2' } });
  await Promise.all([W.fsWatch(t.env, NOW, t.x), W.fsWatch(t.env, NOW, t.x)]);
  assert.equal(toContact(t).length, 1);
  assert.match(toContact(t)[0].text, /^Chris pressed his Failsafe stop button on /);
  assert.equal((await t.DB.prepare("SELECT COUNT(*) AS n FROM hq_text_out WHERE kind = 'failsafe'").first()).n, 1);
});

test('an email that fails is tried again next run, and nothing else is repeated', async () => {
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW), reason: 'button', by: 'gateshq2' } }, { mailFails: true });
  const r = await W.fsWatch(t.env, NOW, t.x);
  assert.match(r, /Not yet: Pat's email/);
  const v = await t.fs1();
  assert.equal(v.trip.katie_email_at, undefined); assert.equal(v.trip.cloud_done_at, undefined);
  t.x.mail = m => { t.mail.push(m); return 'sent'; };
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.ok((await t.fs1()).trip.katie_email_at);
  assert.equal((await t.DB.prepare("SELECT COUNT(*) AS n FROM hq_text_out WHERE kind = 'failsafe'").first()).n, 1);
});

test('turn back on from Gates HQ 2: the all clear goes once', async () => {
  const t = await setup({ allclear: { at: iso(NOW - 60e3), email: true, text: true }, watch: { at: iso(NOW - HR) } });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /all clear: email sent, text queued/);
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.equal(toContact(t).length, 1); assert.match(toContact(t)[0].subject, /All clear/);
  const rows = (await t.DB.prepare("SELECT body FROM hq_text_out").all()).results;
  assert.equal(rows.length, 1); assert.equal(rows[0].body, W.ALL_CLEAR_TEXT);
});

test('a drill goes to him only, and never stops or warns anything', async () => {
  const t = await setup({ drill_req: iso(NOW - 60e3), watch: { at: iso(NOW - HR) } });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /drill: email sent/);
  assert.equal(toContact(t).length, 0);
  assert.equal(toMe(t).length, 1); assert.match(toMe(t)[0].subject, /^\[DRILL\] /); assert.match(toMe(t)[0].text, /WHAT ALREADY STOPPED/);
  const v = await t.fs1();
  assert.equal(v.cloud_drill.ok, true); assert.equal(v.state, 'armed');
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.equal(toMe(t).length, 1, 'one drill per ask');
});

test('away mode holds the clock while the backup watches', async () => {
  const t = await setup({ watch: { at: iso(NOW - 200 * HR) }, cloud: { took_over_at: iso(NOW - 170 * HR) }, away_until: iso(NOW + 48 * HR), checkin_at: iso(NOW - 190 * HR) });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /away until/);
  assert.equal((await t.fs1()).state, 'armed');
  assert.deepEqual(t.mail, []);
});

test('the words', () => {
  assert.equal(W.leftWords(26 * HR + 5 * 60e3), '1 day 2 hours');
  assert.equal(W.leftWords(5 * HR + 10 * 60e3), '5 hours 10 min');
  assert.equal(W.fmtET(Date.parse('2026-11-29T17:11:00Z')), 'Sun, Nov 29, 12:11 PM');
  assert.match(W.contactText('button'), /pressed his emergency stop/);
});
