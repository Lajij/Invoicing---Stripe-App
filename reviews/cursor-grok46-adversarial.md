# Adversarial review — Platform Billing plan vs `main`

**Reviewer:** Cursor Grok 4.6  
**Repo:** `Lajij/Invoicing---Stripe-App`  
**HEAD reviewed:** `83e552273c58139df167297d5a21d844ddf6c88e` (`main`)  
**Spec attacked:** `platform_billing_app_brief.md` v2.1 plus the locked v1 constraints (A1 credit-after-create, test platform, ≤50 accounts, API `2025-02-24.acacia`, no `Stripe-Account` / `on_behalf_of` / per-charge tax / Wintermeyer debit-first).  
**Method:** Open every money-path file on HEAD. Re-read current Stripe docs (idempotency, customer balance, Apps backend, `createHttpClient`, Application Fee object, webhook ordering, Tax invoicing, tax IDs, Margin Reports, Basil `2025-03-31`, AU tax invoices). No product/app code changes. No Stripe contact. No live install.

---

## Verdict

# FAIL

A1 is still possible. It is not implemented, and the brief describes the opposite sign. Several other money-path answers are missing: Stripe `Idempotency-Key` on invoice/credit POSTs, a fee ledger that can be re-audited, operator auth that is not decode-only, webhook insert-failure behavior, a test-mode reconciliation oracle, and a seller identity checklist before any AU tax invoice. Hiring a builder against this brief will encode those gaps.

A2 is not recommended. Wintermeyer debit-first is not recommended. `Stripe-Account` and `on_behalf_of` stay forbidden.

---

## Ranked findings

### P0

#### P0-1 — Retry deletes `billing_runs` and calls `invoices.create` again; no Stripe idempotency keys

**What breaks:** A retry after `draft_error` / `failed` / `voided` / stale `pending` deletes the row and creates a new Stripe invoice and a new balance transaction. A crash between Stripe success and the Supabase write looks like “no invoice” and does the same. Two Vercel workers that both pass the 10-minute stale-`pending` window both delete and both create.

**Who loses money/tax:** The connected account can receive two invoices for one period (fee + tax, twice). The platform customer balance can be credited/debited twice. Tax reports can double-count one month of application fees.

**Plan edit:** Never `DELETE` a `billing_runs` row. If `invoice_id` is set, do not call `invoices.create`. Resume from the stored invoice (re-preview only if still draft and line-less; attach the snapshot line if missing; apply A1 credit only if `balance_transaction_id` is null). Put a stable `Idempotency-Key` on every money POST (`invoices.create`, `invoiceItems.create`, `customers.createBalanceTransaction`, `invoices.finalizeInvoice`, `invoices.sendInvoice`, `invoices.voidInvoice`, `creditNotes.create`). Key shape: `billing_run:{id}:{step}`.

**File evidence:**

```191:197:backend/src/services/runBillingCycle.ts
  // If retrying, delete the old failed/error row so we can re-insert
  if (action === 'retry' && existingRun) {
    await supabase
      .from('billing_runs')
      .delete()
      .eq('id', existingRun.id);
  }
```

`resolveIdempotency` returns `retry` for `draft_error` / `failed` / `voided` and for `pending` older than 10 minutes (`runBillingCycle.ts` 27–33) and never reads `invoice_id`. `invoiceBuilder.ts` 75–86 calls `stripe.invoices.create` with no idempotency key. Same for line items (99–107) and balance transactions (`customerBalanceManager.ts` 14–19, 41–50). `invoiceSender.ts` 10 and 33 finalize/send with no key. `billing.ts` 264 voids with no key.

**Stripe docs:** [Idempotent requests](https://docs.stripe.com/api/idempotent_requests) — all POSTs accept `Idempotency-Key`; without it a retry is a new object.

**Sol 5.6:** CONFIRMED.

---

#### P0-2 — A1 requires a credit (negative). HEAD and the brief post a debit (positive). Balance is global.

**What breaks:** Stripe customer invoice balance: **negative = credit** (customer owes less); **positive = debit** (customer owes more). Credit applies to the **next finalized invoice**, not to a chosen `in_xxx`. HEAD `debitCustomerBalance` posts `amount: feeTotal` (positive). Brief §5 Step 7 says the same and names it “debit.” After invoice create, that **increases** amount due. Finalized amount due becomes roughly **2 × fee + tax**, not tax only.

If the sign is later flipped to A1 (credit) without operational locks, the credit can land on a different invoice for the same customer (operator-created invoice, retry leftover, second worker).

**Who loses money/tax:** Connected accounts are overcharged (wrong sign) or undercharged on the wrong document (global apply). Platform GST/VAT is taken on the wrong base. Rollback `amount: -feeTotal` only reverses a debit; once A1 is a credit, rollback must be a **positive** debit of the same amount.

**Plan edit (A1 stays locked; do not switch to A2):**

1. After invoice create + fee line, post `customers.createBalanceTransaction` with `amount: -application_fee_total` (credit) and `currency` from the snapshot.
2. Before that POST, retrieve the customer’s invoice credit balance. If non-zero in this currency, **stop** (`draft_error`) — leftover credit is an audit event, not something to stack.
3. Finalize **this** invoice next for that customer. No other finalize on that customer until this run is `sent` or rolled back.
4. Rollback of an A1 credit is `amount: +application_fee_total`. Log CRITICAL if that POST fails. Email JJ + builder (not only `logger.fatal`).
5. Void / failed send must reverse an unused or unapplied credit. Do not assume Stripe’s `unapplied_from_invoice` covers a credit posted before finalize if finalize never happened.

A1 is **not** impossible. The next-finalize rule is the binding mechanism. Invoice-item negative lines and A2 are out of scope.

**File evidence:**

```14:19:backend/src/services/customerBalanceManager.ts
  const txn = await stripe.customers.createBalanceTransaction(customerId, {
    amount,
    currency,
    description: `Platform fees — ${metadata.billing_run_id}`,
    metadata,
  });
```

`buildInvoice` passes `feeTotal` through unchanged (`invoiceBuilder.ts` 117–122). Rollback always negates that amount (`customerBalanceManager.ts` 41–43). Brief §5 Step 7 / §5.1 specify `amount: fee total` then `amount: -(original fee total)`.

**Stripe docs:** [Customer credit balance](https://docs.stripe.com/invoicing/customer/balance) — “You can’t choose a specific invoice to apply the credit balance to.” [Customer invoice balance](https://docs.stripe.com/billing/customer/balance) — “Negative values are treated as a credit… Positive values are treated as a debit.” Create example uses `amount=-500` for a credit ([create balance transaction](https://docs.stripe.com/api/customer_balance_transactions/create)).

**Sol 5.6:** NARROWED. Global apply is real. It does not kill A1. The HEAD/brief **sign** is a separate, fatal money bug the Sol note under-weighted.

---

#### P0-3 — UI→Vercel auth is invented. `createHttpClient()` is the Stripe API client.

**What breaks:** The documented Stripe App → custom backend path is `fetchStripeSignature()` plus `fetch` to Vercel, verified with `stripe.webhooks.signature.verifyHeader` and the app signing secret. The documented `createHttpClient()` is the HTTP adapter for `stripe-node` against **api.stripe.com**, constructed as `new Stripe(STRIPE_API_KEY, { httpClient: createHttpClient() })`.

HEAD calls `createHttpClient()` as if it were `fetch('/billing/...')`. That does not authenticate a Vercel route and does not send a JWT. Backend `jwtVerify` base64-decodes the payload, checks `user_id` / `account_id` / `exp`, and never verifies a signature. `STRIPE_APP_SECRET` is loaded and unused. Anyone who can reach the Vercel URL can forge `Authorization: Bearer <three.dot.token>` and Generate / Send All / Void.

**Who loses money/tax:** A stranger with the backend URL can stage and send tax invoices, credit customer balances, and void. That is full control of the money path.

**Plan edit:** Drop “JWT on every route” as the Apps UI contract. Document:

- UI → Vercel: `fetchStripeSignature()` + `fetch` to the CSP `connect-src` origin. Backend verifies `Stripe-Signature` with `STRIPE_APP_SECRET` over `{user_id, account_id}` (and the extra payload if used). Reject 401 on failure.
- UI → Stripe API (tax IDs, Dashboard objects): `new Stripe(STRIPE_API_KEY, { httpClient: createHttpClient(), apiVersion: '2025-02-24.acacia' })` only.
- Keep the hard UI-kit rule: `@stripe/ui-extension-sdk/ui` only. No Tailwind / MUI. The “no fetch” rule **cannot** stand for the Vercel hop; Stripe’s own backend guide uses `fetch`. Replace it with “no `fetch` to api.stripe.com; no unsigned `fetch`.”
- Webhooks stay on `constructEvent`. Non-webhook routes require the verified Apps signature. `/health` may stay public.

**File evidence:**

```39:58:backend/src/middleware/jwtVerify.ts
function verifyStripeAppJwt(token: string): { user_id: string; account_id: string } {
  // ...
  // For now, decode and validate structure.
  const parts = token.split('.');
  // ...
  const payloadStr = Buffer.from(parts[1], 'base64url').toString('utf-8');
  const payload = JSON.parse(payloadStr);
  if (!payload.user_id || !payload.account_id) {
    throw new Error('Missing required JWT claims');
  }
```

`STRIPE_APP_SECRET` is in `env.ts` 6 and never read by `jwtVerify.ts`. UI: `BillingDashboard.tsx` 19–21, 100–102; `AccountDetail.tsx` 21–24, 120–122 — raw `httpClient('/billing/...')` and even `httpClient('/v1/customers/...')` for tax IDs.

**Stripe docs:** [Build a backend](https://docs.stripe.com/stripe-apps/build-backend) — `fetchStripeSignature` + `Stripe-Signature` + `verifyHeader`. [Extensions SDK API](https://docs.stripe.com/stripe-apps/reference/extensions-sdk-api) — `createHttpClient`: “Obtain an authenticated Stripe API client.”

**Sol 5.6:** CONFIRMED.

---

#### P0-4 — One `STRIPE_SECRET_KEY` is not operator auth; env accepts live keys

**What breaks:** The platform secret key is the correct Stripe API credential for a private single-platform app. It is not tenant auth and not Dashboard-user auth. Combined with P0-3, the backend is an open billing API in front of that key. `EnvSchema` accepts any `sk_` string, including `sk_live_`.

**Who loses money/tax:** Same as P0-3. A live key in v1 also violates “test keys only” and can invoice real connected accounts.

**Plan edit:** Keep one platform secret key for Stripe API calls (no `Stripe-Account` header). Add real operator auth (P0-3). Reject startup unless `STRIPE_SECRET_KEY.startsWith('sk_test_')` while v1 is test-only. Do not treat the secret key as proof that the caller is JJ.

**File evidence:** `backend/src/config/env.ts` 4 (`z.string().startsWith('sk_')`). `backend/src/lib/stripe.ts` 4–7. `jwtVerify.ts` is the only operator gate and is decode-only.

**Sol 5.6:** NARROWED. Not a multi-tenant-SaaS finding. It is an operator-auth finding. The key is the platform key; it must not be the only lock.

---

#### P0-5 — Snapshot is a mutable total, not an auditable fee ledger

**What breaks:** `GET /v1/application_fees` is paginated (HEAD does page). The stored snapshot is `{ acct: { total, currency, feeCount } }` with no fee IDs. Totals use `fee.amount` and ignore `amount_refunded`. A later fee in a second currency is added into the first currency. Period bounds are operator `YYYY-MM-DD` passed through `new Date(...)` (UI uses local `Date` + `toISOString()`, which shifts the month for AU). Re-clicking Load Fees overwrites the blob and resets `total_invoices_staged` to 0 even if invoices already exist.

**Who loses money/tax:** Refunded application fees are invoiced and taxed. Mixed-currency accounts are invoiced in the wrong currency. JJ cannot prove which `fee_xxx` sat in a month’s invoice. A second Load Fees after Generate desynchronizes the UI from existing drafts.

**Plan edit:** Persist `fee_snapshot_items` (or equivalent) with `fee_id` UNIQUE, `amount`, `amount_refunded`, `net = amount - amount_refunded`, `currency`, `created`, `account`, `originating_transaction`. Invoice `net` only. Block an account that has more than one currency in the period (do not emit one invoice). Canonical month = UTC `[firstOfMonth 00:00:00, firstOfNextMonth 00:00:00)`. Missing `fees_snapshot_at` → **400** (not a UI warning). Stale >30 min → **400**. Do not overwrite a snapshot that already has `billing_runs` in `draft|sent|paid` without an explicit regenerate token.

**File evidence:**

```42:50:backend/src/services/feeAggregation.ts
    for (const fee of fees.data) {
      const accountId = resolveAccountId(fee.account);
      if (!accountFees[accountId]) {
        accountFees[accountId] = { total: 0, currency: fee.currency, feeCount: 0 };
      }
      accountFees[accountId].total += fee.amount;
      accountFees[accountId].feeCount++;
    }
```

`storeFeeSnapshot` overwrites (`feeAggregation.ts` 94–106). `billing.ts` 80–89 skips the 400 when `fees_snapshot_at` is null. `BillingDashboard.tsx` 62–70 builds the default month in local time.

**Stripe docs:** [Application Fee object](https://docs.stripe.com/api/application_fees/object) — `amount`, `amount_refunded`, `id`, `currency`, `originating_transaction` (set when the fee came from a destination charge).

**Sol 5.6:** CONFIRMED.

---

#### P0-6 — Webhook insert-before-success + non-23505 continue + paid→failed

**What breaks:**

1. INSERT `webhook_events` **before** handling. If the process dies after insert, Stripe retries, hits `23505`, returns 200, and **never marks the invoice paid**.
2. Any insert error other than `23505` is logged; handling **continues**. Plan/v1 rule: non-23505 insert failure → **500**, do not process.
3. `invoice.payment_failed` writes `status: failed` with no `WHERE status != 'paid'`. Stripe does not guarantee event order. A late `payment_failed` after `invoice.paid` flips a paid run to failed. The next retry of Generate treats `failed` as `retry` and (with P0-1) deletes and re-invoices.

HEAD does **not** implement the brief’s “retry after short delay if `invoice_id` is null.” It updates by `metadata.billing_run_id`, which is the right lookup. Out-of-order `invoice_id` is not the live bug. Out-of-order **status** is.

**Who loses money/tax:** Paid tax invoices stay `sent` in the app (JJ chases a customer who already paid) or flip to `failed` and get a second invoice. Collections and tax reports diverge from Stripe.

**Plan edit:** Insert a `processing` row, or insert only after success inside one transaction; on non-23505 return 500. Dedup key remains `event.id`. Update `paid` only from `invoice.paid` when `status IN ('sent','draft','pending')`. **Never** write `failed` over `paid`. Ignore `payment_failed` after `paid`. Email JJ + builder on handler 500 after paid events.

**File evidence:**

```27:42:backend/src/routes/webhooks.ts
  const { error: dedupeError } = await supabase
    .from('webhook_events')
    .insert({ event_id: event.id, event_type: event.type });

  if (dedupeError) {
    if (dedupeError.code === '23505') {
      // ... return 200
    }
    logger.error({ error: dedupeError.message }, 'Failed to insert webhook event');
  }
```

`invoice.payment_failed` at `webhooks.ts` 86–92 updates status to `failed` unconditionally.

**Stripe docs:** [Event ordering](https://docs.stripe.com/webhooks#event-ordering) — delivery order is not guaranteed. [Duplicate events](https://docs.stripe.com/webhooks#handle-duplicate-events) — log event IDs **you have processed**.

**Sol 5.6:** CONFIRMED on insert-before-success and paid→failed. NARROWED on “out-of-order events”: metadata lookup is present; the missing piece is status monotonicity, not `invoice_id` resolution.

---

#### P0-7 — Tax preview is an empty invoice; tax is computed at finalize

**What breaks:** `invoices.createPreview` is called with `customer` + `automatic_tax.enabled` and **no** `invoice_items`. The gate can return `automatic_tax.status === complete` on a $0 invoice (location only). The fee line is added **after** `invoices.create`. Stripe Tax computes the rate at **finalize**. Brief §5 Step 9 even says so. Operator “tax preview” in Step 8 has no stored preview tax on the fee line. `invoiceSender` reads `finalized.tax` (Acacia). Basil removes `invoice.tax`.

**Who loses money/tax:** Wrong location still passes if Stripe marks empty-invoice tax `complete`. Exclusive tax on `txcd_10103001` is first visible after Send. JJ cannot refuse a draft whose tax he has not seen. A silent Basil bump stores `tax_amount = 0` (`finalized.tax ?? 0`).

**Plan edit:** Preview **must** include the same fee line A1 will invoice: `invoice_items: [{ amount, currency, tax_code: txcd_10103001, tax_behavior: exclusive, description }]`. Proceed only if `automatic_tax.status === complete`. Persist preview `total_taxes` / Acacia `tax` on `billing_runs` for the operator table. Create the real invoice only after that gate. Re-check tax after finalize; if it differs from preview by more than a stated tolerance, do not send — void or leave draft and CRITICAL. Stay on `2025-02-24.acacia` in SDK **and** webhook endpoint version; pin `stripe` to a 17.x that still speaks Acacia (see P1-Acacia).

**File evidence:**

```41:45:backend/src/services/invoiceBuilder.ts
  const preview = await stripe.invoices.createPreview({
    customer: customerId,
    automatic_tax: { enabled: true },
  });
```

Line items are created only at `invoiceBuilder.ts` 99–107, after `invoices.create`. `invoiceSender.ts` 9–12: finalize, then `finalized.tax ?? 0`.

**Stripe docs:** [Tax on invoices](https://docs.stripe.com/tax/invoicing) — “Stripe calculates the tax at the published rate at the time of invoice finalization.” [create_preview](https://docs.stripe.com/api/invoices/create_preview) — `invoice_items` is how you preview those lines. [Basil 2025-03-31 preview deprecations](https://docs.stripe.com/changelog/basil/2025-03-31/invoice-preview-api-deprecations) — Basil requires `invoice_items` (or subscription/schedule) with `customer`. [Basil tax reshape](https://docs.stripe.com/changelog/basil/2025-03-31/invoice-tax-configurations) — `invoice.tax` / `total_tax_amounts` removed; use `total_taxes`.

**Sol 5.6:** CONFIRMED.

---

#### P0-8 — Tax-compliant invoice needs seller legal name, seller tax IDs, and reverse-charge evidence

**What breaks:** Stripe will render a PDF from account settings. It will not invent a compliant AU tax invoice. Stripe’s AU guide requires seller legal/trading name, seller ABN, “Tax Invoice” subtitle, GST amount, and buyer identity/ABN on sales ≥ AUD 1,000. Brief §9.1 sets Tax registrations and origin address. It does not require account tax IDs, public business name check, or a “Tax Invoice” custom field. Customer tax IDs: Stripe reverse-charges when the ID **format** is valid, **whether or not** HMRC/VIES/ABR validation succeeded, and Stripe does **not** check that the government name/address matches the Customer. HEAD `tax_id_collected = true` on any `customer.tax_id.updated`, with no verification status.

**Who loses money/tax:** The AU design partner receives a document that is not a tax invoice (missing ABN / title). JJ cannot claim input-tax or defend reverse charge. UK B2B without a validated `gb_vat` is charged 20% (brief already flags this) **or** reverse-charged on a format-only ID that is not theirs.

**Plan edit:** Before the first AU invoice (test or live): Dashboard checklist — business profile legal name, support/business address, default account tax ID `au_abn`, invoice custom field `Tax Invoice`, Stripe Tax AU registration. Block send if `account_tax_ids` would be empty on an AU-taxable invoice. For reverse charge: store tax ID `verification.status` / `verified_name`; do not set `tax_id_collected` true on format-only. Log taxability_reason after finalize. v1 can ship test invoices only after the checklist is ticked in the runbook, even if the partner is later.

**File evidence:** Brief §9.1–§9.3 (registrations + `txcd_10103001`; no seller ABN / title). `webhooks.ts` 114–121 sets `tax_id_collected: true` unconditionally. `invoiceBuilder.ts` create params have no `account_tax_ids`, `custom_fields`, or footer.

**Stripe docs:** [AU invoicing](https://docs.stripe.com/invoicing/australia-invoicing) — seller name and ABN required. [Account and customer tax IDs](https://docs.stripe.com/tax/invoicing/tax-ids) — “Stripe Tax applies the reverse charge … as long as the tax ID conforms to the necessary number format, regardless of its validity.” “It’s your responsibility to verify whether these validation results match the address and name.” [Customize invoices](https://docs.stripe.com/invoicing/customize) — merchant is responsible for legal content.

**Sol 5.6:** CONFIRMED for any invoice used as a tax document (the planned paying AU partner). NARROWED for throwaway test PDFs: still required before that partner, not before the first test-mode dry run if the runbook says “not a tax invoice.”

---

### P1

#### P1-1 — Mixed currency vs one invoice per account

HEAD keeps the first fee’s currency and sums later amounts into it (`feeAggregation.ts` 45–50). Brief snapshot is one `{total, currency}` per account. One `invoices.create` per account (`invoiceBuilder.ts` 75–86). Customer balance currency must match the invoice ([customer balance constraints](https://docs.stripe.com/billing/customer/balance)).

**What breaks / who loses:** An account with AUD and USD application fees gets one invoice in AUD for a number that is not a money amount. Tax is computed on garbage.

**Plan edit:** If an account has >1 currency in the period → `draft_error`, do not create. Do not add a second invoice (that would reopen period uniqueness). Operator splits or refunds off-currency fees first. Display per-currency breakdown stays; it is not a license to sum.

#### P1-2 — Destination charges vs “Connect scope”

`application_fees.list` returns destination-charge fees. Those objects set `originating_transaction` ([Application Fee object](https://docs.stripe.com/api/application_fees/object)). Margin Reports **include** destination charges with application fees ([Margin Reports](https://docs.stripe.com/connect/margin-reports)). The plan says: invoice any account that produced an Application Fee **and** list destination-charge marketplaces as out of scope. HEAD has no `originating_transaction` filter.

**What breaks / who loses:** If JJ’s platform uses destination charges, v1 invoices them (scope text is false) or, if a builder adds a filter, Load Fees will not match Margin Reports (the stated QA). Either over-invoice a “out of scope” marketplace or under-invoice vs the oracle.

**Plan edit:** JJ must pick one inclusion rule (see Decision). Code the filter to match that sentence. Do not add `on_behalf_of`.

#### P1-3 — Margin Reports are live-only; JJ’s test cannot run

[Margin Reports](https://docs.stripe.com/connect/margin-reports): “only available in live mode, not in testing environments”; month available 7 days after month end; USD-normalized; include dest charges, Instant Payouts, account debits. Brief §5 Step 1 and the dashboard copy (`BillingDashboard.tsx` 251–253, `billing.ts` 41) tell JJ to match Load Fees to Margin Reports on a **test** platform.

**What breaks / who loses:** There is no test-mode Margin Report. JJ cannot accept v1 by the written method. Live Margin Report totals will not equal `sum(fee.amount)` anyway.

**Plan edit:** v1 acceptance oracle = the fee ledger in P0-5 (paginated `amount - amount_refunded`, fee IDs, UTC month), exported and matched by JJ before Generate. Margin Reports become a **later live** read-only check, not the v1 gate.

#### P1-4 — UK / US tax oracles are a static table

Brief §9.2 lists 20% UK VAT and “US per-state SaaS via `txcd_10103001`.” Stripe Tax is the calculator ([tax/invoicing](https://docs.stripe.com/tax/invoicing)). Zero tax is allowed after finalize (brief §9.3) with only a log warning (`invoiceSender.ts` 16–20). Reverse charge depends on tax ID format (P0-8). US nexus without a registration returns zero tax (`not_collecting`).

**What breaks / who loses:** JJ has no written expected tax for a GB customer without `gb_vat`, a GB customer with verified `gb_vat`, a US customer in a registered state, or an AU GST 10% exclusive line. A $0 tax invoice can be sent.

**Plan edit:** v1 fixture table (test clocks / test tax IDs from Stripe Tax testing docs): AU GST 10% exclusive, NZ GST 15%, GB with/without `gb_vat`, one US registered state, one unregistered location (`not_collecting` → do not send without JJ ack). Store `taxability_reason`. Do not treat the §9.2 grid as an oracle.

#### P1-5 — Two concurrent workers

`POST /billing/run` is a Vercel function. `express-rate-limit` is in-process (`rateLimiter.ts`) and does not synchronize isolates. Unique `(period_start, period_end, connected_account_id)` is real (`migration_v2.sql` 39–40) until P0-1 **deletes** the row. Stale-`pending` skip only helps inside one process.

**What breaks / who loses:** Duplicate Stripe invoices / credits (P0-1).

**Plan edit:** Keep sequential processing inside a run. Add a `billing_periods` lease (`processing` + `lease_owner` + `lease_expires_at`). Second `POST /billing/run` on a live lease returns 409. Retry never deletes.

#### P1-6 — CRITICAL is a pino line; JJ is not on-call

`creditBackBalance` uses `logger.fatal` (`customerBalanceManager.ts` 64–71). Brief §5.1 / §9.4 say CRITICAL + alert. No email, no PagerDuty, no second sink. Vercel logs are not an on-call.

**What breaks / who loses:** An orphaned debit/credit sits until someone reads logs. Connected account balance is wrong; next invoice absorbs it (P0-2).

**Plan edit:** On rollback failure (and on paid-webhook 500): email JJ (`jj.lecocq@gmail.com`) **and** the builder. Name the provider (Resend / SES / Stripe-unrelated SMTP). v1 may not ship without a tested message.

#### P1-7 — “Paying AU design partner” vs test-keys-only

v1 is test platform, `sk_test_` only. The same plan then sends a paying AU partner a tax invoice. HEAD env accepts `sk_live_`.

**What breaks / who loses:** A builder “helps” the partner by switching to live keys and running Generate. Real application fees, real GST invoices, real customer balance.

**Plan edit:** v1 = test keys, test connected accounts, no live invoice create. The AU partner is a **later** gate after P0-8 checklist + live Margin Report read-only reconcile. Do not put “then one paying partner” in the v1 build order.

#### P1-8 — Acacia pin is incomplete

`stripe.ts` sets `apiVersion: '2025-02-24.acacia'`. `package.json` has `"stripe": "^17.5.0"` — a major bump is Basil (`stripe-node` v18 per [Basil changelog](https://docs.stripe.com/changelog/basil/2025-03-31/invoice-preview-api-deprecations)). Webhook event shape follows the **endpoint’s** API version, not the SDK pin ([webhook API versioning](https://docs.stripe.com/webhooks#api-versioning)). HEAD uses `invoice.tax` and empty `createPreview`.

**What breaks / who loses:** Accidental Basil: preview requires `invoice_items` or throws; `tax` is undefined → stored tax 0; webhook invoice objects reshape.

**Plan edit:** Pin `stripe` 17.x exactly. Pin the webhook endpoint to `2025-02-24.acacia`. Write “do not upgrade to Basil in v1” in §10. Keep reading Acacia `tax` / `total_tax_amounts` only.

---

### P2

| ID | Finding | Evidence | Plan edit |
|----|---------|----------|-----------|
| P2-1 | `confirmationToken` on Send All is any non-empty string | `billing.ts` 112; `schemas/billing.ts` 24; UI `crypto.randomUUID()` (`BillingDashboard.tsx` 154) | Server-issued one-time token, or drop the field and use a real confirm UI |
| P2-2 | Void / credit-note / send do not roll back A1 credit | `billing.ts` 243–275; `invoiceSender.ts` entire file | Rollback / unapply on void and on finalize-success + send-fail |
| P2-3 | Load Fees pagination is in-memory slice after a full Stripe walk | `billing.ts` 44–52 | Fine at ≤50 accounts; say so |
| P2-4 | No CORS for the sandboxed App iframe | `app.ts` has no CORS | `Access-Control-Allow-Origin: *` on authenticated App routes only ([build-backend CORS](https://docs.stripe.com/stripe-apps/build-backend#handle-cross-origin-resource-sharing-cors)) |
| P2-5 | `/health` is behind the fake JWT | `app.ts` 21–27 | Public health |
| P2-6 | `stripe-app.json` still `your-backend.vercel.app`; unused `STRIPE_API_KEY` imports | `stripe-app.json` 32–49; both views | Fill CSP at deploy; use `STRIPE_API_KEY` only with `new Stripe(...)` |
| P2-7 | Tax ID form posts to `/v1/customers/...` via the same broken client | `AccountDetail.tsx` 167–170 | Use Stripe SDK client (P0-3), not Vercel |
| P2-8 | `increment_billing_period_staged` RPC may not exist; fallback update is not awaited | `runBillingCycle.ts` 105–113 | Drop RPC or ship it |
| P2-9 | Unique period on `billing_runs` is `(start, end, account)` — good. Unique on `billing_periods` is `(start, end)` — a timezone-shifted reload creates a second period | `migration_v2.sql` 62–63 | Canonical UTC month only (P0-5) |

---

## HEAD hunches (this review)

| Hunch | Result | Evidence |
|-------|--------|----------|
| `customerBalanceManager.ts` debit sign | **CONFIRMED — inverted for A1** | Positive `amount` = debit = customer owes more. A1 needs negative credit. |
| `runBillingCycle.ts` deletes rows | **CONFIRMED** | Lines 191–197. |
| `invoiceBuilder.ts` preview line | **CONFIRMED — missing** | Preview has no `invoice_items`. |
| `billing.ts` null snapshot | **CONFIRMED — not 400** | `if (period?.fees_snapshot_at)` skips missing timestamp. |
| `jwtVerify.ts` decode-only | **CONFIRMED** | Base64 payload; `STRIPE_APP_SECRET` unused. |
| `webhooks.ts` non-23505 path | **CONFIRMED — continues** | Log only; then process. |

---

## Sol 5.6 findings — CONFIRMED / REJECTED / NARROWED

| Sol 5.6 | Verdict | Why |
|---------|---------|-----|
| **P0 (1)** Retries duplicate invoices/credits without idempotency + crash between Stripe success and DB write | **CONFIRMED** | Delete-and-recreate; no `Idempotency-Key`; invoice create then DB update is not atomic. |
| **P0 (2)** Customer balance credit is global, cannot target this invoice | **NARROWED** | Docs confirm no invoice targeting. A1 still works if this invoice is the next finalize and leftover balance is blocked. HEAD/brief **sign** is the kill-shot, not globality. Do not open A2. |
| **P0 (3)** `createHttpClient()` is Stripe API, not Vercel; documented UI-backend is `fetchStripeSignature()`; JWT path undocumented | **CONFIRMED** | Current Apps docs. HEAD decode-only JWT is not a substitute. |
| **P0 (4)** One `STRIPE_SECRET_KEY` is not tenant auth | **NARROWED** | Correct as operator-auth / open-backend. Wrong as “need per-tenant keys.” One platform key stays. |
| **P0 (5)** Snapshot is not an auditable fee ledger (pagination, `amount - amount_refunded`, immutable fee IDs, canonical months) | **CONFIRMED** | Pagination exists; the other three do not. |
| **P0 (6)** Webhook 23505 after crash-after-insert discards payment; out-of-order events | **CONFIRMED** (insert-before-success + paid→failed). **NARROWED** (out-of-order `invoice_id`: metadata lookup exists). |
| **P0 (7)** Tax calculated at finalize not preview | **CONFIRMED** | Stripe Tax docs + empty preview + brief Step 9. |
| **P0 (8)** Tax-compliant invoice needs seller legal name/tax IDs, validated reverse-charge evidence | **CONFIRMED** for the AU partner / any filed invoice. **NARROWED** for labeled test PDFs. |
| **P1** Mixed currency vs one invoice/account | **CONFIRMED** | First currency wins; amounts summed. |
| **P1** Destination-charge vs Connect scope | **CONFIRMED** | Plan contradicts itself; HEAD invoices all application fees. |
| **P1** Margin Reports unavailable/wrong in test mode | **CONFIRMED** | Live-only; USD; dest charges included. |
| **P1** UK/US tax oracles | **CONFIRMED** | Static matrix; no fixtures; $0 tax can send. |
| **P1** Two concurrent workers | **CONFIRMED** | Serverless + in-memory limiter + delete-then-insert. |
| **P1** JJ on-call | **CONFIRMED** | `logger.fatal` only. |
| **P1** Paying partner vs no-live | **CONFIRMED** | v1 test keys vs “then paying AU partner.” |
| **P1** Acacia pin incomplete | **CONFIRMED** | SDK pin without npm pin, webhook pin, or Basil-safe field reads. |

Nothing in Sol 5.6 is **REJECTED**. Two P0s are **NARROWED** so a builder does not “fix” them by adopting A2, `Stripe-Account`, or multi-tenant keys.

---

## Required plan edits

Write these into the brief before any builder starts. Do not implement them in this PR.

1. **A1 sign and bind (keep A1).** Credit `amount: -fee_total` after invoice + line exist. Block if customer invoice balance ≠ 0. This invoice is the next finalize. Rollback of A1 is `+fee_total`. CRITICAL emails JJ + builder.
2. **No delete of `billing_runs`.** If `invoice_id` is set, never `invoices.create`. Resume in place.
3. **`Idempotency-Key` on every money POST.** Key `billing_run:{id}:{step}`.
4. **Fee ledger.** Fee IDs, `amount - amount_refunded`, one currency per account or `draft_error`, UTC month. Missing `fees_snapshot_at` → 400. Stale >30 min → 400.
5. **Tax preview includes the fee line.** Gate on `automatic_tax.status === complete`. Compare finalize tax to preview before send.
6. **Apps auth.** `fetchStripeSignature` + `fetch` to Vercel; verify with `STRIPE_APP_SECRET`. `createHttpClient` only inside `new Stripe(STRIPE_API_KEY, …)`. Real auth on non-webhook routes. `sk_test_` only in v1.
7. **Webhooks.** Non-23505 insert → 500. Process then record, or transactional equivalent. Never `paid` → `failed`.
8. **Rollback covers finalize / send / void** for the A1 credit, with CRITICAL email if reverse fails.
9. **Seller identity runbook** (legal name, ABN, Tax Invoice subtitle, Tax registrations) before any AU document used as a tax invoice. Reverse-charge evidence = verified tax ID, not format-only.
10. **v1 acceptance without Margin Reports.** Ledger checksum in test mode. Margin Reports live-only, later.
11. **Pin** `2025-02-24.acacia` on SDK, webhook endpoint, and `stripe@17.x`. No Basil.
12. **Never** set `application_fee_amount` on these invoices. Never `Stripe-Account`. Never `on_behalf_of`. Never per-charge Tax API. Never Wintermeyer debit-first.
13. **Sequential** accounts; period lease against a second worker.
14. **UI kit** remains `@stripe/ui-extension-sdk/ui` only.

---

## One decision from JJ

Do not reopen A1 vs A2. A1 is possible.

**Decision:** What money is in a v1 invoice, and what number do you sign before Generate?

The brief says (a) invoice every account that produced an Application Fee, (b) destination-charge marketplaces are out of scope, and (c) you will match Load Fees to Connect Margin Reports, then Generate, on a test platform. Those three cannot be true together. `GET /v1/application_fees` includes destination-charge fees (`originating_transaction` set). Margin Reports also include those fees, and **do not exist in test mode**.

Pick one pair:

- **Include destination-charge application fees** in v1, and accept Generate only after you sign a test-mode export of `sum(amount - amount_refunded)` by UTC month and `fee_id` (not Margin Reports); **or**
- **Exclude** rows with `originating_transaction != null`, and accept Generate on that filtered ledger — knowing live Margin Reports will be larger and must not be used as the v1 checksum.

Reply with one sentence: “v1 includes / excludes destination-charge fees; the signed oracle is the fee-id ledger.” Until that sentence exists, a builder cannot know who gets an invoice or how you will catch a wrong total.

---

## Safe to hire a builder this week?

No. The written plan still tells a builder to debit the customer (so the invoice asks for the fee again plus tax), to delete a billing run and create a second Stripe invoice on retry, and to “authenticate” the Dashboard with a token anyone can mint. There is no test-mode report that matches the fee list, and no checklist that puts the platform’s legal name and ABN on an Australian tax invoice. A competent builder following v2.1 this week would ship something that looks finished in the Dashboard and is wrong on money and tax. Fix the brief — especially A1’s sign, retries, auth, and the fee ledger — then hire.
