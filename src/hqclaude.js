// Claude for Gates HQ's private brain (Nov 13, 2026).
//
// The brain is a separate worker in this same Cloudflare account. Its Ask box (questions, "make a call", "text for
// me") needs Claude, and the Claude key lives here. So the brain sends its Messages API request through a service
// binding to this entrypoint, and the key is never copied anywhere. It is an RPC entrypoint: only a worker in this
// account that binds to it can reach it, never the internet. It keeps to two models, caps the length, streams only
// through its own second door (askClaudeStream), and passes everything else through unchanged (the brain's own tools, and Claude's web search).
import { WorkerEntrypoint } from 'cloudflare:workers';

export const HQ_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5'];
const MAX_TOKENS = 4000;

export function relayBody(body) {
  const b = Object.assign({}, body || {});
  if (!HQ_MODELS.includes(b.model)) b.model = HQ_MODELS[0];
  b.max_tokens = Math.max(1, Math.min(MAX_TOKENS, Math.round(Number(b.max_tokens) || 1200)));
  delete b.stream;
  return b;
}

// One Messages API call. Returns { ok, status, body } or { ok: false, status, error } (never throws).
export async function askClaude(env, body, fetcher = fetch) {
  // Gates HQ's own key when one is set (hqdb.js), else Max's
  const key = env.HQ_ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, status: 0, error: 'Claude is not set up on the Always Open worker.' };
  let r;
  try {
    r = await fetcher('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: Object.assign({ authorization: 'Bearer ' + key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, env.ANTHROPIC_WORKSPACE ? { 'anthropic-workspace-id': env.ANTHROPIC_WORKSPACE } : {}),
      body: JSON.stringify(relayBody(body)),
      signal: AbortSignal.timeout(90000),
    });
  } catch (e) {
    return { ok: false, status: 0, error: 'Claude could not be reached.' };
  }
  const j = await r.json().catch(() => ({}));
  if (r.ok) return { ok: true, status: r.status, body: j };
  return { ok: false, status: r.status, error: String((j && j.error && j.error.message) || 'HTTP ' + r.status).slice(0, 300) };
}

// The same one call, with the answer handed back as it is written (Dec 25 2026; his "I want it to be immediate" about
// Mission in Gates HQ 2, and his "Yes" to Claude's words appearing and being spoken as they are written). A separate
// door: messages() above, and everything of Max's, is untouched. Same key, same two models, same length cap. Returns
// { ok: true, status, stream } where stream is Anthropic's own event stream, byte for byte, or { ok: false, status,
// error } exactly as askClaude does. Never throws.
export async function askClaudeStream(env, body, fetcher = fetch) {
  const key = env.HQ_ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, status: 0, error: 'Claude is not set up on the Always Open worker.' };
  let r;
  try {
    r = await fetcher('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: Object.assign({ authorization: 'Bearer ' + key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, env.ANTHROPIC_WORKSPACE ? { 'anthropic-workspace-id': env.ANTHROPIC_WORKSPACE } : {}),
      body: JSON.stringify(Object.assign(relayBody(body), { stream: true })),
      signal: AbortSignal.timeout(90000),
    });
  } catch (e) {
    return { ok: false, status: 0, error: 'Claude could not be reached.' };
  }
  if (r.ok && r.body) return { ok: true, status: r.status, stream: r.body };
  const j = await r.json().catch(() => ({}));
  return { ok: false, status: r.status, error: String((j && j.error && j.error.message) || 'HTTP ' + r.status).slice(0, 300) };
}

// Always Open's live numbers for Gates HQ 2's Work lane: counts only. Since the database split (Nov 21, 2026) the brain
// has no way into the business database, so it asks here. wk and day0 are ISO times (the week's start, today's start).
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export async function aoNumbers(env, wk, day0) {
  if (!ISO.test(String(wk)) || !ISO.test(String(day0))) return null;
  try {
    const r = await env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM app_clients WHERE active = 1) AS clients,
      (SELECT COUNT(*) FROM billing WHERE status IN ('active', 'past_due')) AS paying,
      (SELECT COUNT(*) FROM app_items WHERE status = 'pending' AND kind IN ('reply', 'post')) AS waiting,
      (SELECT COUNT(*) FROM app_calls WHERE test = 0 AND at >= ?1) AS calls7,
      (SELECT COUNT(*) FROM app_calls WHERE test = 0 AND at >= ?2) AS calls_today,
      (SELECT COUNT(*) FROM leads WHERE at >= ?1) AS leads7,
      (SELECT COUNT(*) FROM app_messages WHERE dir = 'in' AND at >= ?1) AS msgs7`).bind(wk, day0).first();
    return r ? { clients: +r.clients || 0, paying: +r.paying || 0, waiting_owners: +r.waiting || 0, calls7: +r.calls7 || 0, calls_today: +r.calls_today || 0, leads7: +r.leads7 || 0, msgs7: +r.msgs7 || 0 } : null;
  } catch (e) { return null; }
}

export class HqClaude extends WorkerEntrypoint {
  async messages(body) { return askClaude(this.env, body); }
  async messagesStream(body) { return askClaudeStream(this.env, body); }
  async alwaysOpenNumbers(wk, day0) { return aoNumbers(this.env, wk, day0); }
  // The Lab's private pieces (Dec 2 2026): Gates HQ 2 is built from the private repo, where the walls' rules and the
  // attack collection live, and hands them over here. Only a worker in this Cloudflare account can call this (a
  // service binding, not a web address), so no key is involved. Counts come back, never a rule or an attack.
  async labSync(o) {
    try {
      const lab = await import('./lab.js'), { hqEnv } = await import('./hqdb.js');
      const both = Object.assign({}, this.env, { HQDB: hqEnv(this.env).DB }), out = {};
      for (const which of ['max', 'hq']) if (o && o[which]) out[which] = await lab.syncRules(both, which, o[which]);
      if (o && o.corpus) {
        await this.env.DB.prepare('CREATE TABLE IF NOT EXISTS lab_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run();
        await this.env.DB.prepare("INSERT OR REPLACE INTO lab_kv (k, at, v) VALUES ('redteam-corpus', ?1, ?2)").bind(new Date().toISOString(), JSON.stringify(o.corpus)).run();
        out.corpus = { ok: true };
      }
      if (o && o.redteam) { await this.env.DB.prepare("INSERT OR REPLACE INTO lab_kv (k, at, v) VALUES ('redteam', ?1, json_patch(COALESCE((SELECT v FROM lab_kv WHERE k = 'redteam'), '{}'), ?2))").bind(new Date().toISOString(), JSON.stringify(o.redteam)).run(); out.redteam = { ok: true }; }
      return { ok: true, out };
    } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
  }
  async labTile() { try { const lab = await import('./lab.js'), { hqEnv } = await import('./hqdb.js'); return { ok: true, tile: await lab.labTile(Object.assign({}, this.env, { HQDB: hqEnv(this.env).DB })) }; } catch (e) { return { ok: false }; } }
  // the Failsafe's backup watch, run now (Gates HQ 2's Failsafe screen after a stop, Turn back on or a drill): failsafewatch.js
  async failsafe() { try { return { ok: true, result: await (await import('./failsafewatch.js')).fsWatch(this.env, Date.now()) }; } catch (e) { return { ok: false, error: String((e && e.message) || e).slice(0, 200) }; } }
}
