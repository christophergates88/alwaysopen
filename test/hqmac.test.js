// Gates HQ 2 hands the Mac's Gates HQ routes that need this worker on through the HqMac entrypoint (hqmac.js,
// Nov 22, 2026): they run as when the Mac calls them here, and nothing else gets through.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const H = await import('./rehearsal/harness.js');

const world = new H.World();
const DB = H.makeDB();
const env = H.makeEnv(world, DB);
H.installFetch(world, env);
const { default: worker, HqMac } = await import('../src/index.js');
const site = H.makeClient(worker, env);
const ep = new HqMac(site.ctx, env);
const req = (path, o) => new Request('https://alwaysopen.internal' + path, o);

test('the Mac’s Gates HQ routes pass, with this worker’s own key added here', async () => {
  const plain = await site.call('/ops/hq-text-queue');
  assert.equal(plain.status, 403, 'from the internet the route still wants the key');
  const r = await ep.fetch(req('/ops/hq-text-queue'));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-ao-hqmac'), 'yes', 'the router answered');
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.ok(Array.isArray(j.out));
  assert.ok(await (env.HQDB || DB).prepare("SELECT k FROM hq_kv WHERE k = 'mac-seen'").first(), 'the Mac counts as seen, as when it asks here');
  const p = await ep.fetch(req('/ops/hq-plans'));
  assert.equal(p.status, 200);
  assert.ok(Array.isArray((await p.json()).plans));
  const q = await ep.fetch(req('/ops/hq-text-queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sent: [], failed: [], replied: [], people: [{ n: 'Sam Lee', p: '4785550101' }] }) }));
  assert.equal(q.status, 200);
  const people = await (env.HQDB || DB).prepare("SELECT v FROM hq_kv WHERE k = 'people'").first();
  assert.match(people.v, /Sam Lee/, 'the body arrives whole');
});

test('nothing else gets through: not the business routes, not the Gates HQ routes Gates HQ 2 keeps itself', async () => {
  for (const p of ['/ops/push-queue', '/ops/clients', '/ops/hq-sense', '/ops/hq-code', '/ops/hq-rehearse', '/ops/text-test', '/ops/hq-plans/x', '/ops/busy', '/']) {
    const r = await ep.fetch(req(p, { method: 'POST', body: '{}' }));
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get('x-ao-hqmac'), 'no', p + ': turned away here, nothing done');
  }
  const big = await ep.fetch(req('/ops/hq-plans', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(400001) }));
  assert.equal(big.status, 413);
  const off = new HqMac(site.ctx, Object.assign({}, env, { LEADS_KEY: '' }));
  assert.equal((await off.fetch(req('/ops/hq-plans'))).status, 200, 'the hand-on no longer needs the ops key (Dec 2 2026)');
});

test('the shared ops key no longer opens Gates HQ\u2019s routes; Gates HQ\u2019s own Mac key does (Dec 2 2026)', async () => {
  for (const p of ['/ops/hq-text-queue', '/ops/hq-text']) {
    const r = await site.call(p, { headers: { 'x-key': env.LEADS_KEY } });
    assert.equal(r.status, 403, p + ': the ops key is turned away');
  }
  const post = await site.call('/ops/hq-plans', { method: 'POST', headers: { 'x-key': env.LEADS_KEY, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(post.status, 403, 'the ops key can\u2019t send plans');
  // the one read SensePro still makes with the ops key (where he is): allowed, and counted so the door can be shut later
  const get = await site.call('/ops/hq-plans', { headers: { 'x-key': env.LEADS_KEY } });
  assert.equal(get.status, 200);
  await site.settle();
  const legacy = await (env.HQDB || DB).prepare("SELECT v FROM hq_kv WHERE k = 'ops-key-legacy'").first();
  assert.equal(JSON.parse(legacy.v).n >= 1, true, 'counted');
  const { createHash } = await import('node:crypto');
  const macKey = 'm'.repeat(40);
  await (env.HQDB || DB).prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('gates-mac-key-sha', 'x', ?1)").bind(createHash('sha256').update(macKey).digest('hex')).run();
  assert.equal((await site.call('/ops/hq-text-queue', { headers: { 'x-hq-key': macKey } })).status, 200, 'the Mac with its own key');
  assert.equal((await site.call('/ops/hq-text-queue', { headers: { 'x-hq-key': 'n'.repeat(40) } })).status, 403, 'any other key');
  assert.equal((await site.call('/ops/hq-text-queue', { headers: { 'x-hq-internal': 'guess' } })).status, 403, 'the hand-on mark can\u2019t be guessed from outside');
});

test('a push from Gates HQ 2 goes straight to his phone, and waits in Gates HQ’s queue only if ntfy won’t take it (Dec 4 2026)', async () => {
  const before = world.pushes.length;
  const r = await ep.push({ title: 'Movement in the house', body: 'Kitchen, while everyone is away', priority: 'high', tags: 'rotating_light', loud: true, click: 'https://gates-hq-brain.example/#house', extra: 'ignored' });
  assert.deepEqual(r, { ok: true, how: 'sent' });
  assert.equal(world.pushes.length, before + 1, 'one push, at once');
  const got = world.pushes[world.pushes.length - 1];
  assert.equal(got.title, 'Movement in the house');
  assert.equal(got.priority, 'high', 'loud keeps its priority at any hour');
  assert.match(got.body, /Kitchen/);
  assert.deepEqual(await ep.push({ title: '  ' }), { ok: false, how: 'off', error: 'no title' }, 'no title, nothing sent');
  assert.equal(world.pushes.length, before + 1);
  const odd = await ep.push({ title: 'x', priority: 'scream', click: 'javascript:alert(1)' });
  assert.equal(odd.how, 'sent');
  const last = world.pushes[world.pushes.length - 1];
  assert.equal(last.click, '', 'only an https link rides along');
  assert.ok(['default', 'low'].includes(last.priority), 'an unknown priority is plain (quiet at night)');
  // ntfy down: it waits in Gates HQ's queue, loud and high, for the Mac relay and the 10-minute job
  const down = new HqMac(site.ctx, Object.assign({}, env, { NTFY_URL: 'https://ntfy-down.example.test/topic' }));
  const q = await down.push({ title: 'Movement at night', priority: 'high', loud: true });
  assert.deepEqual(q, { ok: true, how: 'queued' });
  const row = await (env.HQDB || DB).prepare("SELECT title, priority, orig, loud, status FROM push_queue WHERE title = 'Movement at night'").first();
  assert.equal(row.status, 'queued');
  assert.equal(row.orig, 'high');
  assert.equal(row.loud, 1);
  const none = new HqMac(site.ctx, Object.assign({}, env, { NTFY_URL: '' }));
  assert.deepEqual(await none.push({ title: 'x' }), { ok: false, how: 'off' }, 'no push topic set: says so');
});
