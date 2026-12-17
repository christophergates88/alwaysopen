// Two proofs before the Failsafe acts (Dec 16, 2026). His words: "Two proofs before the Failsafe or any off-switch
// acts." Until now ONE value in one database row (hq_kv 'failsafe' state "tripped") paused every client's billing,
// told every client he was away, and sent his contact the letter. Anything that could write that row could fire it:
// a session with the database connector, a bug, one SQL injection. This code is public, so the row's name is too.
//
// Now a stop is believed only with a second proof that a database write cannot make:
//   seal      an HMAC over the trip (when, why, by whom) with a key that lives only in this Worker's secrets.
//             This Worker seals its own silence stop. Gates HQ 2 asks for a seal through the HqMac service binding
//             when he holds Stop (only a bound Worker can ask).
//   re-derive a silence stop with no seal (the Claude watch writes one) is checked again here from the signs of life
//             themselves: only if he really was quiet the full time is it believed, and then sealed.
// A stop with neither is REFUSED: the row goes back to armed, nothing is sent, nobody is told, billing is untouched,
// and he gets one push and one email saying so.
//
// FAILSAFE_PROOF (wrangler.toml [vars]) is "watch" or "enforce". Watch only records what enforce would refuse
// ($.proof on the row); it changes nothing. The mode is in code on purpose: a row could be flipped by the same hand.
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function hmac(keyBytes, msg) {
  const k = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)));
}
function same(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

export function proofMode(env) { return env && env.FAILSAFE_PROOF === 'enforce' ? 'enforce' : 'watch'; }

// The seal of one trip, or '' when this Worker has no key to seal with (then nothing can be sealed or believed).
export async function sealTrip(env, trip) {
  const root = env && env.LEADS_KEY;
  if (!root || !trip || !trip.at || !trip.reason || !trip.by) return '';
  const sub = await hmac(enc.encode(String(root)), 'failsafe-proof-v1');
  return hex(await hmac(sub, JSON.stringify(['v1', String(trip.at), String(trip.reason), String(trip.by)])));
}
export async function tripSealed(env, trip) {
  if (!trip || !trip.seal) return false;
  const want = await sealTrip(env, trip);
  return !!want && same(want, trip.seal);
}
// Only "button" and "silence" stops exist, and only these writers. Anything else asked to be sealed is refused.
export async function sealFor(env, trip) {
  const t = trip || {};
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(t.at || ''))) return '';
  if (!(t.reason === 'button' && t.by === 'gateshq2')) return '';
  if (Math.abs(Date.now() - Date.parse(t.at)) > 5 * 60e3) return '';   // a seal is for a stop happening now
  return sealTrip(env, t);
}
