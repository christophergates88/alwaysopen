// The Prospector inside the site (src/prospect.js): finds, reads the business's own site, grades, drafts. Sends nothing
// by itself; one email per business; never to a stopped address; stays inside the month's lookup budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./rehearsal/hooks.mjs', import.meta.url);
const { makeDB } = await import('./rehearsal/harness.js');
const P = await import('../src/prospect.js');
const LM = await import('../src/leadmail.js');

const NOW = Date.parse('2026-12-03T16:00:00Z');   // Thursday 11 AM Eastern
const G = (id, name, site, status) => ({ id, displayName: { text: name }, websiteUri: site, businessStatus: status || 'OPERATIONAL' });
const audit = (id, grade) => ({ found: true, grade, score: grade === 'A' ? 95 : 45, business: { id }, findings: [{ title: 'No recent reviews', saw: 'The newest review is 400 days old.', fix: 'A review request after every job keeps new ones coming each month.' }, { title: 'No hours on Google', saw: 'x', fix: 'We add hours and keep them current.' }] });
async function setup(cfg) {
  const DB = makeDB(), env = { DB, LEADS_KEY: 'k', BUSINESS_ADDRESS: '200 Example St, Eatonton, GA 31024' };
  await LM.ensureLeadMail(env); await P.ensureProspects(env);
  await P.setProspectCfg(env, Object.assign({ mode: 'preview', towns: ['Eatonton, GA'], trades: ['plumber'], perRun: 8 }, cfg || {}));
  return env;
}
const hooks = (list, sites, grades) => ({ search: async () => list, readSite: async url => sites[url] || null, run: async (env, name) => { const p = list.find(x => (sites[x.websiteUri] && sites[x.websiteUri].names.includes(name)) || x.displayName.text === name); return audit(p.id, grades[p.id] || 'D'); } });

test('reading a site: the business’s own name and a real contact address, junk left out', () => {
  const html = '<html><head><title>Home | Oconee Plumbing Co - Eatonton, GA</title><meta property="og:site_name" content="Oconee Plumbing Co"></head><body><a href="mailto:Office@OconeePlumbing.com?subject=hi">Email</a> noreply@oconeeplumbing.com logo@2x.png x@sentry.io jim.oconee@gmail.com</body></html>';
  assert.deepEqual(P.emailsIn(html, 'www.oconeeplumbing.com'), ['office@oconeeplumbing.com', 'jim.oconee@gmail.com']);
  assert.deepEqual(P.namesIn(html), ['Oconee Plumbing Co', 'Eatonton, GA']);
});

test('finds, grades and drafts; skips the closed, the well-run, the unreadable and the already known; sends nothing', async () => {
  const env = await setup();
  await LM.suppress(env, 'stop@lakeside.example', 'test');
  const list = [G('p1', 'Oconee Plumbing Co', 'https://a.example'), G('p2', 'Closed Pipes', 'https://b.example', 'CLOSED_PERMANENTLY'), G('p3', 'Top Notch Plumbing', 'https://c.example'), G('p4', 'No Site Plumbing', ''), G('p5', 'Lakeside Plumbing', 'https://e.example'), G('p6', 'Putnam Drain', 'https://f.example')];
  const sites = { 'https://a.example': { host: 'a.example', names: ['Oconee Plumbing Co'], emails: ['office@a.example'] }, 'https://c.example': { host: 'c.example', names: ['Top Notch Plumbing'], emails: ['hi@c.example'] }, 'https://e.example': { host: 'e.example', names: ['Lakeside Plumbing'], emails: ['stop@lakeside.example'] }, 'https://f.example': { host: 'f.example', names: ['Some Web Agency Template'], emails: ['x@f.example'] } };
  let sent = 0; globalThis.fetch = async () => { sent++; return new Response('{}'); };
  const r = await P.prospectCron(env, NOW, hooks(list, sites, { p3: 'A' }));
  assert.equal(r.ready, 1);
  const rows = Object.fromEntries(((await env.DB.prepare('SELECT place_id, status, note, name, email, grade, fixes FROM prospects').all()).results).map(x => [x.place_id, x]));
  assert.deepEqual([rows.p1.status, rows.p1.email, rows.p1.grade], ['ready', 'office@a.example', 'D']);
  assert.equal(JSON.stringify(rows.p1).includes('400 days'), false, 'our words for the fixes only, none of Google’s numbers');
  assert.deepEqual([rows.p2.note, rows.p3.note], ['not open', 'already in good shape']);
  // no website, a stopped address, a site that isn't clearly theirs: no email, but graded for the walk-in list,
  // and Google's name for them is never written down
  assert.deepEqual([rows.p4.status, rows.p4.note, rows.p4.name, rows.p4.email], ['visit', 'no website', '', '']);
  assert.deepEqual([rows.p5.status, rows.p5.note, rows.p5.email], ['visit', 'no public email', '']);
  assert.deepEqual([rows.p6.status, rows.p6.note, rows.p6.name], ['visit', 'website is not clearly theirs', '']);
  assert.equal(sent, 0, 'nothing is sent or fetched outside the hooks');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM leads').first()).n, 0, 'a draft is not a lead');
  const again = await P.prospectCron(env, NOW + 600e3, hooks(list, sites, {}));
  assert.equal(again.looked, 0, 'a business is looked at once');
  const st = await P.prospectStatus(env, NOW);
  assert.equal(st.drafts.length, 1);
  assert.match(st.drafts[0].subject, /^Oconee Plumbing Co: we graded how you look on Google \(D\)$/);
  assert.ok(st.lookups_this_month >= 3);
});

test('the email: one honest note with the grade, our fixes, their audit link, who we are, the postal address and a stop link', () => {
  const m = P.prospectMail({ name: 'Oconee Plumbing Co', town: 'Eatonton, GA', grade: 'D', fixes: JSON.stringify([{ title: 'No recent reviews', fix: 'A review request after every job keeps new ones coming each month.' }]) }, 'https://alwaysopenoffice.com/your-audit/abc', 'https://alwaysopenoffice.com/lead/stop?i=1&k=x', { BUSINESS_ADDRESS: '200 Example St, Eatonton, GA 31024' });
  for (const rx of [/Chris with Always Open/, /graded what they see: D\./, /1\. No recent reviews\./, /your-audit\/abc/, /only email we’ll send unless you reply/, /Lake Country Foam Party, LLC, 200 Example St/, /Don’t email me again: https:\/\/alwaysopenoffice\.com\/lead\/stop/]) assert.match(m.text, rx);
  assert.doesNotMatch(m.subject, /^re:|^fwd:/i);
  assert.doesNotMatch(m.text, /\bAI\b|guarantee/);
});

test('sending needs a sender and the switch; one email per business; a stop is honoured; weekday business hours only', async () => {
  const env = await setup({ mode: 'on', daily: 1 });
  const list = [G('p1', 'Oconee Plumbing Co', 'https://a.example'), G('p7', 'Sinclair Drain Works', 'https://g.example')];
  const sites = { 'https://a.example': { host: 'a.example', names: ['Oconee Plumbing Co'], emails: ['office@a.example'] }, 'https://g.example': { host: 'g.example', names: ['Sinclair Drain Works'], emails: ['info@g.example'] } };
  await P.prospectCron(env, NOW, hooks(list, sites, {}));
  assert.deepEqual(await P.sendReady(env, NOW, {}), { held: 'no sender chosen' });
  const out = [];
  const send = async (to, m) => { out.push({ to, m }); return 'sent'; };
  assert.equal((await P.sendReady(env, Date.parse('2026-12-05T16:00:00Z'), { send })).quiet, true, 'not on Saturday');
  assert.equal((await P.sendReady(env, NOW, { send })).sent, 1);
  assert.equal(out.length, 1);
  assert.match(out[0].m.headers['List-Unsubscribe'], /^<https:\/\/alwaysopenoffice\.com\/lead\/stop\?i=\d+&k=[0-9a-f]{24}>$/);
  const lead = await env.DB.prepare("SELECT * FROM leads WHERE origin LIKE 'prospect %'").first();
  assert.deepEqual([lead.status, lead.email, lead.grade], ['prospect', out[0].to, 'D']);
  assert.ok(out[0].m.text.includes('/your-audit/' + lead.token));
  assert.equal((await P.sendReady(env, NOW + 600e3, { send })).sent, 0, 'the daily allowance holds');
  // the other business says stop before its turn: never emailed
  const other = await env.DB.prepare("SELECT email FROM prospects WHERE status = 'ready'").first();
  await LM.suppress(env, other.email, 'test');
  assert.equal((await P.sendReady(env, NOW + 86400e3, { send })).sent, 0);
  assert.equal(out.length, 1);
  // follow-ups never go to a prospect (followCron reads status 'new' only)
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM leads WHERE status = 'new'").first()).n, 0);
});

test('off means off, and the month’s lookup budget stops it', async () => {
  const env = await setup({ mode: 'off' });
  assert.deepEqual(await P.prospectCron(env, NOW, { search: async () => { throw new Error('should not search'); } }), { off: true });
  await P.setProspectCfg(env, { mode: 'preview', monthLookups: 0 });
  assert.deepEqual(await P.prospectCron(env, NOW, { search: async () => { throw new Error('should not search'); } }), { budget: 'used' });
});

test('the walk-in list: fresh names by place ID, what to say at the door, and a tap records the visit', async () => {
  const env = await setup();
  const list = [G('p1', 'Oconee Plumbing Co', 'https://a.example'), G('p4', 'No Site Plumbing', '')];
  const sites = { 'https://a.example': { host: 'a.example', names: ['Oconee Plumbing Co'], emails: ['office@a.example'] } };
  await P.prospectCron(env, NOW, hooks(list, sites, {}));
  const asked = [];
  const w = await P.walkList(env, NOW, 8, { details: async pid => { asked.push(pid); return { name: pid === 'p4' ? 'No Site Plumbing' : 'Oconee Plumbing Co', address: '1 Main St, Eatonton, GA', maps: 'https://maps.google.com/?cid=1' }; } });
  assert.equal(w.list.length, 2); assert.deepEqual(asked.sort(), ['p1', 'p4']);
  const x = w.list.find(v => v.name === 'No Site Plumbing');
  assert.match(P.doorLine(x), /graded how No Site Plumbing looks to people searching Google, and you got a D\. The first thing I’d fix: no recent reviews\./);
  const html = P.walkHtml(w, 'tok');
  assert.match(html, /No Site Plumbing/); assert.match(html, /Directions/); assert.match(html, /data-o="interested"/);
  assert.deepEqual(await P.markVisit(env, x.id, 'later', NOW), { ok: true, outcome: 'later' });
  assert.equal((await P.walkList(env, NOW, 8, { details: async () => null })).list.length, 1, 'visited ones leave the list');
  await P.walkSweep(env, NOW + 31 * 86400e3);
  assert.equal((await P.walkList(env, NOW + 31 * 86400e3, 8, { details: async () => null })).list.length, 2, 'a "come back" returns after 30 days');
  // the morning push: weekdays at 8, once
  const pings = [];
  const at8 = Date.parse('2026-12-03T13:10:00Z');
  assert.equal(await P.walkMorning(env, at8, { ping: async (t, b, c) => pings.push([t, c]) }), 2);
  assert.equal(await P.walkMorning(env, at8 + 600e3, { ping: async (t) => pings.push(t) }), 0);
  assert.deepEqual(pings, [['Always Open: 2 businesses worth a visit', 'https://alwaysopenoffice.com/ops/walk']]);
});

test('"Interested, have Max call": the yes is sealed, the call waits for the next weekday morning, then goes with consent on record', async () => {
  const { readFileSync } = await import('node:fs');
  const HC = await import('../src/hqcalls.js'), L = await import('../src/ledger.js');
  const env = await setup();
  Object.assign(env, { VOICE_KEY: 'k', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'x' });
  await HC.ensureHqCalls(env);
  await env.DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('walls', 'x', ?1)").bind(readFileSync(new URL('./fixtures/call-limits.json', import.meta.url), 'utf8')).run();
  const dials = [];
  globalThis.fetch = async (url, init) => { url = String(url); if (url.includes('/Calls.json')) { dials.push(String(init.body)); return new Response(JSON.stringify({ sid: 'CA' + 'd'.repeat(32) }), { status: 201 }); } return new Response('{}'); };
  const list = [G('p4', 'No Site Plumbing', '')];
  await P.prospectCron(env, NOW, hooks(list, {}, {}));
  const id = (await env.DB.prepare("SELECT id FROM prospects WHERE place_id = 'p4'").first()).id;
  const TAP = Date.parse('2026-12-03T22:30:00Z');   // Thursday 5:30 PM Eastern, at their door
  assert.equal((await P.bookWithMax(env, { id, name: 'Dale', phone: '12345', business: 'No Site Plumbing' }, TAP)).ok, false, 'a bad number is refused');
  const r = await P.bookWithMax(env, { id, name: 'Dale', phone: '(706) 555-0144', business: 'No Site Plumbing' }, TAP);
  assert.equal(r.ok, true);
  assert.equal(r.call_at, '2026-12-04T14:30:00.000Z', 'Friday 9:30 AM Eastern');
  const row = await env.DB.prepare('SELECT * FROM hq_calls_out').first();
  assert.deepEqual([row.number, row.status, +row.consent], ['+17065550144', 'approved', 1]);
  assert.match(row.goal, /come by No Site Plumbing and go over their free Google audit with Dale/);
  const seal = await env.DB.prepare("SELECT * FROM seal_log WHERE kind = 'consent_form'").first();
  assert.match(seal.body, /said yes in person to a call from Max/);
  assert.equal((await L.verify(env)).ok, true);
  assert.equal((await P.bookWithMax(env, { id, name: 'Dale', phone: '7065550144', business: 'No Site Plumbing' }, TAP)).already, true, 'never two calls to one number');
  assert.equal(await HC.hqCallsTick(env, TAP + 60e3), 0); assert.equal(dials.length, 0, 'not tonight');
  assert.equal(await HC.hqCallsTick(env, Date.parse(r.call_at) + 60e3), 1);
  assert.equal(dials.length, 1); assert.match(dials[0], /To=%2B17065550144/);
});
