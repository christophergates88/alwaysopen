# The calling rules

Every call Always Open places (callbacks, owner calls, check-ins, interviews, outreach and Gates HQ's calls) goes
through one pure function before Twilio is asked to dial: `mayDial()` in `src/callrules.js`. `dialOut()` in
`src/callbacks.js` refuses to dial without it, and a call it holds is never placed.

## What it decides

A call is placed only when all of these hold:

1. **Hours, in the callee's own time.** The callee's state comes from the area code; the window is the stricter of the
   federal 8 AM to 9 PM and that state's own telemarketing hours (`STATE_HOURS`, including no-Sunday and no-holiday
   states). An area code that can't be placed gets the strictest window (10 AM to 6 PM, weekdays). Calls the person
   asked for themselves (an owner calling their own line, an interview they booked) skip the hours.
2. **Opt-out is forever.** Anyone who said stop (on the business, on Always Open, or on Gates HQ) is never called again.
3. **Do Not Call.** A sales call needs a fresh check of the national registry, his own list and the client's list, and
   never goes to a state the business skips.
4. **Consent for a recorded or artificial voice.** A call with an automated voice to a cell phone, or to a line whose
   type is unknown, needs consent on record; a sales call needs written consent.
5. **Limits.** A daily cap per calling line and a per-number cap in 24 hours (the numbers are private, loaded at run
   time), and one call at a time per line.
6. **The notice comes first.** An automated call opens with "automated assistant", who it's for, that it may be
   recorded and a callback number, before anything the callee says is transcribed.

## How we know it's right

`proofs/prove.mjs` writes the rules a second time as a separate specification (`proofs/callrules.spec.mjs`) and asks
the Z3 solver to prove the function can never break them, for every possible input, including over a sequence of calls
(caps, one at a time, opt-out forever). Then it breaks the function 17 different ways and checks that each broken copy
is caught. The result is a certificate (`proofs/callrules.cert.json`) tied to the exact bytes of the rules; the deploy
stops if the rules change and the proof isn't redone.

## State hours

Built from public summaries of each state's telemarketing statute (Dec 2026), for example R.I. Gen. Laws 5-61-3.6,
KRS 367.46955(16), Fla. Stat. 501.616(6), Tex. Bus. & Com. Code 301.051 and 73 P.S. 2245. These laws are written for
sales calls; every call here keeps them anyway. Where sources disagreed, the stricter hours are used. This is an
engineering summary, not legal advice.
