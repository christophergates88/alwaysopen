// Dec 11 2026: Max's /voice/ webhooks fail closed. With no Twilio key on file nothing can prove a request came from
// Twilio, so it is refused instead of being let through unchecked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const H = await import('./rehearsal/harness.js');

async function setup(extra) {
  const { default: worker } = await import('../src/index.js');
  const world = new H.World(), DB = H.makeDB();
  const env = H.makeEnv(world, DB, extra || {});
  H.installFetch(world, env);
  return { env, site: H.makeClient(worker, env) };
}

test('a /voice/ webhook with no Twilio key on file is refused', async () => {
  const { env, site } = await setup();
  delete env.TWILIO_AUTH_TOKEN;
  const r = await site.call('/voice/in/' + env.VOICE_KEY, { form: { CallSid: 'CA' + '1'.repeat(32), To: '+14785550000', From: '+14785551111' } });
  assert.equal(r.status, 403);
});

test('a /voice/ webhook with the key on file but no signature is refused', async () => {
  const { env, site } = await setup();
  assert.ok(env.TWILIO_AUTH_TOKEN);
  const r = await site.call('/voice/in/' + env.VOICE_KEY, { form: { CallSid: 'CA' + '2'.repeat(32), To: '+14785550000', From: '+14785551111' } });
  assert.equal(r.status, 403);
});

test('the Hear Max recording note with no Twilio key on file is refused', async () => {
  const { env, site } = await setup();
  delete env.TWILIO_AUTH_TOKEN;
  const r = await site.call('/voice/recorded/' + env.VOICE_KEY, { form: { RecordingSid: 'RE1' } });
  assert.equal(r.status, 403);
});
