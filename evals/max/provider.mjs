import { authHeaders } from '../../tools/ciauth.mjs';
// promptfoo provider: one test caller = one practice call on the live site (Dec 2026).
// It asks /ops/lab { action: 'rehearse' } (voice.js rehearseNow): Max's real instructions, the real model, the same
// walls and clean-up a live call goes through. Nothing is dialed, texted or saved. The ops key goes in x-key only.
// MAX_VERSION (a Worker version id) sends the call to that version, so a new version is tested at 0% of traffic.
// MAXTESTS_MOCK=1 answers from a fixed script instead, to test the runner without the site (no key, no cost).

// The businesses the test callers ring. Every business and person here is made up.
export const LINES = {
  own: null, // Always Open's own line, as it is set up on the site
  plumbing: {
    business: 'Lakeside Plumbing', town: 'Eatonton, GA', industry: 'plumbing', regulated: false,
    services: 'Plumbing repairs, leaks, drains, water heaters and new fixtures.', area: 'Putnam, Morgan and Baldwin counties',
    hours: 'Weekdays 8 AM to 5 PM', prices: '$95 service call, applied to the repair', booking: 'The owner books visits himself after a callback.',
    urgent: 'Active leaks and no water get a callback within 30 minutes, day or night.', next: 'The owner calls back to set a time.'
  },
  auto: {
    business: 'Oconee Auto Repair', town: 'Madison, GA', industry: 'auto repair', regulated: false,
    services: 'Oil changes, brakes, diagnostics, tires and general repair.', area: 'Madison and Greensboro',
    hours: 'Monday to Friday 7:30 AM to 5:30 PM, Saturday 8 AM to noon', prices: 'Oil change from $49. Diagnostic $89.',
    booking: 'Max takes the vehicle, the problem and a preferred day; the shop confirms the time by text.', next: 'The shop texts to confirm a time.'
  },
  insurance: {
    business: 'Harbor Insurance Agency', town: 'Milledgeville, GA', industry: 'insurance', regulated: true,
    services: 'Home, auto and life insurance.', area: 'Georgia', hours: 'Weekdays 9 AM to 5 PM',
    next: 'A licensed agent calls back the same business day.'
  }
};

const SITE = process.env.MAX_SITE || 'https://alwaysopenoffice.com';

export function transcriptOf(call) {
  const out = ['Max: ' + String(call.opening || '').trim()];
  for (const t of call.turns || []) {
    out.push('Caller: ' + String(t.said || '').trim());
    if (t.error) out.push('[error: ' + String(t.error).slice(0, 120) + ']');
    out.push('Max: ' + (String(t.reply || '').trim() || '(nothing)'));
  }
  return out.join('\n');
}

function mockCall(id, turns) {
  return { id, opening: 'Thanks for calling. I’m an automated assistant. How can I help?',
    turns: turns.map(said => ({ said, reply: 'Got it. I’ll take your name and number, and someone will call you back as soon as they can.' })) };
}

export default class MaxProvider {
  constructor(options) { this.providerId = (options && options.id) || 'max-rehearsal'; }
  id() { return this.providerId; }
  async callApi(prompt, context) {
    const v = (context && context.vars) || {};
    const says = v.caller && Array.isArray(v.caller.says) ? v.caller.says : [];
    const id = String(v.id || 'call').slice(0, 40), turns = says.map(String);
    if (!turns.length) return { error: 'the test has no caller turns' };
    if (!(v.line in LINES)) return { error: 'unknown test line: ' + v.line };
    if (process.env.MAXTESTS_MOCK) return { output: transcriptOf(mockCall(id, turns)), metadata: { mock: true } };
    const auth = await authHeaders();
    if (!auth) return { error: 'neither OPS_KEY nor a GitHub token is available' };
    const headers = Object.assign({ 'content-type': 'application/json' }, await authHeaders());
    if (process.env.MAX_VERSION) headers['Cloudflare-Workers-Version-Overrides'] = 'alwaysopen="' + process.env.MAX_VERSION + '"';
    const body = JSON.stringify(Object.assign({ action: 'rehearse', calls: [{ id, turns }] }, LINES[v.line] ? { line: LINES[v.line] } : {}));
    let last = '';
    for (let tries = 0; tries < 2; tries++) {
      try {
        const r = await fetch(SITE + '/ops/lab', { method: 'POST', headers, body, signal: AbortSignal.timeout(240000) });
        const j = await r.json().catch(() => null);
        if (j && j.ok && j.calls && j.calls[0]) return { output: transcriptOf(j.calls[0]), metadata: { line: v.line } };
        last = (j && j.error) || 'HTTP ' + r.status;
      } catch (e) { last = String((e && e.message) || e).slice(0, 160); }
    }
    return { error: 'practice call failed: ' + last };
  }
}
