// Every Claude request a call makes is counted on the call's record, cached input apart (Dec 6, 2026): the reply the
// caller heard, the second try, a draft thrown away and the write-up's note. callcost.js prices it exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { createHash } from 'node:crypto';
register('./rehearsal/hooks.mjs', import.meta.url);
const H = await import('./rehearsal/harness.js');
const V = await import('../src/voice.js');
const CB = await import('../src/callbacks.js');
const C = await import('../src/callcost.js');
const { default: worker } = await import('../src/index.js');

const sse = (parts, fail) => {
  const enc = new TextEncoder();
  let sent = false;   // the words go out first; a cut stream breaks on the next read, as a dropped request does
  return new Response(new ReadableStream({
    pull(c) {
      if (!sent) { sent = true; for (const p of parts) c.enqueue(enc.encode('event: ' + p.type + '\ndata: ' + JSON.stringify(p) + '\n\n')); return; }
      if (fail) c.error(new Error('aborted')); else c.close();
    }
  }), { headers: { 'content-type': 'text/event-stream' } });
};
const start = u => ({ type: 'message_start', message: { model: 'claude-sonnet-5-5', usage: u } });
const word = t => ({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
const end = n => ({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: n } });

test('a reply is counted once with its cached input apart, streamed or not', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body);
    if (b.stream) return sse([start({ input_tokens: 120, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }), word('Sure thing.'), end(6)]);
    return new Response(JSON.stringify({ model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 4000, output_tokens: 3 }, stop_reason: 'end_turn' }));
  };
  const env = { ANTHROPIC_API_KEY: 'k' };
  const r = await V.brain(env, 'sys', [{ role: 'user', content: 'hi' }], () => {}, 200, '', null, u => seen.push(u));
  assert.equal(r.inTok, 9120);
  assert.equal(r.cacheRead, 9000);
  const r2 = await V.brain(env, 'sys', [{ role: 'user', content: 'hi' }], null, 200, '', null, u => seen.push(u));
  assert.equal(r2.cacheWrite, 4000);
  assert.deepEqual(seen.map(u => [u.in, u.out, u.cr, u.cw]), [[9120, 6, 9000, 0], [4050, 3, 0, 4000]]);
});

test('a reply cut off mid-way is still counted (its input was read and billed), and a meter that throws never hurts the call', async () => {
  const seen = [];
  globalThis.fetch = async () => sse([start({ input_tokens: 100, cache_read_input_tokens: 8000 }), word('Let me check that for')], true);
  await assert.rejects(V.brain({ ANTHROPIC_API_KEY: 'k' }, 'sys', [{ role: 'user', content: 'hi' }], () => {}, 200, '', null, u => seen.push(u)));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].cut, true);
  assert.equal(seen[0].in, 8100);
  assert.equal(seen[0].out, Math.ceil('Let me check that for'.length / 4));
  globalThis.fetch = async () => sse([start({ input_tokens: 10 }), word('Hi.'), end(2)]);
  const r = await V.brain({ ANTHROPIC_API_KEY: 'k' }, 'sys', [{ role: 'user', content: 'hi' }], () => {}, 200, '', null, () => { throw new Error('boom'); });
  assert.equal(r.text, 'Hi.');
});

test('a whole call: every request is on the record with its cached input, marked exact, and priced at the cache rate', async () => {
  const world = new H.World(), DB = H.makeDB(), env = H.makeEnv(world, DB);
  H.installFetch(world, env);
  env.CALLROOM = H.makeNamespace(V.CallRoom, env);
  await CB.ensureLineTz(env);
  const LINE = '+14785551077', sid = 'CA' + '7'.repeat(32), from = '+12017391599';
  await DB.prepare("INSERT INTO app_clients (client_id, code_hash, business, active, tier) VALUES ('c7', ?1, 'Oak Plumbing', 1, 'Pro')").bind(createHash('sha256').update('p'.repeat(32)).digest('hex')).run();
  await DB.prepare("INSERT INTO voice_lines (number, client_id, business, on_air, industry, town, transfer_to, transfer_when, updated, owner_set) VALUES (?1, 'c7', 'Oak Plumbing', 1, 'plumbing', 'Eatonton, GA', '', 'never', '2026-12-06', '{}')").bind(LINE).run();
  world.aiUsage = { input_tokens: 150, cache_read_input_tokens: 9000 };
  world.aiScript = ['Got it, a leak under the sink. What is the best number for you?', 'Thanks, the owner will call you back today.'];
  const site = H.makeClient(worker, env);
  const hook = (kind, params) => {
    const href = 'https://alwaysopenoffice.com/voice/' + kind + '/' + env.VOICE_KEY;
    return site.call('/voice/' + kind + '/' + env.VOICE_KEY, { form: params, headers: { 'x-twilio-signature': H.twilioSign(env.TWILIO_AUTH_TOKEN, href, params) } });
  };
  await hook('in', { CallSid: sid, To: LINE, From: from });
  env.CALLROOM.get(sid);
  const x = env.CALLROOM._rooms.get(sid);
  x.ws.readyState = 1; x.ws.close = function () { this.readyState = 3; };
  await x.room.webSocketMessage(x.ws, JSON.stringify({ type: 'setup', callSid: sid, from }));
  await x.room.webSocketMessage(x.ws, JSON.stringify({ type: 'prompt', voicePrompt: 'hi my sink is leaking under the cabinet', last: true }));
  await x.room.webSocketMessage(x.ws, JSON.stringify({ type: 'prompt', voicePrompt: 'this number is fine, thanks', last: true }));
  const u = x.store.get('u');
  assert.ok(u && u.n >= 2, 'the room counted each reply');
  assert.equal(u.cr, 9000 * u.n);
  await hook('after', { CallSid: sid, SessionDuration: '60', SessionStatus: 'ended' }); await site.settle();
  const row = await DB.prepare('SELECT * FROM app_calls WHERE id = ?1').bind(sid).first();
  assert.equal(row.ai_exact, 1);
  assert.equal(row.ai_cache_read, 9000 * u.n, 'the write-up note (not streamed, no cache in the fake) adds none');
  assert.ok(row.ai_in >= u.in, 'all input, the note included');
  const exact = C.costOf({ aiIn: row.ai_in, aiOut: row.ai_out, cacheRead: row.ai_cache_read, cacheWrite: row.ai_cache_write, model: row.ai_model });
  const ceiling = C.costOf({ aiIn: row.ai_in, aiOut: row.ai_out, model: row.ai_model });
  assert.ok(exact.ai < ceiling.ai / 3, 'cached input at its own price: ' + exact.ai.toFixed(4) + ' vs ' + ceiling.ai.toFixed(4));
});

test('cost: cached input at its own price; a call counted before Dec 6 is the ceiling', () => {
  const r = C.costOf({ aiIn: 10000, aiOut: 100, cacheRead: 9000, cacheWrite: 500, model: 'claude-sonnet-5-5' });
  assert.ok(Math.abs(r.ai - (500 / 1e6 * 2 + 9000 / 1e6 * 0.1 + 500 / 1e6 * 2.5 + 100 / 1e6 * 10)) < 1e-12);
  const old = C.costOf({ aiIn: 10000, aiOut: 100, model: 'claude-sonnet-5-5' });
  assert.ok(Math.abs(old.ai - (10000 / 1e6 * 2 + 100 / 1e6 * 10)) < 1e-12);
  assert.equal(C.costOf({ aiIn: 100, cacheRead: 500, model: 'claude-sonnet-5-5' }).ai, 500 / 1e6 * 0.1, 'a bad split never prices negative');
});
