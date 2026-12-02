// Sealed records (src/ledger.js): hash-chained, signed with Ed25519 (WebCrypto, as in the worker), daily roots with a
// copy in Gates HQ's database, and nothing in the code can delete them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
register('./rehearsal/hooks.mjs', import.meta.url);
const H = await import('./rehearsal/harness.js');
const L = await import('../src/ledger.js');
const key = () => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');

test('every record is chained and signed; changing, removing or reordering one shows exactly where', async () => {
  const env = { DB: H.makeDB(), SEAL_KEY: key() };
  for (let i = 0; i < 6; i++) await L.sealRecord(env, { kind: i % 2 ? 'optout' : 'call_placed', client_id: 'c1', phone: '+1478555010' + i, body: { n: i } });
  let v = await L.verify(env);
  assert.deepEqual([v.ok, v.count, v.signed, v.unsigned], [true, 6, 6, 0]);
  const pk = await L.publicKey(env);
  assert.match(pk, /^[0-9a-f]{64}$/);
  // changed after the fact
  await env.DB.prepare("UPDATE seal_log SET body = '{\"n\":99}' WHERE seq = 3").run();
  v = await L.verify(env); assert.equal(v.ok, false); assert.equal(v.bad_at, 3); assert.match(v.why, /changed/);
  await env.DB.prepare("UPDATE seal_log SET body = '{\"n\":2}' WHERE seq = 3").run();
  assert.equal((await L.verify(env)).ok, true);
  // removed
  const row4 = await env.DB.prepare('SELECT * FROM seal_log WHERE seq = 4').first();
  await env.DB.prepare('DELETE FROM seal_log WHERE seq = 4').run();
  v = await L.verify(env); assert.equal(v.ok, false); assert.equal(v.bad_at, 5); assert.match(v.why, /missing/);
  await env.DB.prepare('INSERT INTO seal_log (seq, at, kind, client_id, phone10, body, prev, hash, sig, key_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)').bind(row4.seq, row4.at, row4.kind, row4.client_id, row4.phone10, row4.body, row4.prev, row4.hash, row4.sig, row4.key_id).run();
  // re-signed with another key (someone with database access but not the key)
  const other = { DB: env.DB, SEAL_KEY: key() };
  const r = await env.DB.prepare('SELECT * FROM seal_log WHERE seq = 2').first();
  const forged = await (async () => { const e2 = { DB: H.makeDB(), SEAL_KEY: other.SEAL_KEY }; await L.sealRecord(e2, { kind: 'optout', body: {} }); return (await e2.DB.prepare('SELECT sig, key_id FROM seal_log').first()); })();
  await env.DB.prepare('UPDATE seal_log SET sig = ?1, key_id = ?2 WHERE seq = 2').bind(forged.sig, forged.key_id).run();
  v = await L.verify(env, { pk }); assert.equal(v.ok, false); assert.equal(v.bad_at, 2); assert.match(v.why, /signature/);
  await env.DB.prepare('UPDATE seal_log SET sig = ?1, key_id = ?2 WHERE seq = 2').bind(r.sig, r.key_id).run();
  assert.equal((await L.verify(env, { pk })).ok, true);
});

test('writers at the same moment never fork the chain', async () => {
  const env = { DB: H.makeDB(), SEAL_KEY: key() };
  const out = await Promise.all(Array.from({ length: 20 }, (_, i) => L.sealRecord(env, { kind: 'call_placed', body: { i } })));
  assert.equal(out.filter(Boolean).length, 20);
  const v = await L.verify(env); assert.equal(v.ok, true); assert.equal(v.count, 20);
});

test('without the key the records are still chained, and marked unsigned', async () => {
  const env = { DB: H.makeDB() };
  await L.sealRecord(env, { kind: 'optout', phone: '4785550100', body: {} });
  const v = await L.verify(env); assert.deepEqual([v.ok, v.signed, v.unsigned], [true, 0, 1]);
  assert.equal(await L.sealRecord(env, { kind: 'not a kind', body: {} }), null, 'only the known kinds');
});

test('each finished day gets a signed root, with a copy in Gates HQ’s database; a changed day shows', async () => {
  const env = { DB: H.makeDB(), SEAL_KEY: key() }, hq = { DB: H.makeDB() };
  const day1 = Date.parse('2026-11-30T15:00:00Z'), day2 = Date.parse('2026-12-01T15:00:00Z');
  for (let i = 0; i < 5; i++) await L.sealRecord(env, { kind: 'consent_form', body: { i }, at: day1 + i });
  for (let i = 0; i < 3; i++) await L.sealRecord(env, { kind: 'optout', body: { i }, at: day2 + i });
  assert.deepEqual(await L.sealDays(env, hq, Date.parse('2026-12-02T01:00:00Z')), ['2026-11-30', '2026-12-01']);
  assert.deepEqual(await L.sealDays(env, hq, Date.parse('2026-12-02T02:00:00Z')), [], 'once');
  assert.deepEqual(await L.verifyRoots(env, hq), { ok: true, days: 2 });
  const copy = JSON.parse((await hq.DB.prepare("SELECT v FROM hq_kv WHERE k = 'seal-root:ao:2026-11-30'").first()).v);
  assert.equal(copy.count, 5); assert.match(copy.sig, /^[0-9a-f]{128}$/);
  await env.DB.prepare("UPDATE seal_roots SET root = ?1 WHERE day = '2026-12-01'").bind('0'.repeat(64)).run();
  const bad = await L.verifyRoots(env, hq); assert.equal(bad.ok, false); assert.equal(bad.bad_day, '2026-12-01');
  const n = await L.nightly(env, hq, Date.parse('2026-12-02T03:00:00Z'));
  assert.equal(n.ok, false, 'the nightly check reports it for the Lab tile');
});

test('nothing in the code deletes, changes or drops a sealed record (kept for good: well past the TCPA’s 4 years)', () => {
  const dir = new URL('../src/', import.meta.url);
  for (const f of readdirSync(dir).filter(x => x.endsWith('.js'))) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    assert.doesNotMatch(src, /DELETE\s+FROM\s+seal_|DROP\s+TABLE\s+(IF\s+EXISTS\s+)?seal_|UPDATE\s+seal_|DELETE\s+FROM\s+call_optout|DROP\s+TABLE\s+(IF\s+EXISTS\s+)?call_optout/i, f);
  }
});

test('the places that make a record: an opt-out, a call placed, a call-back asked for', async () => {
  const CB = await import('../src/callbacks.js');
  const world = new H.World(), DB = H.makeDB(), env = H.makeEnv(world, DB, { SEAL_KEY: key() });
  H.installFetch(world, env);
  await CB.stopBoth(env, 'c1', '+14785550100');
  const rows = (await DB.prepare('SELECT kind, phone10, body FROM seal_log ORDER BY seq').all()).results;
  assert.deepEqual(rows.map(r => [r.kind, r.phone10]), [['optout', '4785550100']]);
  const at = Date.parse('2026-11-03T16:00:00Z');   // Tuesday 11 AM Eastern
  const d = await CB.dialOut(env, { number: '+14785551001' }, '+14785550161', '/voice/out/k?id=1', '/voice/outstatus/k?id=1', null, { kind: 'callback', client_id: 'c1', consent: 1, now: at });
  assert.equal(d.ok, true, JSON.stringify(d));
  const placed = await DB.prepare("SELECT body FROM seal_log WHERE kind = 'call_placed'").first();
  assert.equal(JSON.parse(placed.body).call_kind, 'callback');
  assert.equal((await L.verify(env)).ok, true);
});

test('tools/sealverify.mjs checks a saved copy against a pinned key, and catches a changed record', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const DB = H.makeDB(), env = { DB, SEAL_KEY: key() };
  await L.ensureLedger(env);
  for (let i = 0; i < 5; i++) await L.sealRecord(env, { kind: 'consent_spoken', client_id: 'c1', phone: '+1706555012' + i, body: { said: 'yes ' + i } });
  await L.sealDays(env, null, Date.now() + 2 * 86400e3);
  const rows = (await DB.prepare('SELECT * FROM seal_log ORDER BY seq').all()).results, roots = (await DB.prepare('SELECT * FROM seal_roots').all()).results;
  const pk = await L.publicKey(env), dir = mkdtempSync(join(tmpdir(), 'seal-'));
  const tool = new URL('../tools/sealverify.mjs', import.meta.url).pathname;
  const run = f => { try { return { code: 0, out: execFileSync(process.execPath, [tool, '--pk', pk, '--file', f], { encoding: 'utf8' }) }; } catch (e) { return { code: e.status, out: String(e.stdout) }; } };
  writeFileSync(join(dir, 'ok.json'), JSON.stringify({ rows, roots, pk }));
  const ok = run(join(dir, 'ok.json'));
  assert.equal(ok.code, 0, ok.out); assert.match(ok.out, /OK: 5 records \(5 signed/);
  const t = JSON.parse(JSON.stringify(rows)); t[2].body = t[2].body.replace('yes 2', 'no 2');
  writeFileSync(join(dir, 'bad.json'), JSON.stringify({ rows: t, roots, pk }));
  const bad = run(join(dir, 'bad.json'));
  assert.equal(bad.code, 1); assert.match(bad.out, /changed after it was written \(record 3\)/);
});
