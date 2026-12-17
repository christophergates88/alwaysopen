// Two proofs before the Failsafe acts (Dec 16, 2026): one flipped row is no longer enough.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const H = await import('./rehearsal/harness.js');
const W = await import('../src/failsafewatch.js');
const P = await import('../src/failsafeproof.js');
const F = await import('../src/failsafe.js');

const HR = 3600e3, NOW = Date.parse('2026-12-16T17:30:00Z');
const iso = t => new Date(t).toISOString();
const CONTACT = { name: 'Pat', email: 'pat@example.com', phone: '5555550100' };

async function setup(fs, o = {}) {
  const DB = H.makeDB(), env = Object.assign({ DB, MAIL_TO: 'me@example.com', LEADS_KEY: 'test-root-key', FAILSAFE_PROOF: 'enforce' }, o.env || {});
  await DB.exec(`CREATE TABLE IF NOT EXISTS hq_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT);
    CREATE TABLE IF NOT EXISTS hqb_dfy (id TEXT PRIMARY KEY, at TEXT, kind TEXT, title TEXT, detail TEXT, steps TEXT, link_url TEXT, link_label TEXT, copy TEXT, status TEXT, until TEXT);
    CREATE TABLE IF NOT EXISTS hqb_actions (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, actor TEXT, item_id TEXT, what TEXT, undo TEXT, undone_at TEXT);
    CREATE TABLE IF NOT EXISTS hqb_asks (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, q TEXT);
    CREATE TABLE IF NOT EXISTS hq_text_lessons (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, handle TEXT, name TEXT, heard TEXT, ours TEXT DEFAULT '', his TEXT, kind TEXT);
    CREATE TABLE IF NOT EXISTS hq_text_out (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, kind TEXT, handle TEXT, name TEXT, body TEXT, goal TEXT DEFAULT '', status TEXT, token TEXT DEFAULT '', why TEXT DEFAULT '', sent_at TEXT);
    CREATE TABLE IF NOT EXISTS billing_config (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS app_clients (client_id TEXT PRIMARY KEY, active INTEGER);
    CREATE TABLE IF NOT EXISTS billing (client_id TEXT PRIMARY KEY, sub TEXT, status TEXT, updated TEXT);
    CREATE TABLE IF NOT EXISTS app_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT, at TEXT, by TEXT, text TEXT, hq_synced INTEGER, dir TEXT, notified INTEGER);`);
  await DB.prepare("INSERT INTO hq_kv (k, at, v) VALUES ('failsafe', ?1, ?2)").bind(iso(NOW), JSON.stringify(Object.assign({ v: 1, state: 'armed', days: 5, armed_at: iso(NOW - 300 * HR), warn: {}, katie: CONTACT, ci: 'tok' }, fs))).run();
  await DB.prepare("INSERT INTO hq_kv (k, at, v) VALUES ('textpilot', ?1, ?2)").bind(iso(NOW), JSON.stringify({ mode: 'on', wait: 5 })).run();
  await DB.prepare("INSERT INTO app_clients (client_id, active) VALUES ('acme', 1)").run();
  await DB.prepare("INSERT INTO billing (client_id, sub, status) VALUES ('acme', 'sub_1', 'active')").run();
  const mail = [], pushes = [], calls = [];
  const x = { mail: m => { mail.push(m); return 'sent'; }, push: p => { pushes.push(p); return 'sent'; } };
  const fs1 = async () => JSON.parse((await DB.prepare("SELECT v FROM hq_kv WHERE k = 'failsafe'").first()).v);
  const tap = t => DB.prepare("INSERT INTO hqb_actions (at, actor, item_id, what) VALUES (?1, 'you', 'x', 'done')").bind(iso(t)).run();
  const h = { stripe: async (e, m, path, body, idem) => { calls.push([m, path]); return {}; } };
  return { DB, env, x, mail, pushes, fs1, tap, calls, h };
}
const toContact = t => t.mail.filter(m => m.to === CONTACT.email);

test('a seal is made only with the key, and only matches its own trip', async () => {
  const trip = { at: iso(NOW), reason: 'button', by: 'gateshq2' };
  const env = { LEADS_KEY: 'k1' };
  const seal = await P.sealTrip(env, trip);
  assert.match(seal, /^[0-9a-f]{64}$/);
  assert.equal(await P.tripSealed(env, Object.assign({ seal }, trip)), true);
  assert.equal(await P.tripSealed(env, Object.assign({ seal }, trip, { at: iso(NOW + 1000) })), false);
  assert.equal(await P.tripSealed(env, Object.assign({ seal }, trip, { reason: 'silence' })), false);
  assert.equal(await P.tripSealed({ LEADS_KEY: 'k2' }, Object.assign({ seal }, trip)), false);
  assert.equal(await P.sealTrip({}, trip), '');
  assert.equal(await P.tripSealed({}, Object.assign({ seal: '' }, trip)), false);
});

test('the binding seals only a Stop from Gates HQ 2 that is happening now', async () => {
  const env = { LEADS_KEY: 'k1' }, now = iso(Date.now());
  assert.match(await P.sealFor(env, { at: now, reason: 'button', by: 'gateshq2' }), /^[0-9a-f]{64}$/);
  assert.equal(await P.sealFor(env, { at: now, reason: 'silence', by: 'cloud' }), '');
  assert.equal(await P.sealFor(env, { at: now, reason: 'button', by: 'page' }), '');
  assert.equal(await P.sealFor(env, { at: iso(Date.now() - 3600e3), reason: 'button', by: 'gateshq2' }), '');
  assert.equal(await P.sealFor(env, { at: "2026'; DROP", reason: 'button', by: 'gateshq2' }), '');
});

test('enforce: a flipped row is refused. Nobody is told, billing is untouched, it is armed again, he is told once', async () => {
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW - 60e3), reason: 'button', by: 'gateshq2' }, checkin_at: iso(NOW - 2 * HR) });
  assert.equal(await F.failsafeCron(t.env, NOW, t.h), 'unproven');
  assert.deepEqual(t.calls, []);
  assert.match(await W.fsWatch(t.env, NOW, t.x), /^REFUSED a stop with no proof/);
  const v = await t.fs1();
  assert.equal(v.state, 'armed');
  assert.equal(v.trip, undefined);
  assert.equal(v.refused.by, 'gateshq2');
  assert.equal(toContact(t).length, 0);
  assert.equal(t.pushes.length, 1);
  assert.match(t.pushes[0].title, /false stop was refused/);
  assert.equal(JSON.parse((await t.DB.prepare("SELECT v FROM hq_kv WHERE k = 'textpilot'").first()).v).mode, 'on');
  assert.equal((await t.DB.prepare('SELECT COUNT(*) AS n FROM app_messages').first()).n, 0);
  // a second forged stop an hour later is refused again, quietly
  await t.DB.prepare("UPDATE hq_kv SET v = json_set(v, '$.state', 'tripped', '$.trip', json(?1)) WHERE k = 'failsafe'").bind(JSON.stringify({ at: iso(NOW + HR), reason: 'silence', by: 'claude' })).run();
  assert.match(await W.fsWatch(t.env, NOW + HR + 60e3, t.x), /^REFUSED/);
  assert.equal(t.pushes.length, 1);
  assert.equal((await t.fs1()).state, 'armed');
});

test('enforce: his sealed Stop goes through to his contact and his clients', async () => {
  const trip = { at: iso(NOW - 60e3), reason: 'button', by: 'gateshq2' };
  const t = await setup({ state: 'armed', checkin_at: iso(NOW - 2 * HR) });
  trip.seal = await P.sealTrip(t.env, trip);
  await t.DB.prepare("UPDATE hq_kv SET v = json_set(v, '$.state', 'tripped', '$.trip', json(?1)) WHERE k = 'failsafe'").bind(JSON.stringify(trip)).run();
  await t.DB.prepare("INSERT INTO hq_kv (k, at, v) VALUES ('failsafe-letter', ?1, ?2)").bind(iso(NOW), JSON.stringify({ subject: 'Instructions', final_text: 'Pat,\nRead this.' })).run();
  assert.match(await F.failsafeCron(t.env, NOW, t.h), /^tripped: 1 paused/);
  await W.fsWatch(t.env, NOW, t.x);
  assert.equal((await t.fs1()).state, 'tripped');
  assert.equal(toContact(t).length, 1);
});

test('enforce: a silence stop someone else wrote is believed only if he really was quiet, and is sealed then', async () => {
  const quiet = await setup({ state: 'tripped', trip: { at: iso(NOW - 60e3), reason: 'silence', by: 'claude', claude_done: true }, checkin_at: iso(NOW - 130 * HR) });
  const pr = await W.proven(quiet.env, { DB: quiet.DB }, await quiet.fs1(), NOW);
  assert.equal(pr.ok, true);
  const v = await quiet.fs1();
  assert.equal(await P.tripSealed(quiet.env, v.trip), true);
  assert.equal(v.state, 'tripped');

  const lively = await setup({ state: 'tripped', trip: { at: iso(NOW - 60e3), reason: 'silence', by: 'claude' }, checkin_at: iso(NOW - 130 * HR) });
  await lively.tap(NOW - 3 * HR);
  assert.match(await W.fsWatch(lively.env, NOW, lively.x), /^REFUSED a stop with no proof: a silence stop, but the last sign of him was 3 hours/);
  assert.equal((await lively.fs1()).state, 'armed');
  assert.equal(toContact(lively).length, 0);
});

test('enforce: the cloud watch seals its own silence stop', async () => {
  const t = await setup({ checkin_at: iso(NOW - 130 * HR), watch: { at: iso(NOW - 60 * HR) }, cloud: { took_over_at: iso(NOW - 30 * HR) }, warn: { w1: iso(NOW - 40 * HR), w2: iso(NOW - 20 * HR) } });
  await W.fsWatch(t.env, NOW, t.x);
  const v = await t.fs1();
  assert.equal(v.state, 'tripped');
  assert.equal(v.trip.by, 'cloud');
  assert.equal(await P.tripSealed(t.env, v.trip), true);
});

test('watch mode changes nothing: an unsealed stop is finished as before, and what enforce would refuse is written down', async () => {
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW - 60e3), reason: 'button', by: 'gateshq2' }, checkin_at: iso(NOW - 2 * HR) }, { env: { FAILSAFE_PROOF: 'watch' } });
  assert.match(await F.failsafeCron(t.env, NOW, t.h), /^tripped: 1 paused/);
  await W.fsWatch(t.env, NOW, t.x);
  const v = await t.fs1();
  assert.equal(v.state, 'tripped');
  assert.equal(v.proof.ok, false);
  assert.equal(v.proof.mode, 'watch');
  assert.equal(t.pushes.filter(p => /false stop/.test(p.title)).length, 0);
});

test('no key on the Worker: nothing can be sealed, and enforce refuses a button stop rather than believe it', async () => {
  const t = await setup({ state: 'tripped', trip: { at: iso(NOW - 60e3), reason: 'button', by: 'gateshq2', seal: 'ab'.repeat(32) } }, { env: { LEADS_KEY: '' } });
  assert.match(await W.fsWatch(t.env, NOW, t.x), /^REFUSED/);
});
