// The Failsafe's watch in the cloud (Nov 29, 2026: "If Claude stops for me how do we make sure ... Failsafe ... continue
// to work"; Dec 23: "It's depending on Claude"; Dec 27: "build it"). It leads: it warns, stops, reaches his contact, and
// after 3 days with no answer the second person he named, with nothing from Claude. It never sends anything twice, and
// never takes a database error for silence. A row with lead "claude" stands it behind the Claude watch as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const H = await import('./rehearsal/harness.js');
const W = await import('../src/failsafewatch.js');

const HR = 3600e3, NOW = Date.parse('2026-11-29T17:30:00Z');
const iso = t => new Date(t).toISOString();
const SECOND = { name: 'Sam', email: 'sam@example.com', after_h: 72 };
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
const toSecond = t => t.mail.filter(m => m.to === SECOND.email);
const toMe = t => t.mail.filter(m => m.to === 'me@example.com');

test('no alert, email or page sends him to a menu that is gone', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/failsafewatch.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bAll, then Failsafe/);
  assert.equal((src.match(/Systems, then Failsafe/g) || []).length, 4);
});

test('lead "claude": stands by while the Claude watch runs: nothing sent, a check-in token made once', async () => {
  const t = await setup({ lead: 'claude', watch: { at: iso(NOW - 5 * HR) }, checkin_at: iso(NOW - 200 * HR) });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /^standby/);
  const v = await t.fs1();
  assert.equal(v.cloud.mode, 'standby');
  assert.match(v.ci, /^[A-Za-z0-9]{32}$/);
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.equal((await t.fs1()).ci, v.ci, 'the token stays the same');
  assert.equal(v.state, 'armed', 'even 200 quiet hours never trip it while Claude watches');
  assert.deepEqual(t.mail, []); assert.deepEqual(t.pushes, []);
});

test('lead "claude": takes over when the Claude watch missed two runs, and says so once', async () => {
  const t = await setup({ lead: 'claude', watch: { at: iso(NOW - 27 * HR) } });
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
  const t = await setup({ lead: 'claude', watch: { at: iso(NOW - 80 * HR) }, cloud: { took_over_at: iso(NOW - 50 * HR) } });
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
  const t = await setup({ lead: 'claude', watch: { at: iso(NOW - 130 * HR) }, cloud: { took_over_at: iso(NOW - 100 * HR) }, warn: { w1: iso(NOW - 48 * HR), w2: iso(NOW - 24 * HR) } });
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
  assert.equal(k[0].replyTo, 'hello@alwaysopenoffice.com', 'a reply is forwarded to his inbox and counted (mailin.js)');
  const txt = await t.DB.prepare("SELECT * FROM hq_text_out WHERE kind = 'failsafe'").all();
  assert.equal(txt.results.length, 1); assert.equal(txt.results[0].handle, '5555550100'); assert.equal(txt.results[0].status, 'approved');
  assert.match(txt.results[0].body, /hasn't checked in for 5 days/);
  assert.ok(v.trip.katie_email_at); assert.equal(v.trip.katie_text_id, String(txt.results[0].id)); assert.ok(v.trip.chris_told_at); assert.ok(v.trip.cloud_done_at);
  assert.ok(t.pushes.some(p => /everything is stopped/.test(p.title)));
  // where he turns it back on: Systems, then Failsafe (the All screen is gone from Gates HQ's menu since Dec 20, 2026)
  assert.match(t.pushes.find(p => /everything is stopped/.test(p.title)).body, /Systems, then Failsafe/);
  assert.match(toMe(t).find(m => /stopped everything/.test(m.subject)).text, /tap Systems, then Failsafe, and hold Turn back on/);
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
  const t = await setup({ drill_req: iso(NOW - 60e3), watch: { at: iso(NOW - HR) }, checkin_at: iso(NOW - HR), backup: SECOND });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /drill: email sent/);
  assert.equal(toContact(t).length, 0);
  assert.equal(toMe(t).length, 1); assert.match(toMe(t)[0].subject, /^\[DRILL\] /); assert.match(toMe(t)[0].text, /WHAT ALREADY STOPPED/);
  assert.match(toMe(t)[0].text, /With no tap and no reply in 3 days, Sam would get the same\./);
  assert.equal(toSecond(t).length, 0);
  const v = await t.fs1();
  assert.equal(v.cloud_drill.ok, true); assert.equal(v.state, 'armed');
  await W.fsWatch(t.env, NOW + 600e3, t.x);
  assert.equal(toMe(t).length, 1, 'one drill per ask');
});

test('away mode holds the clock while the backup watches', async () => {
  const t = await setup({ lead: 'claude', watch: { at: iso(NOW - 200 * HR) }, cloud: { took_over_at: iso(NOW - 170 * HR) }, away_until: iso(NOW + 48 * HR), checkin_at: iso(NOW - 190 * HR) });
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

// ---------- the cloud leads (Dec 27, 2026) ----------
const SEALED = { LEADS_KEY: 'test-root-key', FAILSAFE_PROOF: 'enforce' };
const step = async (t, from, to, every = 10 * 60e3) => { for (let n = from; n <= to; n += every) await W.fsWatch(t.env, n, t.x); };

test('it leads with no Claude at all: 5 quiet days, run every 10 minutes, sends each thing exactly once', async () => {
  const last = Date.parse('2026-11-29T18:00:00Z');   // Sunday, 1 PM in New York
  const t = await setup({ checkin_at: iso(last), backup: SECOND, days: 5 });
  Object.assign(t.env, SEALED);
  await step(t, last, last + 71 * HR);
  let v = await t.fs1();
  assert.equal(v.cloud.mode, 'lead'); assert.equal(v.cloud.at, iso(last + 71 * HR)); assert.equal(v.cloud.took_over_at, undefined);
  assert.equal(t.mail.length + t.pushes.length, 0, 'nothing in the first 3 days, not even about Claude');
  await step(t, last + 71 * HR, last + 119 * HR);
  assert.deepEqual(t.pushes.map(p => p.title), ["Failsafe: tap I'm here", "Failsafe: tap I'm here"]);
  assert.equal(toMe(t).length, 2); assert.equal(toContact(t).length, 0); assert.doesNotMatch(toMe(t)[0].text, /Claude/);
  await step(t, last + 119 * HR, last + 191 * HR);
  v = await t.fs1();
  assert.equal(v.state, 'tripped'); assert.equal(v.trip.at, iso(last + 120 * HR)); assert.equal(v.trip.by, 'cloud');
  assert.equal(v.cloud.mode, 'lead'); assert.equal(v.cloud.at, iso(last + 191 * HR), 'still says it is here after a stop');
  assert.equal(toContact(t).length, 1); assert.equal(toSecond(t).length, 0, '71 hours after her email: not yet');
  await step(t, last + 191 * HR, last + 400 * HR);
  assert.equal(toContact(t).length, 1); assert.equal(toSecond(t).length, 1);
  assert.equal((await t.DB.prepare('SELECT COUNT(*) AS n FROM hq_text_out').first()).n, 1);
  v = await t.fs1();
  assert.equal(v.trip.dad_email_at, iso(last + 192 * HR)); assert.equal(v.trip.dad_email_by, 'cloud');
  const m = toSecond(t)[0];
  assert.equal(m.subject, "Chris's Failsafe: Pat hasn't answered");
  assert.match(m.text, /no answer in 3 days, so you are getting the same instructions\. Please try to reach Chris and Pat\./);
  assert.match(m.text, /Below is exactly what Pat got\.\n\nChris hasn't checked in for 5 days\./); assert.match(m.text, /WHAT ALREADY STOPPED/);
  assert.doesNotMatch(m.text + m.html, /\/hq\/fs\//, "the second person never gets his contact's link, or his check-in link");
  assert.equal(m.replyTo, 'me@example.com');
  assert.equal(t.pushes.filter(p => p.title === 'Failsafe: Sam was emailed').length, 1);
});

test('leading, it does not wait for Claude, and a Claude helper that stopped is said once, by day', async () => {
  const t = await setup({ watch: { at: iso(NOW - 2 * HR), role: 'helper' }, checkin_at: iso(NOW - 74 * HR) });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /^WARNING 3 days quiet/, 'the helper running does not hold a warning back');
  const u = await setup({ watch: { at: iso(NOW - 27 * HR) }, checkin_at: iso(NOW - HR) });
  const night = Date.parse('2026-11-30T05:00:00Z');
  await u.DB.prepare("UPDATE hq_kv SET v = json_set(v, '$.checkin_at', ?1) WHERE k = 'failsafe'").bind(iso(night - HR)).run();
  await W.fsWatch(u.env, night, u.x);
  assert.equal(u.pushes.length, 0, 'not at midnight');
  await step(u, night + 8 * HR, night + 14 * HR);
  assert.equal(u.pushes.length, 1); assert.match(u.pushes[0].body, /Your Failsafe doesn't need it and is still watching/); assert.equal(toMe(u).length, 1);
});

test('a warning that comes due at night waits for 7 AM', async () => {
  const last = Date.parse('2026-11-26T04:30:00Z');   // 11:30 PM in New York
  const t = await setup({ checkin_at: iso(last) });
  assert.match(await W.fsWatch(t.env, last + 72 * HR, t.x), /goes at 7 AM/);
  await step(t, last + 72 * HR, last + 79 * HR);
  assert.equal(t.mail.length + t.pushes.length, 0);
  assert.match(await W.fsWatch(t.env, Date.parse('2026-11-29T12:00:00Z'), t.x), /WARNING 3 days quiet/);
  assert.match(t.pushes[0].body, /In 1 day 16 hours it stops/);
});

test('no stop without a warning first: after an outage he is warned and gets 12 hours', async () => {
  const t = await setup({ checkin_at: iso(NOW - 200 * HR) });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /WARNING 5 days quiet .*stops in 12 hours/);
  await step(t, NOW + 600e3, NOW + 12 * HR - 600e3);
  assert.equal((await t.fs1()).state, 'armed'); assert.equal(toContact(t).length, 0); assert.equal(t.pushes.length, 1);
  await W.fsWatch(t.env, NOW + 12 * HR, t.x);
  assert.equal((await t.fs1()).state, 'tripped');
  assert.equal(toContact(t).length, 1);
});

// the database refuses to read one table for a while
const breakTable = (t, name) => { const real = t.env.DB; t.env.DB = new Proxy(real, { get: (o, k) => k === 'prepare' ? sql => { if (sql.includes(name)) throw new Error('D1_ERROR: internal error'); return o.prepare(sql); } : typeof o[k] === 'function' ? o[k].bind(o) : o[k] }); return () => { t.env.DB = real; }; };

test('a sign of life that cannot be read is never taken for silence', async () => {
  const t = await setup({ checkin_at: iso(NOW - 200 * HR), warn: { w1: iso(NOW - 60 * HR), w2: iso(NOW - 30 * HR) } });
  await t.tap(NOW - HR);   // he was in Gates HQ 2 an hour ago
  const fix = breakTable(t, 'hqb_actions');
  assert.match(await W.fsWatch(t.env, NOW, t.x), /Waiting: could not read a tap in Gates HQ 2/);
  await step(t, NOW, NOW + 5 * HR);
  assert.equal((await t.fs1()).state, 'armed'); assert.equal(t.mail.length + t.pushes.length, 0);
  fix();
  assert.match(await W.fsWatch(t.env, NOW + 5 * HR, t.x), /Last sign of you 6 hours ago/);
  assert.equal((await t.fs1()).cloud.blind_since, undefined);
});

test('a sign broken for good does not switch the Failsafe off: he is told once, then it goes on with the others', async () => {
  const t = await setup({ checkin_at: iso(NOW - 74 * HR) });
  breakTable(t, 'hqb_actions');
  await step(t, NOW, NOW + 7 * HR);
  assert.equal(t.pushes.filter(p => /can't read one of its signs/.test(p.title)).length, 1);
  assert.equal(t.pushes.filter(p => /tap I'm here/.test(p.title)).length, 1, 'then the warning, so he can still tap');
  assert.equal(toContact(t).length, 0);
});

const link = (t, who) => /https:\/\/alwaysopenoffice\.com\/hq\/fs\/([A-Za-z0-9]{32})/.exec(who(t)[0].text)[1];
const open = (t, tok, method, at) => W.handleCheckin(new Request('https://x/hq/fs/' + tok, { method }), t.env, tok, at, t.x).then(r => r.text());

test('"I have these": her tap is recorded, he is told, and the second person never hears', async () => {
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW), reason: 'button', by: 'gateshq2' }, backup: SECOND });
  await W.fsWatch(t.env, NOW, t.x);
  const v0 = await t.fs1(), tok = link(t, toContact);
  assert.equal(tok, v0.ak); assert.notEqual(v0.ak, v0.ci, 'her link is not his check-in link');
  assert.match(toContact(t)[0].html, new RegExp('href="https://alwaysopenoffice.com/hq/fs/' + tok + '"[^>]*>I have these</a>'));
  assert.match(toContact(t)[0].text, /No answer in 3 days, and the same instructions go to Sam\./);
  const page = await open(t, tok, 'GET', NOW + HR);
  assert.match(page, /I HAVE THESE<\/button>/); assert.match(page, /With no answer by Wed, Dec 2, 12:30 PM, the same email goes to Sam/);
  assert.equal((await t.fs1()).trip.katie_ack_at, undefined, 'opening it (or a mail scanner) records nothing');
  const n = t.pushes.length;
  assert.match(await open(t, tok, 'POST', NOW + 2 * HR), /THANK YOU/);
  assert.match(await open(t, tok, 'POST', NOW + 3 * HR), /THANK YOU/);
  const v = await t.fs1();
  assert.equal(v.trip.katie_ack_at, iso(NOW + 2 * HR)); assert.equal(v.state, 'tripped'); assert.equal(v.checkin_at, undefined, 'her tap is not a sign of him');
  assert.equal(t.pushes.length, n + 1); assert.match(t.pushes[n].title, /Pat has your instructions/);
  await step(t, NOW + 70 * HR, NOW + 100 * HR);
  assert.equal(toSecond(t).length, 0);
});

test('her link does nothing when nothing is stopped, and never works as his', async () => {
  const t = await setup({ checkin_at: iso(NOW - HR), backup: SECOND });
  await W.fsWatch(t.env, NOW, t.x);
  const v = await t.fs1();
  assert.match(await open(t, v.ak, 'POST', NOW + 60e3), /ALL CLEAR/);
  assert.deepEqual(await t.fs1(), v);
});

const mailMsg = (from, o = {}) => { const raw = (o.auth === '' ? '' : 'Authentication-Results: ' + (o.auth || 'mx.cloudflare.net; dkim=pass header.d=example.com; dmarc=pass header.from=example.com policy.dmarc=none; spf=pass') + '\r\n') + 'From: "P" <' + from + '>\r\n' + (o.head || '') + "Subject: Re: Chris's Failsafe\r\n\r\ngot it"; const m = { forwarded: 0, rawSize: raw.length, raw: new Response(raw).body, forward: async () => { m.forwarded++; } }; return m; };

test('a plain "got it" reply counts too, only when it is really from her', async () => {
  const M = await import('../src/mailin.js');
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW), reason: 'button', by: 'gateshq2' }, backup: SECOND });
  await W.fsWatch(t.env, NOW, t.x);
  const send = (m, at) => M.inbound(m, t.env, {}, { now: at, fs: t.x, ping: async () => {} }).then(r => { assert.equal(m.forwarded, 1, 'it always reaches his inbox'); return r; });
  for (const [m, why] of [
    [mailMsg('someone@example.com'), 'somebody else'],
    [mailMsg('pat@example.com', { auth: 'mx.cloudflare.net; dkim=none; dmarc=fail header.from=example.com' }), 'a forged From'],
    [mailMsg('pat@example.com', { auth: '' }), 'no result from Cloudflare'],
    [mailMsg('pat@example.com', { auth: 'mx.cloudflare.net; dmarc=pass header.from=example.com.evil.io' }), 'a lookalike domain'],
    [mailMsg('pat@example.com', { head: 'Auto-Submitted: auto-replied\r\n' }), 'an out-of-office'],
    [mailMsg('pat@example.com', { head: 'From: <evil@example.com>\r\n' }), 'two From lines']
  ]) { await send(m, NOW + HR); assert.equal((await t.fs1()).trip.katie_replied_at, undefined, why); }
  const n = t.pushes.length;
  assert.equal((await send(mailMsg('Pat@Example.com'), NOW + 2 * HR)).failsafe, 'his contact answered');
  await send(mailMsg('pat@example.com'), NOW + 3 * HR);
  assert.equal((await t.fs1()).trip.katie_replied_at, iso(NOW + 2 * HR));
  assert.equal(t.pushes.length, n + 1); assert.match(t.pushes[n].title, /Pat answered/);
  await step(t, NOW + 70 * HR, NOW + 100 * HR);
  assert.equal(toSecond(t).length, 0);
});

test('mail from her when nothing is stopped is ordinary mail', async () => {
  const t = await setup({ checkin_at: iso(NOW - HR) });
  assert.equal(await W.contactReplied(t.env, { from: CONTACT.email, froms: 1, auth: 'mx.cloudflare.net; dmarc=pass header.from=example.com' }, NOW, t.x), false);
  assert.deepEqual(t.pushes, []);
});

test('two runs at the same moment email the second person once, and a failed send is tried again', async () => {
  const at = NOW - 73 * HR, trip = { at: iso(at), reason: 'button', by: 'gateshq2', katie_email_at: iso(at), katie_email_by: 'cloud', katie_text_id: '1', chris_told_at: iso(at), cloud_done_at: iso(at) };
  const t = await setup({ state: 'tripped', trip, backup: SECOND });
  await Promise.all([W.fsWatch(t.env, NOW, t.x), W.fsWatch(t.env, NOW, t.x)]);
  assert.equal(toSecond(t).length, 1);
  const f = await setup({ state: 'tripped', trip, backup: SECOND }, { mailFails: true });
  assert.match(await W.fsWatch(f.env, NOW, f.x), /tried again in 10 minutes/);
  assert.equal((await f.fs1()).trip.dad_email_at, undefined); assert.equal(f.pushes.length, 0, 'he is not told it went when it did not');
  f.x.mail = m => { f.mail.push(m); return 'sent'; };
  await W.fsWatch(f.env, NOW + 600e3, f.x);
  assert.equal((await f.fs1()).trip.dad_email_at, iso(NOW + 600e3));
});

test('an email Claude sent is answered in his Gmail, so Claude gets a run to look before the second person hears', async () => {
  const at = NOW - 73 * HR, trip = { at: iso(at), reason: 'button', by: 'gateshq2', katie_email_at: iso(at), katie_text_id: '1', chris_told_at: iso(at), cloud_done_at: iso(at) };
  const t = await setup({ state: 'tripped', trip, backup: SECOND });
  await W.fsWatch(t.env, NOW, t.x);
  assert.equal(toSecond(t).length, 0);
  await W.fsWatch(t.env, at + 86 * HR, t.x);
  assert.equal(toSecond(t).length, 1);
});

test("if his contact's email can never be sent, the second person still hears after 3 days", async () => {
  const t = await setup({ state: 'tripped', katie: { name: 'Pat', email: '', phone: CONTACT.phone }, trip: { at: iso(NOW), reason: 'button', by: 'gateshq2' }, backup: SECOND });
  await step(t, NOW, NOW + 71 * HR, HR); assert.equal(toSecond(t).length, 0);
  await step(t, NOW + 72 * HR, NOW + 80 * HR, HR);
  assert.equal(toSecond(t).length, 1); assert.equal(toSecond(t)[0].subject, "Chris's Failsafe: Pat couldn't be emailed");
  assert.match(toSecond(t)[0].text, /Below is what Pat was meant to get\./);
});

test('nobody named second: nothing more goes, ever', async () => {
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW), reason: 'button', by: 'gateshq2' } });
  await step(t, NOW, NOW + 200 * HR, HR);
  assert.equal(t.mail.filter(m => m.to !== CONTACT.email && m.to !== 'me@example.com').length, 0);
  assert.doesNotMatch(toContact(t)[0].text, /No answer in/);
});

test('turned back on after the second person was emailed: they get one all clear too', async () => {
  const t = await setup({ checkin_at: iso(NOW), backup: SECOND, last_trip: { at: iso(NOW - 90 * HR), dad_email_at: iso(NOW - 10 * HR), rearmed_at: iso(NOW) } });
  await step(t, NOW, NOW + 3 * HR);
  assert.equal(toSecond(t).length, 1); assert.match(toSecond(t)[0].subject, /All clear/);
  const u = await setup({ checkin_at: iso(NOW), backup: SECOND, last_trip: { at: iso(NOW - 90 * HR), rearmed_at: iso(NOW) } });
  await step(u, NOW, NOW + HR);
  assert.equal(toSecond(u).length, 0, 'never emailed, so nothing to clear');
});

test('a forged stop still reaches nobody, the second person included, however old it says it is', async () => {
  const t = await setup({ state: 'tripped', checkin_at: iso(NOW - HR), backup: SECOND, trip: { at: iso(NOW - 90 * HR), reason: 'button', by: 'gateshq2', katie_email_at: iso(NOW - 90 * HR), katie_email_by: 'cloud', cloud_done_at: iso(NOW - 90 * HR), seal: 'ab'.repeat(32) } });
  Object.assign(t.env, SEALED);
  assert.match(await W.fsWatch(t.env, NOW, t.x), /^REFUSED/);
  assert.equal(toSecond(t).length + toContact(t).length, 0);
});

test('a silence stop Claude wrote waits when a sign cannot be read, instead of being believed or refused', async () => {
  const t = await setup({ state: 'tripped', checkin_at: iso(NOW - 130 * HR), trip: { at: iso(NOW - 60e3), reason: 'silence', by: 'watch' } });
  Object.assign(t.env, SEALED);
  await t.tap(NOW - 3 * HR);
  const fix = breakTable(t, 'hqb_actions');
  assert.match(await W.fsWatch(t.env, NOW, t.x), /can't be checked yet/);
  assert.equal((await t.fs1()).state, 'tripped'); assert.equal(t.mail.length, 0);
  fix();
  assert.match(await W.fsWatch(t.env, NOW + 600e3, t.x), /^REFUSED/, 'read again: he was around');
});
