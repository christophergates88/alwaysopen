// The calling rules Christopher asked for (Dec 2 2026), written apart from the code that runs them (src/callrules.js).
// The numbers here are typed in on purpose and never read from the code: a proof that read the code's own numbers would
// still pass after someone moved the evening cutoff in the code. prove.mjs checks that the code obeys every line below
// for every possible input, and that each deliberately broken copy of the code is caught.
//
// His words: "One pure function decides whether a call may be placed: inside the callee's LOCAL time window, using the
// stricter of the federal and state hours; not on the do-not-call list (FTC list, mine, the client's), and not in a
// skipped state; consent on record for artificial-voice calls to cell phones; within the daily caps, one call at a time;
// an opt-out is honored forever; the recording notice plays before any audio is captured."
export const SPEC = {
  federalStart: 8 * 60,    // 47 CFR 64.1200(c)(1): no calls before 8 AM, the callee's local time
  federalEnd: 21 * 60,     // ... or at or after 9 PM
  lineMobile: 1, lineUnknown: 0, lineBusiness: 3,   // the line kinds (an unknown line counts as a cell phone)
  consentExpress: 1, consentWritten: 2              // consent on record: express (they asked), written (signed)
};

export const PROPERTIES = [
  ['hours_federal', 'Never before 8 AM or at/after 9 PM where the callee is, in every time zone their area code covers (the account holder ringing their own phone on their own switch is the one exception).'],
  ['hours_state', 'Never outside the state’s own calling hours when they are stricter, in every zone.'],
  ['hours_own', 'Never outside the hours of that kind of call (calls for Christopher 8 AM to 8 PM, Outreach 9 to 5, and so on).'],
  ['hours_zone_known', 'Never to a number whose time zone is unknown (except the account holder’s own phone).'],
  ['optout_never', 'Never to a number that said stop (Always Open’s list, his, or the client’s), whoever asks.'],
  ['sales_dnc', 'A sales call never goes to a number on the National Do Not Call list, never with a list more than 31 days old, and never into a skipped state.'],
  ['cell_consent', 'An artificial or prerecorded voice never calls a cell phone, or a line of unknown kind, without consent on record.'],
  ['sales_written', 'A sales call in that voice to anything but a business line needs written consent.'],
  ['caps', 'A call never takes the day’s count past the daily cap, or one number past its cap.'],
  ['one_at_a_time', 'Only one call at a time: never while another is still going.'],
  ['notice_first', 'A call in that voice always opens with the automated-and-recorded notice before the callee’s words are captured.'],
  ['caps_any_length', 'Over any number of attempts, the daily cap is never passed (induction).'],
  ['one_at_a_time_any_length', 'Over any number of attempts, never more than one call going at once (induction).'],
  ['optout_forever', 'Once a number says stop it stays stopped: the list only grows, and every later attempt is refused (induction).'],
  ['live_callback', 'A call-back a customer asked for can still go out at noon to their cell phone (the rule is not "never call").'],
  ['live_outreach', 'A business-to-business Outreach call can still go out at 10 AM to a business landline that is not on the list.'],
  ['live_urgent_owner', 'An owner who switched on "ring me on an urgent call" can still be rung at 2 AM.']
];
