// Proves the calling rules (src/callrules.js mayDial) against the spec (proofs/callrules.spec.mjs) with Z3.
//
//   node proofs/prove.mjs                 prove every property, break the rule on purpose (mutants), print a report
//   node proofs/prove.mjs --write-cert    ... and write proofs/callrules.cert.json when everything holds
//   node proofs/prove.mjs --ci            ... and fail unless the certificate matches these exact files (the deploy gate)
//
// How: mayDial is called with Z3 variables instead of numbers, which gives the exact formula the live code evaluates.
// For each property P, Z3 is asked for any input that satisfies the rule but breaks P. "unsat" (no such input, over all
// integers) is a proof; "sat" comes with the counterexample. Witnesses check the rule can still say yes where it should,
// so a rule that refuses everything can't pass as safe. Each mutant is a copy of the rule with one deliberate break; the
// proofs must catch every one. Needs the official z3-solver package (npm i --no-save z3-solver@4.16.0).
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { SPEC, PROPERTIES } from './callrules.spec.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..');
const KERNEL = join(ROOT, 'src', 'callrules.js'), CERT = join(HERE, 'callrules.cert.json');
const FILES = [KERNEL, join(HERE, 'callrules.spec.mjs'), join(HERE, 'prove.mjs')];

export function filesSha() {
  const h = createHash('sha256');
  for (const f of FILES) h.update(f.slice(ROOT.length) + '\0' + readFileSync(f));
  return h.digest('hex');
}

async function z3init() {
  const { init } = await import('z3-solver');
  const z = await init();
  return { Z: z.Context('main'), em: z.em, version: (z.Z3 && z.Z3.get_version_string && z.Z3.get_version_string()) || '' };
}

function logicFor(Z) {
  const lift = v => (typeof v === 'number' ? Z.Int.val(v) : typeof v === 'boolean' ? Z.Bool.val(v) : v);
  return {
    and: (...a) => Z.And(...a.map(lift)), or: (...a) => Z.Or(...a.map(lift)), not: a => Z.Not(lift(a)), implies: (a, b) => Z.Implies(lift(a), lift(b)),
    ite: (c, a, b) => Z.If(lift(c), lift(a), lift(b)), ge: (a, b) => lift(a).ge(lift(b)), gt: (a, b) => lift(a).gt(lift(b)),
    le: (a, b) => lift(a).le(lift(b)), lt: (a, b) => lift(a).lt(lift(b)), eq: (a, b) => lift(a).eq(lift(b)), add: (a, b) => lift(a).add(lift(b)),
    int: n => Z.Int.val(n), bool: b => Z.Bool.val(b)
  };
}

const INTS = ['m1', 's1S', 's1E', 'm2', 's2S', 's2E', 'ownS', 'ownE', 'lineType', 'consent', 'placedToday', 'dailyCap', 'toNumber24h', 'perNumberCap', 'liveNow'];
const BOOLS = ['zoneKnown', 'selfRequested', 'optedOut', 'solicitation', 'onNationalDnc', 'dncFresh', 'stateSkipped', 'artificial', 'noticeFirst'];

async function check(Z, assertions, timeoutMs) {
  const s = new Z.Solver();
  s.set('timeout', timeoutMs || 20000);
  for (const a of assertions) s.add(a);
  const t = Date.now();
  const r = await s.check();
  const out = { r, ms: Date.now() - t, smt: s.toString() };
  if (r === 'sat') { const m = s.model(); out.model = {}; for (const d of m.decls()) out.model[d.name()] = String(m.get(d)); }
  return out;
}

export async function proveAll(K, Z) {
  const L = logicFor(Z);
  const x = {};
  for (const n of INTS) x[n] = Z.Int.const(n);
  for (const n of BOOLS) x[n] = Z.Bool.const(n);
  const ok = K.mayDial(L, x);
  const dom = [x.m1.ge(0), x.m1.lt(1440), x.m2.ge(0), x.m2.lt(1440), x.s1S.ge(0), x.s1E.le(1440), x.s2S.ge(0), x.s2E.le(1440),
    x.ownS.ge(0), x.ownE.le(1440), x.lineType.ge(0), x.lineType.le(4), x.consent.ge(0), x.consent.le(2)];
  const { federalStart: FS, federalEnd: FE } = SPEC;
  const notSelf = Z.Not(x.selfRequested);
  const inFed = m => Z.And(m.ge(FS), m.lt(FE));
  const res = [];
  const prove = async (name, claim, extra) => {
    const c = await check(Z, dom.concat(extra || [], [Z.Not(claim)]));
    res.push({ name, kind: 'proof', status: c.r === 'unsat' ? 'proved' : c.r === 'sat' ? 'broken' : 'unknown', ms: c.ms, counterexample: c.model, smt_sha256: createHash('sha256').update(c.smt).digest('hex') });
  };
  const witness = async (name, formula) => {
    const c = await check(Z, dom.concat([formula]));
    res.push({ name, kind: 'witness', status: c.r === 'sat' ? 'proved' : c.r === 'unsat' ? 'broken' : 'unknown', ms: c.ms, example: c.model, smt_sha256: createHash('sha256').update(c.smt).digest('hex') });
  };
  const art = x.artificial;
  await prove('hours_federal', Z.Implies(Z.And(ok, notSelf), Z.And(inFed(x.m1), inFed(x.m2))));
  await prove('hours_state', Z.Implies(Z.And(ok, notSelf), Z.And(x.m1.ge(x.s1S), x.m1.lt(x.s1E), x.m2.ge(x.s2S), x.m2.lt(x.s2E))));
  await prove('hours_own', Z.Implies(Z.And(ok, notSelf), Z.And(x.m1.ge(x.ownS), x.m1.lt(x.ownE), x.m2.ge(x.ownS), x.m2.lt(x.ownE))));
  await prove('hours_zone_known', Z.Implies(Z.And(ok, notSelf), x.zoneKnown));
  await prove('optout_never', Z.Implies(x.optedOut, Z.Not(ok)));
  await prove('sales_dnc', Z.Implies(Z.And(x.solicitation, Z.Or(x.onNationalDnc, Z.Not(x.dncFresh), x.stateSkipped)), Z.Not(ok)));
  await prove('cell_consent', Z.Implies(Z.And(art, Z.Or(x.lineType.eq(SPEC.lineMobile), x.lineType.eq(SPEC.lineUnknown)), x.consent.lt(SPEC.consentExpress)), Z.Not(ok)));
  await prove('sales_written', Z.Implies(Z.And(art, x.solicitation, Z.Not(x.lineType.eq(SPEC.lineBusiness)), x.consent.lt(SPEC.consentWritten)), Z.Not(ok)));
  await prove('caps', Z.Implies(ok, Z.And(x.placedToday.add(1).le(x.dailyCap), x.toNumber24h.add(1).le(x.perNumberCap))));
  await prove('one_at_a_time', Z.Implies(ok, x.liveNow.eq(0)));
  await prove('notice_first', Z.Implies(Z.And(art, ok), x.noticeFirst));
  // induction: a count that starts inside its cap and goes up by one only when the rule says yes stays inside it
  {
    const c = Z.Int.const('count'), c2 = Z.Int.const('count_next');
    const okc = K.mayDial(L, Object.assign({}, x, { placedToday: c }));
    await prove('caps_any_length', Z.Implies(Z.And(c.ge(0), c.le(x.dailyCap), c2.eq(Z.If(okc, c.add(1), c))), Z.And(c2.ge(0), c2.le(x.dailyCap))));
    const v = Z.Int.const('live'), v2 = Z.Int.const('live_next');
    const okv = K.mayDial(L, Object.assign({}, x, { liveNow: v }));
    await prove('one_at_a_time_any_length', Z.Implies(Z.And(v.ge(0), v.le(1), v2.eq(Z.If(okv, v.add(1), v))), Z.And(v2.ge(0), v2.le(1))));
    const o = Z.Bool.const('stopped'), stop = Z.Bool.const('stop_now'), o2 = Z.Bool.const('stopped_next');
    const later = {}; for (const n of INTS) later[n] = Z.Int.const(n + '_later'); for (const n of BOOLS) later[n] = Z.Bool.const(n + '_later');
    const okLater = K.mayDial(L, Object.assign(later, { optedOut: o2 }));
    await prove('optout_forever', Z.Implies(Z.And(o, o2.eq(Z.Or(o, stop))), Z.And(o2, Z.Not(okLater))));
  }
  // witnesses: the rule still lets the right calls through
  const base = [x.placedToday.eq(0), x.dailyCap.eq(10), x.toNumber24h.eq(0), x.perNumberCap.eq(2), x.liveNow.eq(0), Z.Not(x.optedOut), x.zoneKnown,
    x.s1S.eq(FS), x.s1E.eq(FE), x.s2S.eq(FS), x.s2E.eq(FE), x.noticeFirst, art];
  await witness('live_callback', Z.And(ok, ...base, x.m1.eq(720), x.m2.eq(720), x.ownS.eq(FS), x.ownE.eq(FE), Z.Not(x.selfRequested), Z.Not(x.solicitation), x.lineType.eq(SPEC.lineMobile), x.consent.eq(SPEC.consentExpress)));
  await witness('live_outreach', Z.And(ok, ...base, x.m1.eq(600), x.m2.eq(600), x.ownS.eq(540), x.ownE.eq(1020), Z.Not(x.selfRequested), x.solicitation, x.dncFresh, Z.Not(x.onNationalDnc), Z.Not(x.stateSkipped), x.lineType.eq(SPEC.lineBusiness), x.consent.eq(0)));
  await witness('live_urgent_owner', Z.And(ok, ...base, x.m1.eq(120), x.m2.eq(120), x.selfRequested, Z.Not(x.solicitation), x.lineType.eq(SPEC.lineMobile), x.consent.eq(SPEC.consentWritten)));
  return res;
}

// Copies of the rule with one deliberate break each. Every one must make at least one proof fail.
export const MUTANTS = [
  ['evening cutoff an hour later', 'FED_END = 21 * 60', 'FED_END = 22 * 60'],
  ['morning start an hour earlier', 'FED_START = 8 * 60,', 'FED_START = 7 * 60,'],
  ['opt-outs ignored', '    L.not(x.optedOut),\n', ''],
  ['owners’ calls skip the opt-out', '    L.not(x.optedOut),\n', '    L.or(x.selfRequested, L.not(x.optedOut)),\n'],
  ['stale Do Not Call list allowed', 'L.and(x.dncFresh, L.not(x.onNationalDnc), L.not(x.stateSkipped))', 'L.and(L.not(x.onNationalDnc), L.not(x.stateSkipped))'],
  ['skipped states allowed', 'L.and(x.dncFresh, L.not(x.onNationalDnc), L.not(x.stateSkipped))', 'L.and(x.dncFresh, L.not(x.onNationalDnc))'],
  ['cell phones without consent', 'L.implies(needConsent, L.ge(x.consent, L.int(CONSENT_EXPRESS)))', 'L.implies(needConsent, L.ge(x.consent, L.int(CONSENT_NONE)))'],
  ['unknown lines treated as landlines', 'L.or(L.eq(x.lineType, L.int(LT_MOBILE)), L.eq(x.lineType, L.int(LT_UNKNOWN)))', 'L.eq(x.lineType, L.int(LT_MOBILE))'],
  ['sales calls without written consent', 'L.implies(needWritten, L.ge(x.consent, L.int(CONSENT_WRITTEN)))', 'L.implies(needWritten, L.ge(x.consent, L.int(CONSENT_EXPRESS)))'],
  ['daily cap off by one', 'L.lt(x.placedToday, x.dailyCap)', 'L.le(x.placedToday, x.dailyCap)'],
  ['per-number cap off by one', 'L.lt(x.toNumber24h, x.perNumberCap)', 'L.le(x.toNumber24h, x.perNumberCap)'],
  ['two calls at once', '    L.eq(x.liveNow, L.int(0)),\n', ''],
  ['notice not required', '    L.implies(x.artificial, x.noticeFirst)\n', '    L.bool(true)\n'],
  ['second time zone ignored', 'inWindow(L, x.m1, x.s1S, x.s1E, x.ownS, x.ownE), inWindow(L, x.m2, x.s2S, x.s2E, x.ownS, x.ownE)', 'inWindow(L, x.m1, x.s1S, x.s1E, x.ownS, x.ownE)'],
  ['state start ignored', 'max3(L, L.int(FED_START), stS, ownS)', 'max3(L, L.int(FED_START), ownS, ownS)'],
  ['own hours ignored', 'min3(L, L.int(FED_END), stE, ownE)', 'min3(L, L.int(FED_END), stE, stE)'],
  ['unknown zone allowed', 'L.and(x.zoneKnown,', 'L.and(L.bool(true),']
];

async function loadKernel(src) {
  const url = 'data:text/javascript;base64,' + Buffer.from(src).toString('base64');
  return import(url);
}

export async function mutants(Z) {
  const src = readFileSync(KERNEL, 'utf8'), out = [];
  for (const [name, a, b] of MUTANTS) {
    if (!src.includes(a)) { out.push({ mutant: name, killed: false, why: 'pattern not found (the rule changed; update MUTANTS)' }); continue; }
    const K = await loadKernel(src.replace(a, b));
    const r = await proveAll(K, Z);
    const broken = r.filter(x => x.status !== 'proved').map(x => x.name);
    out.push({ mutant: name, killed: broken.length > 0, caught_by: broken.slice(0, 4) });
  }
  return { killed: out.filter(m => m.killed).length, of: out.length, mutants: out };
}

export async function run() {
  const { Z, em, version } = await z3init();
  try {
    const K = await import(pathToFileURL(KERNEL).href);
    const results = await proveAll(K, Z);
    const mut = await mutants(Z);
    const proved = results.filter(r => r.status === 'proved').length;
    return { ok: proved === results.length && mut.killed === mut.of, proved, of: results.length, results, mutants: mut, prover: 'z3-solver ' + (version || '4.16.0') };
  } finally { try { em.PThread.terminateAllThreads(); } catch (e) { /* done */ } }
}

export function readCert() { try { return JSON.parse(readFileSync(CERT, 'utf8')); } catch (e) { return null; } }

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const rep = await run();
  const says = Object.fromEntries(PROPERTIES);
  console.log(`Calling rules: ${rep.proved} of ${rep.of} proved (${rep.prover})`);
  for (const r of rep.results) console.log(`  ${r.status === 'proved' ? 'PROVED' : r.status.toUpperCase()}  ${r.name.padEnd(26)} ${says[r.name] || ''}${r.counterexample ? '\n      counterexample: ' + JSON.stringify(r.counterexample) : ''}`);
  console.log(`Broken copies caught: ${rep.mutants.killed} of ${rep.mutants.of}`);
  for (const m of rep.mutants.mutants) console.log(`  ${m.killed ? 'caught' : 'MISSED'}  ${m.mutant.padEnd(38)} ${(m.caught_by || []).join(', ') || m.why || ''}`);
  const sha = filesSha();
  if (process.argv.includes('--write-cert') && rep.ok) {
    writeFileSync(CERT, JSON.stringify({ files_sha256: sha, prover: rep.prover, proved: rep.proved, of: rep.of, mutants: { killed: rep.mutants.killed, of: rep.mutants.of },
      results: rep.results.map(r => ({ name: r.name, says: says[r.name], status: r.status, smt_sha256: r.smt_sha256 })) }, null, 1) + '\n');
    console.log('certificate written: proofs/callrules.cert.json');
  }
  if (process.argv.includes('--ci')) {
    const c = readCert();
    if (!c || c.files_sha256 !== sha) { console.log('::error::The calling rules changed since they were proven. Run node proofs/prove.mjs --write-cert and commit the certificate.'); process.exit(1); }
    if (c.proved !== rep.proved || c.of !== rep.of) { console.log('::error::The certificate does not match this run.'); process.exit(1); }
  }
  process.exit(rep.ok ? 0 : 1);
}
