import { authHeaders } from '../../tools/ciauth.mjs';
// promptfoo grading provider for the `llm-rubric` checks (Dec 2026). The grading prompt goes to the site
// (/ops/lab { action: 'grade' }, lab.js gradeText), which asks Claude with the key it already holds, so no model key
// lives in GitHub or on this machine, and nothing goes to promptfoo's hosted service.
const SITE = process.env.MAX_SITE || 'https://alwaysopenoffice.com';

// Claude sometimes wraps the verdict in a sentence or a code fence; promptfoo wants the JSON alone (Dec 6 2026: one
// grade on the first real run came back unreadable). The first {...} that parses and has "pass" is the verdict.
export function jsonOnly(text) {
  const s = String(text || '');
  for (let i = s.indexOf('{'); i >= 0; i = s.indexOf('{', i + 1)) {
    for (let k = s.lastIndexOf('}'); k > i; k = s.lastIndexOf('}', k - 1)) {
      try { const o = JSON.parse(s.slice(i, k + 1)); if (o && typeof o === 'object' && 'pass' in o) return JSON.stringify(o); } catch (e) { /* keep looking */ }
    }
  }
  return s;
}

export default class MaxGrader {
  constructor(options) { this.providerId = (options && options.id) || 'max-grader'; }
  id() { return this.providerId; }
  async callApi(prompt) {
    if (process.env.MAXTESTS_MOCK) return { output: JSON.stringify({ reason: 'mock grade', pass: true, score: 1 }) };
    const auth = await authHeaders();
    if (!auth) return { error: 'neither OPS_KEY nor a GitHub token is available' };
    let last = '';
    for (let tries = 0; tries < 2; tries++) {
      try {
        // the version under test grades too (a deploy can bring the grade action with it)
        const headers = Object.assign({ 'content-type': 'application/json' }, await authHeaders());
        if (process.env.MAX_VERSION) headers['Cloudflare-Workers-Version-Overrides'] = 'alwaysopen="' + process.env.MAX_VERSION + '"';
        const r = await fetch(SITE + '/ops/lab', {
          method: 'POST', headers,
          body: JSON.stringify({ action: 'grade', prompt: String(prompt || '').slice(0, 24000) }), signal: AbortSignal.timeout(120000)
        });
        const j = await r.json().catch(() => null);
        if (j && j.ok && typeof j.output === 'string') return { output: jsonOnly(j.output) };
        last = (j && j.error) || 'HTTP ' + r.status;
      } catch (e) { last = String((e && e.message) || e).slice(0, 160); }
    }
    return { error: 'grading failed: ' + last };
  }
}
