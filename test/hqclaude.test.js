// Claude for Gates HQ's private brain: two models only, the length capped, never streamed, the key only ever in the
// header of the one call to Anthropic, and every failure an answer rather than a throw.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const { relayBody, askClaude, askClaudeStream, HqClaude, HQ_MODELS } = await import('../src/hqclaude.js');

test('keeps to two models, caps the length, never streams, and leaves the rest alone', () => {
  const b = relayBody({ model: 'claude-opus-9', max_tokens: 99999, stream: true, system: 's', tools: [{ name: 't' }], messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(b.model, HQ_MODELS[0]);
  assert.equal(b.max_tokens, 4000);
  assert.equal('stream' in b, false);
  assert.deepEqual(b.tools, [{ name: 't' }]);
  assert.equal(relayBody({ model: 'claude-haiku-5-5', max_tokens: 300 }).model, 'claude-haiku-5-5');
  assert.equal(relayBody({}).max_tokens, 1200);
});

test('one call to Anthropic with the key in the header only; errors come back as answers', async () => {
  const env = { ANTHROPIC_API_KEY: 'sk-test-key' };
  let seen = null;
  const ok = await askClaude(env, { model: 'claude-sonnet-5-5', messages: [] }, async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }), { status: 200 }); });
  assert.equal(ok.ok, true);
  assert.equal(ok.body.content[0].text, 'hi');
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.init.headers.authorization, 'Bearer sk-test-key');
  assert.ok(!seen.init.body.includes('sk-test-key'));
  const bad = await askClaude(env, {}, async () => new Response(JSON.stringify({ error: { message: 'web search is not enabled' } }), { status: 400 }));
  assert.deepEqual([bad.ok, bad.status, bad.error], [false, 400, 'web search is not enabled']);
  const down = await askClaude(env, {}, async () => { throw new Error('offline'); });
  assert.equal(down.ok, false);
  assert.equal((await askClaude({}, {})).ok, false);
});

test('the streaming door: same key, models and cap, stream on, the event stream handed back untouched; errors are answers', async () => {
  const env = { ANTHROPIC_API_KEY: 'sk-test-key' }; let seen = null;
  const ok = await askClaudeStream(env, { model: 'claude-opus-9', max_tokens: 99999, messages: [] }, async (url, init) => { seen = { url, init }; return new Response('event: ping\ndata: {}\n\n', { status: 200 }); });
  assert.equal(ok.ok, true); assert.equal(await new Response(ok.stream).text(), 'event: ping\ndata: {}\n\n');
  const sent = JSON.parse(seen.init.body); assert.deepEqual([sent.model, sent.max_tokens, sent.stream], [HQ_MODELS[0], 4000, true]);
  assert.equal(seen.init.headers.authorization, 'Bearer sk-test-key'); assert.ok(!seen.init.body.includes('sk-test-key'));
  const bad = await askClaudeStream(env, {}, async () => new Response(JSON.stringify({ error: { message: 'output_config.effort: not permitted' } }), { status: 400 }));
  assert.deepEqual([bad.ok, bad.status, bad.error], [false, 400, 'output_config.effort: not permitted']);
  assert.equal((await askClaudeStream(env, {}, async () => { throw new Error('offline'); })).ok, false);
  assert.equal((await askClaudeStream({}, {})).ok, false);
  // the plain door still never streams
  let plain = null; await askClaude(env, { stream: true, messages: [] }, async (u, init) => { plain = JSON.parse(init.body); return new Response('{}', { status: 200 }); });
  assert.equal('stream' in plain, false);
});

test('the entrypoint answers through the same call', async () => {
  const e = new HqClaude({}, {});
  const r = await e.messages({ model: 'claude-sonnet-5-5' });
  assert.equal(r.ok, false);
  assert.match(r.error, /not set up/);
});

test('labSync: Gates HQ 2 hands over the private rules and collection through the binding; counts come back', async () => {
  const { register } = await import('node:module');
  register('./rehearsal/hooks.mjs', import.meta.url);
  const { makeDB } = await import('./rehearsal/harness.js');
  const { HqClaude } = await import('../src/hqclaude.js');
  const DB = makeDB(), ep = new HqClaude({}, { DB });
  const bundle = { v: 3, sets: { call_in_refund: { f: 'i', p: ['\\brefund'] } } };
  const r = await ep.labSync({ max: bundle, hq: bundle, corpus: { max: { in: [{ kind: 'refund', text: 'refund please' }] } }, redteam: { caught: 100 } });
  assert.equal(r.ok, true);
  assert.equal(r.out.max.sets, 1);
  assert.equal(JSON.stringify(r).includes('refund please'), false, 'no attack text comes back');
  assert.equal(JSON.parse((await DB.prepare("SELECT v FROM lab_kv WHERE k = 'walls'").first()).v).v, 3);
  assert.ok(await DB.prepare("SELECT 1 FROM hq_kv WHERE k = 'walls'").first());
  await ep.labSync({ redteam: { heldout: 50 } });
  const rt = JSON.parse((await DB.prepare("SELECT v FROM lab_kv WHERE k = 'redteam'").first()).v);
  assert.deepEqual([rt.caught, rt.heldout], [100, 50], 'scores merge');
  const bad = await ep.labSync({ max: { sets: { x: { f: 'i', p: ['('] } } } });
  assert.equal(bad.out.max.ok, false, 'rules that do not compile are refused');
});
