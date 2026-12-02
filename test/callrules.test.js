// The calling rules (src/callrules.js): the same function the proofs cover (proofs/prove.mjs, Z3), checked here on
// 100,000 random calls against the spec in plain code, plus the facts it is fed: the callee's own clock, the states'
// hours, every area code, and that each kind of call opens with the notice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const R = await import('../src/callrules.js');
const { SPEC } = await import('../proofs/callrules.spec.mjs');
const CB = await import('../src/callbacks.js');

function rnd(seed) { let x = seed >>> 0; return () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
const pick = (r, a) => a[Math.floor(r() * a.length)];

test('100,000 random calls: the rule never lets through a call the spec forbids, and its reasons agree with its answer', () => {
  const r = rnd(20261202), n = 100000;
  let yes = 0;
  for (let i = 0; i < n; i++) {
    const m = () => Math.floor(r() * 1440), w = () => pick(r, [[480, 1260], [480, 1200], [600, 1260], [540, 1080], [0, 0], [720, 1260]]);
    const [s1S, s1E] = w(), [s2S, s2E] = r() < 0.7 ? [s1S, s1E] : w(), m1 = m(), m2 = r() < 0.7 ? m1 : (m1 + pick(r, [-60, 60, 120])) % 1440;
    const x = { m1, s1S, s1E, m2: m2 < 0 ? m2 + 1440 : m2, s2S, s2E, ownS: pick(r, [0, 480, 540, 600]), ownE: pick(r, [1020, 1080, 1200, 1260, 1440]),
      zoneKnown: r() < 0.95, selfRequested: r() < 0.1, optedOut: r() < 0.1, solicitation: r() < 0.3, onNationalDnc: r() < 0.2, dncFresh: r() < 0.85,
      stateSkipped: r() < 0.1, artificial: r() < 0.95, lineType: Math.floor(r() * 5), consent: Math.floor(r() * 3), placedToday: Math.floor(r() * 12),
      dailyCap: Math.floor(r() * 12), toNumber24h: Math.floor(r() * 4), perNumberCap: Math.floor(r() * 4), liveNow: r() < 0.8 ? 0 : 1, noticeFirst: r() < 0.95 };
    const ok = R.mayDial(R.CONCRETE, x);
    assert.equal(R.whyNot(x).length === 0, ok, 'reasons agree: ' + JSON.stringify(x));
    if (!ok) continue;
    yes++;
    if (!x.selfRequested) {
      for (const [mm, a, b] of [[x.m1, x.s1S, x.s1E], [x.m2, x.s2S, x.s2E]]) {
        assert.ok(mm >= SPEC.federalStart && mm < SPEC.federalEnd, 'federal hours');
        assert.ok(mm >= a && mm < b, 'state hours'); assert.ok(mm >= x.ownS && mm < x.ownE, 'own hours');
      }
      assert.ok(x.zoneKnown);
    }
    assert.ok(!x.optedOut);
    if (x.solicitation) assert.ok(x.dncFresh && !x.onNationalDnc && !x.stateSkipped);
    if (x.artificial && (x.lineType === SPEC.lineMobile || x.lineType === SPEC.lineUnknown)) assert.ok(x.consent >= SPEC.consentExpress);
    if (x.artificial && x.solicitation && x.lineType !== SPEC.lineBusiness) assert.ok(x.consent >= SPEC.consentWritten);
    assert.ok(x.placedToday + 1 <= x.dailyCap && x.toNumber24h + 1 <= x.perNumberCap);
    assert.equal(x.liveNow, 0);
    if (x.artificial) assert.ok(x.noticeFirst);
  }
  assert.ok(yes > 100, 'and it still says yes sometimes (' + yes + ')');
});

test('only the account holder’s own calls skip the callee’s hours, and every kind is a notice-first artificial voice', () => {
  assert.deepEqual(Object.keys(R.KINDS).filter(k => R.KINDS[k].self).sort(), ['interview', 'owner']);
  for (const k of Object.keys(R.KINDS)) { assert.equal(R.KINDS[k].voice, true, k); assert.equal(R.KINDS[k].notice, true, k); }
  assert.deepEqual(Object.keys(R.KINDS).filter(k => R.KINDS[k].solicitation), ['outreach']);
});

test('every area code that has a time zone has a state; the states’ own hours', () => {
  let n = 0;
  for (let a = 200; a <= 999; a++) {
    if (!CB.zonesOfNumber('+1' + a + '5550100').length) continue;
    n++;
    assert.ok(R.stateOfNumber('+1' + a + '5550100'), 'area code ' + a + ' has no state');
  }
  assert.ok(n > 300);
  assert.equal(R.stateOfNumber('+14785550100'), 'GA');
  assert.deepEqual(R.stateWindow('KY', 2, false), { s: 600, e: 1260 }, 'Kentucky: not before 10 AM');
  assert.deepEqual(R.stateWindow('RI', 6, false), { s: 600, e: 1020 }, 'Rhode Island Saturday: 10 to 5');
  assert.deepEqual(R.stateWindow('RI', 2, true), { s: 0, e: 0 }, 'Rhode Island: no holiday calls');
  assert.deepEqual(R.stateWindow('PA', 0, false), { s: 0, e: 0 }, 'Pennsylvania: no Sunday calls');
  assert.deepEqual(R.stateWindow('TX', 0, false), { s: 720, e: 1260 }, 'Texas Sunday: from noon');
  assert.deepEqual(R.stateWindow('FL', 3, false), { s: 480, e: 1200 }, 'Florida: until 8 PM');
  assert.deepEqual(R.stateWindow('GA', 3, false), { s: 480, e: 1260 }, 'Georgia: the federal hours');
  assert.deepEqual(R.windowFor('+18005550100', 3, false), { s: 600, e: 1080 }, 'an area code we can’t place: the strictest hours');
  assert.deepEqual(R.windowFor('+18005550100', 6, false), { s: 0, e: 0 });
});

test('the door: one decision for every call, on the callee’s clock, with every opt-out list and one call at a time', async () => {
  const H = await import('./rehearsal/harness.js');
  const DB = H.makeDB(), env = { DB };
  const tue = (h, m) => Date.parse('2026-11-03T' + String(h).padStart(2, '0') + ':' + String(m || 0).padStart(2, '0') + ':00Z');
  const g = (o) => Object.assign({ kind: 'callback', client_id: 'c1', consent: 1, to: '+14785550161', from: '+14785551001' }, o);
  // 8:30 AM Eastern in Georgia: a call-back may go; the same moment is 7:30 AM in Kentucky's Central side: no
  assert.equal((await CB.dialGate(env, g(), tue(13, 30))).ok, true);
  const ky = await CB.dialGate(env, g({ to: '+12705550100' }), tue(13, 30));
  assert.equal(ky.ok, false); assert.equal(ky.later, true); assert.match(ky.why[0], /calling hours/);
  // 10:30 AM Kentucky time: yes
  assert.equal((await CB.dialGate(env, g({ to: '+12705550100' }), tue(16, 30))).ok, true);
  // Always Open's own list stops a number for every client, forever
  await DB.prepare("INSERT INTO call_optout (client_id, phone10, at) VALUES ('always-open', '4785550161', 'x')").run();
  const out = await CB.dialGate(env, g(), tue(15));
  assert.equal(out.ok, false); assert.equal(out.later, false); assert.deepEqual(out.why, ['they asked not to get these calls']);
  // one call at a time from a line; an owner's urgent ring doesn't wait for a customer call
  await CB.ensureDialLog(env);
  await DB.prepare("INSERT INTO dial_log (at, kind, client_id, from_num, to10, sid) VALUES (?1, 'callback', 'c1', '+14785551001', '4785550170', 'CA1')").bind(new Date(tue(15)).toISOString()).run();
  const busy = await CB.dialGate(env, g({ to: '+14785550171' }), tue(15, 1));
  assert.deepEqual(busy.why, ['another call is still going']); assert.equal(busy.later, true);
  assert.equal((await CB.dialGate(env, g({ kind: 'owner', to: '+14785550172', consent: 2 }), tue(15, 1))).ok, true);
  await CB.dialDone(env, 'CA1', 'completed');
  assert.equal((await CB.dialGate(env, g({ to: '+14785550171' }), tue(15, 2))).ok, true, 'free again once Twilio says it ended');
  // no caps loaded from the private rules: no call (and it waits, it doesn't fail)
  await DB.prepare("DELETE FROM lab_kv WHERE k = 'walls'").run();
  (await import('../src/walls.js'))._resetWalls();
  const nocaps = await CB.dialGate(env, g({ to: '+14785550173' }), tue(15, 3));
  assert.deepEqual(nocaps.why, ['the call limits are not loaded']); assert.equal(nocaps.later, true);
  (await import('../src/walls.js'))._resetWalls();
  // a call with no rules attached is never placed
  assert.deepEqual(await CB.dialOut(env, { number: '+14785551001' }, '+14785550161', '/x', '/y'), { ok: false, why: 'no calling rules for this call' });
});

test('the line check: Twilio’s answer becomes the kind of line the rule reads', () => {
  assert.equal(R.lineTypeOf('mobile', ''), R.LT_MOBILE);
  assert.equal(R.lineTypeOf('nonFixedVoip', ''), R.LT_MOBILE);
  assert.equal(R.lineTypeOf('landline', 'BUSINESS'), R.LT_BUSINESS);
  assert.equal(R.lineTypeOf('fixedVoip', 'CONSUMER'), R.LT_RESIDENTIAL);
  assert.equal(R.lineTypeOf('landline', ''), R.LT_LANDLINE);
  assert.equal(R.lineTypeOf('', ''), R.LT_UNKNOWN);
  assert.equal(R.lineTypeOf('tollFree', ''), R.LT_UNKNOWN);
});

test('the proof certificate matches these exact rules (the deploy gate re-proves them with Z3)', async () => {
  const P = await import('../proofs/prove.mjs');
  const c = P.readCert();
  assert.ok(c, 'proofs/callrules.cert.json exists');
  assert.equal(c.files_sha256, P.filesSha(), 'the rules changed since they were proven: run node proofs/prove.mjs --write-cert');
  assert.equal(c.proved, c.of); assert.equal(c.mutants.killed, c.mutants.of);
});
