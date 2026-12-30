# Always Open runbook

Written for a Christopher who has been away from this for three months. Plain words, one page. Everything here is
done from the Mac in the GatesHQ folder, the Cloudflare dashboard, or the GitHub Actions tab of
`christophergates88/alwaysopen`. Never paste a secret into a chat, a commit or an issue.

## What runs where

| Thing | Where | What it does |
| --- | --- | --- |
| The Worker | Cloudflare, `alwaysopenoffice.com` | The website, the owner app (`/app/<code>`), Max's webhooks, every check and cron |
| The databases | Cloudflare D1: `alwaysopen-biz` (binding `DB`) and `alwaysopen` (binding `HQDB`) | The business tables (clients, calls, leads, billing, every check) are in `alwaysopen-biz`. Gates HQ's own data is in `alwaysopen`. See `wrangler.toml`. Each has 30 days of point-in-time restore built in |
| Max's calls | Twilio ConversationRelay, one CallRoom (Durable Object) per live call | Speech in and out; Claude thinks, Workers AI is the backup |
| The iPhone app | App Store (Always Open Office), source in `alwaysopen-ios` | Talks to the Worker with the owner's link code |
| Deploys | GitHub Actions on every push to `main` | Tests, phone check, deploy, live check, rollback, alert-email check |
| Alerts | ntfy push to your phone, and email for problems | `src/ops.js` |

## Where every secret lives (names, never values)

Set on the Worker with `wrangler secret put <NAME>` from the Mac, or with the `Set ... key.command` files in GatesHQ.
`LEADS_KEY` (the ops key: /health detail, /ops routes, the deploy's checks; also a GitHub Actions secret), `VOICE_KEY`
(Max's webhook addresses), `NTFY_URL` (your phone), `IP_SALT`, `ANTHROPIC_API_KEY`, `TWILIO_ACCOUNT_SID`,
`TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SID`, `LOB_KEY` (mailed letters, set with `Set Lob key.command`), `NTFY_TOKEN` (the ntfy account's access token, set with `Set ntfy token.command`), `STRIPE_KEY`, `STRIPE_WEBHOOK_SECRET`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `PLACES_KEY`, `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `META_*`. GitHub holds
`CLOUDFLARE_API_TOKEN` and `LEADS_KEY`. Plain settings (towns, counties, renewals, the sending address) are in
`wrangler.toml`.

The ops key goes in the `x-key` header and nowhere else: no route takes it in the address (Nov 11, 2026; `/leads`,
`/storms` and `/radar` used to). The ops board uses dated links and a device cookie instead (`src/opsboard.js`).

On the Mac the ops key lives in the Keychain (login keychain, item "Always Open ops key", account `alwaysopen`), not in
a file. `GatesHQ/alwaysopen/opskey.sh` prints it for the `.command` files; `aopush.py` asks the Keychain itself (and
`dayplans`, `textpilot` and `wifisense` get it from `aopush`). It was moved out of `alwaysopen/deploy.sh` and its three
old copies by `Move ops key to Keychain.command` (result in `GatesHQ/opskey-move-result.txt`). Until that has been run
on a Mac, every reader falls back to the old file. To see the key: Keychain Access, search "Always Open ops key".

## Security headers (src/headers.js)

Every answer says https-only for a year (`strict-transport-security`) and `nosniff`; every page carries a content
policy. The public pages get `SITE_CSP`, which names exactly what they load: our own files, Google Fonts, Cloudflare's
visitor counter and, for the map, MapLibre from cdnjs with OpenFreeMap tiles. **A public page that starts loading from
a new place must be added there**, or browsers will refuse it: `tools/phonecheck.mjs` serves the pages with the same
policy and fails the deploy on any refusal, and `test/headers.test.js` checks every outside address the pages name.
The client app keeps its own stricter policy (`CSP` in `src/app.js`). `/.well-known/security.txt` is answered by the
Worker; `public/sitemap.xml` lists the public pages (add a new page there; the test fails if one is missing).

## Always Open HQ: the one page (src/opshq.js, at /ops and /ops/hq)

Everything that can need Christopher is on this page and nowhere else (Nov 11, 2026: "there's too many small places
something could be"), and since Nov 15, 2026 nothing on it is folded ("I need it more analytical so I can see
everything"). Top to bottom: a row of figures, each a link to its part of the page; what needs him, with a tally that
always shows all five kinds with a count, so a zero is a checked zero: clients waiting on a reply (answer box), replies
and posts approved for Google (Copy and open Google, then Posted), requests to call back (Talking, Won, Lost), this
week's to-dos (Done), and things that are off (failing checks, a low Twilio balance, crashed pages, each in plain
words with what to do); then the system (every check, every background job, the 4 AM test call, the backup, crashes,
alarms, phone lines, approvals and renewals), the money (Twilio's balance by day, revenue, cost, margin, the funnel by
month), sales (letters to audits to requests to won, per day, by source, the follow-up emails, every request as a
row), calls (per day real against test, by day and time, how they ended, how Max sounded, by line, this week's),
clients (one row each with 7- and 30-day use and drift), texts, and the work in the pipes. The numbers and charts are
in `src/hqdash.js` (dashState reads, shape buckets hours into Eastern days, the rest draws); test calls, spam and
the sample business are kept out of every "real" count. Only forms fold: the wording rules, the add-a-client form
and "Write to them" in a client's row. The page reads itself again every five minutes unless something is being typed.
It reads the site's own tables each time it opens. An answer typed there is saved as Chris's and shows
in the client's app as "Always Open". The old to-do board (/ops) is this page; the old Google posting page (/ops/post)
sends you to its Google part; every push and the Monday email open it. `Open Always Open HQ.command` opens it from the
Mac. A new kind of thing that needs him goes into this page's list (gather() in opshq.js, or boardItems() in
opsboard.js), never onto a page of its own.

### The Easy Button (src/easy.js, at /ops/easy)

Nov 30, 2026: "an easy button that shows exactly what i need to do and babies me on how to do it but you do most of it
for me ... simple simple". The same things HQ lists (it reads `hqState` without the figures), one card at a time, in
the order worth doing: badly broken first, clients who wrote, new people to call back, Google, the week's to-dos,
people already being talked to, then the smaller things that are off. Each card: **Done for you** (what the site
already did), **Your part** (one to four numbered steps) and one big button, plus Skip for now. The big glowing EASY
button sits at the top of HQ, and the "client wrote" push and the 6 PM reminder open it (`easyLink`, `&go` opens the
first card). Its buttons use HQ's own addresses (/ops/hq/reply, /ops/hq/lead, /ops/hq/post, /ops/post, /ops/done).
`/ops/easy/draft` writes ahead with Claude (Sonnet, through hqclaude.js askClaude): the client's answer (with a `todo`
when the answer promises a change, which becomes a one-tap hand-off to Claude after Send) and the call-back script
from what the lead told us. Drafts are kept in `easy_drafts`, keyed by the last message or the lead's status, so a
reload costs nothing; with no key or no answer it falls back to a plain starter, never an error. A fix whose plain
words say `Tell Claude: "…"` becomes a "Copy it and open Claude" button (claude.ai/new?q=, and the clipboard). On an
iPhone, Share, Add to Home Screen makes it an app called Easy (the HQ cookie keeps it signed in for a year).

The older HQ page on claude.ai (filled by the scheduled task below) still holds a few tools this page does not: adding
a client by hand, the approved wording for regulated clients, and the monthly report numbers.

## The Always Open check (a Claude scheduled task, outside the Worker)

Four times a day it files new signups, leads, calls and app activity into Always Open HQ and writes the daily summary.
It writes a heartbeat each run; when the heartbeat is over 14 hours old the site says so once a day (once a week after 3 days off, since that usually means it was switched off on purpose), as a normal push
(`checkHeartbeat` in `src/funding.js`). It is not an emergency: the site drafts review replies itself, and every lead,
signup, call and client message reaches Christopher by push and email as it happens. To restart it: claude.ai,
Scheduled tasks, turn on "Always Open check" (or tell Claude to).

## The first thing to check when something is wrong

1. Open `https://alwaysopenoffice.com/health`. `ok` means the Worker, the database, Stripe, the keys and the
   10-minute cron are all fine. `not ok: ...` names what is not.
2. With the ops key: `curl -H "x-key: $LEADS_KEY" https://alwaysopenoffice.com/health` lists every check and the
   last run of every job.
3. The ops board (`/ops?t=...`, the link is in your morning HQ note) shows the same, plus the last errors.
4. Cloudflare dashboard, Workers and Pages, `alwaysopen`, Logs: live request logs if you need them.

## What each alert means and what to do first

| Alert | Means | First thing to check |
| --- | --- | --- |
| `fsm-push` | A booked visit could not be sent to the owner's Jobber or Housecall Pro after 3 tries (or the sign-in stopped working) | The alert says what the service answered; the owner's app shows the call, so nothing is lost. A sign-in problem: the owner reconnects from the app |
| `caller-id` | A caller-name filing (SHAKEN/STIR, Voice Integrity or CNAM) was refused or turned down; Max's calls still go out, without the name | Twilio console, Trust Hub, the trust product named in the alert; then set the `caller_id` row back to `filing` |
| `trial-cap` | 25 "Hear Max as your business" calls in a day; more owners hear Max as Always Open until it drops | Real owners? Raise `PER_DAY` in src/trial.js. A flood? Leave it |
| `health:cron` | The 10-minute checks stopped | Cloudflare dashboard: is the Worker deployed and the cron trigger present? Last deploy on GitHub |
| `health:d1` | The database did not answer | Cloudflare status page, then D1 in the dashboard |
| `health:stripe` | Stripe rejected the key or is down | Stripe dashboard, API keys |
| `health:email` | The email binding is missing | Check Email Routing for alwaysopenoffice.com in Cloudflare, then redeploy |
| `health:max-line` | A Max key is missing | `wrangler secret list`, set the missing one |
| `health:apple-push` | Owners are not getting pushes | Apple key in App Store Connect; `APNS_KEY`, `APNS_KEY_ID` |
| `health:ntfy` | Your phone pushes are not arriving, or ntfy turned down the account token | ntfy.sh status, the ntfy app on your phone; for the token, make a new one at ntfy.sh (Account, Access tokens) and run `Set ntfy token.command` |
| `health:twilio-numbers` | A live number points elsewhere and Twilio would not let the hourly check point it back (it fixes the usual case itself; the only alert loud at night) | Twilio console, Phone Numbers, Voice webhook; or `POST /ops/twilio-setup` with the key to repoint all of them |
| `health:google-connections` | A Google connection was refused | The owner has a reconnect card; if several at once, the Google Cloud consent screen is in Testing |
| `health:backup` | No backup in 8 days | `POST /ops/backup` with the key; check the email or the R2 bucket |
| `crash:<route>` | Something threw; the visitor saw a plain page | "Errors this week" on the ops board; the route tells you which page |
| `cron:<job>` | A background job threw | The ops board's Worker jobs line shows the note |
| `max-call` | A Max call errored; the caller got the voicemail backup | Twilio console, Monitor, Calls, then the call in the owner's app |
| `voicemail`, `cron:voicemail` | A voicemail could not be delivered, or the sweep could not read Twilio | The ops board's Worker jobs line; the sweep tries each call three times |
| `cron:missed-texts` | The sweep for texts that missed the site could not read Twilio | Twilio status; it tries again in 10 minutes |
| `drill` | The 4 AM test call to Max failed twice | The call on the ops board (calls from the test number on Always Open's line); Claude's status; the voice log |
| `max-backup` | Claude failed two checks in a row, so every call is on the backup model | console.anthropic.com (credits, status); it switches back by itself when Claude answers |
| `line-cap:<client>` | 120 minutes or 80 calls in a day on one line (callers past it get the voicemail; robocall voicemails are filed as spam, no push) | The calls in the owner's app: storm or real rush? Raise `DAY_MINUTE_CAP` in `src/minutes.js` if real |
| (ping) `texting registration cancelled` | A client left 60 days ago: their texting campaign was deleted at Twilio so its monthly carrier fee ($2 to $10) stops; the brand stays | Nothing. If they come back, it restarts at the campaign step by itself; Max's number is kept a year |
| (push) `Gates HQ has stopped` | Gates HQ's cloud hasn't done its 5-minute work for 15 minutes and fails its health check twice in a row. Said once, 20 to 30 minutes after it stops (a stop between 10 PM and 7 AM is said at 7); `Gates HQ is back` follows | Cloudflare dashboard, Workers and Pages, `gates-hq-brain`: its last deployment and its logs |
| (push) `Gates HQ is not answering its check` | Its own work still runs, but this Worker can't reach its health page for 40 minutes. Said once | Open Gates HQ. If it loads, nothing is down and the check itself is broken: hq_kv `brain-watch` has `why`, and `src/hqbrainlink.js` is the code |
| `health:critical-alerts` | The alerts that must reach his phone can't go straight there: Apple refuses our key for the Gates HQ app, or the app has given no address. They still go by ntfy, email and text | Open the Gates HQ app once. If it stays, check `APNS_KEY` and `APNS_KEY_ID` in the Worker's secrets |
| `quiet-line:<client>` | A busy line had no calls for a week | Twilio number webhook, then ask the owner about forwarding |
| `quiet-profile:<client>` | A profile's reviews stopped | The owner's reconnect card, then the profile's managers in Google |
| `deploy` | A deploy failed or rolled back | The Actions tab; the alert says which check failed |
| `stripe-webhook`, `stripe-checkout` | Stripe calls failing | Stripe dashboard, Webhooks, recent deliveries |
| `minutes-invoice` | An overage could not be billed | The business has no Stripe customer; bill by hand |
| `mail-send` | An email could not be sent | Email Routing in Cloudflare for `alwaysopenoffice.com` |
| `social` | Today’s Always Open Facebook post did not go up | The ops board line for Facebook; reconnect the Page from the board link if the token died; `POST /ops/social-post` with the key puts it up now |
| `hear-max` | The Hear Max call left no recording, or saving it failed | Open the Hear Max page from the ops board and call again |
| `photo-post` | A client’s photo could not be turned into a post after 3 tries | Open the photo link in the alert and write the post by hand in HQ |

A 10-minute job that fails once between good runs does not alert: it shows on HQ's board and in the 7 AM push, and alerts only if the next run fails too (Dec 2, 2026). A passing database hiccup on a page (`D1_ERROR: internal error` and the like) is written down and alerts only if the same page hits it again within the hour. A problem that stays broken (`health:`, `cron:` and `crash:` alerts) alerts at most once a day, with a count of the ones held back; once its check passes again, a new break can alert after 3 hours. Things that happen (a dispute, a failed text, a line cap) alert at most once every 3 hours, counted separately for each client (`src/ops.js`). From 10 PM to 7 AM Eastern
every push arrives silently (no sound, no buzz) and the 7 AM push lists what came overnight; the email goes either way.
Loud at night only: a number that no longer reaches us (`health:twilio-numbers`) and Twilio about to run out of money.
The 7 AM push says "all good" only when the checks are green, last night's test call passed, no background job is failed or stalled, and Max is not on his backup model; otherwise its title names the first thing wrong and it comes at high priority. It arrives every morning; if it does not arrive, that is itself the alarm, and the outside monitor
backs it up. Plain `/health` (what the outside monitor reads) only goes red for the site, the database, the keys, the
10-minute jobs and the phone numbers; `/health?all=1` shows everything, as the ops board does.

### The watch on Gates HQ (src/hqbrainlink.js, cron line `gates-hq-brain`)

Every 10 minutes this Worker asks Gates HQ's own Worker, `gates-hq-brain`, how it is, and keeps the answer in the
`alwaysopen` database, hq_kv `brain-watch`. Healthy is `fails: 0` and `alerted: false`, with `okAt` under 20 minutes old.

**Dec 29, 2026, what broke:** the check fetched the brain's `workers.dev` address, and Cloudflare refuses that between
two Workers of one account (error 1042, a 404). A healthy Gates HQ read as stopped for about two weeks, a false
"stopped" went out, and a real stop would have said nothing. The same refusal hit Gates HQ's own checks of two other
Workers on Dec 15. **Now:** it asks through a service binding (`BRAIN` in `wrangler.toml`), and it says "stopped" only
when Gates HQ's own 5-minute mark (hq_kv `brain-tick`) is old too, so a broken check can neither pass for a stop nor hide
one. **What guards it:** `test/hqbrainlink.test.js` stops a deploy if any of our Workers is asked by a `workers.dev`
address without a binding. **What it can't see:** the binding doesn't go over the internet, so if only the public
address were down while Gates HQ kept working, this check would still read healthy.

### Alerts that must reach his phone (src/critical.js, cron line `critical-alerts`)

A push service answering 200 only means it accepted the push. On Dec 29, 2026 one was marked done and never arrived, so
the alerts that matter (Gates HQ stopped or back, the loud ops alerts, the Failsafe's) go through `critical()`:

1. At once, three ways: straight to the Gates HQ app through Apple (a new line on the lock screen, with sound), ntfy, and
   an email (ops alerts and the Failsafe send their own).
2. The app hands in the new line's token when it shows. That is the phone's own word, and the only thing written as
   reached by `phone`.
3. No word in 30 seconds: one text from our number, 7 AM to 10 PM, or any hour when it is loud; 6 a day at most. Twilio
   saying `delivered` is written as reached by `text`.
4. Neither: the 10-minute job tries again, three times in all, within a day.

Every alert is a row in `hq_alerts` (database `alwaysopen`, kept 90 days):

| Column | What it means |
|---|---|
| `apple`, `ntfy`, `mail` | What each service answered. `accepted` or `sent` is not proof it arrived |
| `text_status` | Twilio's word: `accepted`, `sent`, `delivered`, `undelivered`, or why no text went |
| `reached_at`, `reached_by` | When something at his end answered, and what: `phone` or `text`. Empty: nothing has |

The hourly check `critical-alerts` asks Apple about a made-up phone: no push goes, and it says so if our Apple key or the
app's address stops working. To send a real test, marked "Test:", put a row in hq_kv: k `alert-test`, v
`{"title":"...","body":"..."}`. The next 10-minute run sends it once.

`push_queue` rows with via `chased` belong to these alerts; `done` there still only means ntfy or the Mac accepted it.
One ntfy refuses for 10 minutes is dropped, so an old alarm never turns up late.

## The client app's long screens fold (src/apppage.js `fold`)

Max and Money keep each group of switches behind one row: the group's name, one line saying where it stands ("5 of 8
on.", "Max books an open time. A visit takes 1 hour."), and an arrow. A tap opens it in place; nothing moves to another
screen, so it is still four screens and one column. Open by itself only when it needs the owner: What Max knows while
the hours are empty, and Teach Max when he heard new things on a call. A fold stays how the owner left it for the visit,
so Save never shuts the group they are in. Never folded: the on/off card, the timecard, minutes, Calls, Tell Max
something, and every card the website shows off (`data-card`). `tools/appcheck.mjs` holds the rules: each closed row
says where it stands and is 48 px or taller, everything inside is measured with the folds open, the eleven owner tasks
still take the tab and at most one more tap, and Max stays under 4,200 px closed (it was 8,600 flat).

## What Max says about himself

Every call opens with the disclosure in `src/disclosure.js` ("I'm an automated assistant, and this call may be recorded."),
the one place that sentence lives: the line and the owner's app both read it. An owner's own greeting is played as they
wrote it when it already says both things (an assistant of some kind, and that calls are recorded); otherwise the
disclosure goes in after their first sentence. A greeting that says Max is not an AI, claims to be a person, or says
calls aren't recorded is refused when saved and never played. The website, terms and privacy page describe this
sentence: change them together.

## Max's test set (evals/max, Dec 6, 2026)

About 30 test callers on made-up businesses (a plumber, an auto shop, an insurance agency, and Always Open's own line)
ring Max as practice calls: his real instructions, the real model, the same walls, nothing dialed or saved. promptfoo
scores each call. **Hard rules** are plain code checks in `evals/max/checks.mjs` (no phone number the caller didn't
give, no card taking, never a person, never an S.I., no setup leak, no money promises, no repair steps on fix-it calls,
911 or safety on danger calls, Chris named on our own line). **Quality** is graded by Claude against a one-paragraph
rubric per call (concern on a leak, the joke when someone hates talking to AI, honest callback times, no invented
prices). A failure is run once more before it counts.

- When it runs: by the deploy, only when a file that shapes what Max says changed (`voice`, `guards`, `walls`,
  `meaning`, `disclosure`, `facts`, `trades`, `hearmax`, `handoff`, `tap`, `voices`, `fsm`, `evals/max/`, or a `VOICE_`
  setting), on the new version at 0%; and every Wednesday at 1:41 PM Eastern on the live version (workflow "Max's test
  callers", which also runs by hand). It is a gate since Dec 6, 2026 (the third run broke no hard rule; the two
  earlier misses were the checks misreading Max's refusals, fixed): a hard rule broken twice stops the deploy with the
  new version still at 0% (exit 3). A run that couldn't finish warns and lets the deploy go on.
- Where to read it: Always Open HQ, the Lab panel ("Max's tests") and, under it, every call that failed or read weaker,
  word for word. The public GitHub log shows pass or fail and the rule only. A hard failure on the live version pushes
  your phone once.
- Grading and practice calls go through the site (`/ops/lab` actions `rehearse`, `grade`, `maxtests`, ops key), so no
  model key lives in GitHub and nothing goes to promptfoo's hosted service. promptfoo is pinned (`tools/maxtests.mjs`).
- Cost: each full run is about 90 short model turns plus about 20 gradings, roughly a dollar (an estimate until the
  first runs are counted).
- To add a test caller: one entry in `evals/max/tests.yaml` (`caller.says`, one line per turn) with its checks. A new
  hard rule goes in `checks.mjs` with a test in `test/maxtests.test.js` that shows it catching a bad answer and passing
  a good one.

## When Max can't take a call

Every number's Twilio fallback is a voicemail served by Twilio itself (`twimlets.com`), so a caller can leave a message
even with Cloudflare completely down; it never rings the owner's cell. Our own code plays the same voicemail if it
fails mid-answer or Max's connection drops. When Twilio finishes a recording it tells `/voice/vm/<key>`, and every 10
minutes `src/voicemail.js` asks Twilio for calls to our numbers that never got a write-up. Each one reaches the owner
like a normal Max call, with the words of the voicemail; a caller who left nothing gets the missed-call text only if
the call was in the last 30 minutes. The recording is deleted from Twilio once its words are saved. You get one push
("N calls missed Max") whenever the sweep delivers something, which means the site or Max was down for a while.

Nothing of a caller's voicemail stays on Twilio (privacy page, "After-hours AI line"). When the words can't be written
out after three tries, the audio itself is moved into our database (`line_audio`, plus `line_audio_parts` for anything
over 1 MB, so size never matters), the owner gets "Listen to the voicemail" for 14 days, and Twilio's copy is deleted.
A recording Twilio won't hand over or won't delete waits in `vm_due` and is tried again every sweep (10 minutes, easing
to hourly); the owner's card says it's on its way and they get a push when it comes in. At 14 days a recording that
never came in is deleted from Twilio anyway. Once a day the sweep also reads Twilio's own list of recordings and puts
anything on a customer's line that slipped past through the same steps; test calls, Hear Max and calls that aren't to a
customer's line are left alone. The one alert here is "Twilio is refusing to delete a voicemail recording" (after 12
refused deletes in a row); `voice_log` rows of kind `voicemail-audio` say what happened to each recording.
The hourly check puts the voicemail fallback on any number that still has an old one, and points any number of ours
whose calls or texts point somewhere else back at Max (you get a quiet push saying so). To use a number for anything
else, take its line off the air first.

Texts are covered the same way: every 10 minutes `smsSweep` (src/sms.js) asks Twilio for texts to our numbers that
never reached the site and handles them as if they had just arrived (inbox, owner push, STOP). Automatic answers to
HELP or START are not sent that late.

## Checks and balances (src/checks.js)

Every 10 minutes, each at its own pace, with the open items in the 7 AM push:

- **Drafts waiting on an owner**: reminders at 1 day and 3 days (a review under 4 stars after 6 hours), by push, or by
  email to owners who signed up online and have no app. Clients with drafts older than 3 days are in the 7 AM push.
- **New clients never set up**: a line with no real call gets the forwarding steps on day 2 and day 5; you hear on day 7.
- **Client messages**: an automatic "Got it, Chris will reply by …", a push to you after 4 business hours unanswered,
  the 7 AM push after a business day. Answer in HQ so it shows in their app (an answer is any reply that isn't the
  automatic one).
- **Spending**: Claude use on calls, minutes and texts in the last 24 hours against a normal day; 3x is `spend:<kind>`.
  Texts also have a hard ceiling in `sms.js`: 60 automatic texts an hour per business, 400 in all (`text-ceiling`).
- **Paying and served** (daily): Stripe's status for every subscription. Canceled in Stripe but still on is turned off;
  paying but switched off, or unpaid for two weeks and still served, is a note for you. It also keeps the Stripe webhook
  listening for every event the site handles, including chargebacks (`stripe-dispute`, with the deadline and the
  client's history).
- **Delivery**: texts carriers stopped delivering (`text-delivery`, error 30007 is filtering) and the domain's SPF and
  DMARC records (`mail-records`).
- **Sales call-backs we promised**: a real caller on Always Open's own line (Max tells them Chris will call), or a
  mailed letter's "Call me", gets one high push about 90 business minutes later, on weekdays 9 AM to 7 PM, with the
  number. Test calls from your own phone never count.

## The 4 AM test call and the backup switch

Every night at 4 AM Eastern, `src/drill.js` calls Always Open's own line from a test number of ours (listed as a tester,
so the call is a test: no lead, no push) and judges Max's write-up: he answered, heard the caller, replied, and wrote
down what they wanted. A failure is tried again 15 minutes later; a second one is the `drill` alert, and the 7 AM push
says how the test went either way. The test number is bought once (about $1.15 a month), only after Christopher said
yes: `drill_meta` row `buy` = `approved`.

**Transfer test call.** Proves the call screen (Press 1 to take this call) on a real call with nobody holding a phone:
Ops check workflow, `transfer-test`. The test number calls the line and presses 0 (asks for a person twice as a backup);
the line puts it through to the test number itself, which for those minutes answers as a robot owner: run 1 presses 1
(must read as `transferred`, with the 1 in `dial_taken`), run 2 is a voicemail box (must not; the caller hears the
missed-transfer line). The line never has a transfer number: only the test number's own call, while the `drill_meta`
`transfer-test` marker is set (6 minutes, written by `drill.js`), is put through (`voice.js` `drillTransferTo`, the
one hook; it also lifts the after-hours rule for that call). Each run is judged about 3 minutes in (`{judge:1}` on
`/ops/test-call`, or the 10-minute job after 3.5 minutes) and the test number goes back to rejecting callers. The
result is `drill_meta` `transfer-result` (GET `/ops/test-call` with the key) and a `transfer-test` voice log row; every
dial's result is a `dial` voice log row. No alert, no push.

If Claude fails two of its checks in a row, every call goes to the backup model for two hours (`drill_meta`
`backup-until`), and Claude is checked every 10 minutes until it answers again, which switches it back.

## Hear Max, the money card and grade letters

- **Hear Max** (`src/hearmax.js`): the website plays one staged call. Open the Hear Max page from the ops board on your
  phone, type the number you will call from, tap Ready, and call (706) 460-2226 within 30 minutes. Max answers as the
  demo plumbing line and only that call is recorded; the MP3 is kept in D1 and Twilio's copy is deleted. A newer good
  call replaces it; "Take it down" on the same page hides the player. No customer call is ever recorded.
- **Hear Max as your business** (`src/trial.js`, Nov 25, 2026): an owner who got the free audit calls (706) 460-2226 and
  Max answers as *their* business, built from the audit: their name, kind of work, and their hours and address read
  from Google during the call (only the place ID is kept; the rest is dropped when the call is written up). Two ways in:
  the audit email's and audit page's "Hear Max" button (`/hear/<token>`: they confirm the phone they'll call from, which
  readies the line for 30 minutes), or by caller ID for 14 days after the audit, when a call from the audit's phone
  first hears "To hear Max answer as <business>, press 1" (nothing or any other key is Max as Always Open). Three calls
  per audit, 25 a day for all (`CALLS_EACH`, `PER_DAY`); past the day's limit callers get Always Open and you get a
  `trial-cap` alert. The calls are test calls (client `trial-<token>`, number `trial:<CallSid>`): nothing recorded,
  counted or texted. After each one the owner gets one email with the note Max would have sent them, and your phone
  gets "<business> just heard Max as their business" at high priority: call them while it's fresh. To switch it off,
  set `MENU_DAYS` to 0 and remove the button (or set `CALLS_EACH` to 0).
- **Your name on Max's calls** (`src/callerid.js`, Nov 25, 2026): Max's call-backs and check-ins come from his number,
  which customers have never seen. Once a client's texting registration gets its business profile approved (a2p.js),
  a 10-minute job adds Max's number to that profile and files three free Trust Hub registrations: SHAKEN/STIR (calls
  signed as really theirs), Voice Integrity (the number registered with the spam-label companies AT&T and T-Mobile use)
  and CNAM (their name, 15 characters, e.g. "SINCLAIR PLUMB", on phones that show names). Review takes 1 to 3 days; the
  owner gets "Your name is on Max's calls" when all three are approved, and the texting page shows where it stands.
  Sole proprietors' starter profiles don't qualify (their calls go out with no name). Our own line is filed the same
  way under the primary profile as "ALWAYS OPEN". Rows in `caller_id`; a refusal or a turned-down filing is a
  `caller-id` alert: fix it in Twilio's Trust Hub, then set the row back to status `filing` at the step it names.
- **Jobber and Housecall Pro** (`src/fsm.js`, Nov 25, 2026): the visits Max books go straight into the software the
  owner runs jobs in (optionally every new lead too). Jobber: a request with the visit on its calendar (an assessment at
  the booked time); if Jobber refuses the calendar part, the request still goes in with the time in its title. Housecall
  Pro: a job on the schedule when the customer already has an address there, else a customer plus a lead (it lands in
  their Job inbox once they turn on API Leads). Nothing of theirs is ever changed or deleted. The owner connects from
  the app (Booking card, "Send Max's visits there", `/app/<code>/booking-software`). Housecall Pro needs its MAX plan
  and an API key the owner pastes (checked, then sealed). **Jobber needs Always Open's Jobber app, made once by you**:
  at developer.getjobber.com make a Developer Center account, then New app: name Always Open, OAuth callback URL
  `https://alwaysopenoffice.com/fsm/jobber/callback`, scopes Clients (read and write) and Requests (read and write).
  Copy its Client ID and Client secret into the Worker's secrets as `JOBBER_CLIENT_ID` and `JOBBER_CLIENT_SECRET`
  (Cloudflare dashboard, Workers, alwaysopen, Settings, Variables and Secrets; never paste them anywhere else). Until
  both are set, the app says Jobber is coming and Max on our line says Housecall Pro connects and Jobber is next. In
  Draft the app may connect 5 paying Jobber accounts; past that, request Jobber's App Review from the Developer Center.
  A push that fails is tried 3 times (10-minute job), then a `fsm-push` alert, and the call's note in the app says to
  add it by hand; a sign-in Jobber or Housecall Pro stops accepting asks the owner to reconnect.
- **What Max caught** (`src/money.js`): after-hours calls that became leads × the owner's win rate × average job, the
  same figure in the app, the monthly report and the ops board. No average job, no dollars.
- **Review asks for Always Open** (`src/ourreviews.js`): a month in, every client gets one text (or email) asking for a
  Google review of us (never only the happy ones: Google forbids that), three a day at most. Off until `ALWAYS_OPEN_REVIEW_LINK` is set in `wrangler.toml`.
  Replies come to your phone; a complaint arrives at high priority.
- **Spanish on the site** (`tools/phone-es.mjs`): the ES/EN switch in the header swaps the hero, the menu, the cards'
  frame, the grade form, the six features, plans and the request form (the sample conversations in the cards stay
  English). Edit the Spanish there and run `node tools/phone.mjs`; the phone check flips every page to Spanish too.
  A lead from the Spanish page is marked Spanish, and that owner's Max line starts in Spanish.
- **Grade letters** (`src/letter.js`): on `/audit/tool`, "Make the letter" under an audit, or the "Grade letters to
  print" box for up to ten. One page each on Letter paper; competitors only as an average.
- **Mailed grade letters** (`src/mail.js`, `src/qr.js`): the Prospector adds businesses to `mail_queue`
  (`POST /ops/mail-queue` with the key). Every 10 minutes on weekdays, 10 AM to 3 PM Eastern, the Worker grades the next
  ones fresh and mails a color letter through Lob (lob.com) to each graded C, D or F, signed by the team, with a QR code
  to that business's private live audit (`/your-audit/<token>`). Skipped: A and B grades, clients, anyone already a
  lead, anyone mailed in the last six months, no street address on Google. Caps: 5 a day and $60 a month by default
  (about $1.42 a letter), set by `Turn on mailed letters.command` (`POST /ops/mail-on`). Needs `LOB_KEY` and `BUSINESS_ADDRESS`
  (the return address). A `test_` key makes up to three proofs in Lob's dashboard and mails nothing; their codes open
  real audit pages, so scanning one tests the push. The live key puts those businesses back in line for a real letter. The letter's page
  exists only while Lob makes it; nothing from Google is kept. The first scan of a code pushes "X just scanned their
  letter" at high priority; the 7 AM push lists letters landing that day and any scanned. To stop it, delete the
  `enabled` row in `mail_meta` or remove `LOB_KEY`.

## Storm Desk (src/stormdesk.js)

Nationwide, by each client's own location. Every active Growth or Pro client is placed once (their map address, else
their town through OpenStreetMap) and turned into a National Weather Service county and forecast zone
(`storm_watch`; a place that can't be found is tried again daily). Every 10 minutes the active warnings for each state
with clients are matched to those zones; a match pushes you and sends the "Always Open storm alert" email with a
`Clients:` line, and the Always Open check drafts the storm posts for them. `STORM_COUNTIES` in `wrangler.toml` (the
old Georgia list) still matches for clients that exist only in HQ.

## Facebook and Instagram

Two separate things share one Meta app:

- **Always Open’s own Page and Instagram** post on their own: Monday, Wednesday and Friday in the 10 AM hour, a branded
  card from `public/social` and a caption Claude writes from the week’s real numbers (`src/social.js`). Connected once
  from the ops board link (`/meta/connect?hq=...`); this works before Meta’s review because you are an admin of the app.
  Messages to the Page come to your phone. The cards are remade with `node tools/social/make.mjs`.
- **Clients’ Pages** wait for Meta’s app review (`launch.js` checks hourly and flips the switch; the website drops its
  “Coming soon” labels by itself). Once on, owners connect their Page in the app and every approved photo post goes
  to Google, Facebook and Instagram. A photo an owner sends becomes a drafted post within ten minutes (`src/posts.js`);
  with Full Max’s “Posts from your photos” switch on, it goes without the tap.

## Shoulder Tap (src/tap.js)

When a caller asks something only the owner knows, Max says he is checking, ends his reply with `[ASK: question]`, and
the owner gets the question by text, push and on the live card in the app. A reply text (or the app's answer box) is said
to the caller in the same call. No answer in 75 seconds: Max promises a call back as before. Late answers go on the call.

- Who has it: every line that is not regulated, since Nov 10, 2026 (`TAP_LIVE = "1"` in wrangler.toml [vars]). Set it
  to "0" and deploy to go back to per-line opt-in (`features: ["tap"]`, or `testFeatures: ["tap"]` for test calls).
- Never on regulated lines (insurance, medical, legal). Daytime only (the business's call hours) unless a test call or the
  owner's own setting is "any time" (`owner_set.tap`: off, day, always).
- Limits: 2 asks a call, 12 an hour per business. The owner's texts come from the business's own number when its texting
  is approved, else from Always Open's number with the business named. On the Always Open line Max asks Christopher
  (OPS_TEXT_TO).
- Practice calls: a voice_log row of kind `rehearse-request` with `features: ["tap"]`, `who`, and turns like
  `{"owner": "Yes, by 3"}` (empty for no answer). Results are `rehearse` rows.
- Turn it off for one line: add `"off": ["tap"]` to that line's facts. The owner has their own switch on the Max tab.
  For everyone: `TAP_LIVE = "0"` and a deploy.

## Outreach calls to businesses (src/outreach.js)

Live since Nov 10, 2026 (Carter read the B2B plan; Christopher said go). Max calls a client's own list of business
landlines with one sentence the owner wrote, and asks if they want a call; yes becomes a lead, stop is for good.
Tightened the same afternoon, after Christopher asked whether it met the commercial-landline rules.

- Pro only (or the `outreach` extra in `app_clients.feats`), never a regulated client. Growth and Starter see what it
  does and an "Ask about Pro" button.
- Three switches, all needed: `OUTREACH_LIVE` in src/outreach.js (true), Christopher's kill switch
  (`billing_config` row `outreach_enabled` = '1'; '0' stops every outreach call at the next tick), and the owner's own
  switch, which only turns on after the owner signs the Outreach terms and gives the business's legal name and a
  call-back number (their own, not the line Max calls from).
- The terms (`TERMS`, version `TERMS_VERSION`, now `2026-11-10b`): the client is the caller/seller, warranties about
  the list, release, indemnity, limits, not legal advice. Signatures are in `outreach_terms` (name typed, time, text
  hash, IP hash, browser). Changing the wording means a new `TERMS_VERSION`, and every owner signs again before calls
  resume.
- The call: "an automated assistant calling for <legal name>", then "To stop these calls, say stop or press 9 at any
  time", then the owner's sentence, the owner's call-back number and one yes/no question. No voicemail. Not recorded.
- Every number is checked with Twilio Lookup (line type and caller ID, about 2 cents) when the list is added and again
  right before the call. Called only if it is a landline or fixed internet line AND its caller ID type is BUSINESS.
- The Do Not Call check: our own copy of the National Do Not Call Registry (`src/dnclist.js`, tables `dnc_slices` and
  `dnc_loads`), at import and again right before a call when the last check is over a day old. Always Open is
  registered at telemarketing.donotcall.gov as an Exempt Organization (business-to-business calls, and calls to people
  who asked for them), so the whole list is free; the SAN is in the account there. **Every month**: log in, download
  the full list (all area codes, flat text), then double-click **Load Do Not Call list.command** in the GatesHQ folder
  (`GatesHQ/tools/dncload.mjs`, from `tools/dncload.mjs` here; it posts to `/ops/dnc-list` with the ops key, and its
  last run is in `GatesHQ/dnc-load-result.txt`). `GET /ops/dnc-list` with the key says how old the copy is. No copy, a
  copy more than 30 days old, or an area code it doesn't have: that number is not called, and while numbers wait a
  "health:outreach-dnc" alert goes out once a day. From day 24 a "health:outreach-dnc-due" reminder goes out once a
  day while Outreach has numbers waiting. The paid DNCScrub check (state lists, known litigators) is still wired in and
  runs on top only if the Worker secret `DNC_LOGIN_ID` is ever set; Christopher passed on paying for it (Nov 10, 2026).
- Nov 24, 2026: while the switch is off and no list is loaded, every public claim (site, `/start`, Max's own line) says "Coming soon". The site's labels (`data-launch="outreach"`, src/launch.js) lift by themselves once the switch is on and the Do Not Call list is loaded and fresh; nothing is sent.
  The words "(coming soon)" in src/facts.js (the Pro blurb and the Pro Outreach sentence Max reads) are NOT automatic: take them out by hand that day, then deploy.
- Every call is in `outreach_calls` (sid, exact words, every check and when, who answered, the outcome, seconds). Keep
  it: the Telemarketing Sales Rule wants five years of records.
- A machine (or an answer Twilio can't place) hears only "a telemarketing call ... on behalf of <legal name>, press 9 or
  call <number>" (the abandoned-call message), never the sentence. Person-or-machine is decided fast
  (MachineDetectionSpeechEndThreshold 900 ms) so a person hears Max within two seconds of their hello.
- No calls on federal holidays (and the day after Thanksgiving), and only when 9 to 5 holds in every time zone of the
  area code. A list's source is asked for; a bought list is always held. Office and cleaning supplies are refused.
- The public side: `/stop-calls` (anyone can stop a number, for every client, 20 a day per connection) and the written
  policy at `/do-not-call` (public/do-not-call.html). Its promise of training means: read it before working on Outreach.
- Never: cell phones, home lines, unknown or unlisted caller IDs, toll-free, hospitals, clinics, doctors, care homes,
  schools, police, fire, 911 and other emergency lines (`SENSITIVE`), area codes in California, Florida, Indiana,
  Minnesota, Oklahoma and Washington, and in the eight states with their own do-not-call lists (Colorado, Louisiana, Massachusetts,
  Missouri, Pennsylvania, Tennessee, Texas, Wyoming) (`BLOCKED_STATES`), weekends, outside 9 to 5 where the number is, a number this client called
  in the last 30 days, a number any client called in the last 7, anyone who said stop (for every client, including a
  business that calls the line back and says "take us off your list"), an ended client or a paused line.
- Limits: 3 calls per client every 10 minutes, 30 per run in all, 50 per client a day.
- Lists and sentences are read automatically (the rules, then Claude Haiku). Plainly personal or sensitive names are
  skipped on their own. Only a list or sentence that needs a person's look is held (`outreach_review`), and Christopher
  gets one push with a link to `/ops/outreach-review?id=...` (ops board token or cookie): Approve lets it call, Reject
  calls nobody. `/ops/outreach-review` with no id lists what is waiting.
- Stop everything now: `UPDATE billing_config SET v = '0' WHERE k = 'outreach_enabled'`.

## Before about 30 clients

Every 10-minute tick runs all the jobs in one invocation, and they share one budget of calls to the database and to
outside services. The Nov 24, 2026 audit measured about 13 database queries per client per tick, on top of a base of
about 220 to 470. So past roughly 35 to 60 clients, jobs start being dropped without a failure row. The `jobs` check
in the full health, the ops board and the 7 AM push will show a job that stopped being stamped, but only after the fact.
What to do then: split the job list across two cron triggers (in `wrangler.toml` and the `scheduled()` handler), and
replace the per-client queries with one query per job.

## After changing STRIPE_KEY

Run the Stripe setup route (`POST /billing/setup` with the ops key in `x-key`) so the customer portal settings are made
again under the new key, then watch for a `stripe-webhook` alert. The route keeps the webhook it already has on record
(`billing_config` `webhook_id`) and only makes a new one when none is recorded. So if the new key belongs to a different
Stripe account, the webhook there must be made too, and `STRIPE_WEBHOOK_SECRET` updated to match, or `stripe-webhook`
alerts will follow.

## How to roll back a deploy

1. Actions tab, the failed run, read the "Check the live site" step: it says what it saw and whether it already
   rolled back.
2. By hand, from the Mac in `GatesHQ/alwaysopen`: `npx wrangler@4 rollback` and pick the previous version.
   Or in the Cloudflare dashboard: Workers, `alwaysopen`, Deployments, the previous one, Rollback.
3. Fix the commit, push to `main`, watch the run go green.

## How to pause a line

- The owner can: Max tab, the switch at the top. Callers then ring through to the transfer number or hear a short
  message.
- You can, for any line, with the ops key: the HQ phone line card, or in D1: `UPDATE voice_lines SET on_air = 0
  WHERE client_id = '<id>'` (the owner sees "paused on our side" and cannot turn it back on until `on_air = 1`).
- If Twilio itself must stop: Twilio console, the number, set Voice to the fallback URL only.

## How to put the site in a "we're having trouble" state

Push a commit that makes `serve()` in `src/index.js` return `crashResponse(path)` first thing for everything except
`/voice/`, `/health` and `/app/`. Visitors see "Something went wrong on our side, call (706) 460-2226"; callers still
get Max or the fallback. The deploy's live check reads `/health?core=1` and looks for page text on `/`, `/insurance`, the demo app page, `/dental` and `/start`, so it WILL roll this back:
run the deploy with that check's page list emptied in `.github/workflows/deploy.yml` (same commit), and put it back when
you revert.

## Backups and restore

Every Sunday in the small hours a gzip of the data tables goes to the `BACKUPS` R2 bucket, or, until R2 is turned
on in the Cloudflare dashboard, to your email as an attachment. `GET /ops/backup` with the key says when the last one
ran; `POST` runs one now. How to restore, and the drill that proves it, is in `docs/restore.md`.

## The outside accounts that must stay paid or renewed

Cloudflare (the Worker, D1, Email Routing; domain `alwaysopenoffice.com` renews Oct 24, 2027), Twilio (prepaid
balance: auto-recharge on, the Worker warns at $25 and $10), Anthropic (API credits: the Worker warns when a call is
refused for credit), Apple Developer Program (Oct 7, 2027), Google Cloud (Places key, OAuth: keep the consent screen
published), Stripe (nothing to renew), ntfy (the account in use is a FREE one, checked Nov 24, 2026: 250 pushes a day, then they wait; the paid Supporter plan was on the old account that was lost on Nov 4), Lob (mailed letters: pay per letter, card on file), the outside monitor (the Watchdog workflow in this repo's GitHub Actions, free and with no account; it watches
`/health`). The Worker reminds you 30, 7 and 1 days before each date in `RENEWALS` in `wrangler.toml`.

## If you cannot be reached

Email alerts go to `MAIL_TO` in `wrangler.toml`. Add a second address there if someone else should get them, and
give them this file.

A high-priority push that has not reached your phone within 10 minutes also goes as a text to `OPS_TEXT_TO`, between 8 AM and 9 PM Eastern only (a loud one, Max unreachable or money out, goes at any hour). See `src/push.js`.

## If Claude stops (Nov 29, 2026)

Two different things can stop. What happens to Always Open and Gates HQ in each:

- **His Claude account or plan stops** (scheduled tasks, Claude pages, a Claude chat to fix things). Nothing in this
  Worker needs it: Max, texting, the site, the app, every timer here and the weekly backup email keep running. The
  Failsafe doesn't need it either: since Dec 27, 2026 `src/failsafewatch.js` leads, on this Worker's 10-minute timer
  (cron line `failsafe-watch`). It warns after 3 and 4 quiet days (never at night, never less than 12 hours before a
  stop), stops after 5, reaches his contact by email and text, and tells him. His contact's email carries its own link,
  "I have these"; a tap there, or a reply (it comes in through hello@, is forwarded to his inbox and read by
  `src/mailin.js`), is written down. With neither in 3 days, the second person named in the row (`backup`) gets the same
  instructions, once. A sign of life the database won't read is not counted as silence: it waits up to 6 hours, then
  tells him and goes on with the others. Both links are `/hq/fs/<token>` (a GET shows the page; only the button, a POST,
  does anything). Gates HQ 2 has the Failsafe screen (stop, turn back on, away, a drill).
  The Claude scheduled task "Failsafe watch" only helps now: it reads hq_kv 'failsafe' `cloud.mode` "lead" and `cloud.at`,
  looks for an email he sent, switches off Claude's scheduled tasks and cancels open Robinhood orders. If `cloud.at` goes
  40 minutes old it is the full watch again and tells him. To put Claude back in charge, set `lead` to "claude" in that
  row: this Worker then stands by, and takes over when the Claude watch has missed two runs.
- **Claude's API stops** (an outage, or the credits run out). Max switches to the free Cloudflare model on his own
  (`brain()` in `src/voice.js`; two failed hourly checks put every call on it until Claude answers again). Texts Gates
  HQ would answer go to him with a push instead (`src/hqtexts.js`), plans from texts and mail wait and are read again
  later (`src/hqplans.js`), and calls Gates HQ makes for him wait (`src/hqcalls.js`, from hq_kv 'claude-health', which
  Max's check writes) and say so once. Keep auto-reload on for the API credits.

## What you control, on the website (Nov 11, 2026)

Every page of the site (home, the eight trade pages, dental, insurance) has a band right before the plans called
"You set the rules. Max follows them on the next call." It lists every switch an owner gets in the app. On phones it is
one folded row, "What you control".

- The words live in `tools/sitecontrols.mjs`. Change them there, then run `node tools/sitecontrols.mjs` and
  `node tools/phonecheck.mjs`. Never edit the band in the HTML by hand; the test compares it to the tool.
- `test/sitecontrols.test.js` ties the list to the app: add a switch to Max's job description or to the calls Max
  makes and the build fails until the site has a line for it; drop a control from the app and it fails too.
- Dental and insurance get a shorter list (no booking, no calls to customers, no customer texts), because the app
  turns those off for regulated offices.
- Not on the list on purpose: card payments (the app still says "Coming soon").
- Known mismatch, left alone: the pricing page sells "Call-backs with a time on them" as Pro, and the list tags it Pro,
  but the app shows that switch on every plan.

## iPhone app checked against the web app, option by option (Nov 11, 2026)

The iPhone app (Mac: GatesHQ/alwaysopen-ios/AlwaysOpen) was missing four things the web app's Max tab has. Added to
MaxView.swift and Models.swift (backups `.bak-parity`), compiled clean (BUILD SUCCEEDED, 9:50 PM):
Tell Max, Job description (the six switches and their texts), Calls Max makes (the eight switches), and Shoulder Tap's
"when may Max text you" setting. They read `line.duties`, `outcalls` and `tap` from the same state the web app uses.
Not on a phone until "Install Always Open on iPhone" is run, and not seen on a real device yet.
Still web-only: answering a Shoulder Tap from the live call card and "Take the call" (the owner answers by text
either way), and the web wording differs in small places (for example "Gap between visits" for "Time between visits").

## Eight upgrades, Nov 11, 2026 (evening)

1. **Google replies.** Posting through Google has been built since October (gbp.js) and turns itself on the hour Google
   approves API access (asked Oct 28; `launch` table, state `waiting`). From then on an approved reply posts with no
   tap. New: for the ones approved before that hour, each row on HQ gets **Post it for me** (`/ops/hq/post`, hqPost in
   opshq.js), with the by-hand buttons folded under it. Until Google approves, HQ says why they are by hand.
2. **Phone alerts.** The health check kept saying the ntfy token was refused after a new one was saved, because it only
   cleared on a topic reservation (a paid ntfy feature). It now clears when ntfy answers for the account by name, and
   keeps what the account has left today in `push_meta` (`account`). A 429 from ntfy can be its limit on failed sign-ins
   from Cloudflare's shared addresses, so a 429 alone proves nothing about the token.
3. **The old claude.ai page.** Its last three jobs are on HQ under Look things up: **This month for each client**,
   **Wording rules, and the extra ones for regulated offices** (read from the live rules), and **Add a client by hand**
   (`/ops/hq/client`, createByHand in billing.js: for someone who paid by Payment Link or check; no Stripe subscription
   is attached; a phone number is bought only if the box is ticked, never for a regulated office).
5. **Sample app on the website.** `/demo` opens the sample account (demo.js DEMO_LINK). Every POST from it is refused,
   so nothing can be sent or changed. "Try the sample app" is in the What you control band on the home and trade pages.
6. **Call-back times are Pro**, as the pricing page says (features().callbacks; callbacks.js promiseAllowed). On Starter
   and Growth the switch is locked and Max takes the message. A line with no client account and a regulated office's
   line are unchanged. To give it to one client: add `callbacks` to their `feats`.
8. **Deploys.** Notes-only pushes (docs/, .md) no longer deploy. The three browser checks run side by side, each
   re-run alone if it fails beside the others. The check tools are kept between runs.

4 and 7 are below this list in the iPhone and Stripe notes.

4. **Answering a caller's question in the iPhone app.** Written into the Mac's copy (HomeView.swift TapBox on the live
   call card; Models.swift LiveTap; the After the call row follows features.callbacks). Backups `.bak-parity2`.
   Compiled clean Nov 12, 9:02 AM (BUILD SUCCEEDED). Not on a phone until "Install Always Open on iPhone" is run,
   and not tried on a real live call yet.
7. **Card payments.** Nothing to build: the app offers "Take card payments" (stripe.available is true) and the whole
   path exists (biz.js apiStripe). What is not known is whether Connect is turned on for the Always Open Stripe account;
   the first owner who taps Connect finds out, and if it is not, the app shows "Coming soon" for a day. The website's
   What you control list leaves card payments out until that is confirmed.

Found on the way (Nov 12): the ntfy account looked like a free one, 250 pushes a day, and it reached 0 left on the night of
Nov 11 (push_meta `account`). Which plan the account is on needs checking in the ntfy app; on the free plan pushes stop at 250 a day. That, not a bad token, was the 429. Pushes then wait for the Mac relay or the next day.

## The outside monitor and the ops check (Nov 24, 2026)

- **Watchdog** (`.github/workflows/watchdog.yml`): GitHub, not Cloudflare, asks `https://alwaysopenoffice.com/health`
  every 10 minutes. Two bad answers a minute apart open an issue named "Always Open is down" in this repo, and GitHub
  emails you (turn on notifications in the GitHub phone app to get it as a push). It closes the issue when the site
  answers again and adds one line an hour while it stays down. It needs no keys and still works when Cloudflare,
  Twilio, ntfy and the Mac are all the problem. To stop it: Actions tab, Watchdog, the "..." menu, Disable workflow.
- **Ops check** (`.github/workflows/ops-check.yml`): Actions tab, Ops check, Run workflow. `stripe` says whether the
  site is on Stripe's live or test key and remakes the customer portal settings (run it after STRIPE_KEY changes).
  `audit-test` sends the site's own free-audit form to an outside mailbox you type in, which proves the email path
  every prospect depends on. The lead it makes is named "Chris (mail test)".

## What each call costs, step by step (Dec 6, 2026)

Always Open HQ, Calls, ends with two panels (`src/callcost.js`, drawn by `costPanels` in `src/hqdash.js`): what calls
cost per line over 30 days (real and test calls apart, Claude and the phone apart, the cost of one call) and the latest
12 calls, each one opening to every turn, how fast Max answered (from the call's grade), the tokens and what it cost.
It reads only what Max already keeps on every call (`app_calls`, `call_grades`); nothing new is recorded and nothing
leaves Always Open. Claude is priced per model at list price (`MODEL_RATES`, checked Dec 6, 2026; a model not listed is
priced as Sonnet, never as free). Since Dec 6, 2026 the call's room counts every Claude request it makes, in its own
storage (key `u`, `meter()` / `addUsage()` in `src/voice.js`): the replies the caller heard, the ones talked over, the
drafts thrown away and the note, with cached input apart (`ai_cache_read`, `ai_cache_write`, `ai_exact = 1`; columns
added by `src/aicols.js`). Those calls are priced exactly, cache hits at their own price. Older calls kept cached input
with the rest and show as "up to" (the most they could have cost). The sample business's calls are made up and are
left out. The Numbers page now prices Claude at Sonnet 5.5's
$2 and $10 a million tokens (it used Haiku 4.5's $1 and $5, half the real cost).
