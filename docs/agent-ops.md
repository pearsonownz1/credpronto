# Agent Ops

The operations desk is at `/admin/ops`. Staff reach it from **Agent Ops** in the admin menu. It shows every function of the business in one place: marketing, inbound and outbound sales, orders, translation, review, shipping, support, corrections and weekly learning.

The desk shows real records only. There is no demo mode and no sample data. A section with nothing in it says so.

## Turning it on

1. Backend applies `supabase/migrations/20261206150000_agent_ops.sql`. The app does not run it. It adds twelve `ops_` tables and changes no existing table.
2. Vercel Cron picks up two new jobs from `vercel.json`. Both use the existing `CRON_SECRET`.
   - `/api/cron/agent-ops`, every five minutes: intake for new paid orders, paid leads move to Won, due follow-up emails go out.
   - `/api/cron/agent-ops-weekly`, Monday 06:00 UTC (Sunday night Pacific): the weekly learning counts.
3. Optional: set `AGENT_OPS_MODEL` to a Vercel AI Gateway model id. When unset, the agents use `TRANSLATION_MODEL`.

Before the migration is applied the desk still loads. Orders, Translation, QA & Review, Shipping and Corrections read the existing tables. The other sections say they are not switched on.

## What a person must approve

Nothing in this list leaves until a signed-in staff member presses Approve. The decision, their name and the time are stored on the `ops_approvals` row, which is the audit log.

| Gate | What runs after approval |
| --- | --- |
| First message to a lead | The email is sent. The card moves to Contacted. |
| Quote | The quote email is sent. The card moves to Opportunity. |
| Outbound sequence | Step 1 is sent. The LinkedIn note is left for staff to send by hand. The follow-up email goes out four days later unless the prospect has replied. |
| Target list | The organizations are marked kept. Do-not-contact names are removed before the list reaches staff. |
| Marketing piece | The piece is marked approved. Staff publish or post it themselves. |

Certifying a translation is still done on the order page, as before. The desk links to it.

A card on the pipeline board cannot be dragged. It moves when the matching step has finished: New lead when the form is submitted, Contacted and Opportunity when the approved email is sent, Won when the same email address pays for an order.

## The model

The model is called only on the server, through the Vercel AI Gateway (`src/lib/ops/model.ts`). When it is not configured or does not answer:

- a lead card is still created, with no score
- no message, post or sequence is drafted, and the run is recorded as failed
- every support chat message goes to a person

Nothing is made up in its place.

## Support chat

The chat button is on the public pages. It answers price questions from the price constants checkout uses (`src/lib/ops/pricing.ts`). It answers an order question only on `/order/:token`, from that order. A refund, a complaint, a legal question, a request to change a delivered document, or an answer the model is less than 80% sure of goes to a person. The agent's draft is not shown to the customer in that case. Staff answer from the Support section, and the answer is emailed when the ticket has an address.

The contact form now also creates a lead card, unless the message names an order number.

## Settings and integrations

Staff connect outside services at `/admin/settings`. This needs the second migration, `supabase/migrations/20261206170000_agent_ops_integrations.sql`.

Keys are encrypted with AES-256-GCM before they are stored in `ops_integrations`. That table has no policy for signed-in users, so a key cannot be read back through the Data API. The page shows only the last four characters. The encryption key comes from `OPS_SECRETS_KEY` when set, otherwise from the Supabase service key. If that value changes, stored keys become unreadable and must be entered again.

| Service | What it turns on |
| --- | --- |
| Claude API key | The agents call the Claude API with this key. Without it they use the Vercel AI Gateway. |
| Shippo | In Shipping, staff get a USPS rate and press Buy label. Nothing is charged before that click. The order is marked shipped, the tracking number is emailed to the customer, and tracking is checked hourly. |
| Cart reminders | An order that sits unpaid gets a card under New lead. After the wait, a reminder email is drafted. Staff approve it by default. It can be set to send automatically, or off. A sent reminder moves the card to Contacted. Payment moves it to Won. |
| Google Ads | Reads daily impressions, clicks and spend every six hours. It changes nothing in the account. |
| Google Business Profile | Staff can post the Google Business piece from the Marketing section. |

Each service has a check that calls the real service and shows its answer.

## Not connected

These are listed and marked **Not built yet** or **Not connected**. They do not run and the desk shows no numbers for them.

- Posting to X, LinkedIn, Facebook and Instagram, Meta ads, and sending the newsletter
- Text messages
- A contact data provider and a calendar for outbound
- Creating Google Ads campaigns or changing budgets
- The after-delivery rating email. The customer rating tile stays empty.
- Correction triage (our error or a customer change), and a training set or model switch from the weekly run

## Code map

| Path | Purpose |
| --- | --- |
| `src/lib/ops/agents.ts`, `sections.ts` | The agents, recipe steps, sections and colors |
| `src/lib/ops/state.ts`, `load.ts` | Everything the desk shows, built from database rows |
| `src/lib/ops/approvals.ts` | The human gates and what runs after each |
| `src/lib/ops/integrations.ts`, `shippo.ts`, `google.ts`, `carts.ts` | Stored keys, labels, Google reports and posts, cart leads |
| `src/lib/ops/leads.ts`, `outbound.ts`, `marketing.ts`, `support.ts`, `jobs.ts` | The agents |
| `src/app/api/admin/ops/` | `state` (read) and `actions` (every button), both behind the staff check |
| `src/app/api/support/chat/` | The public chat |
| `src/components/ops/` | The desk UI. `ops.css` holds the design tokens. |
