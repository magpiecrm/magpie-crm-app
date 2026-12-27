<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg">
    <img src="public/logo.svg" alt="MagpieCRM" width="72" height="72">
  </picture>
</p>

<h1 align="center">MagpieCRM</h1>

<p align="center">
  <strong>Find B2B prospects, get their verified work emails, and reach them with campaigns and sequences.</strong><br>
  One open-source app you can run on your own server.
</p>

<p align="center">
  <a href="https://github.com/magpiecrm/magpie-crm-app/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/magpiecrm/magpie-crm-app?label=release&color=0d7285"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-0d7285"></a>
  <a href="https://github.com/magpiecrm/magpie-crm-app/pkgs/container/magpie-crm-app"><img alt="Docker image on ghcr.io" src="https://img.shields.io/badge/docker-ghcr.io-0d7285?logo=docker&logoColor=white"></a>
</p>

<p align="center">
  <a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="As seen on Open Source Alternatives"></a>
</p>

<p align="center">
  <a href="#getting-started"><strong>Install</strong></a> ·
  <a href="https://magpiecrm.com/pricing?utm_source=github&utm_medium=readme"><strong>MagpieCRM Cloud</strong></a> ·
  <a href="https://magpiecrm.com">Website</a> ·
  <a href="#configuration">Configuration</a>
</p>

> [!TIP]
> **Don't want to self-host? [Try MagpieCRM Cloud →](https://magpiecrm.com/pricing?utm_source=github&utm_medium=readme)**<br>
> The same app, run for you. Prospect data, email verification, sending and the
> AI copilot are included, so there's no server, API key or mail setup to look after.

<p align="center">
  <img src=".github/assets/demo.gif" width="100%" alt="MagpieCRM in use: a search for founders, CEOs and CTOs, one person's email revealed and verified, five people saved to a new list with verified emails, then a campaign to that list opened in the email builder">
</p>

## What it does

- **Prospect search.** Find people by job title, seniority, industry, company
  size and country, or everyone with a given title inside one company. Results
  show who's new in their role, and nothing is stored until you save someone.
- **Verified emails.** Each person's work email is worked out from their name
  and company, then checked with their mail server before it's saved.
  Catch-all domains are flagged rather than guessed at.
- **Contacts, companies and lists.** Import from CSV, add your own fields, and
  build lists from filters over your contacts.
- **Campaigns.** A drag-and-drop email builder with templates, a spam score
  before you send, scheduling, opens and clicks, and bounces and unsubscribes
  handled for you.
- **Sequences and replies.** Multi-step outreach whose follow-ups stop when
  someone replies, emails the AI can write for each person, and an inbox to
  answer replies in.
- **Sales.** Deals, a pipeline, proposals and tasks.
- **Forms and surveys.** Hosted pages, or embeds on your own site; people who
  sign up through a form go straight onto your lists.
- **AI copilot.** Runs on your own Anthropic or OpenAI key and can search,
  build lists and campaigns, and edit designs. The same tools work from
  Claude, ChatGPT/Codex and Cursor over [MCP](#copilot-and-ai-apps-mcp).
- **Privacy built in.** A public opt-out page, an opt-out list kept only as
  hashes, and a log of where each prospect's details came from.

### Self-hosted or Cloud

| | Self-hosted (this repo) | [MagpieCRM Cloud](https://magpiecrm.com/pricing?utm_source=github&utm_medium=readme) |
|---|---|---|
| Price | Free, [AGPL-3.0](LICENSE) | Monthly plan |
| Prospect data | Your own [SocialFetch](https://www.socialfetch.dev/) API key | Included |
| Email verification | Your own verification server (needs outbound port 25) | Included |
| Sending | Your SMTP server or email provider | Our mail server, from your own domain |
| AI copilot | Your own Anthropic or OpenAI API key | Included |
| Where it runs | Your server, your data | Hosted for you |

## Getting started

### Install with one command

On a Linux server, or a Mac, with [Docker](https://docs.docker.com/get-docker/):

```bash
curl -fsSL https://raw.githubusercontent.com/magpiecrm/magpie-crm-app/main/install.sh | sh
```

It asks for your email, then makes a `magpiecrm` folder with a
`docker-compose.yml`, a `.env` holding new secrets and your login, and `data/`
for the database. It starts the latest release on http://localhost:3000 and
prints your password. Run the same command again to upgrade: your settings and
data stay. [Read the script](install.sh) before you run it if you like;
`MAGPIE_PORT` and `MAGPIE_DIR` change the port and the folder. The image is
built for x86-64, so on Apple silicon Docker runs it under emulation.

Then, in the app:

1. **Settings → Sending**: connect your SMTP server or an email provider.
2. **Settings → Data source**: add a SocialFetch API key for prospect search.
3. **Settings → Email verification** (optional): point it at a verification
   server. `bun run verifier:up` in a clone of this repo starts one; see
   [docs/proxies.md](docs/proxies.md). Without one, emails are saved as
   unverified best guesses.
4. Before you send, serve it over https on your own domain (any reverse proxy,
   such as Caddy) and set `PUBLIC_URL` in `.env`, so the unsubscribe and
   tracking links in your emails work.

### Run from source

With [Bun](https://bun.sh):

```bash
bun install
bun run dev          # dev server on http://localhost:3000
```

and a `.env` in the project root (below; at least `AUTH_EMAIL` and
`AUTH_PASSWORD`). For production, `bun run build && bun run start`.

## Configuration

Everything is set in `.env`: the one the installer made, or the one in the
project root when you run from source. Every setting:

```bash
SMTP_HOST=...            # optional — SMTP sending; or set any provider in
SMTP_PORT=...            # Settings → Sending, which overrides these
SMTP_USER=...
SMTP_PASS=...
SMTP_SENDER=...          # optional — added to Settings → Sender addresses on first start
SES_ACCESS_KEY_ID=...    # optional — send through Amazon SES without saving it
SES_SECRET_ACCESS_KEY=...#   in Settings → Sending (also SES_REGION, default
                         #   us-east-1, and SES_CONFIGURATION_SET)
SES_MESSAGE_TAGS=...     # optional — "name=value,…" tags on every email SES
                         #   sends, returned on its bounce/complaint events
EMAIL_PROVIDER=...       # optional — provider id to use when none is saved
                         #   (e.g. ses); otherwise inferred from the vars above
SENDING_MANAGED=on       # optional — the host sends through its own mail server
                         #   (EMAIL_PROVIDER=smtp with this copy's SMTP_* login):
                         #   Settings → Sending shows only sending domains, which
                         #   users verify with DNS records, and mail only goes
                         #   out from them
MANAGED_SENDING_URL=...  # with SENDING_MANAGED — the host's API that keeps the
                         #   sending domains and their DKIM keys (PUT/DELETE
                         #   /v1/mta/domains/<domain>, SMTP login as Basic auth).
                         #   Its bounce and complaint events arrive at
                         #   /api/webhooks/email/smtp as {"events":[{email,type}]}
MANAGED_BILLING_URL=...  # optional — the host bills for this copy: Settings →
                         #   Plan and billing shows the plan, to change or cancel
                         #   it, through the host's API at this address (GET for
                         #   the plan and what's for sale; POST /plan, /cancel,
                         #   /resume, /checkout, /checkout/finish, /portal-session),
                         #   with USAGE_API_TOKEN as a Bearer token
SOCIALFETCH_API_KEY=...  # optional — or add it in Settings → Data source (sfk_...)
SOCIALFETCH_BALANCE=hidden # optional — don't show the credit balance (someone
                         #   else pays); the sidebar shows this month's prospects
SUPPRESSION_SECRET=...   # recommended — keys the opt-out/suppression hashes;
                         # falls back to TRACKING_SECRET. Never rotate it.
REACHER_URL=...          # optional — or set in Settings → Email verification;
                         # e.g. http://localhost:8080; enables email
                         # verification. Without it, emails are saved as
                         # "unverified" best guesses.
REACHER_SECRET=...       # optional — matches the verification server's RCH__HEADER_SECRET
REACHER_FROM_EMAIL=...   # optional — SMTP FROM used for verification
REACHER_HELLO_NAME=...   # optional — EHLO name; should match the proxy's PTR
ANTHROPIC_API_KEY=...    # optional — the copilot's Claude key; or set in Settings → Copilot
OPENAI_API_KEY=...       # optional — the copilot's OpenAI key; or set in Settings → Copilot
REACHER_PROXIES=...      # optional — JSON array of SOCKS5 proxies:
                         # [{"host":"1.2.3.4","port":1080,"username":"u","password":"p","label":"eu-1"}]
AUTH_EMAIL=...           # required — the first login. Change passwords and
AUTH_PASSWORD=...        # add people in Settings → Team and login; changing
                         # AUTH_PASSWORD resets that login's password on the
                         # next restart (for a forgotten password).
TRACKING_SECRET=...      # required in production — signs tracking/unsubscribe links
                         # and encrypts stored provider credentials.
                         # Generate with: openssl rand -hex 32
CREDENTIALS_SECRET=...   # optional — separate key for stored credentials
WEBHOOK_SECRET=...       # needed for bounce and complaint tracking: the
                         # webhooks refuse every request until it's set
PUBLIC_URL=...           # optional — this app's public origin, for links in emails;
                         # set it behind a proxy that changes the Host header
PUBLIC_SITE_URL=...      # optional — your website; unsubscribe page links back to it
SUBSCRIBE_ALLOWED_ORIGINS=...  # optional — comma-separated origins allowed to
                               # embed the signup form (POST /api/subscribe)
DATABASE_PATH=...        # optional — defaults to ./local_db.json
USAGE_API_TOKEN=...      # optional — turns on GET /api/usage (monthly usage
                         # counts, e.g. for a hosting provider's billing) and
                         # /api/usage/allowance (monthly limits a host sells
                         # up front; see src/server/allowance.ts) and
                         # /api/usage/suppressions (opt-outs a host passes
                         # between its copies)
PROSPECTING_MANAGED=on   # optional — the host runs prospect data and email
                         # verification: hides those settings (implies
                         # SOCIALFETCH_BALANCE=hidden, VERIFICATION_HEALTH_CHECKS=off).
                         # The copy also reads the host's rules for addresses
                         # that can't be verified (GET {REACHER_URL}/v1/prospecting,
                         # see prospecting/hostRules.ts), shares company email
                         # formats as counts (POST /v1/formats, sharedFormats.ts),
                         # and hands over Format confirmed addresses by default
WEB_SEARCH_API_KEY=...   # optional — a Decodo Web Scraping API key: finds the
                         # website of a company with no LinkedIn page by web
                         # search (prospecting/companySite.ts). A hosted copy
                         # uses its host's instead.
VERIFICATION_HEALTH_CHECKS=off  # optional — skip blocklist/DNS checks of the
                         # verifying IPs, when someone else runs verification
SIGN_IN_LINK_SECRET=...  # optional — shared with a hosting portal: turns on
                         # one-time sign-in links at /auth/link (format in
                         # src/server/signInLink.ts). At least 32 characters
PASSWORD_LOGIN=off       # optional — no password sign-in; people come in
                         # through links from the host's portal
SIGN_IN_URL=...          # optional — where the sign-in page sends people when
                         # PASSWORD_LOGIN=off (the host's portal)
DNS_SERVERS=...          # optional — comma-separated resolvers (host:port allowed)
                         # for the app's own DNS lookups instead of the system's;
                         # the test stack points it at its stand-in (test/)
```

In production the app refuses to sign or encrypt anything until
`TRACKING_SECRET` (or `CREDENTIALS_SECRET`) is set, rather than falling back to a
key that anyone reading this source would know. Rotating either secret makes
previously stored provider credentials unreadable, so set them once, up front.
Secrets are deliberately not editable in the app: set them where you deploy.

See `src/server/env.ts` for the full list, including optional web push (VAPID)
and Cloudflare settings.

### Bounce handling (optional)

`cloudflare-worker/worker.js` is a Cloudflare Email Worker that parses bounce
notifications and forwards them to this app. Deploy it with two variables set
in Cloudflare: `BOUNCE_WEBHOOK_URL` (e.g.
`https://your-app.example.com/api/webhooks/bounce`) and `WEBHOOK_SECRET`
(matching the app's).

Sending providers post bounces and spam complaints to
`/api/webhooks/email/<provider>?s=<WEBHOOK_SECRET>` (the webhooks are off
until `WEBHOOK_SECRET` is set). Resend, Postmark, SendGrid, Mailgun, Brevo and
Mandrill: add both their bounce and their spam complaint events. For Amazon
SES: a configuration set (`SES_CONFIGURATION_SET`) publishing Bounce and
Complaint events to an SNS topic with an HTTPS subscription to
`/api/webhooks/email/ses?s=…`; the app confirms the subscription itself.
Cloudflare's bounces are polled instead. Plain SMTP has no way to report them
back; use the email worker above, or a provider with webhooks.

A hard bounce (the address doesn't exist, including a "no such user" refusal
at send time) marks the contact bounced, and a spam complaint or an
unsubscribe marks them unsubscribed: they're left out of every campaign and
welcome email, and one-off emails to them are refused. A soft bounce (a full
mailbox, a busy server) only counts against that campaign; the next one tries
again. Each is also remembered as a keyed hash of the address, so a contact
who's deleted and imported again comes back unsubscribed or bounced rather
than subscribed; re-subscribing them, or them signing up again, lifts it.

Campaign emails carry an unsubscribe link (added at the bottom unless the
design includes `{{unsubscribe}}`) and one-click `List-Unsubscribe` headers,
which Gmail and Yahoo require of bulk senders. It can be switched off per
campaign, except when the host runs sending (`SENDING_MANAGED=on`).

### Copilot and AI apps (MCP)

The copilot runs on Claude or OpenAI models, with **your own API key** for
either (Settings → Copilot), and you pick the model in the chat. Usage is
billed to the key's owner. The app calls the Anthropic or OpenAI API itself
and runs the tools in-process, so there's nothing else to install.

- **Claude:** an Anthropic API key (or `ANTHROPIC_API_KEY`) from the
  [Claude Console](https://platform.claude.com/). Never a Claude.ai login:
  Anthropic's terms don't allow apps to offer or relay Claude.ai sign-in, or
  to share one Pro/Max subscription between users
  ([details](https://code.claude.com/docs/en/legal-and-compliance)).
- **OpenAI** (GPT-6): an OpenAI API key (or `OPENAI_API_KEY`) from the
  [OpenAI platform](https://platform.openai.com/api-keys). Requests use
  `store: false`.

**Settings → Connect AI apps** connects outside AI apps to the same tools over
MCP at `/api/mcp` (Streamable HTTP). Create a key per app there and copy the
ready-made setup for Claude Code, Claude Desktop, Cursor, the OpenAI Codex CLI
or the OpenAI Responses API; anything else that speaks MCP over HTTP works with
`Authorization: Bearer <key>`. MCP keys are separate from the public API keys
used by signup forms, and can be revoked individually. Tools that only work
against a design open in the browser stay inside the app's own copilot. Apps
that connect from the cloud (the OpenAI API, ChatGPT, Claude on the web) need
the app on a public https address, and ChatGPT/claude.ai connectors also need
an OAuth sign-in flow that isn't built yet.

### Prospect search and data protection

Add your SocialFetch API key in **Settings → Data source** (it's stored
encrypted in the database with `CREDENTIALS_SECRET` and takes priority over the
`SOCIALFETCH_API_KEY` env var). "Test connection" checks it against
SocialFetch's free balance endpoint. The verification server and proxy
settings are under **Settings → Email verification**.

People search looks up every result's profile for their real current title and
company (3 credits per result, on top of 3 per search page). **Reveal email**
on a result finds and verifies that person's address without saving them;
saving reuses it.

Emails are verified by a self-hosted verification server (`bun run verifier:up`, free),
ideally through SOCKS5 proxies on servers with a clean IP. See
[docs/proxies.md](docs/proxies.md) for setup, reverse DNS, rate limits and IP
reputation.

Prospect search runs company search → people search → save to list. Search
results are fetched live from SocialFetch and never stored; only saving creates
contacts, and that is the only point where emails are looked up.

- **Email finding**: candidates are ranked from the person's name (accents,
  hyphens, apostrophes and surname particles handled) and checked through
  the verification server until one comes back `safe`. A verified address teaches the domain its
  pattern (e.g. `{first}.{last}`), cached globally *without* any name or
  address; catch-all status and MX are cached per domain too.
- **Statuses**: `verified`, `catch_all_likely`, `risky`, `unverified` (no
  verification server, or greylisted), `not_found` (not saved).
- **Suppression**: `/api/opt-out` is a public page where anyone can opt out by
  email, LinkedIn URL, or name + company website. Identifiers are stored only as
  HMAC hashes (`SUPPRESSION_SECRET`), matching saved contacts are deleted, and
  suppressed people are filtered out of search results and blocked at save.
  New contacts added by hand (CSV import, paste, the copilot) who opted out are
  skipped, and campaigns skip them too, unless they've since signed themselves
  up through a form or `/api/subscribe`.
  A host running several copies can give them one `SUPPRESSION_SECRET` and pass
  opt-outs between them through `/api/usage/suppressions`, so an opt-out from
  one copy applies to all of them.
- **Shared database** (hosted copies only): a host can keep one database of
  business contacts for all its copies. A copy takes part only while its host
  says it contributes: either someone there agreed to the host's Contributor
  Terms in **Settings → Prospect search**, or the host's terms have every
  copy contribute until it's switched off in the same place (MagpieCRM Cloud
  does this). While it contributes, each contact saved from prospect search
  with a verified email is sent to the host (name, job title, employer, country,
  profile address and the email; `sharedPeople.ts`). Imported and signed-up
  contacts, guessed addresses, lists and notes never are. Contacts saved the
  same way before it started contributing are offered too, in batches, except anyone who has
  unsubscribed, complained or bounced. The host is the
  controller of that database: it tells each person and takes their opt-outs,
  which reach every copy through the shared opt-out list. A copy you run
  yourself has no host and sends nothing. Where the host has switched it on,
  a hosted copy's search asks the host which of the people it found are
  already held (by a keyed hash of their profile address): their job and
  employer come from the host instead of a paid profile lookup, and their
  verified email from the host when revealed or saved. That's free to a copy
  that contributes; others pay what the lookup and email would have cost.
- **Disclosure log**: every prospected contact saved gets a hashed log entry
  (sources, timestamp, notice status). New contacts start with
  `notice_status = pending`; nothing yet delivers the notice.

Self-hosting this makes you the data controller for prospected contacts under
UK GDPR and PECR, and you must also comply with SocialFetch's terms.

## How it's built

[TanStack Start](https://tanstack.com/start) (React 19, TanStack Router and
Query) with Tailwind CSS v4, served by Bun. Contacts, lists and campaigns live
in the app's own JSON database (`src/server/db.ts`), and email goes out over
SMTP or the provider you choose in Settings → Sending. Prospect search reads
company and people data from SocialFetch (`src/server/prospecting/`).

## Scripts

| Command          | Description                          |
| ---------------- | ------------------------------------ |
| `bun run dev`    | Start the dev server (port 3000)     |
| `bun run build`  | Production build                     |
| `bun run start`  | Run the production build (`serve.ts`) |
| `bun run preview`| Preview the build with Vite (dev use) |
| `bun run test`   | Run the Vitest suite                 |
| `bun run stack`  | Run the test stack: the build with every outside service stood in for (`test/README.md`) |
| `bun run e2e`    | Run the Playwright journeys on the test stack |
| `bun run knip`   | Find unused files/exports/deps       |

## Project layout

```
src/
  routes/            File-based routes (TanStack Router)
    marketing/       Contacts, lists, campaigns, analytics
    collection/      Prospect collection / saved lists
  features/          Self-contained feature modules
    prospects/       Prospect search UI (companies → people → save) + constants
    email-builder/   Block-based email designer (canvas, blocks, compiler)
    copilot/         AI chat panel
  components/        Shared components + ui/ primitive library
  server/            Server functions, self-hosted data layer, copilot backend
    db.ts            JSON-file data store (contacts, lists, campaigns, ...)
    emailService.ts  Campaign send pipeline (reads db.ts, sends via nodemailer)
    nodemailer.ts    SMTP transport
    prospecting/     SocialFetch connector, email finder, verification client,
                     proxy router, suppression + disclosure log, save jobs
    env.ts           Centralized API keys + base URLs
    functions/       createServerFn endpoints, split by domain
    copilot/         copilot agent loop (Anthropic/OpenAI), tools, MCP server
  queryKeys.ts       Centralized TanStack Query key factory
```

Server functions are defined with `createServerFn` in `src/server/functions/`
and re-exported from `src/server/functions/index.ts`, so callers import them as
`from '.../server/functions'`.

## Styling

Tailwind CSS v4 (configured via `@tailwindcss/vite`). Global tokens and theme
live in `src/styles.css`.

## Releases and security

Run a released version (`ghcr.io/magpiecrm/magpie-crm-app:<version>`) rather
than `latest`; see [RELEASING.md](RELEASING.md) for how versions are cut.
Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## License

[GNU Affero General Public License v3.0](LICENSE). You can use, change and
self-host it; if you run a modified version as a service for others, you must
make your changes available to them under the same license.
