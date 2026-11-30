// The Easy Button (Nov 30, 2026).
// Christopher, on Always Open HQ: "can we make an easy button that shows exactly what i need to do and babies me on how
// to do it but you do most of it for me. i just need simple simple". HQ (opshq.js) shows everything at once, which is
// right for looking and wrong for doing. This page shows ONE thing at a time, in the order worth doing, and each card
// has three parts:
//   Done for you   what the site already did: wrote the client's answer, wrote what to say on the call, copied the
//                  Google words, wrote the message for Claude
//   Your part      one to four baby steps, plain words, numbered
//   one big button that does it (Send it, Post it for me, Call Pat now, Copy it and open Claude, I did it)
// plus "Skip for now". When the list is empty it says so, big and green.
// It reads the same state as HQ (opshq.js hqState), so the two can never disagree, and its buttons use HQ's own
// addresses (/ops/hq/reply, /ops/hq/lead, /ops/hq/post, /ops/post, /ops/done), so nothing new can go wrong there.
//   GET  /ops/easy          the page (ops key, the dated link, or the cookie of a device that opened HQ before)
//   POST /ops/easy/draft    { t, kind: 'reply' | 'call', id }: the answer or the call script, written by Claude, kept
//                           in easy_drafts so a reload never pays for it twice. No key or no answer: a plain starter.
const DAY = 864e5;
const ET = 'America/New_York';
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const J = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const one = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const firstName = s => one(s).split(' ')[0] || '';
const digits = p => { let d = String(p || '').replace(/[^0-9]/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d; };
const phone = p => { const d = digits(p); return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : one(p); };
const telHref = p => { const d = digits(p); return d.length === 10 ? 'tel:+1' + d : ''; };
export function ago(iso, now) {
  const t = Date.parse(iso); if (!t) return '';
  const m = Math.max(0, Math.round((now - t) / 60000));
  if (m < 2) return 'just now';
  if (m < 60) return m + ' min ago';
  if (m < 48 * 60) { const h = Math.round(m / 60); return h + (h === 1 ? ' hour ago' : ' hours ago'); }
  return Math.round(m / 1440) + ' days ago';
}
const plural = (n, a, b) => n + ' ' + (n === 1 ? a : (b || a + 's'));

// The Claude chat link: the message is in the address (claude.ai fills the box with it) and on the clipboard too.
export const claudeLink = msg => 'https://claude.ai/new?q=' + encodeURIComponent(String(msg || '').slice(0, 1500));
// 'Tell Claude: "x"' (plainalerts.js) or 'Tell Claude: “x”' (opshq.js) → x
// It is always the last thing said, and may hold quotes of its own ('Tell Claude: "check the "health:x" alert."').
export function claudeAsk(doThis) {
  const m = /Tell Claude:\s*["“](.*)["”]\.?\s*$/s.exec(String(doThis || ''));
  return m ? m[1].trim() : '';
}
// The pages a fix sends him to, found in its own words, so the big button goes straight there.
const PLACES = [
  [/twilio/i, 'https://console.twilio.com/us1/billing/manage-billing/billing-overview', 'Open Twilio'],
  [/telemarketing\.donotcall\.gov/i, 'https://telemarketing.donotcall.gov/', 'Open the Do Not Call site'],
  [/\bdispute/i, 'https://dashboard.stripe.com/disputes', 'Open Stripe disputes'],
  [/\bstripe\b/i, 'https://dashboard.stripe.com/', 'Open Stripe']
];
const URL_RE = /https?:\/\/[^\s<>"')]+[^\s<>"').,;:!?]/g;

// ---------------------------------------------------------------------------------------------------------------
// The cards. Each is plain data, so the order and the words can be tested without a browser:
//   { key, kind, tag, mins, title, sub, urgent, did: [text | {draft}], steps: [text], body (html), act (html), draft }
// ---------------------------------------------------------------------------------------------------------------
const MINS = { reply: 1, google: 1, googleHand: 2, call: 3, todo: 2, fix: 2 };

function threadHtml(thread) {
  const t = (thread || []).slice(-4);
  if (!t.length) return '';
  return '<div class="th">' + t.map(m => '<div class="m ' + (m.dir === 'out' ? 'out' : 'in') + '"><span>' + esc(m.text) + '</span><small>' +
    esc(m.dir === 'out' ? (/automatic/i.test(m.by || '') ? 'Automatic note' : (m.by || 'You')) : (m.by || 'Client')) + '</small></div>').join('') + '</div>';
}

function replyCard(w, s, now) {
  const c = (s.clients || []).find(x => x.id === w.client) || {};
  const owner = (c.bill && c.bill.owner) || '';
  const first = firstName(c.first || owner);
  const ins = (w.thread || []).filter(m => m.dir !== 'out'), last = ins[ins.length - 1];
  return {
    key: 'reply:' + w.client, kind: 'reply', tag: 'Answer a client', mins: MINS.reply,
    title: w.business + (w.internal ? ' (your own test account)' : '') + ' is waiting on you',
    sub: (first || 'The owner') + ' wrote ' + ago(w.since, now) + '.',
    did: ['Read ' + (first ? first + '’s' : 'their') + ' message', { draft: 'Writing your answer…' }],
    steps: ['Read my answer in the box. Change any word you want.', 'Tap Send it. It shows up in their app and buzzes their phone.'],
    body: threadHtml(w.thread) + '<label class="lab" for="d-' + esc(w.client) + '">Your answer</label>' +
      '<textarea id="d-' + esc(w.client) + '" maxlength="1000" data-reply="' + esc(w.client) + '" placeholder="Writing your answer…"></textarea>' +
      '<div class="after" data-after hidden></div>',
    act: '<button type="button" class="big" data-act="send" data-client="' + esc(w.client) + '">Send it</button>',
    draft: { kind: 'reply', id: w.client, v: last ? last.id : 0 }
  };
}

// What to say on a call back: ready the moment the card shows. Claude's version (with their own notes in it)
// replaces it when it comes back.
export function callScript(l) {
  const who = firstName(l.name) || '';
  const biz = one(l.business);
  const from = /^phone /.test(l.origin || '') ? 'called our line' : (/^letter/.test(l.origin || '') ? 'asked for a call from our letter' : 'filled out the form on our website');
  const points = [];
  if (l.grade) points.push('Their free audit graded ' + (biz || 'the business') + ' a ' + l.grade + '. Ask: “Did you get a chance to look at it?”');
  if (l.plan) points.push('They picked the ' + l.plan + ' plan on the website.');
  const said = one(l.call_summary || l.notes).slice(0, 200);
  if (said) points.push('What they told us: “' + said + (one(l.call_summary || l.notes).length > 200 ? '…' : '') + '”');
  points.push('Ask: “What’s the bigger headache: calls you miss after hours, or calls you miss during the day while you’re on a job?”');
  return {
    opener: 'Hi' + (who ? ' ' + who : '') + ', this is Chris with Always Open. You ' + from + ', so I’m calling you back.',
    points,
    ask: '“Want me to set it up so you can try it for a month? If it isn’t worth it, you don’t pay for it.”',
    voicemail: 'Hi' + (who ? ' ' + who : '') + ', it’s Chris with Always Open, returning your ' + (/^phone /.test(l.origin || '') ? 'call' : 'request') + '. I’ll try you again tomorrow, or just reply to the email we sent you. Talk soon.'
  };
}
export function scriptHtml(sc) {
  return '<div class="script" data-script>' +
    '<p class="say"><b>Start with</b>' + esc(sc.opener) + '</p>' +
    (sc.points && sc.points.length ? '<p class="say"><b>Then</b></p><ul>' + sc.points.map(p => '<li>' + esc(p) + '</li>').join('') + '</ul>' : '') +
    '<p class="say"><b>Close with</b>' + esc(sc.ask) + '</p>' +
    (sc.voicemail ? '<p class="say vm"><b>No answer? Leave this</b>' + esc(sc.voicemail) + '</p>' : '') + '</div>';
}

function leadCard(l, now) {
  const name = one(l.name), biz = one(l.business), who = name || biz || (/^phone /.test(l.origin || '') ? 'the caller' : 'this lead');
  const first = firstName(name) || biz || 'them';
  const src = /^phone /.test(l.origin || '') ? 'Called the sales line' : (/^letter/.test(l.origin || '') ? 'Asked for a call from their letter' : 'Filled in the form');
  const talking = l.status === 'talking';
  const tel = telHref(l.phone), mail = one(l.email);
  const info = [name && biz ? biz : '', l.type, l.town].map(one).filter(Boolean).join(' · ');
  const outcome = (s, t) => '<button type="button" class="mid" data-act="lead" data-id="' + l.id + '" data-s="' + s + '">' + esc(t) + '</button>';
  const main = tel ? '<a class="big" href="' + esc(tel) + '" data-act="dial">Call ' + esc(first) + ' now</a><span class="num">' + esc(phone(l.phone)) + '</span>'
    : (mail ? '<a class="big" href="mailto:' + esc(mail) + '?subject=' + encodeURIComponent('Always Open') + '" data-act="dial">Email ' + esc(first) + '</a><span class="num">' + esc(mail) + '</span>' : '');
  return {
    key: 'lead:' + l.id, kind: 'call', tag: talking ? 'Follow up' : 'Call someone back', mins: MINS.call,
    title: (talking ? 'Follow up with ' : 'Call ') + who + (talking ? '' : ' back'),
    sub: src + ' ' + ago(l.callme_at || l.at, now) + '.' + (info ? ' ' + info + '.' : ''),
    did: ['Pulled up who they are' + (l.grade ? ' and their audit grade' : ''), tel ? 'Put their number on the button' : (mail ? 'Put their email on the button' : 'Looked for a phone number (there isn’t one)'), { draft: 'Wrote what to say (below)', done: true }],
    steps: tel ? ['Tap Call ' + first + ' now. Your phone dials them.', 'Stuck? Read the lines above. No answer? Read the voicemail line.', 'Come back here and tap how it went.']
      : ['Tap the button and send them a short note.', 'Come back here and tap how it went.'],
    body: scriptHtml(callScript(l)),
    act: main + '<p class="how">How did it go?</p><div class="row">' + (talking ? '' : outcome('talking', 'Interested')) + outcome('won', 'Signed up') + outcome('lost', 'Not interested') +
      '<button type="button" class="mid" data-act="next" data-flash="Try later">' + (talking ? 'Still talking' : 'No answer') + '</button></div>',
    draft: { kind: 'call', id: l.id, v: l.status }
  };
}

function googleCard(it, now, apiOn) {
  const st = Math.max(0, Math.min(5, Math.round(+it.stars || 0)));
  const post = it.kind === 'post';
  const from = one(it.title).replace(/\.+$/, '') || 'a customer';
  const body = (!post && it.review ? '<p class="lab">' + (st ? '<span class="stars">' + '★'.repeat(st) + '☆'.repeat(5 - st) + '</span> ' : '') + esc(from) + ' wrote</p><blockquote>' + esc(String(it.review).slice(0, 500)) + (String(it.review).length > 500 ? '…' : '') + '</blockquote>' : '') +
    '<p class="lab">' + (post ? 'The post' : 'The reply') + ', approved' + (it.by ? ' by ' + esc(it.by) : '') + '</p><div class="words">' + esc(it.words) + '</div>';
  const base = { key: 'google:' + it.id, kind: 'google', tag: 'Post on Google', title: it.business + ': ' + (post ? 'a post for Google' : 'a review reply for Google'),
    sub: post ? 'Approved ' + ago(it.approvedAt, now) + '.' : (st ? st + '-star review from ' + from : 'Review from ' + from) + '. Approved ' + ago(it.approvedAt, now) + '.' };
  if (apiOn) return Object.assign(base, { mins: MINS.google, did: ['The owner approved these words', 'Connected to Google, so I can post it myself'], steps: ['Tap Post it for me. That’s it.'],
    body, act: '<button type="button" class="big" data-act="postapi" data-id="' + esc(it.id) + '">Post it for me</button>' });
  return Object.assign(base, {
    mins: MINS.googleHand, did: ['The owner approved these words', 'Put the words on the button, so one tap copies them', /placeid=/.test(it.link || '') ? 'Found their Google reviews page' : 'Lined up the Google search for their page'],
    steps: ['Tap the big button. The words are copied and Google opens.', post ? 'On Google, tap Add update.' : 'On Google, find the review from ' + from + ' and tap Reply.',
      'Press and hold in the box, tap Paste, then tap Post. (If Google asks you to sign in, use hello@alwaysopenoffice.com.)', 'Come back here and tap I posted it.'],
    body, act: '<a class="big" href="' + esc(it.link) + '" target="_blank" rel="noopener" data-act="copyopen" data-copy="' + esc(it.words) + '">Copy the words and open Google</a>' +
      '<button type="button" class="mid wide" data-act="posted" data-id="' + esc(it.id) + '">I posted it</button>'
  });
}

// A to-do from the board (opsboard.js boardItems). Calls get a number and a script; anything with a link gets that
// link on the big button; everything else gets its own sentences as the steps.
function todoCard(x, s) {
  const k = String(x.key || ''), detail = one(x.detail);
  const cid = (/^(drift|pay|signup):([^:]+)/.exec(k) || [])[2];
  const c = (s.clients || []).find(y => y.id === cid) || (s.clients || []).find(y => one(y.business).toLowerCase() === one(x.title).toLowerCase()) || null;
  const b = (c && c.bill) || {};
  const first = firstName(b.owner || (c && c.first)) || '';
  const tel = telHref(b.phone);
  const done = (label, big) => '<button type="button" class="' + (big ? 'big' : 'mid wide') + '" data-act="done" data-k="' + esc(k) + '">' + esc(label) + '</button>';
  const card = { key: 'todo:' + k, kind: 'todo', tag: x.group || 'To do', mins: MINS.todo, title: x.title, sub: '' };
  const callIt = (why, opener, after) => Object.assign(card, {
    title: 'Call ' + (first || 'the owner') + ' at ' + ((c && c.business) || x.title), sub: why,
    did: ['Found ' + (first ? first + '’s' : 'their') + ' number', 'Wrote what to say (below)'],
    steps: ['Tap Call ' + (first || 'them') + ' now.', 'Say the line below, then just listen.', 'Come back here and tap ' + after + '.'],
    body: '<div class="script"><p class="say"><b>Start with</b>' + esc(opener) + '</p></div>',
    act: '<a class="big" href="' + esc(tel) + '" data-act="dial">Call ' + esc(first || 'them') + ' now</a><span class="num">' + esc(phone(b.phone)) + '</span>' + done(after)
  });
  const hi = 'Hi ' + (first || 'there') + ', it’s Chris with Always Open.';
  if (k.startsWith('drift:') && tel) return callIt(detail, hi + ' Just checking in. How’s everything going with Max? Anything you want changed?', 'I called them');
  if (k.startsWith('pay:') && tel) return callIt('Their last payment didn’t go through. Stripe is retrying and emailing them.', hi + ' Quick heads up: your last payment didn’t go through. Stripe sent you an email with a link to update the card. Want me to stay on while you do it?', 'I called them');
  if (k.startsWith('signup:') && tel) return callIt(detail, hi + ' Welcome aboard! I wanted to make sure you got your app link and ask if you have any questions.', 'I welcomed them');
  // the board's own sentences are the steps, with the first link pulled onto the big button
  const urls = detail.match(URL_RE) || [];
  const steps = detail.replace(URL_RE, m => (m === urls[0] ? 'the link' : m)).split(/(?<=[.!?])\s+(?=[A-Z])/).map(one).filter(Boolean)
    .map(t => t.replace(/^Open the link( on your phone)?/i, 'Tap Open it below').replace(/[.]?$/, '.')).slice(0, 3);
  if (urls.length) return Object.assign(card, {
    did: ['Put the page on the big button'],
    steps: (steps.length ? steps : ['Tap Open it below and do what the page asks.']).concat(['Come back here and tap Done.']),
    act: '<a class="big" href="' + esc(urls[0]) + '" target="_blank" rel="noopener" data-act="open">Open it</a>' + done('Done')
  });
  return Object.assign(card, {
    did: ['Pulled up what this is about'],
    steps: (steps.length ? steps : ['Read it and take care of it.']).concat(['Then tap Done.']),
    act: done('Done', true)
  });
}

// Something that is off (opshq.js gather: failing checks, a crashed page, a low Twilio balance).
function fixCard(x) {
  const ask = claudeAsk(x.doThis);
  const place = PLACES.find(([re]) => re.test(x.doThis || '') || re.test(x.title || ''));
  const msg = ask ? ask + '\n\n(From Always Open HQ: ' + one(x.title) + '. ' + one(x.what) + (x.detail ? ' The check said: ' + one(x.detail).slice(0, 300) : '') + ')' : '';
  // a check with a key can be put away; a live check stays until it passes, so its button only moves on
  const next = (label, big) => x.key ? '<button type="button" class="' + (big ? 'big' : 'mid wide') + '" data-act="done" data-k="' + esc(x.key) + '">' + esc(label) + '</button>'
    : '<button type="button" class="' + (big ? 'big' : 'mid wide') + '" data-act="next" data-flash="Done">' + esc(label) + '</button>';
  const toClaude = (cls) => '<a class="' + cls + '" href="' + esc(claudeLink(msg)) + '" target="_blank" rel="noopener" data-act="copyopen" data-copy="' + esc(msg) + '">Copy it and open Claude</a>';
  const card = { key: 'fix:' + (x.key || x.title), kind: 'fix', tag: x.urgent ? 'Fix this first' : 'Something is off', urgent: !!x.urgent, mins: MINS.fix, title: x.title, sub: one(x.what) };
  // "Nothing yet ... If it keeps coming, Tell Claude: ..." → the plain part is the step, the Claude part a button
  const plain = one(String(x.doThis || '').replace(/[^.]*Tell Claude:\s*["“].*["”]\.?\s*$/s, '').replace(/,\s*$/, '.'));
  if (ask && !plain) return Object.assign(card, {
    did: ['Wrote the message for Claude, with what the check saw'],
    steps: ['Tap the big button. Claude opens with the message already typed. (It’s on your clipboard too, if the box is empty: press and hold, Paste.)', 'Tap Send in Claude. Claude takes it from there.', 'Come back here and tap Sent it to Claude.'],
    body: '<p class="lab">The message for Claude</p><div class="words">' + esc(msg) + '</div>',
    act: toClaude('big') + next('Sent it to Claude')
  });
  return Object.assign(card, {
    did: [place ? 'Put the right page on the big button' : 'Worked out what to do', ask ? 'Wrote the message for Claude, in case you need it' : ''].filter(Boolean),
    steps: [plain || one(x.doThis) || 'Take a look.'].concat(place ? ['Come back here and tap Done.'] : ['Then tap Done.']),
    body: (x.detail ? '<p class="lab">What the check said</p><div class="words">' + esc(one(x.detail).slice(0, 400)) + '</div>' : '') +
      (ask ? '<details class="also"><summary>If it keeps happening: the message for Claude</summary><div class="words">' + esc(msg) + '</div>' + toClaude('mid wide') + '</details>' : ''),
    act: (place ? '<a class="big" href="' + esc(place[1]) + '" target="_blank" rel="noopener" data-act="open">' + esc(place[2]) + '</a>' : '') + next('Done', !place)
  });
}

// Every card, in the order worth doing: what is broken badly, clients who wrote, new people to call back, Google,
// the week's to-dos, people already being talked to, and the smaller things that are off.
export function easyTasks(s) {
  const now = s.now || Date.now();
  const open = (s.leads || []).filter(l => !l.test && (l.status === 'new' || l.status === 'letter' || l.status === 'talking'));
  const fresh = open.filter(l => l.status !== 'talking').sort((a, b) => Date.parse(a.callme_at || a.at) - Date.parse(b.callme_at || b.at));
  const talking = open.filter(l => l.status === 'talking');
  const off = s.off || [];
  const waiting = (s.waiting || []).slice().sort((a, b) => (+!!a.internal) - (+!!b.internal));
  return [].concat(
    off.filter(x => x.urgent).map(fixCard),
    waiting.map(w => replyCard(w, s, now)),
    fresh.map(l => leadCard(l, now)),
    (s.post || []).map(it => googleCard(it, now, !!s.googleOn)),
    (s.todo || []).map(x => todoCard(x, s)),
    talking.map(l => leadCard(l, now)),
    off.filter(x => !x.urgent).map(fixCard)
  );
}
const PEEK = [['reply', 'client to answer', 'clients to answer'], ['call', 'call to make', 'calls to make'], ['google', 'Google post', 'Google posts'], ['todo', 'to-do', 'to-dos'], ['fix', 'thing to fix', 'things to fix']];
export function easySummary(tasks) {
  const mins = tasks.reduce((a, t) => a + t.mins, 0);
  const lines = PEEK.map(([k, a, b]) => { const n = tasks.filter(t => t.kind === k).length; return n ? plural(n, a, b) : ''; }).filter(Boolean);
  return { n: tasks.length, mins, lines, label: tasks.length ? plural(tasks.length, 'thing') + ' · about ' + plural(Math.max(1, mins), 'minute') : 'Nothing needs you' };
}

// ---------------------------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------------------------
const CSS = ':root{color-scheme:dark;--bg:#0B0E15;--card:#151A26;--card2:#1B2232;--ink:#F2F4F8;--mute:#A3ACBF;--line:#283149;--sign:#FF5A4D;--glow:#FF6A5E;--ok:#3BE39B;--okd:#0E3B2A;--warn:#FFC15E}' +
  '*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;-webkit-text-size-adjust:100%}body{overflow-x:hidden}' +
  'main{max-width:560px;margin:0 auto;padding:max(14px,env(safe-area-inset-top)) 18px calc(28px + env(safe-area-inset-bottom));min-height:100vh;min-height:100dvh;display:flex;flex-direction:column}' +
  'a{color:inherit}.top{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--mute);letter-spacing:.04em}.top b{color:var(--ink);font-weight:700;letter-spacing:.12em}.top a{color:var(--mute)}' +
  // the landing: one big glowing button
  '.home{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:22px;padding:24px 0}' +
  '.easy{position:relative;width:min(74vw,290px);aspect-ratio:1;border-radius:50%;border:3px solid var(--glow);background:radial-gradient(circle at 50% 38%,#3A1512 0%,#1A0B0A 62%,#120707 100%);color:#fff;cursor:pointer;' +
  'box-shadow:0 0 18px rgba(255,90,77,.75),0 0 60px rgba(255,90,77,.45),inset 0 0 30px rgba(255,90,77,.35);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;font:inherit;-webkit-tap-highlight-color:transparent}' +
  '.easy::after{content:"";position:absolute;inset:-18%;z-index:-1;border-radius:50%;background:radial-gradient(closest-side,rgba(255,90,77,0) 66%,rgba(255,90,77,.5) 75%,rgba(255,90,77,0) 100%);opacity:0;animation:pulse 2.6s ease-in-out infinite;pointer-events:none}' +
  '.easy b{font-size:clamp(46px,15vw,64px);letter-spacing:.14em;font-weight:800;text-shadow:0 0 10px var(--glow),0 0 26px var(--glow);padding-left:.14em}.easy small{font-size:15px;color:#FFD9D5;max-width:80%}' +
  '.easy:active{transform:scale(.97)}.easy.clear{border-color:var(--ok);background:radial-gradient(circle at 50% 38%,#0F3A2A 0%,#08190F 70%);box-shadow:0 0 18px rgba(59,227,155,.7),0 0 60px rgba(59,227,155,.35),inset 0 0 30px rgba(59,227,155,.3)}.easy.clear b{font-size:clamp(34px,11vw,46px);text-shadow:0 0 10px var(--ok),0 0 26px var(--ok)}.easy.clear small{color:#CFF7E6}' +
  '@keyframes pulse{0%,100%{opacity:0}50%{opacity:1}}.easy.clear::after{display:none}@media (prefers-reduced-motion:reduce){.easy::after{animation:none}}' +
  '.peek{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;justify-content:center;gap:8px}.peek li{padding:6px 12px;border:1px solid var(--line);border-radius:99px;font-size:14.5px;color:var(--ink);background:var(--card)}' +
  '.hint{color:var(--mute);font-size:14.5px;margin:0;max-width:340px}.tip{font-size:13px;color:var(--mute);border:1px dashed var(--line);border-radius:12px;padding:10px 12px;max-width:360px}' +
  // a card
  '.card{flex:1;display:flex;flex-direction:column;gap:14px;padding-top:12px;animation:in .25s ease-out}@keyframes in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}' +
  '.bar{display:flex;align-items:center;gap:10px}.bar .of{font-size:14px;color:var(--mute);white-space:nowrap}.track{flex:1;height:6px;border-radius:9px;background:var(--line);overflow:hidden}.track i{display:block;height:100%;background:var(--glow);box-shadow:0 0 10px var(--glow);border-radius:9px;transition:width .3s}' +
  '.x{width:44px;height:44px;border-radius:50%;border:1px solid var(--line);background:var(--card);color:var(--mute);font-size:20px;cursor:pointer;flex:none}' +
  '.tag{display:inline-block;align-self:flex-start;font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--glow);border:1px solid rgba(255,106,94,.5);border-radius:99px;padding:3px 10px}.tag.hot{color:#fff;background:var(--sign);border-color:var(--sign)}' +
  'h1{font-size:26px;line-height:1.2;margin:0;font-weight:750}.sub{margin:-6px 0 0;color:var(--mute);font-size:15.5px}' +
  '.box{border:1px solid var(--line);border-radius:16px;background:var(--card);padding:12px 14px}.box h2{margin:0 0 6px;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--mute);font-weight:700}' +
  '.did ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}.did li{display:flex;gap:10px;align-items:flex-start;font-size:15.5px}.did li::before{content:"✓";flex:none;width:22px;height:22px;border-radius:50%;background:var(--okd);color:var(--ok);font-weight:800;font-size:13px;display:inline-flex;align-items:center;justify-content:center;margin-top:1px}' +
  '.did li.wait::before{content:"";border:2px solid var(--line);border-top-color:var(--ok);background:transparent;animation:spin .9s linear infinite;box-sizing:border-box}@keyframes spin{to{transform:rotate(360deg)}}.did li.miss::before{content:"!";background:#3A2A0A;color:var(--warn)}' +
  '.you ol{margin:0;padding:0;list-style:none;counter-reset:s;display:grid;gap:10px}.you li{counter-increment:s;display:flex;gap:12px;align-items:flex-start;font-size:17px}.you li::before{content:counter(s);flex:none;width:30px;height:30px;border-radius:50%;background:var(--glow);color:#1A0B0A;font-weight:800;display:inline-flex;align-items:center;justify-content:center;box-shadow:0 0 10px rgba(255,106,94,.6)}' +
  '.th{display:grid;gap:6px;margin-bottom:10px}.m{max-width:88%;padding:8px 12px;border-radius:16px;font-size:15.5px;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--card2);border:1px solid var(--line)}.m.out{justify-self:end;background:transparent}.m small{display:block;color:var(--mute);font-size:12px;margin-top:2px}' +
  '.lab{display:block;margin:4px 0 6px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--mute);font-weight:700}.stars{color:var(--warn);letter-spacing:1px}' +
  'blockquote{margin:0 0 10px;padding:10px 12px;border-left:3px solid var(--line);color:var(--ink);font-size:15.5px;overflow-wrap:anywhere}' +
  '.words{padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--card2);white-space:pre-wrap;overflow-wrap:anywhere;font-size:15.5px;-webkit-user-select:all;user-select:all}' +
  'textarea{width:100%;min-height:150px;font:inherit;font-size:17px;padding:12px;border-radius:12px;border:1px solid var(--glow);background:var(--card2);color:var(--ink);box-shadow:0 0 0 3px rgba(255,106,94,.12)}textarea:focus{outline:none;box-shadow:0 0 0 3px rgba(255,106,94,.35)}' +
  '.after{margin-top:10px;padding:12px;border-radius:12px;border:1px solid var(--warn);background:#241C0B;font-size:15px}.after b{display:block;color:var(--warn)}' +
  '.script .say{margin:0 0 8px}.script .say b{display:block;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--mute)}.script ul{margin:0 0 8px;padding-left:20px}.script li{margin:4px 0}.script .vm{color:var(--mute);font-size:15px}' +
  'details.also{margin-top:10px}details.also summary{cursor:pointer;color:var(--mute);font-size:15px;min-height:40px;display:flex;align-items:center}details.also .words{margin:6px 0 8px}' +
  // the buttons: one big one, then the small ones
  '.acts{display:grid;gap:10px;margin-top:auto;padding-top:6px}' +
  '.big{display:flex;align-items:center;justify-content:center;text-align:center;min-height:62px;width:100%;padding:14px 18px;border-radius:16px;border:0;background:var(--sign);color:#fff;font:inherit;font-size:20px;font-weight:800;letter-spacing:.02em;text-decoration:none;cursor:pointer;box-shadow:0 0 22px rgba(255,90,77,.55);-webkit-tap-highlight-color:transparent}.big:active{transform:scale(.985)}' +
  '.mid{display:flex;align-items:center;justify-content:center;text-align:center;min-height:52px;padding:10px 14px;border-radius:14px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:inherit;font-weight:700;text-decoration:none;cursor:pointer}.mid.wide{width:100%}' +
  'button[disabled],a.off{opacity:.55;pointer-events:none}.num{text-align:center;color:var(--mute);font-size:14px;margin-top:-4px}.how{margin:8px 0 0;font-weight:700;text-align:center}.row{display:grid;grid-template-columns:1fr 1fr;gap:8px}' +
  '.said{text-align:center;color:var(--mute);font-size:15px;min-height:20px;margin:0}.skip{background:none;border:0;color:var(--mute);font:inherit;font-size:15.5px;text-decoration:underline;min-height:44px;cursor:pointer;align-self:center}' +
  // the check that flashes when one is done, and the end
  '.flash{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(11,14,21,.82);z-index:9;animation:in .15s ease-out}.flash span{font-size:30px;font-weight:800;color:var(--ok);text-shadow:0 0 18px var(--ok);display:flex;flex-direction:column;align-items:center;gap:10px}.flash span::before{content:"✓";width:96px;height:96px;border-radius:50%;border:3px solid var(--ok);display:flex;align-items:center;justify-content:center;font-size:52px;box-shadow:0 0 30px rgba(59,227,155,.6)}' +
  '.end{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px}.end h1{font-size:30px}.end p{color:var(--mute);margin:0}.end .acts{width:100%;margin-top:14px}' +
  ':focus-visible{outline:2px solid #fff;outline-offset:2px}[hidden]{display:none!important}';

function didHtml(did) {
  return '<ul>' + did.map(d => typeof d === 'string' ? '<li>' + esc(d) + '</li>' : '<li class="' + (d.done ? '' : 'wait') + '" data-drafted>' + esc(d.draft) + '</li>').join('') + '</ul>';
}
function cardHtml(t, i, n) {
  return '<section class="card" data-card="' + i + '" data-mins="' + t.mins + '" data-key="' + esc(t.key) + '"' + (t.draft ? ' data-dk="' + esc(t.draft.kind) + '" data-did="' + esc(t.draft.id) + '"' : '') + ' hidden>' +
    '<div class="bar"><span class="of" data-of>' + (i + 1) + ' of ' + n + '</span><span class="track"><i data-track style="width:' + Math.round(100 * i / n) + '%"></i></span><button type="button" class="x" data-act="home" aria-label="Back to the Easy Button">✕</button></div>' +
    '<span class="tag' + (t.urgent ? ' hot' : '') + '">' + esc(t.tag) + ' · about ' + plural(t.mins, 'min') + '</span>' +
    '<h1>' + esc(t.title) + '</h1>' + (t.sub ? '<p class="sub">' + esc(t.sub) + '</p>' : '') +
    (t.did && t.did.length ? '<div class="box did"><h2>Done for you</h2>' + didHtml(t.did) + '</div>' : '') +
    (t.body ? '<div class="box">' + t.body + '</div>' : '') +
    '<div class="box you"><h2>Your part</h2><ol>' + t.steps.map(x => '<li>' + esc(x) + '</li>').join('') + '</ol></div>' +
    '<div class="acts">' + t.act + '<p class="said" role="status" data-said></p></div>' +
    '<button type="button" class="skip" data-act="skip">Skip for now</button></section>';
}

export function easyHtml(s, tok, tasks) {
  tasks = tasks || easyTasks(s);
  const sum = easySummary(tasks), n = tasks.length, T = esc(tok || '');
  const asOf = new Date(s.now || Date.now()).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: ET });
  const hq = '/ops/hq?t=' + T;
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
    '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><meta name="theme-color" content="#0B0E15">' +
    // on the iPhone home screen it is its own app called Easy
    '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="Easy">' +
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png"><title>' + (n ? '(' + n + ') ' : '') + 'Easy Button · Always Open</title><style>' + CSS + '</style></head><body><main>' +
    '<div class="top"><b>ALWAYS OPEN</b><span>' + esc(asOf) + ' ET · <a href="' + hq + '">Full HQ</a></span></div>' +
    '<div class="home" data-home>' +
      '<button type="button" class="easy' + (n ? '' : ' clear') + '" data-act="' + (n ? 'start' : 'again') + '"><b>' + (n ? 'EASY' : 'ALL CLEAR') + '</b><small>' + esc(n ? sum.label : 'Nothing needs you. Tap to check again.') + '</small></button>' +
      (n ? '<ul class="peek">' + sum.lines.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul><p class="hint">Tap it. I’ll show you one thing at a time, what I already did, and exactly what to tap.</p>'
        : '<p class="hint">Clients, call-backs, Google, to-dos and anything broken are all checked. When something comes in, it shows up here.</p>') +
      '<p class="tip" data-tip hidden>Make this an app: tap the Share button below, then <b>Add to Home Screen</b>. The Easy Button gets its own icon.</p>' +
    '</div>' +
    tasks.map((t, i) => cardHtml(t, i, n)).join('') +
    '<div class="end" data-end hidden><div class="flash" style="position:static;background:none;animation:none"><span data-endtag>All done</span></div><h1 data-endh>Nothing else needs you.</h1><p data-endp>Go enjoy the rest of your day.</p>' +
      '<div class="acts"><button type="button" class="mid wide" data-act="back" hidden>Go back to the ones you skipped</button><button type="button" class="big" data-act="again">Check again</button><a class="mid wide" href="' + hq + '">Open the full HQ</a></div></div>' +
    '<script>var __name = function (f) { return f; };(' + easyClient.toString() + ')(' + JSON.stringify(tok || '') + ',' + n + ');</script></main></body></html>';
}

// What runs in the page. It stands alone (it is sent as text), so it uses nothing from this file.
//   queue: the cards still to do, in order (the first is the one showing)   skipped: the ones he passed over
function easyClient(T, N) {
  var cards = [].slice.call(document.querySelectorAll('[data-card]')), home = document.querySelector('[data-home]'), end = document.querySelector('[data-end]');
  var queue = cards.map(function (c, i) { return i; }), skipped = [], done = 0, drafts = {};
  function post(u, b) { b.t = T; return fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(function (r) { return r.json().catch(function () { return { ok: false }; }); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hideAll() { home.hidden = true; end.hidden = true; cards.forEach(function (c) { c.hidden = true; }); }
  function show(i) {
    hideAll(); var c = cards[i], total = done + queue.length;
    c.querySelector('[data-of]').textContent = (done + 1) + ' of ' + total; c.querySelector('[data-track]').style.width = Math.round(100 * done / Math.max(1, total)) + '%';
    c.hidden = false; window.scrollTo(0, 0); draft(c);
    // the next one with something to write gets written now, so it is ready when he gets there
    for (var k = 1; k < queue.length; k++) { var nx = cards[queue[k]]; if (nx.dataset.dk) { draft(nx); break; } }
    var h = c.querySelector('h1'); if (h) { h.setAttribute('tabindex', '-1'); try { h.focus({ preventScroll: true }); } catch (e) { /* old browser */ } }
  }
  function goHome() {
    hideAll(); home.hidden = false; window.scrollTo(0, 0);
    var big = home.querySelector('.easy small'), mins = 0;
    queue.forEach(function (i) { mins += +cards[i].dataset.mins || 0; });
    if (big && queue.length) big.textContent = queue.length + (queue.length === 1 ? ' thing left' : ' things left') + ' · about ' + Math.max(1, mins) + (mins === 1 ? ' minute' : ' minutes');
  }
  function finish() {
    hideAll(); end.hidden = false;
    var back = end.querySelector('[data-act="back"]');
    if (skipped.length) {
      end.querySelector('[data-endtag]').textContent = 'Done for now';
      end.querySelector('[data-endh]').textContent = 'That’s everything for now.';
      end.querySelector('[data-endp]').textContent = 'You skipped ' + skipped.length + (skipped.length === 1 ? ' thing. It’s' : ' things. They’re') + ' still here whenever you want.';
      back.hidden = false;
    } else { end.querySelector('[data-endtag]').textContent = 'All done'; end.querySelector('[data-endh]').textContent = 'Nothing else needs you.'; end.querySelector('[data-endp]').textContent = 'Go enjoy the rest of your day.'; back.hidden = true; }
  }
  // the next card, unless every card left is one he skipped
  function next() {
    var fresh = queue.filter(function (i) { return skipped.indexOf(i) < 0; });
    if (!fresh.length) { finish(); return; }
    while (skipped.indexOf(queue[0]) > -1) queue.push(queue.shift());
    show(queue[0]);
  }
  function flash(text, then) { var f = document.createElement('div'); f.className = 'flash'; f.innerHTML = '<span>' + esc(text) + '</span>'; document.body.appendChild(f); setTimeout(function () { f.remove(); then(); }, 750); }
  function complete(text) { queue.shift(); done++; flash(text || 'Done', next); }
  function said(c, t) { var s = c && c.querySelector('[data-said]'); if (s) s.textContent = t || ''; }
  // the answer or the script, written ahead (Claude), once per card
  function draft(c) {
    var kind = c.dataset.dk, id = c.dataset.did; if (!kind || drafts[c.dataset.key]) return; drafts[c.dataset.key] = 1;
    var li = c.querySelector('[data-drafted]'), box = c.querySelector('textarea[data-reply]');
    post('/ops/easy/draft', { kind: kind, id: kind === 'call' ? +id : id }).then(function (j) {
      if (!j || !j.ok) throw new Error('no');
      if (kind === 'reply') {
        if (box && !box.value) box.value = j.reply || '';
        if (li) { li.classList.remove('wait'); if (j.source === 'claude') li.textContent = 'Wrote your answer (in the box)'; else { li.classList.add('miss'); li.textContent = 'Started a short answer. Make it yours.'; } }
        var af = c.querySelector('[data-after]');
        if (af && j.todo) { af.hidden = false; af.dataset.todo = j.todo; af.innerHTML = '<b>Heads up: this answer promises a change.</b>After you tap Send, one more tap hands the change to Claude: ' + esc(j.todo); }
      } else if (kind === 'call' && j.html) {
        var sc = c.querySelector('[data-script]'); if (sc) sc.outerHTML = j.html;
        if (li && j.source === 'claude') li.textContent = 'Wrote what to say, from what they told us (below)';
      }
    }).catch(function () {
      drafts[c.dataset.key] = 0;
      if (kind !== 'reply') return;   // the call script is already on the card
      if (box && !box.value) box.placeholder = 'Type a short answer.';
      if (li) { li.classList.remove('wait'); li.classList.add('miss'); li.textContent = 'Couldn’t write it this time. Type a short answer.'; }
    });
  }
  // the first answers are written while he looks at the big button
  var pre = 0; for (var q = 0; q < cards.length && pre < 2; q++) if (cards[q].dataset.dk === 'reply') { draft(cards[q]); pre++; }

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]'); if (!el) return;
    var act = el.dataset.act, c = el.closest('[data-card]');
    if (act === 'start') { next(); return; }
    if (act === 'again') { location.reload(); return; }
    if (act === 'home') { goHome(); return; }
    if (act === 'back') { skipped = []; next(); return; }
    if (act === 'skip') { var i0 = queue.shift(); queue.push(i0); if (skipped.indexOf(i0) < 0) skipped.push(i0); next(); return; }
    if (act === 'next') { queue.shift(); done++; flash(el.dataset.flash || 'Later', next); return; }
    if (act === 'copyopen') {   // the link opens the page in a new tab; this puts the words on the clipboard first
      try { navigator.clipboard.writeText(el.getAttribute('data-copy')).then(function () { said(c, 'Copied. Paste it there, then come back here.'); }, function () { said(c, 'Press and hold the words above to copy them.'); }); } catch (x) { said(c, 'Press and hold the words above to copy them.'); }
      return;
    }
    if (act === 'dial' || act === 'open') { said(c, act === 'dial' ? 'When you hang up, come back and tap how it went.' : 'When you finish there, come back and tap Done.'); return; }
    e.preventDefault();
    var b = el; if (b.disabled) return;
    function fail(t) { b.disabled = false; said(c, t || 'That didn’t go through. Tap it again.'); }
    if (act === 'send') {
      var box = c.querySelector('textarea[data-reply]'), tx = (box.value || '').trim();
      if (!tx) { said(c, 'Type your answer first (or give me a second to write it).'); box.focus(); return; }
      b.disabled = true; said(c, 'Sending…');
      post('/ops/hq/reply', { client: b.dataset.client, text: tx }).then(function (j) {
        if (!j.ok) return fail(j.error);
        var af = c.querySelector('[data-after]');
        if (af && af.dataset.todo) {   // the answer promised a change: one tap hands it to Claude, then on
          var msg = af.dataset.todo + '\n\n(From Always Open HQ: I just told the client this in their app: "' + tx.slice(0, 400) + '")';
          said(c, 'Sent. It’s in their app. Now hand the change to Claude.');
          b.outerHTML = '<a class="big" href="https://claude.ai/new?q=' + encodeURIComponent(msg) + '" target="_blank" rel="noopener" data-act="copyopen" data-copy="' + esc(msg) + '">Hand the change to Claude</a><button type="button" class="mid wide" data-act="handed">Done, next</button>';
          return;
        }
        complete('Sent');
      }).catch(function () { fail('No connection. Tap it again.'); });
      return;
    }
    if (act === 'handed') { complete('Done'); return; }
    if (act === 'lead') {
      b.disabled = true; said(c, 'Saving…');
      post('/ops/hq/lead', { id: +b.dataset.id, status: b.dataset.s, note: '' }).then(function (j) { if (j.ok) complete(b.dataset.s === 'won' ? 'Signed up!' : 'Saved'); else fail(j.error); }).catch(function () { fail('No connection. Tap it again.'); });
      return;
    }
    if (act === 'postapi') {
      b.disabled = true; said(c, 'Posting on Google…');
      post('/ops/hq/post', { id: b.dataset.id }).then(function (j) { if (j.ok) complete('Posted'); else fail(j.error); }).catch(function () { fail('No connection. Tap it again.'); });
      return;
    }
    if (act === 'posted') {
      b.disabled = true; said(c, 'Saving…');
      fetch('/ops/post?t=' + encodeURIComponent(T), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: b.dataset.id }) }).then(function (r) { return r.json(); })
        .then(function (j) { if (j.ok) complete('Posted'); else fail(); }).catch(function () { fail('No connection. Tap it again.'); });
      return;
    }
    if (act === 'done') {
      b.disabled = true; said(c, 'Saving…');
      post('/ops/done', { k: b.dataset.k }).then(function (j) { if (j.ok) complete('Done'); else fail(); }).catch(function () { fail('No connection. Tap it again.'); });
    }
  });
  // the home-screen tip: only in Safari on an iPhone, and not once it is already an app
  try { if (/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone && !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent)) document.querySelector('[data-tip]').hidden = false; } catch (e) { /* no tip */ }
  // ?go opens straight on the first card (the "answer them" push lands here)
  if (N && /[?&]go(=|&|$)/.test(location.search)) next();
}

// ---------------------------------------------------------------------------------------------------------------
// Written ahead: the client's answer and the call-back script
// ---------------------------------------------------------------------------------------------------------------
const MODEL = 'claude-sonnet-5-5';
async function ensureDrafts(env) { await env.DB.prepare('CREATE TABLE IF NOT EXISTS easy_drafts (k TEXT PRIMARY KEY, at TEXT, body TEXT)').run(); }
async function cached(env, k) {
  try { await ensureDrafts(env); const r = await env.DB.prepare('SELECT body FROM easy_drafts WHERE k = ?1').bind(k).first(); return r ? JSON.parse(r.body) : null; } catch (e) { return null; }
}
async function keep(env, k, o) { try { await env.DB.prepare('INSERT OR REPLACE INTO easy_drafts (k, at, body) VALUES (?1, ?2, ?3)').bind(k, new Date().toISOString(), JSON.stringify(o)).run(); } catch (e) { /* written again next time */ } }
const jsonOut = text => { const m = /\{[\s\S]*\}/.exec(String(text || '')); if (!m) return null; try { return JSON.parse(m[0]); } catch (e) { return null; } };
async function factsText() {
  const F = await import('./facts.js'), o = F.ownLineFacts();
  return ['about', 'prices', 'hours', 'services', 'plans'].filter(k => typeof o[k] === 'string').map(k => k.toUpperCase() + ': ' + o[k]).join('\n');
}
async function claude(env, system, user, fetcher) {
  const { askClaude } = await import('./hqclaude.js');
  const r = await askClaude(env, { model: MODEL, max_tokens: 700, system, messages: [{ role: 'user', content: user }] }, fetcher);
  if (!r.ok) return null;
  return jsonOut(((r.body && r.body.content) || []).filter(b => b.type === 'text').map(b => b.text).join(''));
}

const REPLY_SYS = 'You write replies for Chris, who runs Always Open (a service that answers calls and handles the back office for small businesses), to a paying client who wrote to him in the Always Open app. ' +
  'Write the reply Chris sends, in his voice: warm, plain, short (one to three sentences), first name only, no sign-off, no emojis, no exclamation marks unless the client used one. ' +
  'Use only the facts given. Never make up a price, a date, a refund, a feature or a setting. Never say AI or mention Claude. ' +
  'If the client asks for a change (hours, what Max says, a setting) or reports a problem, the reply says Chris is on it, and you put the exact change in "todo" as one plain instruction to Claude, who maintains Always Open\'s code and settings, naming the business. ' +
  'If you cannot answer from the facts, say Chris will check and get right back to them, and put what to find out in "todo". If nothing needs doing after the reply, "todo" is "". ' +
  'Answer with JSON only: {"reply": "...", "todo": "..."}';
const CALL_SYS = 'You write a short phone script for Chris, who runs Always Open (it answers a small business\'s calls day and night, books jobs, follows up and handles reviews), calling back someone who asked about it. ' +
  'Plain spoken words, friendly, not salesy. Use only the facts given and what the person told us; never make up a price, a promise or a feature. Mention their own words when it helps. ' +
  'The close offers the month trial: if it is not worth it, they do not pay for it. ' +
  'Answer with JSON only: {"opener": "one sentence", "points": ["two to four short lines: what to bring up or ask"], "ask": "the close, in quotes as spoken", "voicemail": "two sentences, no phone number"}';

export async function easyDraft(env, b, fetcher) {
  const kind = String((b && b.kind) || '');
  if (kind === 'reply') {
    const id = String(b.id || '').slice(0, 80);
    const c = id && await env.DB.prepare('SELECT * FROM app_clients WHERE client_id = ?1').bind(id).first().catch(() => null);
    if (!c) return { ok: false, error: 'That client is not on the site.', code: 404 };
    const bill = await env.DB.prepare('SELECT owner FROM billing WHERE client_id = ?1').bind(id).first().catch(() => null);
    const thread = (((await env.DB.prepare('SELECT id, at, by, text, dir FROM app_messages WHERE client_id = ?1 ORDER BY id DESC LIMIT 12').bind(id).all().catch(() => ({}))).results) || []).reverse();
    const lastIn = thread.filter(m => m.dir === 'in').pop();
    const first = firstName(c.owner_first || (bill && bill.owner) || (lastIn && lastIn.by));
    const k = 'reply:' + id + ':' + (lastIn ? lastIn.id : 0);
    const have = await cached(env, k); if (have) return Object.assign({ ok: true }, have);
    const starter = { reply: 'Thanks' + (first ? ', ' + first : '') + '. Got your message and I’m on it. I’ll get right back to you.', todo: '', source: 'starter' };
    if (!env.ANTHROPIC_API_KEY && !env.HQ_ANTHROPIC_API_KEY) return Object.assign({ ok: true }, starter);
    const user = 'FACTS ABOUT ALWAYS OPEN (written for Max, the phone assistant: "me" in them means Max)\n' + await factsText() +
      '\n\nTHE CLIENT\nBusiness: ' + (c.business || id) + '\nOwner\'s first name: ' + (first || 'unknown') + '\nPlan: ' + (c.tier || 'unknown') + (+c.regulated ? '\nA regulated office (insurance, legal or similar).' : '') +
      '\n\nTHE CONVERSATION IN THE APP (oldest first; "Always Open (automatic)" is the automatic note, not Chris)\n' +
      thread.map(m => (m.dir === 'out' ? (m.by || 'Chris') : (m.by || 'Client')) + ': ' + one(m.text).slice(0, 600)).join('\n') + '\n\nWrite Chris\'s reply to the last message from the client.';
    const o = await claude(env, REPLY_SYS, user, fetcher);
    const reply = o && one(o.reply).slice(0, 1000);
    if (!reply) return Object.assign({ ok: true }, starter);
    const out = { reply, todo: one(o.todo).slice(0, 300), source: 'claude' };
    await keep(env, k, out);
    return Object.assign({ ok: true }, out);
  }
  if (kind === 'call') {
    const id = +b.id;
    if (!Number.isInteger(id) || id < 1) return { ok: false, error: 'Not a request.', code: 400 };
    let l = null;
    try { l = await env.DB.prepare("SELECT l.*, k.summary AS call_summary FROM leads l LEFT JOIN app_calls k ON l.origin LIKE 'phone %' AND k.id = substr(l.origin, 7) WHERE l.id = ?1").bind(id).first(); }
    catch (e) { l = await env.DB.prepare('SELECT * FROM leads WHERE id = ?1').bind(id).first().catch(() => null); }
    if (!l) return { ok: false, error: 'That request is not on the site.', code: 404 };
    const base = callScript(l);
    const said = one([l.notes, l.call_summary].filter(Boolean).join(' '));
    // with nothing they told us, Claude has nothing to add: the plain script is the script
    if (!said || (!env.ANTHROPIC_API_KEY && !env.HQ_ANTHROPIC_API_KEY)) return { ok: true, html: scriptHtml(base), source: 'starter' };
    const k = 'call:' + id + ':' + (l.status || '');
    const have = await cached(env, k); if (have) return Object.assign({ ok: true }, have);
    const user = 'FACTS ABOUT ALWAYS OPEN (written for Max, the phone assistant: "me" in them means Max)\n' + await factsText() +
      '\n\nTHE PERSON\nName: ' + (one(l.name) || 'unknown') + '\nBusiness: ' + (one(l.business) || 'unknown') + '\nKind of business: ' + (one(l.type) || 'unknown') + '\nTown: ' + (one(l.town) || 'unknown') +
      '\nHow they reached us: ' + (/^phone /.test(l.origin || '') ? 'called our sales line' : /^letter/.test(l.origin || '') ? 'asked for a call from a mailed letter' : 'filled in the website form') +
      (l.plan ? '\nPlan they picked: ' + l.plan : '') + (l.grade ? '\nTheir free audit grade: ' + l.grade : '') + '\nWhat they told us: ' + said.slice(0, 1200);
    const o = await claude(env, CALL_SYS, user, fetcher);
    const pts = o && Array.isArray(o.points) ? o.points.map(one).filter(Boolean).slice(0, 4) : [];
    if (!o || !one(o.opener) || !pts.length) return { ok: true, html: scriptHtml(base), source: 'starter' };
    const sc = { opener: one(o.opener).slice(0, 300), points: pts.map(p => p.slice(0, 240)), ask: one(o.ask).slice(0, 300) || base.ask, voicemail: one(o.voicemail).slice(0, 300) || base.voicemail };
    const out = { html: scriptHtml(sc), source: 'claude' };
    await keep(env, k, out);
    return Object.assign({ ok: true }, out);
  }
  return { ok: false, error: 'Not a kind of draft.', code: 400 };
}

// h: { allowed, boardToken, boardCookie } from opsboard.js (the ops key, the dated link, or the cookie).
export async function handleEasy(req, env, url, h) {
  if (url.pathname === '/ops/easy/draft') {
    let b = {}; try { b = await req.json(); } catch (e) { /* bad body */ }
    if (req.method !== 'POST' || !(await h.allowed(req, env, url, String(b.t || '')))) return J({ ok: false }, 403);
    const r = await easyDraft(env, b); const code = r.code || 200; delete r.code;
    return J(r, code);
  }
  if (!(await h.allowed(req, env, url))) return new Response('Not found', { status: 404 });
  const Q = await import('./opshq.js');
  const s = await Q.hqState(env, Date.now(), { noDash: true });
  return new Response(easyHtml(s, await h.boardToken(env)), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'set-cookie': await h.boardCookie(env) } });
}
