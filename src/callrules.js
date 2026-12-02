// The calling rules, as one pure function (Dec 2 2026). Every outbound call Max or Gates HQ places goes through
// dialOut() in callbacks.js, and dialOut() places a call only when mayDial() says yes. The rule is written once, against
// a small "logic" object L, so the same code runs on real numbers (when a call is placed) and on Z3 terms (when the rule
// is proven, proofs/prove.mjs). The properties it must have are written separately, in plain words and their own
// numbers, in proofs/callrules.spec.mjs: a proof that read the numbers from this file would still pass if someone moved
// the evening cutoff here.
//
// What it decides, for one call to one number at one moment:
//   - inside the callee's local hours: the stricter of the federal window (8 AM to 9 PM) and the state's, in every time
//     zone the callee's area code covers, and inside the kind of call's own hours. A call the account holder asked to
//     get on their own phone ("ring me on an urgent call") is the one exception, and only for the account holder.
//   - never to a number that said stop, ever (Always Open's list, his, the client's); a sales call also never to a
//     number on the National Do Not Call list, never with a list more than 31 days old, never into a skipped state
//   - an artificial or prerecorded voice (Max's voice is one) calls a cell phone, or a line whose kind is unknown, only
//     with consent on record; a sales call by that voice to anything but a business line needs written consent
//   - inside the daily cap and the per-number cap, and one call at a time
//   - the automated-and-recorded notice plays before any of the callee's words are captured
// Inputs are whole numbers and yes/no values only (minutes after midnight, counts, kinds as numbers below).

// ---------- the kinds of line, and of consent ----------
export const LT_UNKNOWN = 0, LT_MOBILE = 1, LT_RESIDENTIAL = 2, LT_BUSINESS = 3, LT_LANDLINE = 4;
export const CONSENT_NONE = 0, CONSENT_EXPRESS = 1, CONSENT_WRITTEN = 2;
const FED_START = 8 * 60, FED_END = 21 * 60;

// ---------- the logic object for real values ----------
export const CONCRETE = {
  and: (...a) => a.every(Boolean), or: (...a) => a.some(Boolean), not: a => !a, implies: (a, b) => !a || !!b, ite: (c, a, b) => (c ? a : b),
  ge: (a, b) => a >= b, gt: (a, b) => a > b, le: (a, b) => a <= b, lt: (a, b) => a < b, eq: (a, b) => a === b, add: (a, b) => a + b,
  int: n => n, bool: b => !!b
};
const max3 = (L, a, b, c) => L.ite(L.ge(a, b), L.ite(L.ge(a, c), a, c), L.ite(L.ge(b, c), b, c));
const min3 = (L, a, b, c) => L.ite(L.le(a, b), L.ite(L.le(a, c), a, c), L.ite(L.le(b, c), b, c));

// One zone's minute is inside the federal, state and own windows (a state that bans the day sends start = end).
export function inWindow(L, m, stS, stE, ownS, ownE) {
  return L.and(L.ge(m, max3(L, L.int(FED_START), stS, ownS)), L.lt(m, min3(L, L.int(FED_END), stE, ownE)));
}

// x: { m1, s1S, s1E, m2, s2S, s2E: the callee's minute and the state's window in each zone its area code covers (the
//      same twice for one zone); ownS, ownE: this kind of call's own hours; zoneKnown;
//      selfRequested: the account holder asked to be called on their own phone;
//      optedOut; solicitation; onNationalDnc; dncFresh; stateSkipped;
//      artificial; lineType; consent;
//      placedToday, dailyCap, toNumber24h, perNumberCap, liveNow; noticeFirst }
export function mayDial(L, x) {
  const hours = L.implies(L.not(x.selfRequested), L.and(x.zoneKnown,
    inWindow(L, x.m1, x.s1S, x.s1E, x.ownS, x.ownE), inWindow(L, x.m2, x.s2S, x.s2E, x.ownS, x.ownE)));
  const cellish = L.or(L.eq(x.lineType, L.int(LT_MOBILE)), L.eq(x.lineType, L.int(LT_UNKNOWN)));
  const needConsent = L.and(x.artificial, L.or(cellish, L.and(x.solicitation, L.not(L.eq(x.lineType, L.int(LT_BUSINESS))))));
  const needWritten = L.and(needConsent, x.solicitation);
  return L.and(
    hours,
    L.not(x.optedOut),
    L.implies(x.solicitation, L.and(x.dncFresh, L.not(x.onNationalDnc), L.not(x.stateSkipped))),
    L.implies(needConsent, L.ge(x.consent, L.int(CONSENT_EXPRESS))),
    L.implies(needWritten, L.ge(x.consent, L.int(CONSENT_WRITTEN))),
    L.ge(x.placedToday, L.int(0)), L.lt(x.placedToday, x.dailyCap),
    L.ge(x.toNumber24h, L.int(0)), L.lt(x.toNumber24h, x.perNumberCap),
    L.eq(x.liveNow, L.int(0)),
    L.implies(x.artificial, x.noticeFirst)
  );
}

// The same rule, clause by clause, in plain words (real values only). Empty = may call.
export function whyNot(x) {
  const out = [];
  const zoneOk = (m, s, e) => m >= Math.max(FED_START, s, x.ownS) && m < Math.min(FED_END, e, x.ownE);
  if (!x.selfRequested) {
    if (!x.zoneKnown) out.push('the number’s time zone is unknown');
    else if (!zoneOk(x.m1, x.s1S, x.s1E) || !zoneOk(x.m2, x.s2S, x.s2E)) out.push('outside calling hours where they are');
  }
  if (x.optedOut) out.push('they asked not to get these calls');
  if (x.solicitation) {
    if (!x.dncFresh) out.push('the Do Not Call list is not current');
    if (x.onNationalDnc) out.push('on the National Do Not Call list');
    if (x.stateSkipped) out.push('a state we don’t make these calls into');
  }
  const cellish = x.lineType === LT_MOBILE || x.lineType === LT_UNKNOWN;
  const needConsent = x.artificial && (cellish || (x.solicitation && x.lineType !== LT_BUSINESS));
  if (needConsent && x.consent < CONSENT_EXPRESS) out.push(x.lineType === LT_UNKNOWN ? 'line type unknown and no consent on record' : 'a cell phone with no consent on record');
  if (needConsent && x.solicitation && x.consent < CONSENT_WRITTEN) out.push('a sales call needs written consent');
  if (!(x.placedToday >= 0 && x.placedToday < x.dailyCap)) out.push('the daily limit is reached');
  if (!(x.toNumber24h >= 0 && x.toNumber24h < x.perNumberCap)) out.push('called this number enough today');
  if (x.liveNow !== 0) out.push('another call is still going');
  if (x.artificial && !x.noticeFirst) out.push('the call doesn’t open with the automated-and-recorded notice');
  return out;
}

// ---------- the states' own hours (stricter than federal), and where a number is ----------
// From each state's telemarketing statute (sources: R.I. Gen. Laws 5-61-3.6, KRS 367.46955(16), Fla. Stat. 501.616(6),
// Tex. Bus. & Com. Code 301.051, 73 P.S. 2245 as amended by Act 47 of 2026, and the rest named in docs/calling-rules.md).
// Where sources disagree the stricter reading is used. These laws are written for sales calls; every call here keeps
// them. wk/sat/sun: [start, end] in minutes after midnight, null = no calls that day; hol: no calls on federal holidays.
const H = (a, b) => [a * 60, b * 60];
export const STATE_HOURS = {
  AL: { wk: H(8, 20), sat: H(8, 20), sun: null, hol: true }, CT: { wk: H(9, 20), sat: H(9, 20), sun: H(9, 20) },
  FL: { wk: H(8, 20), sat: H(8, 20), sun: H(8, 20) }, KY: { wk: H(10, 21), sat: H(10, 21), sun: H(10, 21) },
  LA: { wk: H(8, 20), sat: H(8, 20), sun: null, hol: true }, MA: { wk: H(8, 20), sat: H(8, 20), sun: H(8, 20) },
  MD: { wk: H(8, 20), sat: H(8, 20), sun: H(8, 20) }, MI: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) },
  MN: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) }, MS: { wk: H(9, 20), sat: H(9, 20), sun: null },
  OK: { wk: H(8, 20), sat: H(8, 20), sun: H(8, 20) }, OR: { wk: H(8, 20), sat: H(8, 20), sun: H(8, 20) },
  PA: { wk: H(9, 19), sat: H(9, 19), sun: null, hol: true }, RI: { wk: H(9, 18), sat: H(10, 17), sun: null, hol: true },
  TX: { wk: H(9, 21), sat: H(9, 21), sun: H(12, 21) }, UT: { wk: H(8, 21), sat: H(8, 21), sun: null, hol: true },
  WA: { wk: H(8, 20), sat: H(8, 20), sun: H(8, 20) }, WY: { wk: H(8, 20), sat: H(8, 20), sun: H(8, 20) },
  // a 9 AM start in some readings of these states' laws: kept, because a later start costs an hour and an early call costs more
  CO: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) }, IA: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) },
  NV: { wk: H(9, 20), sat: H(9, 20), sun: H(9, 20) }, NH: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) },
  NJ: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) }, NM: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) },
  ND: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) }, OH: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) },
  VT: { wk: H(9, 21), sat: H(9, 21), sun: H(9, 21) }
};
// The window that applies on one local day: { s, e } (s === e means no calls that day).
export function stateWindow(st, dow, isHoliday) {
  const r = STATE_HOURS[st];
  if (!r) return { s: FED_START, e: FED_END };
  if (r.hol && isHoliday) return { s: 0, e: 0 };
  const w = dow === 0 ? r.sun : dow === 6 ? r.sat : r.wk;
  return w ? { s: w[0], e: w[1] } : { s: 0, e: 0 };
}
// Every US area code by state (NANPA, Dec 2026). A code not listed here gets the strictest window of all (see below).
const STATE_CODES = {
  AL: '205 251 256 334 483 659 938', AK: '907', AZ: '480 520 602 623 928', AR: '327 479 501 870',
  CA: '209 213 279 310 323 341 350 357 369 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 738 747 760 805 818 820 831 837 840 858 909 916 925 949 951',
  CO: '303 719 720 748 970 983', CT: '203 475 860 959', DE: '302', DC: '202 771',
  FL: '239 305 321 324 352 386 407 448 561 645 656 689 727 728 754 772 786 813 850 863 904 941 954',
  GA: '229 404 470 478 678 706 762 770 912 943', HI: '808', ID: '208 986',
  IL: '217 224 309 312 331 447 464 618 630 708 730 773 779 815 847 861 872', IN: '219 260 317 463 574 765 812 930',
  IA: '319 515 563 641 712', KS: '316 620 785 913', KY: '270 364 502 606 859', LA: '225 318 337 457 504 985', ME: '207',
  MD: '227 240 301 410 443 667', MA: '339 351 413 508 617 774 781 857 978', MI: '231 248 269 313 517 586 616 679 734 810 906 947 989',
  MN: '218 320 507 612 651 763 924 952', MS: '228 601 662 769', MO: '235 314 417 557 573 636 660 816 975', MT: '406',
  NE: '308 402 531', NV: '702 725 775', NH: '603', NJ: '201 551 609 640 732 848 856 862 908 973', NM: '505 575',
  NY: '212 315 329 332 347 363 516 518 585 607 624 631 646 680 716 718 838 845 914 917 929 934',
  NC: '252 336 472 704 743 828 910 919 980 984', ND: '701', OH: '216 220 234 283 326 330 380 419 436 440 513 567 614 740 937',
  OK: '405 539 572 580 918', OR: '458 503 541 971', PA: '215 223 267 272 412 445 484 570 582 610 717 724 814 835 878', RI: '401',
  SC: '803 821 839 843 854 864', SD: '605', TN: '423 615 629 729 731 865 901 931',
  TX: '210 214 254 281 325 346 361 409 430 432 469 512 621 682 713 726 737 806 817 830 832 903 915 936 940 945 956 972 979',
  UT: '385 435 801', VT: '802', VA: '276 434 540 571 686 703 757 804 826 948', WA: '206 253 360 425 509 564', WV: '304 681',
  WI: '262 274 353 414 534 608 715 920', WY: '307', PR: '787 939', VI: '340', GU: '671'
};
const AREA_STATE = new Map(Object.entries(STATE_CODES).flatMap(([s, l]) => l.split(' ').map(a => [a, s])));
export function stateOfNumber(phone) {
  let d = String(phone || '').replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length === 10 ? (AREA_STATE.get(d.slice(0, 3)) || '') : '';
}
// An area code missing from the list above gets the strictest hours any state sets: 10 AM to 6 PM, Monday to Friday.
const STRICTEST = { wk: H(10, 18), sat: null, sun: null, hol: true };
export function windowFor(phone, dow, isHoliday) {
  const st = stateOfNumber(phone);
  if (st) return stateWindow(st, dow, isHoliday);
  if (isHoliday || dow === 0 || dow === 6) return { s: 0, e: 0 };
  return { s: STRICTEST.wk[0], e: STRICTEST.wk[1] };
}

// ---------- the call kinds' own rules ----------
// own: the kind's own hours. voice: an artificial or prerecorded voice (every one of these is). notice: its first words
// are the automated-and-recorded notice, before the callee's words are captured (each kind's opening is pinned by
// test/callrules.test.js). The caps (calls a day, calls to one number in 24 hours) are not in this public code: they come
// from the private rules (limits.calls), and with none loaded no call is placed.
export const KINDS = {
  callback: { own: H(8, 21), solicitation: false, voice: true, notice: true },   // a customer who asked for a call back
  outcall: { own: H(8, 21), solicitation: false, voice: true, notice: true },    // confirm, missed visit, on my way: consent box on file
  owner: { own: H(0, 24), solicitation: false, voice: true, notice: true, self: true },   // the account holder's own phone, on their switch
  checkin: { own: H(10, 18), solicitation: false, voice: true, notice: true },
  interview: { own: H(8, 21), solicitation: false, voice: true, notice: true, self: true },   // the owner asked Max to call them
  outreach: { own: H(9, 17), solicitation: true, voice: true, notice: true },
  hq: { own: H(8, 20), solicitation: false, voice: true, notice: true }           // a call Gates HQ makes for Christopher
};

// The real-world facts for one call, ready for mayDial. f: { kind, to, at, consent, lineType, optedOut, placedToday,
// toNumber24h, liveNow, onNationalDnc, dncFresh, stateSkipped, isHoliday(ymd), zones(phone), local(tz, at), caps }
export function factsFor(f) {
  const k = KINDS[f.kind] || null;
  if (!k) return null;
  const own = f.own || k.own, zones = (f.zones ? f.zones(f.to) : []) || [];
  const at = f.at || Date.now();
  const side = tz => {
    const l = f.local(tz, at), dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(String(l.wd).slice(0, 3));
    const w = windowFor(f.to, dow, !!(f.isHoliday && f.isHoliday(l.ymd)));
    // a holiday is off for the kinds that keep business days (outreach), on top of the states that ban holidays
    const off = f.kind === 'outreach' && (dow === 0 || dow === 6 || (f.isHoliday && f.isHoliday(l.ymd)));
    return { m: l.hour * 60 + l.minute, s: off ? 0 : w.s, e: off ? 0 : w.e };
  };
  const z1 = zones[0] ? side(zones[0]) : { m: 0, s: 0, e: 0 }, z2 = zones[1] ? side(zones[1]) : z1;
  const caps = f.caps || {};
  return {
    m1: z1.m, s1S: z1.s, s1E: z1.e, m2: z2.m, s2S: z2.s, s2E: z2.e, ownS: own[0], ownE: own[1], zoneKnown: zones.length > 0,
    selfRequested: !!k.self, optedOut: !!f.optedOut, solicitation: !!k.solicitation, onNationalDnc: !!f.onNationalDnc,
    dncFresh: !!f.dncFresh, stateSkipped: !!f.stateSkipped, artificial: !!k.voice, lineType: f.lineType == null ? LT_UNKNOWN : +f.lineType,
    consent: +f.consent || 0, placedToday: +f.placedToday || 0, dailyCap: Number.isFinite(+caps.cap) ? +caps.cap : 0,
    toNumber24h: +f.toNumber24h || 0, perNumberCap: Number.isFinite(+caps.per) ? +caps.per : 0, liveNow: +f.liveNow || 0, noticeFirst: !!k.notice
  };
}
export function decide(facts) {
  if (!facts) return { ok: false, why: ['an unknown kind of call'] };
  const ok = mayDial(CONCRETE, facts);
  return { ok, why: ok ? [] : whyNot(facts) };
}
export function lineTypeOf(lookupType, callerType) {
  const t = String(lookupType || '').toLowerCase(), c = String(callerType || '').toUpperCase();
  if (/mobile|nonfixedvoip|non-fixed|wireless|cell/.test(t)) return LT_MOBILE;
  if (/landline|fixedvoip/.test(t)) return c === 'BUSINESS' ? LT_BUSINESS : c === 'CONSUMER' ? LT_RESIDENTIAL : LT_LANDLINE;
  return LT_UNKNOWN;
}
