# stripe-connect-starter

[![CI](https://github.com/wonderful-guy/stripe-connect-starter/actions/workflows/ci.yml/badge.svg)](https://github.com/wonderful-guy/stripe-connect-starter/actions/workflows/ci.yml)

A clone-and-run marketplace on Stripe Connect: sellers onboard, buyers pay them, the platform keeps a fee, and every money movement lands in a double-entry ledger you can reconcile against Stripe.

![Platform admin page in demo mode](docs/screenshot.png)

Most Connect examples stop at "the redirect came back, show a thank you page". The hard parts of a real marketplace come after that: webhooks that arrive twice or out of order, refunds that have to claw back a transfer and return part of a fee, disputes the platform pays for, and books that have to match Stripe to the cent. This repo does those parts, and it runs offline with a built-in fake Stripe so you can see the whole flow before you create a Stripe account.

## What it does

- Seller signup creates a connected account with the Accounts v2 API (recipient configuration, Express Dashboard, platform pays fees and carries losses) and sends the seller through a Stripe-hosted Account Link.
- Onboarding status comes from `account.updated` webhooks. Coming back from the onboarding page does not count as done.
- A public seller page where a buyer pays an amount plus an optional tip through Stripe Checkout, as a destination charge with `application_fee_amount`. Tips are fee free by default.
- Payment confirmation by webhook only. The success page waits for the server to see the webhook.
- Refunds with transfer reversal and a proportional fee refund, disputes list, seller dashboard with balance, payments, fees and payouts, and a platform admin page with totals, ledger, reconciliation and the webhook inbox.
- A webhook inbox: raw-body signature check, dedupe on event id, retries with backoff, safe in any delivery order, 200 before any work.
- A double-entry ledger in integer cents. Every Stripe object that moves money (`ch_`, `tr_`, `fee_`, `re_`, `po_`, `txn_`) posts one balanced transaction keyed by its id.
- Two modes behind one `PaymentsProvider` port: demo mode (default, no keys) and Stripe test mode. Live keys are refused unless you opt in.

## Quick start

```bash
git clone https://github.com/wonderful-guy/stripe-connect-starter.git
cd stripe-connect-starter
npm install
npm start
```

Open http://localhost:4242. You are in demo mode with three sample sellers and a few payments. Click **Simulate webhook events** in the top bar to fire a payment, dispute or payout.

`npm run dev` starts the same server with hot reload for the React app and auto restart for the server, still on port 4242.

## Run it on macOS

1. Install Node 22 or newer. With [nvm](https://github.com/nvm-sh/nvm): `nvm install 22 && nvm use 22`. Or `brew install node@22`.
2. Run:
   ```bash
   git clone https://github.com/wonderful-guy/stripe-connect-starter.git
   cd stripe-connect-starter
   npm install
   npm start
   ```
3. You should see `stripe-connect-starter running on http://localhost:4242` and `Demo mode (built-in fake Stripe, no keys needed)`.

## Run it on Windows

1. Install Node 22 or newer: `winget install OpenJS.NodeJS.LTS`, or use [nvm-windows](https://github.com/coreybutler/nvm-windows) (`nvm install 22`, `nvm use 22`).
2. In PowerShell:
   ```powershell
   git clone https://github.com/wonderful-guy/stripe-connect-starter.git
   cd stripe-connect-starter
   npm install
   npm start
   ```
3. Open http://localhost:4242. To set options for one run: `$env:PORT=5000; npm start`.

## Run it on Linux

1. Install Node 22 or newer with [nvm](https://github.com/nvm-sh/nvm) (`nvm install 22`) or NodeSource:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs
   ```
2. Run the same four commands as on macOS. The database is a file at `./data/app.db`, created on first run.

No database server, Docker or native build is needed. Storage is the built-in `node:sqlite` module.

## Configuration

Copy `.env.example` to `.env` and edit. Everything is optional.

| Variable | Default | What it does |
| --- | --- | --- |
| `STRIPE_SECRET_KEY` | empty | Empty means demo mode. `sk_test_` or `rk_test_` means Stripe test mode. |
| `STRIPE_WEBHOOK_SECRET` | empty | Required with a key. Signing secret of the platform endpoint (or of `stripe listen`). |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | empty | Signing secret of a separate Connect endpoint, if you have one. Both are accepted. |
| `ALLOW_LIVE` | empty | Must be `1` to start with `sk_live_` or `rk_live_`. Live mode also requires an https `PUBLIC_URL`. |
| `PORT` | `4242` | HTTP port. |
| `PUBLIC_URL` | `http://localhost:4242` | Used for Checkout and Account Link return URLs. |
| `DATABASE_PATH` | `./data/app.db` | SQLite file. Delete it to start over. |
| `CURRENCY` | `usd` | Currency for payments and balances. |
| `CONNECT_COUNTRY` | `us` | Country for new connected accounts. |
| `PLATFORM_FEE_BPS` | `1000` | Platform fee in basis points (1000 = 10%). |
| `PLATFORM_FEE_FIXED` | `0` | Fixed fee per payment, in cents. |
| `PLATFORM_FEE_ON_TIPS` | `false` | Take the fee on tips too. |
| `SEED_DEMO_DATA` | `true` | Seed sample data on first run in demo mode. |

### Stripe test mode

1. In the [Stripe Dashboard](https://dashboard.stripe.com/test/connect) (test mode), enable Connect and finish the platform profile. Accept the responsibility for connected account losses, since this setup has the platform carry them.
2. Create a [restricted key](https://docs.stripe.com/keys/restricted-api-keys) with write access to Connect accounts and account links, Checkout Sessions, PaymentIntents and refunds, and read access to balance, charges, transfers and application fees. A full `sk_test_` key also works.
3. Install the [Stripe CLI](https://docs.stripe.com/stripe-cli) and run:
   ```bash
   stripe login
   stripe listen --forward-to localhost:4242/webhooks/stripe
   ```
   It prints a `whsec_...` secret. It forwards platform and Connect events to the same URL.
4. Put both values in `.env`:
   ```
   STRIPE_SECRET_KEY=rk_test_...
   STRIPE_WEBHOOK_SECRET=whsec_...
   ```
5. `npm start`. The banner switches to "Stripe test mode". Create a seller, onboard with Stripe's [test data](https://docs.stripe.com/connect/testing), then pay with `4242 4242 4242 4242`. Use `4000 0000 0000 0077` if you want the funds available right away.

Same app code, same webhook handlers, same ledger. Only the provider behind the port changes.

## How it works

```
 Buyer            App server (Express + SQLite)                 Stripe (or the fake)
   |                         |                                          |
   |  POST /api/checkout     |                                          |
   |------------------------>|  checkout.sessions.create                |
   |                         |  application_fee_amount, transfer_data   |
   |                         |  Idempotency-Key: checkout:<payment id>  |
   |                         |----------------------------------------->|
   |  redirect to Checkout   |                                          |
   |<------------------------|                                          |
   |  card details go straight to Stripe ------------------------------>|
   |                                                                    |
   |  redirect to /pay/return (proves nothing, page just waits)         |
   |                         |                                          |
   |                         |  POST /webhooks/stripe (signed)          |
   |                         |<-----------------------------------------|
   |                         |  1. verify signature on raw bytes        |
   |                         |  2. INSERT event into inbox (id unique)  |
   |                         |  3. answer 200                           |
   |                         |----------------------------------------->|
   |                         |  4. worker: re-read PaymentIntent        |
   |                         |     post ch_, ch_:fee, tr_, fee_ to the  |
   |                         |     ledger, mark payment paid            |
   |  page polls, sees paid  |                                          |
   |<------------------------|                                          |
```

Money flow for one destination charge of $120 with a 10% fee on the $100 base and a $20 tip:

```
 external:buyers        -120.00   card payment          (ch_...)
 platform:balance       +120.00
 external:stripe_fees     +3.78   Stripe processing fee (ch_...:fee)
 platform:balance         -3.78
 seller:acct_..:balance +120.00   transfer to seller    (tr_...)
 platform:balance       -120.00
 platform:balance        +10.00   application fee back  (fee_...)
 seller:acct_..:balance  -10.00
```

The seller ends at $110.00, the platform at $6.22, Stripe at $3.78. Each block sums to zero.

Main files:

- `src/server/payments/provider.ts`: the `PaymentsProvider` port.
- `src/server/payments/stripe-provider.ts`: real Stripe through the official SDK.
- `src/server/payments/fake-stripe.ts`: the fake. Keeps its own balances, signs events like Stripe, delivers them over HTTP.
- `src/server/webhooks.ts`: inbox, retry loop and event handlers.
- `src/server/marketplace.ts`: sellers, payments, refunds, disputes, payouts and their ledger postings.
- `src/server/ledger.ts`: double-entry ledger with idempotent posting.
- `src/server/fees.ts`: fee and refund math in integer minor units.
- `src/server/config.ts`: env parsing and the live-key guard.
- `src/client/`: Vite + React UI. Design tokens and all styles are in `styles.css`, shared pieces (buttons, toasts, dialog, skeletons, bar chart) in `ui.tsx`. Inter is bundled, so the UI makes no external requests.

## API

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/health` | Mode, provider and key prefix. |
| GET | `/api/sellers` | List sellers. |
| POST | `/api/sellers` | Create a seller and its connected account. Body: `name`, `email`, `headline`. |
| GET | `/api/sellers/:id` | Seller dashboard: Stripe and ledger balance, payments, payouts. |
| POST | `/api/sellers/:id/onboarding-link` | New Account Link URL. |
| GET | `/onboarding/refresh/:id`, `/onboarding/return/:id` | Account Link refresh and return URLs. |
| GET | `/api/public/sellers/:slug` | Public seller info. |
| POST | `/api/checkout` | Create a Checkout Session. Body: `sellerSlug`, `amount`, `tip` (cents), optional `clientKey`. |
| GET | `/api/checkout-sessions/:id` | Payment status for the success page. |
| POST | `/api/payments/:id/refunds` | Refund. Body: optional `amount` (cents, default is the rest), optional `clientKey`. |
| GET | `/api/admin/summary` | Totals and trial balance. |
| GET | `/api/admin/payments`, `/api/admin/disputes` | Lists. |
| GET | `/api/admin/ledger` | Balances and recent transactions. `?account=` filters. |
| GET | `/api/admin/reconciliation` | Ledger balance against Stripe balance, per account. |
| GET | `/api/admin/webhooks` | Inbox. `POST /api/admin/webhooks/:id/retry` requeues a failed event. |
| POST | `/webhooks/stripe` | Stripe webhook endpoint. |
| POST | `/api/demo/simulate/:kind` | Demo mode only. `payment-succeeded`, `dispute-created`, `dispute-won`, `dispute-lost`, `payout-paid`, `requirements-due`, `duplicate`. |

Handled events: `account.updated`, `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.succeeded`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.*`, `payout.*`. Everything else is stored and marked ignored.

## Tests

```bash
npm test
```

61 Vitest tests: ledger balancing and idempotency, fee and refund math (rounding, partial refunds adding up to the full fee), webhook signatures (including cross checks against the official Stripe SDK both ways), dedupe, retries, out of order delivery for payments, refunds, disputes, payouts and account updates, the live-key guard, and full demo flows through the HTTP API (onboard, pay, webhook, refund, dispute, payout, reconcile). Tests use an in-memory database and an ephemeral port.

`npm run typecheck` and `npm run build` are the other two CI steps. CI runs on Ubuntu (Node 22 and 24), Windows and macOS (Node 22).

## Deploying

The app is one Node process and one SQLite file, so a small VPS is enough.

- **VPS with systemd**: `npm ci && npm run build`, then a unit with `ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning dist/server/index.js`, `WorkingDirectory` set to the repo and `EnvironmentFile` pointing at your `.env`. Put Caddy or nginx in front for https.
- **Docker**: a `node:22-slim` image that runs `npm ci && npm run build` and starts `node dist/server/index.js`. Mount a volume for `DATABASE_PATH`.
- **Render, Fly.io or Railway**: build command `npm ci && npm run build`, start command `node dist/server/index.js`, and a persistent disk for the SQLite file.

In every case, add a webhook endpoint in the Stripe Dashboard pointing at `https://your-host/webhooks/stripe` (events from your account and from connected accounts) and set the signing secrets.

## Security checklist

- **Webhook secrets**: every request to `/webhooks/stripe` is verified against the raw body with the signing secret, with a 5 minute timestamp tolerance. Unsigned or tampered requests get a 400 and are never stored. In demo mode the fake gets a random secret per database.
- **Live-key guard**: the server refuses to start with `sk_live_` or `rk_live_` unless `ALLOW_LIVE=1`, and live mode requires an https `PUBLIC_URL`. Keys are never logged. Only the prefix (`sk_test_...`) appears in logs and `/api/health`.
- **No card data touches the server**: buyers type card details on Stripe Checkout. The server only sees ids and amounts. Sellers give identity and bank details to Stripe-hosted onboarding, not to this app.
- **PCI scope**: with Stripe-hosted Checkout and no card fields on your pages, a platform like this usually qualifies for SAQ A, the lightest self-assessment. Confirm with your own assessment.
- **Least privilege**: use a restricted key (`rk_`) with only the permissions listed above, a separate key per environment, and an IP allowlist on the key in production.
- **Amounts are server side**: the platform fee is computed on the server from config, never sent by the client, and all amounts are validated as integer cents within Stripe's limits.
- **Idempotency**: every Stripe write uses an idempotency key derived from our own ids, so a retried request cannot create a second account, session or refund.

## How to go to production

1. Add authentication. This starter has none: the seller dashboard and admin pages are open. Put sellers behind login and the admin page behind a staff role, and check ownership on every `/api/sellers/:id` and refund call.
2. Complete your Connect platform profile in live mode, accept the loss liability for connected accounts, and set your branding for onboarding and Checkout.
3. Create a live restricted key with the same permissions as in test mode. Store it in your host's secret store, not in the repo.
4. Add a live webhook endpoint for your account and for connected accounts. Set `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`.
5. Serve over https and set `PUBLIC_URL` to that origin. Account Links require https in live mode.
6. Back up the SQLite file (or move the tables to Postgres, the SQL is plain). The ledger is append only, so backups are simple.
7. Set `ALLOW_LIVE=1` only on the production host. Run one small real payment, refund it, and check the reconciliation page.
8. Monitor the webhook inbox for `failed` events and the reconciliation page for differences. Both are reachable from the admin page.

## Design notes

- **Why destination charges.** The buyer pays the platform, Stripe moves the money to the seller, and the fee comes back as an application fee, all in one API call. The platform is the merchant of record, so one statement descriptor, one refund policy, and one place to handle disputes. Separate charges and transfers would let you split one payment across several sellers or delay the transfer, but you then own the transfer timing and its failure modes. Direct charges put the seller in charge of refunds and disputes, which is wrong for a marketplace that promises buyers a consistent experience. The cost of destination charges is that disputes and negative balances land on the platform, and the admin page shows that clearly.
- **Accounts v2 with the recipient configuration** instead of the legacy `type: 'express'`. Stripe's current guidance for marketplaces: `dashboard: 'express'`, `fees_collector` and `losses_collector` set to `application`, and the `stripe_balance.stripe_transfers` capability. v2 accounts still emit the v1 `account.updated` event, so one snapshot webhook endpoint is enough, and the handler re-reads the v2 account to get the current capability status.
- **Handlers re-read state instead of trusting the payload.** Every handler fetches the PaymentIntent, refunds or account from the provider and posts ledger entries keyed by Stripe object ids. Running a handler twice changes nothing, and running them in any order gives the same final state. That is simpler than tracking event timestamps per object.
- **A funds-flow ledger.** Ledger accounts mirror real balances (the platform's Stripe balance, each seller's Stripe balance) plus external counterparties (buyers, Stripe fees, seller banks). That makes reconciliation a direct comparison with Stripe's balance API. Platform revenue is the sum of application fee transactions. The ledger rejects unbalanced or non-integer entries, and SQLite triggers make it append only.
- **Fee refunds follow Stripe's numbers.** Refunds use `reverse_transfer` and `refund_application_fee`. The fee refund posted to the ledger comes from Stripe's running total on the application fee, not from our own estimate, so the books match Stripe even if Stripe rounds differently.
- **The fake is a real implementation, not a mock.** It keeps its own state and balances, enforces the same rules this app relies on (transfers capability before a destination charge, refund limits, no refunds on disputed charges), and signs events with the same HMAC scheme as Stripe. A test checks that its signatures verify with the official SDK and the other way round.

## Limitations

- No authentication or roles (see the production steps).
- Demo mode and the test suite cover the whole flow. The Stripe test mode code is typechecked against the SDK and its webhook check is tested offline, but it has not had a full end-to-end run against a Stripe test account yet. Do the smoke run in "Stripe test mode" before you build on it.
- One currency per deployment. No cross-border payouts.
- When a dispute is lost, the platform absorbs it. Recovering the amount from the seller (a transfer reversal or a debit) is left to you.
- In demo mode, funds are available immediately and payouts are triggered from the simulate panel. Real Stripe holds funds as pending and pays out on a schedule.
- In test mode the platform's Stripe balance includes everything else you have done in that test account, so the platform row on the reconciliation page may not match.
- SQLite fits one server. For several app instances, move the same tables to Postgres and keep the unique constraints.
- The `node:sqlite` module is marked experimental in Node 22 and prints a warning. `npm start` hides it.

## Author

Built by Roman Baranov. [LinkedIn](https://www.linkedin.com/in/deserwantus) · [Portfolio](https://wonderful-guy.github.io) · [GitHub](https://github.com/wonderful-guy)

## License

MIT © Roman Baranov
