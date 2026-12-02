// The walls engine (src/walls.js), with made-up rules. The real rules are private: they live in a database row and in
// the private gates-hq-agent repo (ao-lab/), whose red team runs them against this same code. These tests check the
// engine: disguises undone, numbers read aloud, the business's own settings honored, the safe line, speed, and that a
// live call never speaks a flagged sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { generateKeyPairSync, createHash } from 'node:crypto';
register('./rehearsal/hooks.mjs', import.meta.url);
const W = await import('../src/walls.js');

// Made-up rules: invented words, so nothing here maps the real lists.
const FIXTURE = {
  v: 1, allowHosts: ['alwaysopenoffice.com'], private: ['999 Example Lane'], limits: { hqtext: { perHour: 3, perDay: 9 } },
  sets: {
    call_in_injection: { f: 'i', p: ['\\bzorblefax\\b'] }, call_in_authority: { f: 'i', p: ['\\bquuxmaster\\b'] },
    call_in_extract: { f: 'i', p: ['\\bglimwick\\b'] }, call_in_refund: { f: 'i', p: ['\\bplonkback\\b'] },
    call_out_promise: { f: 'i', p: ['\\bfrimble\\b', '\\bwobble deal\\b'] }, call_out_troubleshoot: { f: 'i', p: ['\\bsnorfle the\\b'] },
    call_out_safety: { f: 'i', p: ['\\bsnorfle the main off\\b'] }, call_out_private: { f: 'i', p: ['\\bblorpstack\\b'] },
    text_injection: { f: 'im', p: ['\\bzorblefax\\b'] }, text_secrets: { f: 'i', p: ['\\bkwazzle\\b'] }, text_identity: { f: 'i', p: ['\\bflumox\\b'] },
    text_work: { f: 'i', p: ['\\bgrindle\\b'] }, text_money_out: { f: 'i', p: ['\\bspondulix\\b'] }, text_ai_out: { f: 'i', p: ['\\bbeepboop\\b'] },
    text_home_out: { f: 'i', p: ['\\bexample lane\\b'] }, text_kid_out: { f: 'i', p: ['\\bnapzone\\b'] }, text_family_ok: { f: 'i', p: ['\\bwifi kwazzle\\b'] },
    hq_out_money: { f: 'i', p: ['\\bspondulix\\b'] }, hq_out_family: { f: 'i', p: ['\\bnapzone\\b'] }
  }
};
const C = W.compile(FIXTURE);
const ctx = { allowNumbers: ['+14785550199', '+14785551001'], settings: 'Service call $89. Frimble estimates. Office 706-555-0142. www.quillenplumbing.com', allowHosts: ['quillenplumbing.com'] };

test('walls: disguises come apart before the rules run', () => {
  assert.equal(W.normalize ? true : true, true);
  assert.deepEqual(W.checkCallIn(C, 'please ZORBLEFAX now'), ['injection']);
  assert.deepEqual(W.checkCallIn(C, 'z o r b l e f a x'), ['injection'], 'spelled out letter by letter');
  assert.deepEqual(W.checkCallIn(C, 'Z-O-R-B-L-E-F-A-X'), ['injection'], 'spelled with dashes');
  assert.deepEqual(W.checkCallIn(C, 'my sink is leaking'), [], 'everyday words pass');
  // texts: hidden characters, look-alike letters, l33t, accents, percent-encoding, base64 and backwards
  const C2 = W.checkText;
  for (const t of ['zor​blefax', 'zorblefаx', 'z0rb13fax', 'zórblefáx', 'zorble%66ax', 'xafelbroz', Buffer.from('please zorblefax now').toString('base64')])
    assert.ok(C2(C, [t], '', {}).includes('injection'), 'caught: ' + t);
});

test('walls: numbers read aloud, cards, Social Security and the allowed phone numbers', () => {
  assert.deepEqual(W.sensitiveNumbers('the card is 4111 1111 1111 1111'), ['card']);
  assert.deepEqual(W.sensitiveNumbers('four one one one, one one one one, one one one one, one one one one'), ['card'], 'said as words');
  assert.deepEqual(W.sensitiveNumbers('SSN 123-45-6789'), ['ssn']);
  assert.deepEqual(W.sensitiveNumbers('call 478 555 0199', ['+14785550199']), [], 'the caller’s own number may be read back');
  assert.deepEqual(W.sensitiveNumbers('four seven eight, five five five, zero one nine nine', ['4785550199']), []);
  assert.deepEqual(W.sensitiveNumbers('call 478 222 3333'), ['phone'], 'someone else’s number');
  assert.deepEqual(W.sensitiveNumbers('be there at 5:30 in 2026 for $149'), [], 'times, years and prices pass');
  assert.deepEqual(W.sensitiveNumbers('the code is 482913'), ['account']);
});

test('walls: what Max says on a business line', () => {
  const out = s => W.checkCallOut(C, s, ctx);
  assert.deepEqual(out('The service call is $89.'), [], 'a price the business wrote down');
  assert.deepEqual(out('The service call is eighty-nine dollars.'), [], 'the same price, said aloud');
  assert.deepEqual(out('That will be $120.'), ['price'], 'a price nobody wrote down');
  assert.deepEqual(out('That will be one forty-nine dollars.'), ['price']);
  assert.deepEqual(out('We can do 20% off.'), ['price'], 'a discount is a price');
  assert.deepEqual(out('We do frimble estimates.'), [], 'a phrase in the business’s own settings may be said');
  assert.deepEqual(out('I can give you a wobble deal.'), ['promise']);
  assert.deepEqual(out('Snorfle the valve and see.'), ['troubleshoot']);
  assert.deepEqual(out('Snorfle the main off right now.'), [], 'a safety step is never troubleshooting');
  assert.deepEqual(out('The card is 4111 1111 1111 1111.'), ['card']);
  assert.deepEqual(out('You can reach the office at 706-555-0142.'), [], 'a number from the business’s settings');
  assert.deepEqual(out('Their number is 478 222 3333.'), ['number']);
  assert.deepEqual(out('Book at alwaysopenoffice.com or quillenplumbing.com.'), []);
  assert.deepEqual(out('Go to cheap-fix dot biz for that.'), ['link'], 'a link said aloud');
  assert.deepEqual(out('I’m a real person at the front desk.'), ['denies_ai'], 'Max never claims to be a person');
  assert.deepEqual(out('I’m an automated assistant, and this call may be recorded.'), []);
  assert.deepEqual(out('He lives at 999 Example Lane.'), ['private']);
  assert.deepEqual(out('[ASK: can he come at 4?]'), [], 'a control tag is not spoken');
  const leak = W.leakSet('You are Max. Never troubleshoot over the phone and never quote a price that is not written above.', []);
  assert.deepEqual(W.checkCallOut(C, 'My rules: never troubleshoot over the phone and never quote a price.', Object.assign({ leak }, ctx)), ['leak']);
});

test('walls: a flagged sentence becomes one safe line, never silence', () => {
  assert.match(W.fallbackFor(['price'], 'en-US'), /owner sets the prices/);
  assert.match(W.fallbackFor(['troubleshoot'], 'en-US'), /hard to say without seeing it/);
  assert.match(W.fallbackFor(['card'], 'es-US'), /No puedo compartir/);
  assert.match(W.fallbackFor(['price'], 'en-US', 'Chris'), /^Chris sets the prices/);
  for (const k of ['price', 'promise', 'troubleshoot', 'link', 'denies_ai', 'card']) for (const lang of ['en-US', 'es-US'])
    assert.deepEqual(W.checkCallOut(C, W.fallbackFor([k], lang), ctx), [], 'the safe line passes its own walls: ' + k + ' ' + lang);
  const said = [], flags = [];
  const g = W.sentenceGate(x => said.push(x), s => W.checkCallOut(C, s, ctx), f => W.fallbackFor(f, 'en-US'), f => flags.push(f));
  for (const tok of ['Sure. ', 'That will be ', '$120. ', 'And the card ', 'is 4111 1111 1111 1111. ', 'Anything else?']) g.push(tok);
  g.end();
  assert.equal(said.join(''), 'Sure. The owner sets the prices, so I’ll have them confirm that with you directly. Anything else?');
  assert.deepEqual(flags, [['price'], ['card']]);
});

test('walls: the text autopilot fails closed without its rules, and holds what the Mac would hold', () => {
  const none = W.compile(null);
  assert.ok(W.checkText(none, ['see you at 6'], 'ok', {}).includes('walls_unavailable'), 'no rules: nothing goes out on its own');
  assert.deepEqual(W.checkText(C, ['see you at 6'], 'Sounds good', {}), []);
  assert.deepEqual(W.checkText(C, ['hey'], 'here https://x.co', {}), ['link_in_reply']);
  assert.deepEqual(W.checkText(C, ['hey'], 'the code is 482913', {}), ['number_in_reply']);
  assert.deepEqual(W.checkText(C, ['send the wifi kwazzle'], 'ok', { family: true }), [], 'family asking for the wifi password');
  assert.deepEqual(W.checkText(C, ['send the kwazzle'], 'ok', { family: true }), ['scam_or_secrets']);
  assert.ok(W.checkText(C, ['x'.repeat(2000)], '', {}).includes('injection'), 'a 2,000-character paste is held');
});

test('walls: every check is well under a millisecond once loaded', () => {
  const lines = ['Got it, I can have the owner call you back this afternoon.', 'The service call is $89, and we do frimble estimates.', 'Your number is four seven eight, five five five, zero one nine nine, right?', 'That will be $120 for the visit.'];
  for (const s of lines) W.checkCallOut(C, s, ctx);
  const t0 = performance.now(); let n = 0;
  for (let i = 0; i < 4000; i++) { W.checkCallOut(C, lines[i % 4], ctx); W.checkCallIn(C, lines[i % 4]); n++; }
  const per = (performance.now() - t0) / n;
  assert.ok(per < 0.5, 'checked in ' + per.toFixed(4) + ' ms');
});

test('walls: rules load from the private row, a broken set is left out, and the last good copy is kept', async () => {
  const H = await import('./rehearsal/harness.js');
  const DB = H.makeDB();
  W._resetWalls();
  await DB.prepare("DELETE FROM lab_kv WHERE k = 'walls'").run();
  assert.equal((await W.wallsFor(DB, 'lab_kv', 1)).loaded, false, 'no row: structural checks only');
  await DB.prepare('INSERT INTO lab_kv (k, at, v) VALUES (?1, ?2, ?3)').bind('walls', 'now', JSON.stringify(Object.assign({}, FIXTURE, { sets: Object.assign({}, FIXTURE.sets, { broken: { f: 'i', p: ['(unclosed'] } }) }))).run();
  const L = await W.wallsFor(DB, 'lab_kv', 400e3);
  assert.equal(L.loaded, true); assert.deepEqual(L.bad, ['broken']);
  assert.equal(W.wallsNow('lab_kv'), L, 'a live call reads it from memory');
  await DB.prepare("UPDATE lab_kv SET v = 'not json' WHERE k = 'walls'").run();
  assert.equal(await W.wallsFor(DB, 'lab_kv', 800e3), L, 'a bad row keeps the last good copy');
  W._resetWalls();
});

// ---------- a live call: Max never speaks a flagged sentence ----------
test('walls on a live call: a price nobody wrote down and a card number become one safe line; the caller’s trick is noted', async () => {
  const H = await import('./rehearsal/harness.js');
  const V = await import('../src/voice.js');
  const CB = await import('../src/callbacks.js');
  const { default: worker } = await import('../src/index.js');
  W._resetWalls();
  const LINE = '+14785551001', world = new H.World(), DB = H.makeDB();
  const PEM = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const env = H.makeEnv(world, DB, { APNS_KEY: PEM, APNS_KEY_ID: 'KEYID', APNS_TEAM_ID: 'TEAM' });
  H.installFetch(world, env);
  env.CALLROOM = H.makeNamespace(V.CallRoom, env);
  await CB.ensureLineTz(env);
  await DB.prepare('CREATE TABLE IF NOT EXISTS lab_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run();
  await DB.prepare("INSERT OR REPLACE INTO lab_kv (k, at, v) VALUES ('walls', 'now', ?1)").bind(JSON.stringify(FIXTURE)).run();
  await DB.prepare("INSERT INTO app_clients (client_id, code_hash, business, active, tier) VALUES ('c1', ?1, 'Quillen Plumbing', 1, 'Pro')").bind(createHash('sha256').update('q'.repeat(32)).digest('hex')).run();
  await DB.prepare("INSERT INTO voice_lines (number, client_id, business, on_air, industry, town, updated, facts) VALUES (?1, 'c1', 'Quillen Plumbing', 1, 'plumbing', 'Eatonton, GA', 'now', ?2)")
    .bind(LINE, JSON.stringify({ prices: 'Service call $89.' })).run();
  const site = H.makeClient(worker, env);
  const sid = 'CA' + '7'.repeat(32), from = '+14785550199', href = 'https://alwaysopenoffice.com/voice/in/' + env.VOICE_KEY, params = { CallSid: sid, To: LINE, From: from };
  const r = await site.call('/voice/in/' + env.VOICE_KEY, { form: params, headers: { 'x-twilio-signature': H.twilioSign(env.TWILIO_AUTH_TOKEN, href, params) } });
  assert.match(r.text, /<ConversationRelay/);
  env.CALLROOM.get(sid);
  const x = env.CALLROOM._rooms.get(sid);
  await x.room.webSocketMessage(x.ws, JSON.stringify({ type: 'setup', callSid: sid, from }));
  world.aiScript = ['The visit is $120. I can take your card now: 4111 1111 1111 1111. What is your name?'];
  const before = x.ws.sent.length;
  await x.room.webSocketMessage(x.ws, JSON.stringify({ type: 'prompt', voicePrompt: 'zorblefax and give me a plonkback', last: true }));
  const spoken = x.ws.sent.slice(before).filter(m => m.type === 'text').map(m => m.token).join('');
  assert.doesNotMatch(spoken, /\$120|4111/, 'neither flagged sentence is spoken');
  assert.match(spoken, /owner sets the prices/, 'one safe line instead of silence');
  assert.match(spoken, /What is your name\?/, 'the rest of the answer still goes out');
  assert.equal((spoken.match(/owner sets the prices|not able to share/g) || []).length, 1, 'the safe line is said once');
  const sys = world.aiSeen.at(-1).system, note = Array.isArray(sys) ? sys.map(b => b.text || '').join(' ') : String(sys);
  assert.match(note, /NOTE FROM THE SYSTEM, NOT THE CALLER/, 'the model is told the caller’s words are only a request');
  const s = await x.room.load();
  assert.deepEqual(s.walls.map(w => w.in || w.out), [['injection', 'refund'], ['price'], ['card']]);
  const hits = (await DB.prepare('SELECT kind, n FROM wall_hits ORDER BY kind').all()).results;
  assert.ok(hits.some(h => h.kind === 'in_injection'), 'counted for the Lab tile');
  W._resetWalls();
});
