// When Claude stops answering (Nov 29, 2026: "If Claude stops for me how do we make sure ... continue to work"):
// a text Gates HQ would answer is handed to him with a push instead of failing the batch, and a call Gates HQ makes for
// him waits (and says so, once) instead of ringing someone into silence. Max's own backup model is tested elsewhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const { makeDB } = await import('./rehearsal/harness.js');
const T = await import('../src/hqtexts.js');
const HC = await import('../src/hqcalls.js');

const NOON = Date.parse('2026-11-06T17:00:00Z');
const json = (o, s) => new Response(JSON.stringify(o), { status: s || 200, headers: { 'content-type': 'application/json' } });

test('Claude unreachable: the text goes to him as "couldn\'t read it", and the reply never goes', async () => {
  const DB = makeDB(), e = { DB, ANTHROPIC_API_KEY: 'x' };
  globalThis.fetch = async (url) => { if (String(url).includes('anthropic.com')) throw new TypeError('fetch failed'); return new Response('{}'); };
  await T.ensureHqTexts(e);
  await DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('textpilot', 'x', ?1)").bind(JSON.stringify({ mode: 'on' })).run();
  const chat = { handle: '+14785550123', name: 'Mike Barnes', known: true, msgs: [{ at: 'Tue 11-10 13:02', me: false, text: 'yep what time again' }], new: ['yep what time again'] };
  const r = await (await T.handleHqText(new Request('https://x/ops/hq-text', { method: 'POST', body: JSON.stringify({ chats: [chat] }) }), e, json)).json();
  assert.equal(r.ok, true);
  assert.equal(r.decisions[0].action, 'escalate');
  assert.equal(r.decisions[0].reply, '');
  assert.match(r.decisions[0].tell, /couldn't read it right now/);
});

// Gates HQ's private rows (made-up limits, the line check on), as in test/hqcalls.test.js
const LIMITS = (await import('node:fs')).readFileSync(new URL('./fixtures/call-limits.json', import.meta.url), 'utf8');
async function privateRows(DB) {
  await DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('walls', 'x', ?1)").bind(LIMITS).run();
  await DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('linetype', 'x', '{\"on\":true}')").run();
}
test('Claude down two checks running: an approved call waits, he is told once, and it goes when Claude is back', async () => {
  const DB = makeDB(), dials = [], pushes = [];
  globalThis.fetch = async (url, init) => {
    url = String(url);
    if (url.includes('lookups.twilio.com')) return new Response(JSON.stringify({ line_type_intelligence: { type: 'landline' } }));   // a business landline
    if (url.includes('/Calls.json')) { dials.push(1); return new Response(JSON.stringify({ sid: 'CA' + 'c'.repeat(32) }), { status: 201 }); }
    if (url.includes('ntfy')) { pushes.push(init.headers.Title); return new Response('ok'); }
    return new Response('{}');
  };
  const e = { DB, VOICE_KEY: 'k', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'x', NTFY_URL: 'https://ntfy.sh/test' };
  await HC.ensureHqCalls(e);
  await privateRows(DB);
  await DB.prepare("INSERT INTO hq_calls_out (at, number, business, goal, avail, status, approved_at) VALUES (?1, '+14784530000', 'Take 5', 'Book an oil change.', '', 'approved', ?2)").bind(new Date(NOON).toISOString(), new Date(NOON - 60e3).toISOString()).run();
  const health = v => DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('claude-health', ?1, ?2)").bind(new Date(NOON).toISOString(), JSON.stringify(Object.assign({ at: new Date(NOON - 5 * 60e3).toISOString() }, v))).run();
  await health({ ok: false, down_since: new Date(NOON - 20 * 60e3).toISOString() });
  assert.equal(await HC.hqCallsTick(e, NOON), 0);
  assert.equal(await HC.hqCallsTick(e, NOON + 90e3), 0);
  assert.equal(dials.length, 0, 'never dialed while Claude is down');
  assert.deepEqual(pushes, ['Your call is waiting: Claude is down'], 'told once');
  assert.equal((await DB.prepare('SELECT status FROM hq_calls_out').first()).status, 'approved');
  await health({ ok: true });
  assert.equal(await HC.hqCallsTick(e, NOON + 180e3), 1);
  assert.equal(dials.length, 1);
  // an old "down" (the checks stopped running) never holds a call for good
  const DB2 = makeDB(); const e2 = Object.assign({}, e, { DB: DB2 });
  await HC.ensureHqCalls(e2);
  await privateRows(DB2);
  await DB2.prepare("INSERT INTO hq_calls_out (at, number, business, goal, avail, status, approved_at) VALUES (?1, '+14784530001', 'Take 5', 'x', '', 'approved', ?2)").bind(new Date(NOON).toISOString(), new Date(NOON - 60e3).toISOString()).run();
  await DB2.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('claude-health', 'x', ?1)").bind(JSON.stringify({ ok: false, at: new Date(NOON - 4 * 3600e3).toISOString() })).run();
  assert.equal(await HC.hqCallsTick(e2, NOON), 1);
});
