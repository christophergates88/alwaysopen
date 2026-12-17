// The weekly Max tests' GitHub-token door (src/ciauth.js): only this repo's max-tests.yml on main, in date, for us, and
// only the three test actions. Tokens are signed here with a made-up key that stands in for GitHub's.
import test from 'node:test';
import assert from 'node:assert/strict';
const C = await import('../src/ciauth.js');
const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pub = Object.assign(await crypto.subtle.exportKey('jwk', kp.publicKey), { kid: 'k1' });
const keys = async () => ({ keys: [pub] });
const b64u = (b) => Buffer.from(b).toString('base64url');
const NOW = Date.parse('2026-12-17T04:00:00Z'), T = Math.floor(NOW / 1000);
const GOOD = { iss: 'https://token.actions.githubusercontent.com', aud: 'alwaysopen-tests', exp: T + 300, nbf: T - 5, repository: 'christophergates88/alwaysopen', ref: 'refs/heads/main', workflow_ref: 'christophergates88/alwaysopen/.github/workflows/max-tests.yml@refs/heads/main' };
async function tok(claims, kid = 'k1', priv = kp.privateKey) {
  const h = b64u(JSON.stringify({ alg: 'RS256', kid })), p = b64u(JSON.stringify(claims));
  return h + '.' + p + '.' + b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, new TextEncoder().encode(h + '.' + p)));
}
const check = (t) => { C.resetKeysForTest(); return C.checkTestsToken(t, NOW, keys); };

test('a token from max-tests.yml on main, for us, in date, passes', async () => {
  assert.ok(await check(await tok(GOOD)));
});
test('anything else is refused: another workflow, branch, repo, audience, an old token, a forged signature', async () => {
  const bad = [{ workflow_ref: 'christophergates88/alwaysopen/.github/workflows/deploy.yml@refs/heads/main' },
    { workflow_ref: 'christophergates88/alwaysopen/.github/workflows/max-tests.yml@refs/heads/evil', ref: 'refs/heads/evil' },
    { repository: 'someone/alwaysopen', workflow_ref: 'someone/alwaysopen/.github/workflows/max-tests.yml@refs/heads/main' },
    { aud: 'gates-hq-brain' }, { exp: T - 1 }, { iss: 'https://evil.example' }];
  for (const b of bad) assert.equal(await check(await tok(Object.assign({}, GOOD, b))), null, JSON.stringify(b));
  const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
  assert.equal(await check(await tok(GOOD, 'k1', other.privateKey)), null, 'forged');
  assert.equal(await check(await tok(GOOD, 'k9')), null, 'unknown key');
  assert.equal(await check('x.y'), null); assert.equal(await check(''), null);
});
test('a good token opens only rehearse, grade and maxtests; never sync, corpus, gate, live, rehearsal, meaning or report', async () => {
  const t = await tok(GOOD);
  const req = (a) => new Request('https://x/ops/lab', { method: 'POST', headers: { authorization: 'Bearer ' + a } });
  const ok = (a, action) => C.testsAllowed(req(a), action, NOW, (x, n) => { C.resetKeysForTest(); return C.checkTestsToken(x, n, keys); });
  for (const a of ['rehearse', 'grade', 'maxtests']) assert.equal(await ok(t, a), true, a);
  for (const a of ['sync', 'corpus', 'gate', 'live', 'rehearsal', 'meaning', 'report', 'tile', undefined]) assert.equal(await ok(t, a), false, String(a));
  assert.equal(await C.testsAllowed(new Request('https://x', { method: 'POST' }), 'grade', NOW), false, 'no token');
});
