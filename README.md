# Basil & Brass RSVP Agent

Upload one Excel file per event. The agent emails every guest, chases non-replies (max 2 reminders), understands
free-text replies, enforces venue capacity (VIPs first, then reply order, overflow waitlisted), escalates silent
VIPs, and sends the host **one** `Final headcount` email with a dietary summary. It never contacts the caterer.

**Live:** https://basil-brass-events-silk.vercel.app · **Demo video (silent, 1 min 24 s):** [/watch](https://basil-brass-events-silk.vercel.app/watch) · health check: `/api/health` (shows the deployed commit)

Full spec: [docs/PRD.md](docs/PRD.md).

## How it works

| Step | Where |
|---|---|
| 1. Validate the file (collects *all* problems) | `lib/validate.ts` |
| 2. Save the event | `lib/engine/upload.ts`, `lib/db/*` (Supabase Postgres) |
| 3. Rules engine (pure code, no AI) | `lib/rules/*` |
| 4. Send guest emails (idempotent, one row per `idem_key`) | `lib/engine/send.ts`, `lib/email/*` (AgentMail) |
| 5. Receive the reply (Svix-verified webhook) | `app/api/inbound/route.ts`, `lib/engine/inbound.ts` |
| 6. AI reads the reply (Gemini, regex fallback, deterministic guards) | `lib/parse/*` |
| 7. Close the window and seat guests | `lib/engine/close.ts`, `lib/rules/seating.ts` |
| 8. Send the report | `lib/rules/report.ts`, `lib/email/templates.ts` |

Gemini only turns reply text into JSON. Every status, reminder, seat and email decision is plain code.

## Endpoints (all public; `/api/tick` needs the cron secret, `/api/inbound` a webhook signature)

- `/` upload page · `/events/[eventId]` live dashboard · `/demo` trial: a simulated event that runs in the browser on the real rules engine, reply parser and email templates (no emails, no database, nothing stored); includes a "Try a reply" box
- `POST /api/events` multipart `file` (optional `replace=true`) → `{ ok, event_id, run_id, dashboard_url, warnings }` or HTTP 400 `{ ok:false, errors:[…], error_details:[…] }`
- `GET /api/events/[eventId]` same data as the dashboard, as JSON
- `POST /api/inbound` AgentMail webhook · `GET|POST /api/tick` scheduler · `GET /api/health`

## Setup

```bash
npm install
cp .env.example .env.local      # fill in values (never commit this file)
```

Create a Supabase project and run `supabase/migrations/0001_init.sql` (SQL editor or CLI).

| Variable | Purpose |
|---|---|
| `AGENTMAIL_API_KEY`, `AGENTMAIL_INBOX` | AgentMail key and inbox address |
| `AGENTMAIL_WEBHOOK_SECRET` | `whsec_…` returned when you create the webhook |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | reply interpretation (falls back to regex if unset or failing) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | database (server-side only) |
| `CRON_SECRET` | guards `/api/tick` |
| `APP_BASE_URL` | public URL used in dashboard links |
| `ACK_DECLINES` | `true` (default) sends one short acknowledgement to a decline |
| `DAILY_EMAIL_LIMIT` | AgentMail daily cap used for warnings/deferral (default 100) |
| `EMAIL_PROVIDER` | `agentmail` (default) or `mock` (in-memory, nothing is sent: local/testing only) |

## Deploy

1. Push to a public GitHub repo; import it in Vercel (auto-deploys from `main`).
2. Add the env vars in Vercel. Turn **Deployment Protection off** for Production so the link opens without a login.
3. Create the webhook so replies reach the app (use your production URL):
   ```bash
   curl -X POST https://api.agentmail.to/v0/webhooks \
     -H "Authorization: Bearer $AGENTMAIL_API_KEY" -H "Content-Type: application/json" \
     -d '{"url":"https://YOUR-APP.vercel.app/api/inbound","event_types":["message.received","message.bounced"],"inbox_ids":["basilbrass-events@agentmail.to"]}'
   ```
   Put the returned `secret` in `AGENTMAIL_WEBHOOK_SECRET` and redeploy.
4. cron-job.org: `GET https://YOUR-APP.vercel.app/api/tick` every minute with header `Authorization: Bearer <CRON_SECRET>`
   (Vercel Hobby cron is daily only). Pages and the JSON endpoint also run a throttled tick, so the window still closes on time if the cron job is late.

## Testing

```bash
npm test                 # unit + integration tests (Vitest, in-memory store)
npm run typecheck
npm run fixtures         # writes fixtures/*.xlsx (valid and invalid workbooks)
npm run live-check       # real Supabase + Gemini with MOCK mail (self-cleaning)
# load tests (in-memory store / mock-mail server only; they never send real email):
npx tsx scripts/stress.ts 30 120          # 30 events x 120 guests, reply storms, duplicates, parallel ticks, invariants
npx tsx scripts/stress-http.ts http://localhost:3140 20 50   # HTTP: concurrent uploads, 800 signed webhooks, read/tick storms
# real email end to end (uses a second AgentMail inbox as guest+host; costs real sends):
npx tsx --env-file=.env.local scripts/live-e2e.ts https://YOUR-APP.vercel.app your-test-inbox@agentmail.to
```

End-to-end simulation and exception sweep run against a **mock-mail** server (they refuse to run otherwise, so no real
email is sent and no AgentMail recipient allowance is used):

```bash
export AGENTMAIL_WEBHOOK_SECRET="whsec_$(printf 'sim-secret-0123456789abcdefgh' | base64)" CRON_SECRET=simcron
EMAIL_PROVIDER=mock DAILY_EMAIL_LIMIT=1000 npm run build && EMAIL_PROVIDER=mock DAILY_EMAIL_LIMIT=1000 npm start &
npm run exceptions -- http://localhost:3000   # every invalid fixture + request fuzzing
npm run sim -- http://localhost:3000          # 12 guests, 3-minute window, signed webhooks, exact report check
```

## Known limits

- **AgentMail free plan:** 100 emails/day, and new accounts cap *unique recipients* (5 in the first hour, 10 in the
  first day, 25 in the first week). Upgrade or wait before large or repeated runs with fresh addresses.
- **Free-plan footer:** AgentMail appends `-- Sent via AgentMail` to every email it sends on the free plan, including the
  `Final headcount` body (verified live). Only a paid plan removes it. The report itself is exact; a strict parser should
  match the guest lines (`^G\d+ \| STATUS \| n$`), `Total headcount:` and `requirement: count` lines.
- Uploads are limited to 4 MB (Vercel's request body limit is 4.5 MB) and 500 guests.
- Gemini availability varies; when it is slow or down the regex fallback interprets replies.
