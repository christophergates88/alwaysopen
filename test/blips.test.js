// Dec 2, 2026: "Things are crashing." Every crash email from Nov 21-27 was a single blip that the next run cleared.
// A one-off miss is written down and shown on HQ's board, but only a real, repeated failure emails Christopher.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { makeDB } from './rehearsal/harness.js';
register('./rehearsal/hooks.mjs', import.meta.url);
const { watched, noteRun, recordError, TRANSIENT_RE } = await import('../src/ops.js');

const envFor = db => ({ DB: db, EMAIL: {}, MAIL_FROM: 'a@b.c', MAIL_TO: 'd@e.f', NTFY_URL: 'https://ntfy.example.test/x' });
const alerted = (db, type) => !!db.raw.prepare('SELECT type FROM ops_alerts WHERE type = ?').get(type);

test('a 10-minute job that misses once between good runs is written down but does not alert', async () => {
  const realFetch = globalThis.fetch; const pings = [];
  globalThis.fetch = async (url, init) => { pings.push(String(url)); return new Response('ok'); };
  try {
    const db = makeDB(), env = envFor(db);
    await noteRun(env, 'gates-hq-calls', true, 5, '');
    await watched(env, 'gates-hq-calls', Promise.reject(new Error('D1_ERROR: internal error')));
    const row = db.raw.prepare("SELECT ok, note FROM cron_runs WHERE name = 'gates-hq-calls'").get();
    assert.equal(row.ok, 0, 'the miss is on the record (HQ board, 7 AM push)');
    assert.equal(alerted(db, 'cron:gates-hq-calls'), false, 'no email or push for one blip');
    assert.equal(pings.length, 0);
    // fails again on the next run: now it is real
    await watched(env, 'gates-hq-calls', Promise.reject(new Error('D1_ERROR: internal error')));
    assert.equal(alerted(db, 'cron:gates-hq-calls'), true, 'two in a row alerts');
  } finally { globalThis.fetch = realFetch; }
});

test('a weekly job, a job never seen before and a hung job still alert the first time', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('ok');
  try {
    const db = makeDB(), env = envFor(db);
    await noteRun(env, 'radar', true, 5, '');
    await watched(env, 'radar', Promise.reject(new Error('Google answered 500')));
    assert.equal(alerted(db, 'cron:radar'), true, 'weekly: the next try is a week away');
    await watched(env, 'brand-new', Promise.reject(new Error('boom')));
    assert.equal(alerted(db, 'cron:brand-new'), true, 'no good run on record');
  } finally { globalThis.fetch = realFetch; }
});

test('a passing database hiccup on a page is logged, and alerts only when it happens again within the hour', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('ok');
  try {
    const db = makeDB(), env = envFor(db);
    assert.ok(TRANSIENT_RE.test('D1_ERROR: internal error; reference = 7uqokk1hs1bc6dua91u768db'));
    assert.ok(!TRANSIENT_RE.test('TypeError: cannot read properties of undefined'));
    assert.equal(await recordError(env, '/ops/push-queue', 'GET', new Error('D1_ERROR: internal error; reference = abc')), 'held');
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM errors WHERE route = '/ops/push-queue'").get().n, 1, 'still written down');
    assert.equal(alerted(db, 'crash:/ops/push-queue'), false);
    await recordError(env, '/ops/push-queue', 'GET', new Error('D1_ERROR: internal error; reference = def'));
    assert.equal(alerted(db, 'crash:/ops/push-queue'), true, 'twice in an hour is real');
    await recordError(env, '/start', 'POST', new Error('TypeError: x is undefined'));
    assert.equal(alerted(db, 'crash:/start'), true, 'a real code error alerts the first time');
  } finally { globalThis.fetch = realFetch; }
});
