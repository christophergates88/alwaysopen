// Gates HQ brain link: the Mac key's hash is kept for the brain (never the key), and the brain is watched:
// silent until it has answered once, one push for a stop in waking hours, one when it's back. A check that breaks by
// itself (Cloudflare's error 1042, December 2026) never reads as a stop and never hides one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
register('./rehearsal/hooks.mjs', import.meta.url);
const { makeDB } = await import('./rehearsal/harness.js');
const { brainLink, BRAIN_URL } = await import('../src/hqbrainlink.js');

const NOON = Date.parse('2026-11-13T17:00:00Z'), NIGHT = Date.parse('2026-11-14T05:00:00Z');
const up = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
const down = async () => new Response(JSON.stringify({ ok: false }), { status: 503 });

test('keeps a hash of the Mac key for the brain, never the key itself', async () => {
  const env = { DB: makeDB(), LEADS_KEY: 'k'.repeat(40) };
  await brainLink(env, NOON, async () => {}, up);
  const v = (await env.DB.prepare("SELECT v FROM hq_kv WHERE k = 'mac-key-sha'").first()).v;
  assert.match(v, /^[0-9a-f]{64}$/);
  assert.ok(!v.includes('kkkk'));
});

const T10 = 6e5;
const refused = async () => new Response('error code: 1042', { status: 404 });
// One run of days on a made-up clock: at(i) is 10-minute check i. tick(i) sets when the brain last did its 5-minute work.
function rig(start = NOON) {
  const env = { DB: makeDB() }, said = [];
  let clock = start;
  const kv = async (k, at, v) => { await env.DB.prepare('CREATE TABLE IF NOT EXISTS hq_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run(); await env.DB.prepare('INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES (?1, ?2, ?3)').bind(k, new Date(at).toISOString(), v).run(); };
  return { env, said, kv, get clock() { return clock; },
    async check(f, { working }) {
      if (working) await kv('brain-tick', clock - 60e3, '1 NEEDS YOU');
      const r = await brainLink(env, clock, async t => said.push(t), f); clock += T10; return r;
    },
    watch: async () => JSON.parse((await env.DB.prepare("SELECT v FROM hq_kv WHERE k = 'brain-watch'").first()).v) };
}

test('silent before the brain ever answered; a stop is said once, however long it lasts; one push when it is back', async () => {
  const r = rig();
  assert.equal(await r.check(down, { working: false }), 'not deployed yet');
  assert.equal(await r.check(up, { working: true }), 'ok');
  assert.equal(await r.check(down, { working: false }), 'failing');
  assert.equal(r.said.length, 0, 'one failure is not enough');
  assert.equal(await r.check(down, { working: false }), 'stopped');
  for (let i = 0; i < 40; i++) await r.check(i % 2 ? down : refused, { working: false });
  assert.deepEqual(r.said, ['Gates HQ has stopped'], 'said once');
  assert.equal(await r.check(up, { working: true }), 'back');
  assert.equal(await r.check(up, { working: true }), 'ok');
  assert.deepEqual(r.said, ['Gates HQ has stopped', 'Gates HQ is back']);
  await r.check(down, { working: false }); await r.check(down, { working: false }); await r.check(down, { working: false });
  assert.equal(r.said.length, 3, 'a second stop is said again');
});

test('a stop that cuts the brain off at once, its last mark still fresh, is still only one push', async () => {
  const r = rig();
  await r.check(up, { working: true });
  const said = [];
  for (let i = 0; i < 8; i++) said.push(await r.check(refused, { working: false }));
  assert.deepEqual(r.said, ['Gates HQ has stopped']);
  assert.ok(said.indexOf('stopped') <= 2, 'within 30 minutes: ' + said);
});

test('quiet from 10 PM to 7 AM; a stop at night is said once, at 7', async () => {
  const r = rig(NIGHT), at = [];
  await r.check(up, { working: true });
  for (let i = 0; i < 60; i++) { const t = r.clock; if (await r.check(down, { working: false }) === 'stopped') at.push(new Date(t).toISOString()); }
  assert.deepEqual(at, ['2026-11-14T12:00:00.000Z']);
  assert.deepEqual(r.said, ['Gates HQ has stopped']);
});

test('December 2026: the check is refused while Gates HQ works. Never "stopped", said once as its own push, and a real stop is still said', async () => {
  const r = rig();
  await r.check(up, { working: true });
  const first = [];
  for (let i = 0; i < 4; i++) first.push(await r.check(refused, { working: true }));
  assert.deepEqual(first, ['failing', 'failing', 'failing', 'not answering']);
  for (let i = 0; i < 40; i++) await r.check(refused, { working: true });
  assert.deepEqual(r.said, ['Gates HQ is not answering its check']);
  assert.equal((await r.watch()).why, 'it answered 404');
  for (let i = 0; i < 5; i++) await r.check(refused, { working: false });
  assert.deepEqual(r.said, ['Gates HQ is not answering its check', 'Gates HQ has stopped'], 'the broken check does not swallow a real stop');
  await r.check(up, { working: true });
  assert.equal(r.said.at(-1), 'Gates HQ is back');
});

test('the row the old check left (already "alerted") clears on the first good answer, and does not claim a stop', async () => {
  const r = rig();
  await r.kv('brain-watch', NOON - T10, JSON.stringify({ seenOk: true, fails: 1580, alerted: true, okAt: '2026-11-02T15:11:02.523Z' }));
  assert.equal(await r.check(up, { working: true }), 'answers again');
  const w = await r.watch();
  assert.equal(w.fails, 0); assert.equal(w.alerted, false);
  assert.deepEqual(r.said, ['Gates HQ answers its check again']);
  const r2 = rig();
  await r2.kv('brain-watch', NOON - T10, JSON.stringify({ seenOk: true, fails: 1580, alerted: true }));
  await r2.check(refused, { working: false });
  assert.deepEqual(r2.said, ['Gates HQ has stopped'], 'and it never holds back a real stop');
});

test('it asks through the binding, not the public address; a slow answer counts, no answer in time is one miss', async t => {
  const hold = setInterval(() => {}, 50); t.after(() => clearInterval(hold));   // the rehearsal's timers don't keep the test open
  const r = rig(), asked = [];
  r.env.BRAIN = { fetch: async u => { asked.push(String(u)); await new Promise(d => setTimeout(d, 300)); return up(); } };
  assert.equal(await r.check(refused, { working: true }), 'ok');
  assert.deepEqual(asked, [BRAIN_URL + '/health']);
  r.env.BRAIN = { fetch: () => new Promise(() => {}) };   // never answers, and ignores being told to stop
  assert.equal(await brainLink(r.env, r.clock, async x => r.said.push(x), up, 40), 'failing');
  assert.equal((await r.watch()).why, 'no answer in 0.04 seconds');
  assert.equal(r.said.length, 0);
});

test('every worker of ours this site asks by its workers.dev address has a binding (a plain fetch is refused: 1042)', () => {
  const dir = new URL('../src/', import.meta.url), src = readdirSync(dir).filter(f => f.endsWith('.js')).map(f => readFileSync(new URL(f, dir), 'utf8')).join('\n');
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').replace(/^#.*$/gm, '');
  const names = [...src.matchAll(/https:\/\/([a-z0-9-]+)\.christophergates-cg\.workers\.dev/g)].map(m => m[1]);
  assert.deepEqual([...new Set(names)], ['gates-hq-brain']);
  for (const n of names) assert.match(toml, new RegExp('\\[\\[services\\]\\]\\s*\\nbinding = "[A-Z_]+"\\nservice = "' + n + '"'));
});
