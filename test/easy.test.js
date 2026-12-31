// The Easy Button (Nov 30, 2026): one thing at a time, what was already done for him, his part in baby steps, and one
// big button. It reads the same state as Always Open HQ, so the two never disagree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const B = await import('../src/opsboard.js');
const E = await import('../src/easy.js');
const Q = await import('../src/opshq.js');
const { AUTO_BY } = await import('../src/checks.js');
const { makeDB } = await import('./rehearsal/harness.js');

const NOW = Date.parse('2026-11-30T18:00:00Z');   // 1 PM Eastern, a Monday
const iso = ms => new Date(ms).toISOString();
const H = 3600e3;
async function world() {
  const DB = makeDB(), env = { DB, LEADS_KEY: 'k-for-tests' };
  for (const sql of [
    "CREATE TABLE IF NOT EXISTS app_clients (client_id TEXT PRIMARY KEY, code_hash TEXT, ref TEXT, business TEXT, owner_first TEXT DEFAULT '', regulated INTEGER DEFAULT 0, banned TEXT DEFAULT '', phone TEXT DEFAULT '', review_link TEXT DEFAULT '', tier TEXT DEFAULT '', active INTEGER DEFAULT 1, updated TEXT)",
    "CREATE TABLE IF NOT EXISTS app_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, at TEXT, by TEXT DEFAULT '', text TEXT, hq_synced INTEGER NOT NULL DEFAULT 0, dir TEXT DEFAULT 'in', notified INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS voice_lines (number TEXT PRIMARY KEY, client_id TEXT NOT NULL, on_air INTEGER DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS billing (client_id TEXT PRIMARY KEY, plan TEXT, status TEXT, created TEXT, email TEXT, owner TEXT, phone TEXT, town TEXT, paused_until TEXT)",
    "CREATE TABLE IF NOT EXISTS app_calls (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, at TEXT, caller TEXT DEFAULT '', caller_name TEXT DEFAULT '', reason TEXT DEFAULT '', summary TEXT DEFAULT '', urgency TEXT DEFAULT '', outcome TEXT DEFAULT 'live', status TEXT DEFAULT 'new', seconds INTEGER DEFAULT 0, test INTEGER DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS app_items (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, kind TEXT, status TEXT DEFAULT 'pending', created TEXT)",
    "CREATE TABLE IF NOT EXISTS app_devices (token TEXT PRIMARY KEY, client_id TEXT NOT NULL, last_seen TEXT)",
    "CREATE TABLE IF NOT EXISTS leads (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, name TEXT, email TEXT, phone TEXT, business TEXT, town TEXT, type TEXT, plan TEXT, notes TEXT, origin TEXT, status TEXT NOT NULL DEFAULT 'new', reason TEXT, grade TEXT, callme_at TEXT)"
  ]) await DB.prepare(sql).run();
  const run = (sql, ...b) => DB.prepare(sql).bind(...b).run();
  await (await import('../src/leadmail.js')).ensureLeadMail(env);
  await run("INSERT INTO app_clients (client_id, business, owner_first, tier) VALUES ('sinclair', 'Sinclair <b>Plumbing</b>', 'Dana', 'Growth'), ('demo-plumbing', 'Demo Plumbing', '', 'Pro'), ('always-open', 'Always Open', '', '')");
  await run("INSERT INTO billing (client_id, plan, status, created, email, owner, phone, town) VALUES ('sinclair', 'Growth', 'active', '2026-10-20T15:00:00Z', 'dana@sinclair.example', 'Dana Sinclair', '4785550142', 'Eatonton, GA')");
  await run("INSERT INTO app_messages (client_id, at, by, text, dir, notified) VALUES ('sinclair', ?1, 'Dana', 'Can Max say we do <b>tankless</b> installs?', 'in', 1)", iso(NOW - 3 * H));
  await run("INSERT INTO app_messages (client_id, at, by, text, dir, hq_synced) VALUES ('sinclair', ?1, ?2, 'Got it, Dana. Chris will reply by 6 PM today.', 'out', 1)", iso(NOW - 3 * H + 1000), AUTO_BY);
  await run("INSERT INTO leads (at, name, email, phone, business, town, type, plan, notes, origin, status) VALUES (?1, 'Pat Moss', 'pat@moss.example', '4785550177', 'Moss Roofing', 'Milledgeville, GA', 'Contractor or trade', 'Growth', 'We miss calls when we are up on a roof.', 'https://alwaysopenoffice.com', 'new')", iso(NOW - 2 * H));
  await run("INSERT INTO leads (at, name, email, phone, business, origin, status) VALUES (?1, 'Lee Ash', 'lee@ash.example', '4785550190', 'Ash Salon', 'https://alwaysopenoffice.com', 'talking')", iso(NOW - 50 * H));
  return { DB, env };
}
const get = async (env, path, headers) => { const r = new Request('https://alwaysopenoffice.com' + path, { headers: headers || {} }); return B.handleOpsBoard(r, env, new URL(r.url)); };
const post = async (env, path, body) => { const r = new Request('https://alwaysopenoffice.com' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return B.handleOpsBoard(r, env, new URL(r.url)); };
// a state like hqState's, for the card builder on its own
const state = o => Object.assign({ now: NOW, waiting: [], leads: [], clients: [], post: [], todo: [], off: [], googleOn: false }, o);

test('the page opens only with the ops key, the board link or the board cookie, and is routed', async () => {
  const { env } = await world();
  assert.equal((await get(env, '/ops/easy')).status, 404, 'no link: the page does not admit it exists');
  const t = await B.boardToken(env);
  const res = await get(env, '/ops/easy?t=' + t);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('set-cookie') || '', /^aob=/);
  assert.equal((await get(env, '/ops/easy', { cookie: (res.headers.get('set-cookie') || '').split(';')[0] })).status, 200, 'the home-screen icon keeps working on that phone');
  assert.equal((await post(env, '/ops/easy/draft', { kind: 'reply', id: 'sinclair' })).status, 403, 'drafts need the link too');
  const index = (await import('node:fs')).readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  for (const p of ['/ops/easy', '/ops/easy/draft']) assert.ok(index.includes("path === '" + p + "'"), p + ' is routed to the board');
  assert.match(await B.easyLink(env), /^https:\/\/alwaysopenoffice\.com\/ops\/easy\?t=[0-9]{8}[0-9a-f]{32}&go$/);
});

test('one big button, a count and the time it takes, then one card at a time in the order worth doing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });   // the message in world() is dated then: on the real clock this began failing a month later
  const { env } = await world();
  const html = await (await get(env, '/ops/easy?t=' + await B.boardToken(env))).text();
  // (this test worker has no email, texting or phone settings, so its own checks fail: those are cards too, as live)
  const order = [...html.matchAll(/data-card="\d+" data-mins="(\d+)" data-key="([^"]+)"/g)].map(m => [m[2], +m[1]]);
  const keys = order.map(o => o[0]), mins = order.reduce((a, o) => a + o[1], 0);
  assert.match(html, new RegExp('<button type="button" class="easy" data-act="start"><b>EASY</b><small>' + keys.length + ' things · about ' + mins + ' minutes</small>'));
  assert.match(html, /<li>1 client to answer<\/li><li>2 calls to make<\/li>/);
  const at = k => keys.indexOf(k), urgent = [...html.matchAll(/data-key="([^"]+)"[^>]*hidden><div class="bar">[\s\S]*?<span class="tag( hot)?">/g)].filter(m => m[2]).map(m => m[1]);
  assert.ok(urgent.length && urgent.every(k => at(k) < at('reply:sinclair')), 'what is badly broken comes first');
  assert.ok(at('reply:sinclair') < at('lead:1') && at('lead:1') < at('todo:signup:sinclair') && at('todo:signup:sinclair') < at('lead:2'), 'then the client who wrote, the new lead, the to-dos, the one already talking: ' + keys.join(', '));
  assert.ok(keys.slice(at('lead:2') + 1).every(k => k.startsWith('fix:')), 'and last the smaller things that are off');
  assert.match(html, /<h1>Call Dana at Sinclair &lt;b&gt;Plumbing&lt;\/b&gt;<\/h1>/, 'a new signup: the welcome call, by the business name');
  assert.ok(!html.includes('<b>tankless</b>') && html.includes('&lt;b&gt;tankless&lt;/b&gt;'), 'their words are text, never markup');
  assert.ok(!html.includes('Sinclair <b>Plumbing</b>'));
  // the reply card: what was done, his part, the box and the one button
  assert.match(html, /<h2>Done for you<\/h2><ul><li>Read Dana’s message<\/li><li class="wait" data-drafted>Writing your answer…<\/li>/);
  assert.match(html, /<h2>Your part<\/h2><ol><li>Read my answer in the box\. Change any word you want\.<\/li><li>Tap Send it\./);
  assert.match(html, /<textarea id="d-sinclair" maxlength="1000" data-reply="sinclair"/);
  assert.match(html, /<button type="button" class="big" data-act="send" data-client="sinclair">Send it<\/button>/);
  // the call: the number on the button, the script on the card, and how it went
  assert.match(html, /<a class="big" href="tel:\+14785550177" data-act="dial">Call Pat now<\/a>/);
  assert.match(html, /You filled out the form on our website, so I’m calling you back\./);
  assert.match(html, /What they told us: “We miss calls when we are up on a roof\.”/);
  assert.match(html, /data-act="lead" data-id="1" data-s="talking">Interested<\/button>.*data-s="won">Signed up<\/button>.*data-s="lost">Not interested<\/button>.*data-act="next" data-flash="Try later">No answer<\/button>/s);
  assert.match(html, /Follow up with Lee Ash/);
  // the page's script is valid on its own (the deploy's bundler adds __name calls; the shim is there for them)
  const js = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  assert.doesNotThrow(() => new Function(js));
  assert.ok(js.startsWith('var __name = function (f) { return f; };'));
  // the home-screen app
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="Easy">/);
});

test('nothing waiting: the button says ALL CLEAR in green', () => {
  const html = E.easyHtml(state({}), 'tok');
  assert.match(html, /class="easy clear" data-act="again"><b>ALL CLEAR<\/b><small>Nothing needs you\. Tap to check again\.<\/small>/);
  assert.ok(!/data-card=/.test(html));
  assert.equal(E.easySummary([]).label, 'Nothing needs you');
});

test('Google: one tap when the site can post, the copy-and-open steps when it cannot', () => {
  const it = { id: 'r1', business: 'Sinclair Plumbing', kind: 'reply', title: 'Tom R', review: 'Fast and fair.', stars: 5, words: 'Thanks, Tom!', approvedAt: iso(NOW - H), by: 'Dana', link: 'https://search.google.com/local/reviews?placeid=ChIJabcdefghij' };
  const [byHand] = E.easyTasks(state({ post: [it] }));
  assert.equal(byHand.kind, 'google');
  assert.deepEqual(byHand.did, ['The owner approved these words', 'Put the words on the button, so one tap copies them', 'Found their Google reviews page']);
  assert.equal(byHand.steps[1], 'On Google, find the review from Tom R and tap Reply.');
  assert.match(byHand.act, /data-act="copyopen" data-copy="Thanks, Tom!">Copy the words and open Google<\/a><button type="button" class="mid wide" data-act="posted" data-id="r1">I posted it<\/button>/);
  const [api] = E.easyTasks(state({ post: [it], googleOn: true }));
  assert.deepEqual(api.steps, ['Tap Post it for me. That’s it.']);
  assert.match(api.act, /data-act="postapi" data-id="r1">Post it for me</);
});

test('something off: Claude gets the message written, a page goes on the button, a wait is said plainly', () => {
  const [crash, twilio, db] = E.easyTasks(state({ off: [
    { key: 'err:/app', title: 'A page crashed: /app', what: 'It threw 3 times.', doThis: 'Tell Claude: “the /app page on Always Open is crashing, fix it.”' },
    { title: 'Twilio is almost out of money', what: 'It has $3.10.', doThis: 'At twilio.com open Billing and add money, or turn on Auto recharge there so it never runs dry.', urgent: true },
    { title: 'Always Open\'s database stopped answering', what: 'Nothing can be saved.', detail: 'timeout', doThis: 'Nothing yet. Cloudflare usually fixes it within minutes. If you get this again in an hour, Tell Claude: "Always Open\'s database is down."' }
  ] }));
  // urgent first
  assert.equal(crash.title, 'Twilio is almost out of money');
  assert.equal(crash.tag, 'Fix this first');
  assert.match(crash.act, /href="https:\/\/console\.twilio\.com\/[^"]+" target="_blank" rel="noopener" data-act="open">Open Twilio<\/a>/);
  assert.match(crash.act, /data-act="next" data-flash="Done">Done</, 'a live check has no key: Done only moves on');
  // the crashed page: the message for Claude, on the clipboard and in the link
  assert.equal(twilio.title, 'A page crashed: /app');
  assert.deepEqual(twilio.did, ['Wrote the message for Claude, with what the check saw']);
  assert.match(twilio.act, /href="https:\/\/claude\.ai\/new\?q=the%20%2Fapp%20page%20on%20Always%20Open%20is%20crashing%2C%20fix%20it\.%0A%0A\(From%20Always%20Open%20HQ%3A%20A%20page%20crashed/);
  assert.match(twilio.act, /data-act="done" data-k="err:\/app">Sent it to Claude</);
  // the wait: the plain part is the step, Claude is there if it keeps happening
  assert.equal(db.steps[0], 'Nothing yet. Cloudflare usually fixes it within minutes.');
  assert.match(db.body, /If it keeps happening: the message for Claude/);
  assert.equal(E.claudeAsk('Nothing if this is the only one. If it keeps coming, Tell Claude: "x keeps crashing."'), 'x keeps crashing.');
  assert.equal(E.claudeAsk('Tell Claude: "check the "health:send-mail" alert."'), 'check the "health:send-mail" alert.', 'quotes inside the message stay in it');
  const [odd] = E.easyTasks(state({ off: [{ title: 'Something in Always Open needs a look', what: 'x', doThis: 'Tell Claude: "check the "health:send-mail" alert."' }] }));
  assert.deepEqual(odd.did, ['Wrote the message for Claude, with what the check saw']);
});

test('to-dos: a client to call gets the number and the words; a link goes on the button', () => {
  const s = state({
    clients: [{ id: 'sinclair', business: 'Sinclair Plumbing', first: 'Dana', bill: { owner: 'Dana Sinclair', phone: '4785550142' } }],
    todo: [
      { key: 'drift:sinclair:2026-11-30', group: 'Clients going quiet: call them', title: 'Sinclair Plumbing', detail: 'No calls in 9 days; app not opened in 12 days.' },
      { key: 'gbp-connect', group: 'One tap so the worker can watch Google', title: 'Connect Always Open’s Google account', detail: 'Open https://alwaysopenoffice.com/google/gbp-hq?t=abc and sign in as hello@alwaysopenoffice.com (the account clients invite as Manager). The worker then checks every hour.' },
      { key: 'referral:4', group: 'Referral credits to give', title: 'Oak Builders', detail: 'Sent us Moss Roofing. Check they have paid three months, then give Oak Builders one free month. Tick Done once it is applied' }
    ]
  });
  const [drift, link, ref] = E.easyTasks(s);
  assert.equal(drift.title, 'Call Dana at Sinclair Plumbing');
  assert.match(drift.act, /href="tel:\+14785550142" data-act="dial">Call Dana now/);
  assert.match(drift.body, /Hi Dana, it’s Chris with Always Open\. Just checking in\./);
  assert.match(drift.act, /data-act="done" data-k="drift:sinclair:2026-11-30">I called them/);
  assert.match(link.act, /<a class="big" href="https:\/\/alwaysopenoffice\.com\/google\/gbp-hq\?t=abc" target="_blank" rel="noopener" data-act="open">Open it<\/a>/);
  assert.equal(link.steps[0], 'Tap Open it below and sign in as hello@alwaysopenoffice.com (the account clients invite as Manager).');
  assert.equal(link.steps.at(-1), 'Come back here and tap Done.');
  assert.deepEqual(ref.steps, ['Sent us Moss Roofing.', 'Check they have paid three months, then give Oak Builders one free month.', 'Tick Done once it is applied.', 'Then tap Done.']);
  assert.match(ref.act, /class="big" data-act="done" data-k="referral:4">Done</);
});

test('the answer is written ahead by Claude, kept, and handed on; with no Claude a plain starter', async () => {
  const { env } = await world();
  const t = await B.boardToken(env);
  // no key: a starter, never an error
  let r = await (await post(env, '/ops/easy/draft', { t, kind: 'reply', id: 'sinclair' })).json();
  assert.deepEqual(r, { ok: true, reply: 'Thanks, Dana. Got your message and I’m on it. I’ll get right back to you.', todo: '', source: 'starter' });
  // with Claude: the conversation and the facts go in, the reply and the change come out, and it is kept
  env.ANTHROPIC_API_KEY = 'sk-test';
  const asked = [];
  const fake = async (u, init) => { asked.push(JSON.parse(init.body)); return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Here you go:\n{"reply": "Yes, Dana. I’ll add tankless installs to what Max says today.", "todo": "Add tankless water heater installs to Sinclair Plumbing’s services so Max mentions them."}' }] }), { status: 200 }); };
  r = await E.easyDraft(env, { kind: 'reply', id: 'sinclair' }, fake);
  assert.deepEqual(r, { ok: true, reply: 'Yes, Dana. I’ll add tankless installs to what Max says today.', todo: 'Add tankless water heater installs to Sinclair Plumbing’s services so Max mentions them.', source: 'claude' });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].model, 'claude-sonnet-5-5');
  assert.match(asked[0].messages[0].content, /Dana: Can Max say we do <b>tankless<\/b> installs\?/);
  assert.match(asked[0].messages[0].content, /Always Open \(automatic\): Got it, Dana\./);
  assert.match(asked[0].messages[0].content, /PRICES: Starter is \$149 a month/);
  assert.match(asked[0].system, /Never make up a price/);
  r = await E.easyDraft(env, { kind: 'reply', id: 'sinclair' }, async () => { throw new Error('asked twice'); });
  assert.equal(r.source, 'claude', 'a reload is free: the same answer, kept');
  // a new message from them: a new answer
  await env.DB.prepare("INSERT INTO app_messages (client_id, at, by, text, dir) VALUES ('sinclair', ?1, 'Dana', 'Also gas lines?', 'in')").bind(iso(NOW)).run();
  r = await E.easyDraft(env, { kind: 'reply', id: 'sinclair' }, async () => new Response('{"error":{"message":"overloaded"}}', { status: 529 }));
  assert.equal(r.source, 'starter', 'Claude down: the starter, so he is never stuck');
  assert.equal((await E.easyDraft(env, { kind: 'reply', id: 'nobody' })).code, 404);
  assert.equal((await E.easyDraft(env, { kind: 'poem', id: 'x' })).code, 400);
});

test('the call script: theirs from Claude when they told us something, the plain one otherwise', async () => {
  const { env } = await world();
  env.ANTHROPIC_API_KEY = 'sk-test';
  const fake = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: '{"opener": "Hi Pat, it’s Chris with Always Open.", "points": ["You said you miss calls up on a roof. Max answers those.", "Ask how many jobs a week come by phone."], "ask": "“Want to try it for a month?”", "voicemail": "Hi Pat, Chris with Always Open. I’ll try you tomorrow."}' }] }), { status: 200 });
  let r = await E.easyDraft(env, { kind: 'call', id: 1 }, fake);
  assert.equal(r.source, 'claude');
  assert.match(r.html, /^<div class="script" data-script><p class="say"><b>Start with<\/b>Hi Pat, it’s Chris with Always Open\.<\/p>/);
  assert.match(r.html, /<li>You said you miss calls up on a roof\. Max answers those\.<\/li>/);
  r = await E.easyDraft(env, { kind: 'call', id: 2 }, async () => { throw new Error('nothing to add, so not asked'); });
  assert.equal(r.source, 'starter');
  assert.match(r.html, /Hi Lee, this is Chris with Always Open\./);
  assert.equal((await E.easyDraft(env, { kind: 'call', id: 99 })).code, 404);
});

test('Always Open HQ opens with the Easy Button on top', async () => {
  const { env } = await world();
  const t = await B.boardToken(env);
  const html = await (await get(env, '/ops/hq?t=' + t)).text();
  const at = html.indexOf('class="ezb"');
  assert.ok(at > 0 && at < html.indexOf('<h2 id="needs">'), 'above everything that needs him');
  assert.match(html, new RegExp('<a class="ezb" href="/ops/easy\\?t=' + t + '"><span class="o">EASY</span><span><b>Easy Button</b><small>\\d+ things · about \\d+ minutes\\. One at a time'));
  assert.match(Q.easyButton(state({}), 'x'), /class="ezb clear".*<b>All clear<\/b>/);
});
