// The weekly Max tests prove who they are with GitHub's own signed token (OIDC), not the ops key (Dec 16 2026; after
// the Bex attack, Christopher's "Do it all"). GitHub signs a short-lived token for one workflow run; this checks the
// signature against GitHub's published keys, and lets it in only for this repo's max-tests.yml on main. It opens three
// /ops/lab actions and nothing else: a practice call (rehearse), a grade, and saving the results (maxtests). So the ops
// key can live behind Christopher's approval tap and the Wednesday run still needs no tap and holds no secret.
const ISS = 'https://token.actions.githubusercontent.com';
export const AUD = 'alwaysopen-tests';
const REPO = 'christophergates88/alwaysopen';
const WORKFLOW = '.github/workflows/max-tests.yml';
export const TEST_ACTIONS = new Set(['rehearse', 'grade', 'maxtests']);

const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
let JWKS = { at: 0, keys: [] };
async function githubKeys(now, fetchKeys) {
  if (now - JWKS.at < 3600e3 && JWKS.keys.length) return JWKS.keys;
  const r = await fetchKeys();
  JWKS = { at: now, keys: Array.isArray(r && r.keys) ? r.keys : [] };
  return JWKS.keys;
}
export function resetKeysForTest() { JWKS = { at: 0, keys: [] }; }

// -> the token's claims, or null. Never throws.
export async function checkTestsToken(jwt, now = Date.now(), fetchKeys = async () => (await fetch(ISS + '/.well-known/jwks')).json()) {
  try {
    const [h, p, s] = String(jwt || '').split('.');
    if (!h || !p || !s) return null;
    const head = JSON.parse(new TextDecoder().decode(b64u(h))), c = JSON.parse(new TextDecoder().decode(b64u(p)));
    if (head.alg !== 'RS256' || !head.kid) return null;
    const jwk = (await githubKeys(now, fetchKeys)).find(k => k.kid === head.kid && k.kty === 'RSA');
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(h + '.' + p)))) return null;
    const t = Math.floor(now / 1000), aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (c.iss !== ISS || !aud.includes(AUD) || !(c.exp > t) || (c.nbf && c.nbf > t + 60)) return null;
    if (c.repository !== REPO || c.ref !== 'refs/heads/main' || String(c.workflow_ref || '') !== `${REPO}/${WORKFLOW}@refs/heads/main`) return null;
    return c;
  } catch (e) { return null; }
}
// /ops/lab without the ops key: true only for a tests action carrying a good tests token
export async function testsAllowed(req, action, now = Date.now(), check = checkTestsToken) {
  if (!TEST_ACTIONS.has(action)) return false;
  const auth = String(req.headers.get('authorization') || '');
  if (!/^bearer\s+/i.test(auth)) return false;
  return !!(await check(auth.replace(/^bearer\s+/i, ''), now));
}
