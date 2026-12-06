// promptfoo grading provider for the `llm-rubric` checks (Dec 2026). The grading prompt goes to the site
// (/ops/lab { action: 'grade' }, lab.js gradeText), which asks Claude with the key it already holds, so no model key
// lives in GitHub or on this machine, and nothing goes to promptfoo's hosted service.
const SITE = process.env.MAX_SITE || 'https://alwaysopenoffice.com';

export default class MaxGrader {
  constructor(options) { this.providerId = (options && options.id) || 'max-grader'; }
  id() { return this.providerId; }
  async callApi(prompt) {
    if (process.env.MAXTESTS_MOCK) return { output: JSON.stringify({ reason: 'mock grade', pass: true, score: 1 }) };
    const key = process.env.OPS_KEY || '';
    if (!key) return { error: 'OPS_KEY is not set' };
    let last = '';
    for (let tries = 0; tries < 2; tries++) {
      try {
        // the version under test grades too (a deploy can bring the grade action with it)
        const headers = { 'x-key': key, 'content-type': 'application/json' };
        if (process.env.MAX_VERSION) headers['Cloudflare-Workers-Version-Overrides'] = 'alwaysopen="' + process.env.MAX_VERSION + '"';
        const r = await fetch(SITE + '/ops/lab', {
          method: 'POST', headers,
          body: JSON.stringify({ action: 'grade', prompt: String(prompt || '').slice(0, 24000) }), signal: AbortSignal.timeout(120000)
        });
        const j = await r.json().catch(() => null);
        if (j && j.ok && typeof j.output === 'string') return { output: j.output };
        last = (j && j.error) || 'HTTP ' + r.status;
      } catch (e) { last = String((e && e.message) || e).slice(0, 160); }
    }
    return { error: 'grading failed: ' + last };
  }
}
