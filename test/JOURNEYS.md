# Journeys

What "every feature works" means, written as things a customer does and what
must be true afterwards. This list is the release check: Playwright runs the
ones marked **auto** on every push (`test/e2e/`), and before a release the
bug hunt (`.claude/skills/release-check`) works through the rest for each
area the release changed, on the test stack (`test/README.md`).

**A new feature adds its journey here in the same change.** Write it as a
customer would do it, with checks you can see: in the app, in the mail the
stack caught (`test/stack/mail.ts`), or in what the stand-in host was asked
(`GET /__log` on the host).

Every page, every time (`test/e2e/pages.e2e.ts`, **auto**): it loads with no
console error and no failed request, in light, dark and at phone width, both
empty and with data.

The theme (`test/e2e/theme.e2e.ts`, **auto**): it follows the system's, even
as that changes, until one is picked with the toggle; the pick then lasts.

| Status | Meaning |
|---|---|
| **auto** | a Playwright journey covers it: name in brackets |
| hunt | not automated yet: the bug hunt does it by hand in the browser |
| real | needs a real outside service: dev copy only |

## Known bugs

Found by these journeys and not fixed yet. Each is a `test.fail` (or a `KNOWN`
entry in `pages.e2e.ts`) that starts failing once it's fixed: remove the mark
and the line here with the fix.

- **Seniority does nothing in a hosted copy's people search** (P1):
  `verifiedPeopleSource.ts` only logs `input.seniorities`; it neither sends nor
  filters by them.
- **Contacts saved from a hosted search are "found by Web"** (P3): saved with
  source `web`, which the Contacts filter doesn't label as Prospect search.
- **An import counts rows, not people** (C3): one person twice says "Imported 2
  contacts" (`addContactsToList`, `server/emailService.ts`).
- **Mailboxes says "No senders yet" while it's loading** (ST1), before the
  senders appear.

## Signing in

- **S1 Sign in and out** — auto [`signin`]. Right password opens Collection; wrong one says so and stays on the login page; signing out ends the session (going back doesn't reopen it).
- **S2 View-only session** — hunt. A view link from the host (`/auth/view`, minted with the stack's `SIGN_IN_LINK_SECRET`) opens the workspace; every change is refused with a clear message; it ends after an hour.
- **S3 Change password** — hunt. Settings → Team: the new one works, the old one doesn't.
- **S4 Through an update** — auto [`updates`] for a page that can't reach the app; hunt for the rest. Restart the app while a page is open: a page that only reads data waits and fills in once it's back (up to 30 seconds), rather than an error; a change made while it's down says it couldn't reach the workspace, and isn't made twice. Down for longer than that, nobody is sent to the sign-in page, and Contacts says they didn't load, with Try again, never "0 contacts". A page opened before an update that calls something the new version doesn't have says the app was updated and offers Reload. `docker stop` lets running requests finish (up to 15 seconds) before the app exits.

## Contacts and lists

- **C1 Add and edit a contact** — auto [`contacts`]. Add one by hand; edit a field inline in the table; it shows on the contact page. Delete and Add to sequence act only on ticked contacts still in view: a search that hides one leaves it out, and choosing a list clears the ticks.
- **C2 Custom fields and columns** — hunt. Make a field from the table; give a contact a value; hide and show the column; a bad value for its type is refused.
- **C3 Import** — auto [`contacts`]. A CSV with a header row, a custom column and a duplicate: mapped, the duplicate merged, the count right, a new field made from the import.
- **C5 A contact's page** — auto [`contacts`] for notes, tasks and the company; hunt for the rest. The header says who they are (job at company, address to copy) and a strip says the next step (tick it off there), when they were last emailed and replied, and their open deals. The side panel (a Details tab on a phone) has their details, deals, company (change or link it), email status, lists and custom fields. Activity is every email (sent, opened, clicked, replied), reply (with what they wrote), form, survey (answers open in place) and note, by month with filters; the Overview shows what's up next, replies nobody has answered, and the latest. Note and Add task open their boxes; notes and sequence rows have a "…" menu (delete; pause, resume, mark as replied, remove or stop). Someone unsubscribed or bounced: a notice with Resubscribe, Email off, and no adding them to a sequence. "…" in the header copies the address or deletes the contact. The page is fetched afresh each time it opens, so a deal made, won or deleted from it, or an enrolment or answer elsewhere, shows on return; only their own replies show (not a colleague's in the thread), and one marked done in the Inbox no longer waits.
- **C4 Unsubscribe** — auto [`campaigns`]. The link in a sent email unsubscribes them; they're left out of the next send; the List-Unsubscribe header is there.
- **L1 Fixed list** — auto [`lists`]. Make a list, add contacts to it, remove one.
- **L2 List from filters** — hunt. Filters preview a count before saving; saving fills the list once; a later matching contact joins only on "Add new matches"; a filter the list can't apply is refused, never "everyone".
- **CO1 Companies** — hunt. Contacts' companies appear on Companies; a company's page shows its people.

## Email content

- **T1 Template in the builder** — hunt. Add text, image, button and columns; change the global style; save; reopen unchanged; preview matches.
- **T2 Spam score** — hunt. A campaign preview shows the score; obviously spammy words and a missing unsubscribe lower it.

## Campaigns

- **M1 Send a campaign** — auto [`campaigns`]. To a list of three (one unsubscribed): two emails caught, each with the subject, a working unsubscribe link, a List-Unsubscribe header and a tracking pixel; the campaign shows sent with two recipients.
- **M2 Opens and clicks** — auto [`campaigns`]. Loading the pixel later than a minute after delivery counts an open; within a minute it's left out (automated); following a link counts a click and redirects; Analytics shows both. Analytics dates and its date range go by when a campaign was sent, not when it was drafted.
- **M3 Schedule and cancel** — hunt. Scheduled for later sends nothing now; cancelling keeps it a draft.
- **M4 Daily limit** — hunt (hosted). With the host's cold limit set low (`/__control`), the rest goes the next day and the campaign says so.
- **M5 Test email** — auto [`campaigns`]. "Send a test" from the campaign's Preview and test reaches only the address given, its subject marked `[TEST]` once; the list's people get nothing.
- **M7 An email written as HTML** — auto [`campaigns`]. A draft whose email is HTML of its own (pasted, or the copilot's) offers Edit in the builder, not a fresh start: the builder opens it as blocks, greeting and all, and leaving without saving leaves the HTML as it was. Text with a link in it is kept as the HTML it was written as, so saving in the builder loses no link or where it goes (the unsubscribe link included), and a line break stays a line break. Unit: `loadDesign.test.ts`. A template replaces it only after a confirmation.

## Forms and surveys

- **F1 Form to contact** — auto [`forms`]. Build a form, publish it, fill it in at `/f/<id>`: a contact is made with the fields, and its welcome email is caught. A heading, intro, privacy link and thank-you page set before the first save show on the form, and sending it goes to that page. A form with "Add people to a list" off still sends its welcome email, and makes no contact. A form made from a template (Contact us) keeps the template's heading and intro.
- **F2 Embeds** — hunt. The iframe and pop-up snippets work on a plain page from another origin; hidden fields and the redirect apply.
- **SV1 Survey** — hunt. A starter picked on New survey makes one survey, however often it's clicked while the builder opens. Build one with a branch rule; take it at `/s/<id>` both ways; results show both answers.

## Prospecting

- **P1 Search people by title** — auto [`prospecting`]. Results come from the stand-in; seniority and country filters narrow them; a job title typed without pressing Enter is searched for on the first click; the next page shows new people, nobody twice; opening the page asks the host once to get its search browsers past Google's check (not again as filters change, not when it comes back on Browse companies, never in a view-only session). Hunt: a hosted search its host stops answering partway (a restart there) keeps who it had found and says it was cut off and to search again, rather than "No results".
- **P2 Reveal an email** — auto [`prospecting`]. Reveal finds the stand-in's verified address; an unverifiable domain says so; usage goes up by one lookup.
- **P3 Save to a list** — auto [`prospecting`]. Saved people become contacts with source "search"; a suppressed address is not saved; the host is sent only verified, saved people (`/__log` `/v1/pool/contribute`).
- **P4 Search inside companies and by signals** — auto [`prospecting`] for signals: with Hiring ticked, a job-title search shows (and charges for) only people at companies hiring, each with the badge, and a keyword narrows them to those whose job, employer or its industry has it (a word written as one that's two there, like "healthcare", and shorthands like "saas" or "fintech", count). Hunt for the rest: company filters and a single company search; Warm searches inside the warm companies, by name in a hosted copy (no LinkedIn id needed; a name the CRM only guessed from the domain has its LinkedIn page looked up first), a full page offers Load more for the rest there, and with none says there are none yet; a page short because employers are still being checked for hiring or funding says so, not that the signals left them out, and neither shows nor charges for those people until the check is done: they're kept for Load more, which shows those that pass (auto [`prospecting`]); with Raised funding ticked and no company, industry or size chosen, a hosted copy's search goes first inside the companies its host already knows have raised, who show their badge with no lookup, then carries on as any search (auto [`prospecting`]); New in role is refused with a job title in a hosted copy; signals badges (hiring, funding, warm) load after the results.
- **P7 People from a company register** — auto [`prospecting`]. Where the host's registry route is on, a search for an owner's title (Founder, Owner, Managing Director, Director) in the UK or US also shows people a company register names as owning or running a company: their role in the register's words, the register's page as their link (its tooltip says so), no profile. Reveal and save work as for anyone; the contact is "Found by: Company register", is never sent to the host's shared database, and a later page or the same search again doesn't show or charge for them twice.
- **P8 People a web page names** — auto [`prospecting`]. Where the host's web title route is on, a search by job title with no company, industry, size or keyword also shows people a public page names with that title (a press release, an event's speakers, a company's team page): the page is their link (its tooltip says so), their title is as that page gave it and isn't marked confirmed, and they have no profile. Reveal and save work as for anyone; the contact is "Found by: Web page" (or "Company website" from a team page) and is never sent to the host's shared database.
- **P11 A page that goes on until it's full** — real. Where the host says a page is filled (its `fillPage` rule), a search with a job title carries on by itself through the places or companies left until it has the people asked for, for up to about 25 minutes, whether or not the page stays open: people appear as they're found, under "N of the M asked for so far. Still searching". A page that still ends short says why: "in the time one search runs. Load more carries on.", "the last places searched had nobody. Load more tries the rest.", or "that's everyone this search finds." Elsewhere a page stops at three batches as before. Unit: `verifiedPeopleSource.test.ts`.
- **P5 Personas** — hunt. Draft a persona from a website (AI, stand-in): criteria fill in; using it fills the search filters.
- **P6 Prospect search by AI** — hunt. Start it, leave the page, the bell says it's done, the suggestions are there.

## Sequences and replies

- **Q1 Sequence first emails** — auto [`sequences`]. Two steps; enrol two contacts; both first emails are caught within a few minutes (a sequence sends one email per scheduler run, at least a minute apart), from the sender, each with an unsubscribe link.
- **Q2 Reply detection** — auto [`sequences`]. A reply delivered to the sender's connected inbox (GreenMail) is found: the enrolment stops, the reply shows in Sell → Inbox and the sequence's Replies tab.
- **Q3 Answer a reply** — auto [`sequences`]. Answering from the Inbox sends from the sender, threaded under their message (In-Reply-To), with a copy in the inbox's Sent folder.
- **Q4 Follow-ups** — hunt. A follow-up waits its delay and isn't sent to someone who replied.
- **Q5 Personalised emails** — hunt. With AI writing on, each person's draft is written (stand-in AI) and sent once it passes the checks.

## Sales

- **D1 Deals and pipeline** — hunt. Make a deal from a contact, drag it across stages, its page logs the moves.
- **D2 Tasks** — hunt. Add one with a due time; complete it; a due one reminds.
- **D3 Proposals** — hunt. Make one, open its public link signed out, accept it; the deal shows accepted.

## Automations

- **AU1 Automation on a new contact** — auto [`automations`]. From New automation, build a flow on the canvas: When "A contact is added", an If / else on their first name with Add to a list inside Yes, then Send an email below where the paths meet; it saves switched off. Switched on, a contact added by hand is on the list within seconds, the email is caught (merge tags filled, unsubscribe link), and the Runs tab shows the run done, step by step (the If / else says which way it went). Run now on one contact runs it again even while switched off, and leaves out who it already ran for when it runs once for each person.
- **AU6 Find, write, enrol** — auto [`automations`]. From the "Find people and write them a sequence" recipe: on Find prospects, describing who you want in words makes a persona with the AI (the stand-in answers) and picks it; it saves to a new list of its own name; Create a sequence for that persona writes a draft sequence; the For each adds each person found to the sequence made above. Run now for nobody: the run is done, says it made the sequence as a draft, and the new list and the draft sequence are there. A search carries on from where the last one with the same filters stopped, so this runs once on a fresh stack.
- **AU5 Flows** — hunt. On the canvas: + adds a step anywhere (inside a path too), a step card's ⋯ menu moves it up and down its own list or deletes it (one with steps inside asks first); the step's panel docks beside the flow on a wide screen and slides over it on a narrower one; a step missing something says so on its card and in its panel, and the bar over the flow counts them. Switch: a path per value, Otherwise for the rest. Parallel: every path runs, and the steps below wait for the slowest, waits included. For each: over a list, or over who an earlier Find prospects saved, each person's steps acting on them, the run log saying whom; below it carries on once. Insert a value puts an earlier step's output (a deal's name, a webhook's answer) in a text, and an If / else can go by one (or by whether a step was done or skipped). A step using one that isn't before it on its path is refused on save. One failing step ends the whole run, its other paths' waits included. The recipes open as flows.
- **AU2 Triggers** — hunt. Each starts its automations, for the right person: a form filled in at `/f/<id>` (any form, or one), a survey completed, a first reply to a sequence (GreenMail; a "stop" reply starts nothing), a proposal opened (not by the team) and accepted (the deal's first contact), someone added to a list (by hand, an import, a list's Add new matches, a prospect save), and a schedule (a list's people, or once for nobody) at its local time.
- **AU3 Actions** — hunt. Wait (the run says Waiting until when; switching off stops it), take off a list, add to a sequence (not someone unsubscribed or in another), create a task and a deal (not a second open one in that pipeline), move a proposal's deal to Won, set a field, notify the team (the bell), a webhook (only public https; a redirect fails), find prospects (stand-in search: saves those with a found email to the list, and that list's own automation then runs for them; saving to "a new list each run" makes a list named with the date, numbered if taken, and none when nobody is found), create a sequence (a draft whose emails the AI writes from a persona and what's offered; the stand-in AI answers; a new sequence each run, numbered if the name is taken), and add to a sequence picking the one an earlier step made. A failed step stops the run and the bell says so, once an hour at most; a skipped one doesn't.
- **AU4 Guards** — hunt. An automation that adds to a list another one listens to, which adds back, runs each once, not for ever. Hosted, an email action skips people found by prospect search who haven't signed up or replied (sequences keep to the daily limits). A deleted contact leaves no run, wait or "ran for" behind.
- **AU7 Ask the AI for an automation** — hunt. In the copilot (and from an outside AI app over MCP), ask for "every Monday, find 20 founders into a new list and add them to a sequence the AI writes": it reads the options for real ids, makes the automation switched off without asking, and says in words what it does and anything that would stop it being switched on. Asking it to switch one on, run one, or change one shows the approval first (outside apps ask their own user). A flow naming a list or sequence that isn't there is refused with the reason; one with a problem won't switch on; "why did that fail?" is answered from the run's own log. On the automation's page, the copilot knows which one the user is looking at.
- **AU8 Big queues and things in use** — auto [`automations-editor`] for the last three sentences; the rest hunt. Run now on a list of 2,000+ people with an "Only if" nobody meets: every person is skipped, none runs the steps, and Runs counts them all. While it works, and while a few hundred contacts are imported into a list an automation watches, other pages still load (a second or so, not a minute). A list an automation uses can't be deleted (it names the automation), and a deleted list's number isn't given to the next one; the same for a persona a Find prospects or Create sequence step uses (a message says so). Double-clicking Save automation, Save changes or Run now makes one automation or one run. Cancel with unsaved edits asks first. When the copilot changes the automation you have open, a page you haven't edited shows the change, and one you have warns before Save would write over it.

## Copilot and API

- **A1 Copilot** — hunt. Ask it to make a list: the stand-in AI asks for the tool, the approval shows, approving makes the list.
- **A2 MCP** — hunt. An MCP-scoped API key lists the public tools at `/api/mcp`; another key is refused.

## Settings

- **ST1 Sender and sending domain** — auto [`settings`] (hosted). Add a sender; its domain shows the DNS records; "Check now" turns it ready (stand-in); sending from it works.
- **ST2 Connect an inbox** — auto [`sequences`]. Mailboxes: connect the sender's inbox (GreenMail IMAP, no TLS); it shows connected.
- **ST3 Overview and usage** — hunt. Counts on Overview match what the journeys did; with an allowance set, the meters show it and going over refuses with a clear message.
- **ST4 Plan and billing** — hunt (hosted). The plan from the stand-in shows; add-ons offered.
- **ST5 Warmup** — hunt (hosted). A sender with a ready domain and connected inbox can switch warmup on after agreeing; one that isn't ready says why.
- **ST6 API keys and team** — hunt; the invite by link auto [`settings`] on a stack started with `--host-sign-in`. Make and revoke a key; add someone with a password. Where the host runs sign-in (MagpieCRM Cloud), invite someone by email instead: the sign-in link to send them shows and stays on the page after a reload, they're listed, the count rises, and at the workspace's limit the form gives way to saying so (two invites at the same moment don't get past it); someone the host refuses isn't added. The host's owner is marked Owner and can't be removed by anyone. Removing a person signs them out everywhere: their open browser goes to the sign-in page at its next click, and the host is told.

## Dev copy only (real)

What the stand-ins can't prove, done once per release on `dev.magpiecrm.com`
with your own addresses: one real people search, one real reveal, one campaign
and one sequence email to your own inbox (it arrives, not in spam, links work),
a reply to it detected.

## Demo copy only (real)

`demo.magpiecrm.com` (`DEMO_MODE=on`, made-up data from `bun run demo:seed`),
checked after deploying a build to it: a real people search shows every name,
company and title's employer starred and no profile links, in the page and in
what the server sent (`demoMask.test.ts` covers the shapes); Reveal shows a
starred email; Save is off; sending a draft campaign sends nothing; Settings
shows the plan's meters, a ready sending domain and a good reputation.
