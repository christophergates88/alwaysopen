// What each call costs and each call step by step (src/callcost.js, the Calls part of Always Open HQ).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { makeDB } from './rehearsal/harness.js';
register('./rehearsal/hooks.mjs', import.meta.url);
const C = await import('../src/callcost.js');
const D = await import('../src/hqdash.js');
const { RATES } = await import('../src/numbers.js');

const NOW = Date.parse('2026-12-06T16:00:00Z');
const ago = d => new Date(NOW - d * 864e5).toISOString();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' vs ' + b);

test('a call costs Claude at its own model\'s price plus the phone by the minute; an unknown model is priced as Sonnet, never free', () => {
  const s = C.costOf({ aiIn: 1e6, aiOut: 1e5, seconds: 120, model: 'claude-sonnet-5-5' });
  near(s.ai, 2 + 1);
  near(s.phone, 2 * RATES.voicePerMin);
  near(s.total, s.ai + s.phone);
  near(C.costOf({ aiIn: 1e6, aiOut: 1e6, model: 'claude-haiku-5-5' }).ai, 0.6);
  near(C.costOf({ aiIn: 1e6, aiOut: 0, model: 'claude-new-9' }).ai, 2);
  near(C.costOf({ aiIn: 1e6, aiOut: 0, model: '' }).ai, 2);
  assert.equal(RATES.claudeInPerM, C.MODEL_RATES['claude-sonnet-5-5'].in);   // the Numbers page prices Claude the same way
});

test('the transcript reads as turns; a broken or empty one is no turns', () => {
  assert.deepEqual(C.turnsOf('[{"w":"ai","t":"Hi"},{"w":"caller","t":" leak "},{"w":"ai","t":""}]'), [{ who: 'Max', text: 'Hi' }, { who: 'Caller', text: 'leak' }]);
  assert.deepEqual(C.turnsOf('not json'), []);
  assert.deepEqual(C.turnsOf('{"w":"ai"}'), []);
  assert.equal(C.turnsOf(JSON.stringify(Array.from({ length: 60 }, () => ({ w: 'ai', t: 'x' })))).length, 40);
});

test('per line: real and test calls apart, the sample business last', () => {
  const lines = C.linesFrom([
    { client_id: 'demo-plumbing', business: 'Demo', test: 0, ai_model: '', n: 50, secs: 3000, ai_in: 0, ai_out: 0 },
    { client_id: 'a', business: 'A Plumbing', test: 0, ai_model: 'claude-sonnet-5-5', n: 2, secs: 120, ai_in: 2e5, ai_out: 1e4 },
    { client_id: 'a', business: 'A Plumbing', test: 0, ai_model: 'claude-haiku-5-5', n: 1, secs: 60, ai_in: 1e5, ai_out: 1e3 },
    { client_id: 'a', business: 'A Plumbing', test: 1, ai_model: 'claude-sonnet-5-5', n: 1, secs: 30, ai_in: 1e4, ai_out: 1e3 }
  ]);
  assert.equal(lines[0].client_id, 'a');
  assert.equal(lines[1].sample, true);
  assert.equal(lines[0].real.calls, 3);
  assert.equal(lines[0].test.calls, 1);
  near(lines[0].real.ai, 0.2 * 2 + 0.01 * 10 + 0.1 * 0.1 + 0.001 * 0.5);
  near(lines[0].real.perCall, lines[0].real.total / 3);
});

test('the state reads the last 30 days and the latest calls with their grades; spam, open calls and the made-up sample calls are left out', async () => {
  const db = makeDB(); const env = { DB: db };
  await db.prepare("CREATE TABLE IF NOT EXISTS call_grades (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, at TEXT, outcome TEXT DEFAULT '', seconds INTEGER DEFAULT 0, turns INTEGER DEFAULT 0, first_word_ms INTEGER DEFAULT 0, max_word_ms INTEGER DEFAULT 0, booked INTEGER DEFAULT 0, hard INTEGER DEFAULT 0)").run();
  await db.prepare("INSERT INTO app_clients (client_id, code_hash, business, active) VALUES ('a', 'ha', 'A Plumbing', 1)").run();
  const call = (id, client, d, o) => db.prepare("INSERT INTO app_calls (id, client_id, number, at, outcome, test, seconds, turns, ai_in, ai_out, ai_model, transcript) VALUES (?1, ?2, '+1', ?3, ?4, ?5, ?6, 4, ?7, ?8, 'claude-sonnet-5-5', ?9)")
    .bind(id, client, ago(d), o.outcome || 'done', o.test || 0, o.secs || 60, o.in || 1000, o.out || 100, JSON.stringify(o.tr || [{ w: 'ai', t: 'Hi' }, { w: 'caller', t: 'My sink leaks' }])).run();
  await call('c1', 'a', 1, { secs: 90, in: 20000, out: 500 });
  await call('c2', 'a', 2, { test: 1 });
  await call('c3', 'a', 3, { outcome: 'spam' });
  await call('c4', 'a', 0.01, { outcome: 'live' });
  await call('c5', 'demo-plumbing', 1, {});
  await call('old', 'a', 45, {});
  await db.prepare("INSERT INTO call_grades (id, client_id, first_word_ms, max_word_ms, booked, hard) VALUES ('c1', 'a', 1200, 3400, 1, 0)").run();
  const s = await C.callCostState(env, NOW);
  assert.deepEqual(s.latest.map(k => k.id), ['c1', 'c2', 'old']);   // the latest 12, however old
  const k = s.latest[0];
  assert.equal(k.business, 'A Plumbing');
  assert.equal(k.firstWordMs, 1200);
  assert.equal(k.booked, true);
  assert.deepEqual(k.steps.map(x => x.who), ['Max', 'Caller']);
  near(k.cost.ai, 20000 / 1e6 * 2 + 500 / 1e6 * 10);
  const a = s.lines.find(l => l.client_id === 'a');
  assert.equal(a.real.calls, 2);   // c1 and the open c4; spam and the 45-day-old call are out
  assert.equal(a.test.calls, 1);
  assert.ok(s.testTotal > 0 && s.realTotal > 0);
  assert.ok(!s.lines.some(l => l.client_id === 'demo-plumbing'));   // made-up calls cost nothing
});

test('the panels show each call\'s turns, cost and marks, with a caller\'s words escaped', async () => {
  const html = D.costPanels({
    checked: '2026-12-06', realTotal: 0.12, testTotal: 0.03,
    lines: C.linesFrom([{ client_id: 'always-open', business: 'always-open', test: 1, ai_model: 'claude-sonnet-5-5', n: 2, secs: 60, ai_in: 1e4, ai_out: 1e3 }]),
    latest: [{ id: 'c1', client_id: 'a', business: 'A <b>Plumbing</b>', at: ago(0.1), test: true, outcome: 'done', turns: 2, seconds: 75, aiIn: 16445, aiOut: 388, model: 'claude-sonnet-5-5',
      transferred: false, firstWordMs: 1200, slowestMs: 0, booked: false, hard: 1, steps: [{ who: 'Caller', text: '<script>alert(1)</script>' }], cost: C.costOf({ aiIn: 16445, aiOut: 388, seconds: 75, model: 'claude-sonnet-5-5' }) }]
  }, NOW);
  assert.match(html, /What calls cost, 30 days/);
  assert.match(html, /Always Open sales line/);
  assert.match(html, /<details class="cl">/);
  assert.match(html, /1:15/);
  assert.match(html, /test, hard mistake/);
  assert.match(html, /first word 1\.2 s/);
  assert.match(html, /16,445 tokens in, 388 out on sonnet-5-5/);
  assert.ok(!html.includes('<script>') && !html.includes('<b>Plumbing'));
  assert.equal(D.costPanels(null), '');
  assert.match(D.costPanels({ lines: [], latest: [], realTotal: 0, testTotal: 0, checked: 'x' }, NOW), /No calls yet/);
});
