// Gates HQ answers Christopher's calls (hqanswer.js): off until he turns it on; then Max picks up his forwarded calls with
// the recording notice, takes the message, ends sales calls, and puts him through only for his ring list or a call that
// can't wait: his cell rings from the Gates HQ line, a whisper says who and why, and he presses 1. If he doesn't, the
// caller is back with Max. One write-up per call, and a push only when he should call back. Twilio, Claude and ntfy are
// faked; nothing touches the internet. All names and numbers here are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
register('./rehearsal/hooks.mjs', import.meta.url);
const { makeDB, makeRoom } = await import('./rehearsal/harness.js');
const HC = await import('../src/hqcalls.js');
const A = await import('../src/hqanswer.js');

const ME = '+14785550999', LINE = '+14785550142', SPOUSE = '+14785550111', AUNT = '+14785550122', PLUMBER = '+14784530000', STRANGER = '+14045550177';
const SID = 'CA' + 'd'.repeat(32);
const LIMITS = readFileSync(new URL('./fixtures/call-limits.json', import.meta.url), 'utf8');
const u = (k, id) => new URL('https://alwaysopenoffice.com/voice/' + k + '/k?id=' + id);
let pushes = [], claude = [], claudeSeen = [];
const reset = () => { pushes = []; claude = []; claudeSeen = []; };
function sse(text) {
  const ev = [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' } }];
  return new Response(ev.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
}
function env(o) {
  o = o || {};
  const DB = makeDB();
  globalThis.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('anthropic.com')) {
      const b = JSON.parse(init.body); claudeSeen.push(b);
      const next = claude.shift();
      if (next == null) return new Response('down', { status: 500 });
      return b.stream ? sse(next) : new Response(JSON.stringify({ content: [{ type: 'text', text: next }] }));
    }
    if (url.includes('ntfy')) { pushes.push({ title: init.headers.Title, body: String(init.body), priority: init.headers.Priority }); return new Response('ok'); }
    return new Response('{}');
  };
  const kv = (k, v) => DB.prepare('INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES (?1, ?2, ?3)').bind(k, 'x', JSON.stringify(v)).run();
  DB.prepare('CREATE TABLE IF NOT EXISTS hq_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run();
  DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('walls', 'x', ?1)").bind(LIMITS).run();
  kv('me', { cell: ME });
  kv('hq-line', { number: LINE });
  kv('family', { people: [{ name: 'Pat Doe', relation: 'wife', phones: [SPOUSE], ring: true }, { name: 'Lou Doe', relation: 'aunt', phones: [AUNT] }] });
  kv('people', { list: [{ n: 'Rob Smith', p: '4785550133' }] });
  if (o.on !== false) kv('answer', { on: true, urgent: 'his workplace calling about a lab emergency', about: '' });
  return Object.assign({ DB, VOICE_KEY: 'k', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'x', NTFY_URL: 'https://ntfy.sh/test', HQ_CELL: '' }, o.env || {});
}
const call = (e, from, sid) => HC.hqLineCall(e, new URLSearchParams({ From: from, To: LINE, CallSid: sid || SID }));
async function room(e, from) {
  await call(e, from);
  const row = await e.DB.prepare('SELECT * FROM hq_calls_in WHERE sid = ?1').bind(SID).first();
  const R = makeRoom(HC.HqCallRoom, e, 'in:' + SID);
  await R.room.fetch(new Request('https://x/voice/hqinws/' + SID + '?id=' + row.id + '&m=in', { headers: { upgrade: 'websocket' } })).catch(() => null);
  await R.room.ctx.storage.put('id', row.id); await R.room.ctx.storage.put('mode', 'in');
  await R.room.webSocketMessage(R.ws, JSON.stringify({ type: 'setup', callSid: SID, from, to: LINE }));
  return { R, row };
}
const said = R => R.ws.sent.filter(m => m.type === 'text').map(m => m.token).join('');
const heard = (R, t) => R.room.webSocketMessage(R.ws, JSON.stringify({ type: 'prompt', voicePrompt: t, last: true }));
async function past(R) { const s = await R.room.load(); s.noticeEnd = 0; if (s.patchAt) s.patchAt = 1; await R.room.keep(s); }

test('off until he turns it on: a call to his line still rings his cell', async () => {
  reset(); const e = env({ on: false });
  const x = await (await call(e, STRANGER)).text();
  assert.match(x, /<Dial timeout="30"[^>]*><Number>\+14785550999<\/Number><\/Dial>/);
  assert.doesNotMatch(x, /ConversationRelay/);
});

test('on: a stranger gets Max with who he is and the recording notice before anything else', async () => {
  reset(); const e = env();
  const x = await (await call(e, STRANGER)).text();
  assert.match(x, /<ConversationRelay url="wss:\/\/alwaysopenoffice\.com\/voice\/hqinws\/CAd{32}\?id=1&amp;t=[0-9a-f]{32}&amp;m=in"/);
  assert.match(x, /welcomeGreeting="Hi, you’ve reached Christopher Gates’s automated assistant\. He can’t come to the phone right now, and this call may be recorded\. How can I help\?"/);
  assert.match(x, /welcomeGreetingInterruptible="none"/);
  assert.match(x, /<Connect action="https:\/\/alwaysopenoffice\.com\/voice\/hqinafter\/k\?id=1">/);
  const r = await e.DB.prepare('SELECT * FROM hq_calls_in').first();
  assert.equal(r.from_num, STRANGER); assert.equal(r.who, 'unknown'); assert.equal(r.status, 'talking');
});

test('people he knows are greeted by name; a business he called gets "thanks for calling back"', async () => {
  reset(); const e = env();
  assert.match(await (await call(e, AUNT, 'CA' + '1'.repeat(32))).text(), /welcomeGreeting="Hi Lou, this is Christopher’s automated assistant\./);
  assert.match(await (await call(e, '+14785550133', 'CA' + '2'.repeat(32))).text(), /welcomeGreeting="Hi Rob, this is/);
  await HC.ensureHqCalls(e);
  await e.DB.prepare("INSERT INTO hq_calls_out (at, number, business, goal, avail, status) VALUES (?1, ?2, 'Ace Plumbing', 'Get a quote for a water heater', '', 'done')").bind(new Date().toISOString(), PLUMBER).run();
  assert.match(await (await call(e, PLUMBER, 'CA' + '3'.repeat(32))).text(), /Thanks for calling back\./);
});

test('the line calling itself is turned away; his own cell is a test call that never rings him back', async () => {
  reset(); const e = env();
  assert.match(await (await call(e, LINE)).text(), /<Reject reason="busy"\/>/);
  await A.ensureCallsIn(e);
  assert.equal((await e.DB.prepare('SELECT COUNT(*) AS n FROM hq_calls_in').first()).n, 0);
  const me = await (await call(e, ME)).text();
  assert.match(me, /welcomeGreeting="Hi, you’ve reached Christopher Gates’s automated assistant\./, 'he hears what a stranger hears');
  const { R } = await room(e, ME);
  await past(R);
  claude = ['Let me try to get him for you. One moment.[HANDOFF: test]'];
  await heard(R, 'This is urgent, get him.');
  assert.ok(!(await R.room.load()).patchAt, 'a test never rings him');
  assert.match(said(R), /not able to reach him right now/);
  claude = [JSON.stringify({ result: 'message', summary: 'Said it was urgent.', callback: true, urgent: true, best: '' })];
  await R.room.finalize('closed');
  assert.equal(pushes.length, 1); assert.equal(pushes[0].title, 'Test call: what Max took down');
});

test('his ring list is put straight through: his cell rings from the Gates HQ line, the whisper says who, 1 joins them', async () => {
  reset(); const e = env();
  const x = await (await call(e, SPOUSE)).text();
  assert.match(x, /welcomeGreeting="Hi Pat, this is Christopher’s automated assistant\. He didn’t pick up, so I’m calling him for you now\. This call may be recorded\. One moment\."/);
  const { R, row } = await room(e, SPOUSE);
  await heard(R, 'Hey is he there?');   // over the greeting: never kept
  await past(R);
  await heard(R, 'Hello?');
  assert.equal(claudeSeen.length, 0, 'not answered: he is about to be rung');
  await R.room.alarm();
  const end = R.ws.sent.find(m => m.type === 'end');
  assert.ok(end, 'the relay ends'); assert.equal(JSON.parse(end.handoffData).reason, 'patch');
  const d = await (await A.inAfter(e, u('hqinafter', row.id), new URLSearchParams({ CallSid: SID, HandoffData: end.handoffData }))).text();
  assert.match(d, /<Dial timeout="18" answerOnBridge="true" callerId="\+14785550142" action="https:\/\/alwaysopenoffice\.com\/voice\/hqinpatch\/k\?id=1"><Number url="https:\/\/alwaysopenoffice\.com\/voice\/hqinwhisper\/k\?id=1">\+14785550999<\/Number><\/Dial>/);
  const w = await (await A.inWhisper(e, u('hqinwhisper', row.id))).text();
  assert.match(w, /<Gather numDigits="1" timeout="8" action="[^"]*hqinpress[^"]*">.*Gates HQ\. Pat Doe is calling\. Press 1 to take the call\./);
  assert.equal(await (await A.inPress(e, u('hqinpress', row.id), new URLSearchParams({ Digits: '1' }))).text(), '<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  R.room.ctx.getWebSockets().length = 0;
  e.HQCALLROOM = { idFromName: n => n, get: () => R.room };
  assert.match(await (await A.inPatchDone(e, u('hqinpatch', row.id), new URLSearchParams({ CallSid: SID, DialCallStatus: 'completed', DialCallDuration: '95' }))).text(), /<Hangup\/>/);
  const r = await e.DB.prepare('SELECT * FROM hq_calls_in').first();
  assert.equal(r.status, 'done'); assert.equal(r.result, 'patched'); assert.equal(r.secs, 95); assert.equal(r.patch, 'connected');
  assert.equal(pushes.length, 0, 'he talked to them: nothing to push');
});

test('he doesn’t take it: the caller is back with Max, who takes the message, and he gets one push to call back', async () => {
  reset(); const e = env();
  const { R, row } = await room(e, SPOUSE);
  await past(R); await R.room.alarm();
  const end = R.ws.sent.find(m => m.type === 'end');
  await A.inAfter(e, u('hqinafter', row.id), new URLSearchParams({ CallSid: SID, HandoffData: end.handoffData }));
  e.HQCALLROOM = { idFromName: n => n, get: () => R.room };
  R.room.ctx.getWebSockets().length = 0;
  await R.room.alarm();   // waiting for him, not written up
  assert.equal((await e.DB.prepare('SELECT status FROM hq_calls_in').first()).status, 'patching');
  const back = await (await A.inPatchDone(e, u('hqinpatch', row.id), new URLSearchParams({ CallSid: SID, DialCallStatus: 'no-answer' }))).text();
  assert.match(back, /<ConversationRelay [^>]*welcomeGreeting="He couldn’t pick up just now\. What would you like me to tell him\?"/);
  assert.equal((await e.DB.prepare('SELECT patch FROM hq_calls_in').first()).patch, 'no-answer');
  R.room.ctx.getWebSockets().push(R.ws);
  await R.room.webSocketMessage(R.ws, JSON.stringify({ type: 'setup', callSid: SID }));
  claude = ['Got it, I’ll tell him to pick up milk on the way home. Bye.[END]'];
  await heard(R, 'Just tell him to grab milk on the way home.');
  assert.match(said(R), /grab milk|pick up milk/);
  assert.match(claudeSeen[0].system[0].text, /already tried to get him/);
  const s = await R.room.load(); assert.ok(s.endAt > 0, 'hangs up after the goodbye');
  claude = [JSON.stringify({ result: 'message', summary: 'Pat asked you to grab milk on the way home.', callback: true, urgent: false, best: '' })];
  assert.equal(await R.room.finalize('closed'), 'done');
  const r = await e.DB.prepare('SELECT * FROM hq_calls_in').first();
  assert.equal(r.result, 'message'); assert.match(r.summary, /milk/);
  assert.equal(pushes.length, 1); assert.match(pushes[0].title, /^Call back Pat Doe$/);
  assert.equal(await R.room.finalize('status'), 'already', 'written up once');
  assert.equal(pushes.length, 1);
});

test('anyone else is put through only when it can’t wait: Max says so, then rings him with why', async () => {
  reset(); const e = env();
  const { R, row } = await room(e, STRANGER);
  await past(R);
  claude = ['This is Sunny Days daycare, I see. Let me try to get him for you. One moment.[HANDOFF: Sunny Days daycare, Cason has a fever]'];
  await heard(R, 'Hi, this is Sunny Days daycare, we need someone to pick up Cason, he has a fever.');
  assert.match(said(R), /Let me try to get him/); assert.doesNotMatch(said(R), /HANDOFF|fever\]/, 'the tag is never read aloud');
  const s = await R.room.load(); assert.ok(s.patchAt > 0); s.patchAt = 1; await R.room.keep(s);
  await R.room.alarm();
  assert.equal(JSON.parse(R.ws.sent.find(m => m.type === 'end').handoffData).reason, 'patch');
  const w = await (await A.inWhisper(e, u('hqinwhisper', row.id))).text();
  assert.match(w, /Gates HQ\. Sunny Days daycare, Cason has a fever\. Press 1/);
});

test('one try a call, and only a few an hour: past the limit Max says he can’t reach him and takes it urgent', async () => {
  reset(); const e = env();
  await A.ensureCallsIn(e);
  for (let i = 0; i < 4; i++) await e.DB.prepare("INSERT INTO hq_calls_in (at, sid, patch, status) VALUES (?1, ?2, 'no-answer', 'done')").bind(new Date().toISOString(), 'CA' + String(i).repeat(32)).run();
  const { R } = await room(e, STRANGER);
  await past(R);
  claude = ['Let me try to get him for you. One moment.[HANDOFF: caller says urgent]'];
  await heard(R, 'It is urgent, I need him now.');
  const s = await R.room.load();
  assert.ok(!s.patchAt, 'no ring'); assert.ok(s.patchTried && s.patchFailed);
  assert.match(said(R), /not able to reach him right now, so I’ll mark your message urgent/);
});

test('sales calls are ended fast and never pushed; a hang-up from a stranger isn’t either', async () => {
  reset(); const e = env();
  const { R } = await room(e, STRANGER);
  await past(R);
  claude = ['He’s not interested, thanks. Goodbye.[SPAM][END]'];
  await heard(R, 'Hi, we have a great offer on your car’s extended warranty.');
  assert.doesNotMatch(said(R), /SPAM/);
  claude = [JSON.stringify({ result: 'message', summary: 'Car warranty offer.', callback: true, urgent: false, best: '' })];
  await R.room.finalize('closed');
  const r = await e.DB.prepare('SELECT * FROM hq_calls_in').first();
  assert.equal(r.result, 'spam'); assert.equal(r.callback, 0); assert.equal(pushes.length, 0);
});

test('an urgent message he should return is pushed loud with a tap to call back', async () => {
  reset(); const e = env();
  const { R } = await room(e, STRANGER);
  await past(R);
  claude = ['I’ll let him know right away. Goodbye.[END]'];
  await heard(R, 'This is Dr. Lee’s office, please have him call about his lab results today.');
  claude = [JSON.stringify({ result: 'message', summary: 'Dr. Lee’s office wants a call today about lab results.', callback: true, urgent: true, best: 'before 5 PM' })];
  await R.room.finalize('closed');
  assert.equal(pushes.length, 1); assert.match(pushes[0].title, /^Urgent: Call back \(404\) 555-0177$/); assert.match(pushes[0].body, /Best time: before 5 PM/);
});

test('the socket needs its own token and a live call; the prompt keeps his life private', async () => {
  reset(); const e = env();
  await call(e, STRANGER);
  e.HQCALLROOM = { idFromName: n => n, get: () => ({ fetch: async () => new Response('ok') }) };
  const bad = await A.inSocket(new Request('https://x', { headers: { upgrade: 'websocket' } }), e, SID, new URL('https://x/?t=' + '0'.repeat(32)));
  assert.equal(bad.status, 403);
  const good = await A.inSocket(new Request('https://x', { headers: { upgrade: 'websocket' } }), e, SID, new URL('https://x/?t=' + await HC.wsToken(e, 'in:' + SID)));
  assert.equal(good.status, 200);
  const sys = A.systemIn({ kind: 'unknown', name: '', notice: 'x', number: STRANGER, urgent: '', about: '' });
  assert.match(sys, /never say or imply you are/); assert.match(sys, /Never say where he is/); assert.match(sys, /Never agree to anything for him/);
  assert.match(sys, /\[HANDOFF: who and why/); assert.match(sys, /\[SPAM\]/);
  const src = readFileSync(new URL('../src/hqanswer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Katie|Grandmamma|Sumter|365-?2533|395-?7845/i, 'no names or numbers of his in public code');
});

test('someone he knows who hangs up without a word still reaches him; a stranger doesn’t', async () => {
  reset(); const e = env();
  const { R } = await room(e, AUNT);
  await R.room.finalize('closed');
  assert.equal(pushes.length, 1); assert.match(pushes[0].title, /^Call back Lou Doe$/); assert.match(pushes[0].body, /hung up before leaving a message/);
  reset(); const e2 = env();
  const { R: R2 } = await room(e2, STRANGER);
  await R2.room.finalize('closed');
  assert.equal(pushes.length, 0);
  assert.equal((await e2.DB.prepare('SELECT result FROM hq_calls_in').first()).result, 'hangup');
});

const FEDEX = 'This is Sam with FedEx. I am calling about a scheduled pickup. Our driver has made an attempt, and there will be a follow-up on tomorrow. Please have the package ready between eight AM and eight PM. Thank you.';
test('a carrier about a package always rings his phone and lands on his day, whatever the write-up calls it', async () => {
  reset(); const e = env();
  const { R, row } = await room(e, STRANGER);
  await past(R);
  claude = ['Thanks, Sam. Is there a tracking number?'];
  await heard(R, FEDEX);
  const day = new Date(Date.now() + 864e5), date = HC.eastern(day.getTime()).date;
  claude = [JSON.stringify({ result: 'handled', summary: 'FedEx tries the pickup again tomorrow, 8 AM to 8 PM.', callback: false, urgent: false, best: '', date, time: '08:00' })];
  await R.room.finalize('closed');
  assert.equal(pushes.length, 1); assert.equal(pushes[0].title, 'FedEx called about a package'); assert.match(pushes[0].body, /8 AM to 8 PM/);
  if (!(await import('../src/push.js')).isNight()) assert.equal(pushes[0].priority, 'high');
  const p = await e.DB.prepare('SELECT * FROM hq_plans WHERE key = ?1').bind('callin-' + row.id).first();
  assert.equal(p.date, date); assert.equal(p.t, '08:00'); assert.equal(p.kind, 'appointment'); assert.match(p.what, /FedEx/);
});
test('a package call still reaches him when the write-up fails; a fake carrier marked spam does not', async () => {
  reset(); const e = env();
  const { R } = await room(e, STRANGER); await past(R);
  claude = ['Okay, I will tell him.']; await heard(R, 'UPS driver here, I have a package to drop off.');
  claude = []; await R.room.finalize('closed');
  assert.equal(pushes.length, 1); assert.equal(pushes[0].title, 'UPS called about a package');
  reset(); const e2 = env();
  const { R: R2 } = await room(e2, STRANGER); await past(R2);
  claude = ['He’s not interested. Goodbye.[SPAM][END]']; await heard(R2, 'FedEx package held, pay a fee now with a gift card.');
  claude = [JSON.stringify({ result: 'spam', summary: 'Fake FedEx fee.', callback: false, urgent: false, best: '' })];
  await R2.room.finalize('closed');
  assert.equal(pushes.length, 0);
});
test('what counts as a package call is read from the caller, and only a near real day is kept', () => {
  const P = t => A.parcelOf([{ r: 'a', t: 'FedEx package' }, { r: 'u', t }]);
  assert.equal(P('Hi it is FedEx for a pick up'), 'FedEx'); assert.equal(P('this is U.P.S. with a delivery'), 'UPS'); assert.equal(P('your delivery driver is outside with a package'), 'A delivery driver');
  for (const t of ['Can you pick up milk?', 'I work at FedEx, call me back', 'two pick ups for delivery of mulch', 'Your prescription is ready for pickup', '']) assert.equal(P(t), '', t);
  const now = Date.parse('2026-12-15T17:00:00Z');
  assert.deepEqual(A.parcelDay({ date: '2026-12-16', time: '08:00' }, now), { date: '2026-12-16', t: '08:00' });
  assert.deepEqual(A.parcelDay({ date: '2026-12-15', time: '8am' }, now), { date: '2026-12-15', t: '' });
  for (const d of ['2026-12-14', '2027-03-01', 'tomorrow', '', '2026-13-99']) assert.equal(A.parcelDay({ date: d }, now), null, d);
});
