// What each call costs, and each call step by step (Dec 6 2026).
//
// Christopher asked for Langfuse's view (every call traced, what it cost, per client) without running Langfuse. This
// reads only what Max already keeps on every call: app_calls (turns, seconds, Claude tokens in and out, the model, how it
// ended, the transcript) and call_grades (time to his first word, his slowest answer, booked, a hard mistake). Nothing new
// is recorded and nothing leaves Always Open. Shown on Always Open HQ, Calls.
//
// Claude is priced at list price per model (checked Dec 6 2026 on Anthropic's pricing page), cached input apart: since
// Dec 6 2026 the call's room counts every request it made, cache reads and writes too (ai_exact = 1), so those calls are
// exact. Older calls kept cached input with the rest and are priced as a ceiling (the most they could have cost). The
// phone is numbers.js's per-minute rate.

import { RATES } from './numbers.js';
import { callCostCols } from './aicols.js';

const DAY = 864e5;
export const DEMO = 'demo-plumbing';
// USD per million tokens. A model not listed is priced as Sonnet (what Max runs), so a new name never reads as free.
// read = a cache hit, write = a 5-minute cache write (what Max uses).
export const MODEL_RATES = {
  'claude-sonnet-5-5': { in: 2, out: 10, read: 0.1, write: 2.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, read: 0.01, write: 0.125 },
  'claude-opus-5-5': { in: 4, out: 20, read: 0.2, write: 5 },
  'claude-sonnet-5': { in: 2, out: 10, read: 0.2, write: 2.5 }
};
export const PRICES_CHECKED = '2026-12-06';

export function rateFor(model) {
  const m = String(model || '').trim();
  return MODEL_RATES[m] || MODEL_RATES['claude-sonnet-5-5'];
}

// One call (or a sum of calls on one model): what Claude cost, what the phone cost, both. aiIn is all input, cached
// included; cacheRead and cacheWrite are the cached parts (0 on older calls, which prices them as a ceiling).
export function costOf({ aiIn, aiOut, cacheRead, cacheWrite, seconds, model }) {
  const r = rateFor(model);
  const cr = Math.max(0, +cacheRead || 0), cw = Math.max(0, +cacheWrite || 0), plain = Math.max(0, (+aiIn || 0) - cr - cw);
  const ai = plain / 1e6 * r.in + cr / 1e6 * r.read + cw / 1e6 * r.write + (+aiOut || 0) / 1e6 * r.out;
  const phone = (+seconds || 0) / 60 * RATES.voicePerMin;
  return { ai, phone, total: ai + phone };
}

// The transcript as plain turns: [{who: 'Max' | 'Caller' | other, text}]. A bad or empty transcript is no turns.
export function turnsOf(transcript, max) {
  let t = [];
  try { t = JSON.parse(transcript || '[]'); } catch (e) { return []; }
  if (!Array.isArray(t)) return [];
  const who = w => (w === 'ai' ? 'Max' : w === 'caller' ? 'Caller' : String(w || 'Note'));
  return t.filter(x => x && typeof x.t === 'string' && x.t.trim()).slice(0, max || 40).map(x => ({ who: who(x.w), text: x.t.trim().slice(0, 400) }));
}

// Per line, last 30 days: real calls and test calls apart (the 4 AM check and calls from his own numbers are tests).
// The sample business is left out by the query: its calls are made up and cost nothing.
export function linesFrom(rows, names) {
  const L = new Map();
  for (const r of rows) {
    const k = r.client_id;
    if (!L.has(k)) L.set(k, { client_id: k, business: (names && names[k]) || r.business || k, sample: k === DEMO, real: blank(), test: blank() });
    const side = +r.test ? L.get(k).test : L.get(k).real;
    const c = costOf({ aiIn: r.ai_in, aiOut: r.ai_out, cacheRead: r.ai_cr, cacheWrite: r.ai_cw, seconds: r.secs, model: r.ai_model });
    side.calls += +r.n || 0; side.exact += +r.n_exact || 0; side.minutes += (+r.secs || 0) / 60; side.aiIn += +r.ai_in || 0; side.aiOut += +r.ai_out || 0;
    side.cacheRead += +r.ai_cr || 0;
    side.ai += c.ai; side.phone += c.phone; side.total += c.total;
  }
  const out = [...L.values()];
  for (const l of out) for (const s of [l.real, l.test]) s.perCall = s.calls ? s.total / s.calls : 0;
  return out.sort((a, b) => (a.sample - b.sample) || (b.real.total + b.test.total) - (a.real.total + a.test.total));
}
const blank = () => ({ calls: 0, exact: 0, minutes: 0, aiIn: 0, aiOut: 0, cacheRead: 0, ai: 0, phone: 0, total: 0, perCall: 0 });

export async function callCostState(env, now) {
  now = now || Date.now();
  const d30 = new Date(now - 30 * DAY).toISOString();
  const q = async (sql, ...b) => { try { return ((await env.DB.prepare(sql).bind(...b).all()).results) || []; } catch (e) { return []; } };
  await callCostCols(env);
  const [byLine, latest] = await Promise.all([
    q("SELECT k.client_id, COALESCE(c.business, k.client_id) AS business, k.test, k.ai_model, COUNT(*) AS n, COALESCE(SUM(k.ai_exact), 0) AS n_exact, COALESCE(SUM(k.seconds), 0) AS secs, COALESCE(SUM(k.ai_in), 0) AS ai_in, COALESCE(SUM(k.ai_out), 0) AS ai_out, COALESCE(SUM(k.ai_cache_read), 0) AS ai_cr, COALESCE(SUM(k.ai_cache_write), 0) AS ai_cw FROM app_calls k LEFT JOIN app_clients c ON c.client_id = k.client_id WHERE k.at > ?1 AND k.outcome != 'spam' AND k.client_id != ?2 GROUP BY k.client_id, k.test, k.ai_model", d30, DEMO),
    q("SELECT k.id, k.client_id, COALESCE(c.business, k.client_id) AS business, k.at, k.test, k.outcome, k.turns, k.seconds, k.ai_in, k.ai_out, k.ai_cache_read, k.ai_cache_write, k.ai_exact, k.ai_model, k.transferred, k.transcript, g.first_word_ms, g.max_word_ms, g.booked, g.hard FROM app_calls k LEFT JOIN app_clients c ON c.client_id = k.client_id LEFT JOIN call_grades g ON g.id = k.id WHERE k.outcome NOT IN ('spam', 'live') AND k.client_id != ?1 ORDER BY k.at DESC LIMIT 12", DEMO)
  ]);
  const lines = linesFrom(byLine);
  const sum = side => lines.reduce((s, l) => s + l[side].total, 0);
  const count = k => lines.reduce((s, l) => s + l.real[k] + l.test[k], 0);
  return {
    at: new Date(now).toISOString(), checked: PRICES_CHECKED, lines, realTotal: sum('real'), testTotal: sum('test'), calls: count('calls'), exact: count('exact'),
    latest: latest.map(r => Object.assign({ id: r.id, client_id: r.client_id, business: r.business, at: r.at, test: +r.test === 1, outcome: r.outcome || '', turns: +r.turns || 0,
      seconds: +r.seconds || 0, aiIn: +r.ai_in || 0, aiOut: +r.ai_out || 0, cacheRead: +r.ai_cache_read || 0, cacheWrite: +r.ai_cache_write || 0, exact: +r.ai_exact === 1, model: r.ai_model || '', transferred: +r.transferred === 1, firstWordMs: +r.first_word_ms || 0,
      slowestMs: +r.max_word_ms || 0, booked: +r.booked === 1, hard: +r.hard || 0, steps: turnsOf(r.transcript) }, { cost: costOf({ aiIn: r.ai_in, aiOut: r.ai_out, cacheRead: r.ai_cache_read, cacheWrite: r.ai_cache_write, seconds: r.seconds, model: r.ai_model }) }))
  };
}
