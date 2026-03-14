**ENGINEERING PROJECT BRIEF — V2.1**

**Platform Billing App**

Stripe Connect · Monthly Invoicing Automation

<table>
<colgroup>
<col style="width: 25%" />
<col style="width: 25%" />
<col style="width: 25%" />
<col style="width: 25%" />
</colgroup>
<tbody>
<tr class="odd">
<td><p><strong>Prepared by</strong></p>
<p><strong>Jean-Julien Lecocq</strong></p></td>
<td><p><strong>Version</strong></p>
<p><strong>v2.1 — Third Stripe Review</strong></p></td>
<td><p><strong>Reviews</strong></p>
<p><strong>2x Stripe Engineers</strong></p></td>
<td><p><strong>Status</strong></p>
<p><strong>Ready to Build</strong></p></td>
</tr>
</tbody>
</table>

This is v2.1 of the engineering brief, incorporating fixes from three rounds of Stripe engineering review and aligned against Stripe internal guidance (Wintermeyer, Apr 2025). All critical, important, and precision issues are resolved. Section 1 documents every change and rationale.

**1. What Changed in v2 — Review Findings**

A second Stripe engineering review identified 13 issues across three severity levels. Below is the full list with disposition and resolution for each.

**1.1 Critical Issues — All Fixed**

|     |                                                                                                                  |
|-----|------------------------------------------------------------------------------------------------------------------|
| ⚠   | All four critical issues have been resolved in this brief. Implementation must follow the updated specs exactly. |

|                                                      |              |                                                                                                                                                                                                                                                                                                                                    |
|------------------------------------------------------|--------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Issue**                                            | **Severity** | **Resolution**                                                                                                                                                                                                                                                                                                                     |
| **Race conditions / no idempotency on billing runs** | **🔴**       | Add UNIQUE constraint on (period_start, period_end, connected_account_id) in billing_runs. Add idempotency check in orchestrator — query existing row before inserting. Return existing result if already processed. See §4.                                                                                                       |
| **Balance debit has no rollback**                    | **🔴**       | Balance debit moved to after invoice creation (Step 7). Intentional deviation from Stripe internal guidance (which recommends debit-first) — justified by safer failure recovery. On any failure after debit, issue explicit credit-back. Reviewed and approved. See §1.5 for full deviation rationale and §5.1 for rollback path. |
| **No partial failure / resume strategy**             | **🔴**       | billing_periods table tracks run state per account. Orchestrator checks existing billing_runs row before processing each account (idempotency). Re-running a failed cycle skips already-processed accounts and resumes from first unprocessed. See §4.                                                                             |
| **Webhook replay / out-of-order delivery**           | **🔴**       | Add webhook_events table to deduplicate by Stripe event ID. Handle race condition where invoice.paid arrives before invoice_id is stored in billing_runs — use invoice metadata.billing_run_id to resolve. See §7.                                                                                                                 |

**1.2 Important Issues — All Addressed**

|                                                 |              |                                                                                                                                                                                                                                                             |
|-------------------------------------------------|--------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Issue**                                       | **Severity** | **Resolution**                                                                                                                                                                                                                                              |
| **Currency mismatch in billing_periods totals** | **🟡**       | billing_periods.total_fees_amount removed. Replaced with per-currency breakdown stored as JSONB: currency_breakdown: { "aud": 125000, "gbp": 84000 }. Aggregated totals are per-currency only — never summed across currencies. See §8.                     |
| **Stripe App viewport may be too small**        | **🟡**       | Acknowledged as a prototype risk. Engineer must test stripe.dashboard.home.overview viewport before committing to layout. Fallback: dedicated app page view (stripe.dashboard.app-home). Table must support horizontal scroll for narrow viewports. See §6. |
| **No pagination on backend endpoints**          | **🟡**       | GET /billing/fees and GET /billing/runs now require limit and cursor query params. Default limit: 50. Response includes next_cursor for pagination. See §7.                                                                                                 |
| **No rate limiting on backend routes**          | **🟡**       | Add express-rate-limit middleware. Billing run endpoints: 5 req/min per operator. Fee fetch endpoints: 20 req/min. Return 429 with Retry-After header. See §7.                                                                                              |

**1.3 Minor Issues — All Addressed**

|                                               |              |                                                                                                                                                                                                                                                |
|-----------------------------------------------|--------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Issue**                                     | **Severity** | **Resolution**                                                                                                                                                                                                                                 |
| **Tax ID collection workflow underspecified** | **🔵**       | Concrete flow added: operator prompted in AccountDetail view → clicks "Add Tax ID" → form collects ID value → POST /v1/customers/:id/tax_ids → listen for customer.tax_id.updated webhook → update account_customers.tax_id_collected. See §6. |
| **No logging / alerting strategy**            | **🔵**       | Structured logging required at every billing step (pino or equivalent). Minimum log events defined. Vercel log drains acceptable for MVP. See §9.                                                                                              |
| **INTEGER vs BIGINT inconsistency**           | **🔵**       | All monetary amount fields standardised to BIGINT across both tables. See §8.                                                                                                                                                                  |
| **No invoice void / credit note flow**        | **🔵**       | Added to §7: POST /billing/void/:invoiceId and POST /billing/credit-note/:invoiceId endpoints. void only available before payment. Credit note for post-payment corrections.                                                                   |
| **Fee aggregation data drift**                | **🔵**       | Fee snapshot stored in billing_periods at time of Load Fees. billing_run records link to this snapshot. If operator waits \>30 min before generating, UI shows staleness warning and prompts re-fetch. See §4.                                 |

**1.4 Precision Fixes — v2.1**

A third review identified 7 precision items. All resolved:

|                                                                                          |              |                                                                                                                                                                                                                                                                 |
|------------------------------------------------------------------------------------------|--------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Issue**                                                                                | **Severity** | **Resolution**                                                                                                                                                                                                                                                  |
| **Step numbering confusing — Step 2.5 holdover from v1**                                 | **🟡**       | Fully renumbered. Step 3 = INSERT billing_runs (pending). Step 4 = tax gate (can now write draft_error to existing row). Steps 5–6 = invoice + line items. Step 7 = balance debit. Steps 8–10 = operator review, finalize+send, webhook.                        |
| **pending status never set + tax gate could not write draft_error (no row existed yet)** | **🟡**       | Fixed: Step 3 is now the billing_runs INSERT with status: pending. Tax gate is Step 4 — billing_runs row exists when tax fails, so draft_error writes correctly. §4.2 idempotency check correctly finds draft_error rows on re-run and re-attempts from Step 4. |
| **webhook_events PK implicit index not documented**                                      | **🔵**       | Note added in section 8.4: VARCHAR PRIMARY KEY creates an implicit B-tree index in PostgreSQL. No separate CREATE INDEX needed.                                                                                                                                 |
| **send-all rate limit of 5/min may be too tight for retries**                            | **🔵**       | Clarified in section 7.1: 5/min is sufficient because idempotency makes retries safe — finalize is a no-op on already-finalized invoices and send returns a clean idempotent error.                                                                             |
| **fees_snapshot JSONB could grow very large at scale**                                   | **🔵**       | Scale note added below section 8.3: fine for MVP. For platforms with \>500 connected accounts, migrate to a fee_snapshot_items table with one row per account.                                                                                                  |
| **No TTL or cleanup on webhook_events table**                                            | **🔵**       | Note added in section 8.4: purge rows older than 90 days on a scheduled job. Stripe replays events within 72 hours max so 90 days is conservative.                                                                                                              |
| **Credit note endpoint missing amount validation rules**                                 | **🔵**       | Rules added to section 7.1: amount must be \> 0 and \<= invoice.amount_paid. Supports partial and full credit. Full credit note = full refund. Store credit_note_id in billing_runs.                                                                            |

**1.5 Alignment with Stripe Internal Guidance**

This brief has been mapped against the Stripe-internal "Options to charge tax on Application fees" document (Jonathan Wintermeyer, Apr 2025). A full alignment notes document is available as a companion to this brief. Key points for the engineering team:

|     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
|-----|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| ℹ   | Cost rationale — why monthly invoicing: Taxing each individual application fee charge via Stripe Tax API would produce potentially thousands of Tax transactions per month (one per charge per connected account). The monthly invoice approach consolidates all charges into one Tax transaction per connected account per month. For a platform with N connected accounts: N Tax transactions/month instead of thousands. Do NOT introduce per-charge tax calculations anywhere in the flow — this is the entire economic rationale behind the Stripe recommendation. |

|     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|-----|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| ⚠   | Intentional deviation — balance debit ordering: Stripe internal guidance recommends debiting the customer balance BEFORE creating the invoice. Our brief reverses this (debit after invoice creation) to eliminate orphaned debits on failure. End result is identical — the deviation was reviewed and approved across two rounds of Stripe engineering review. Follow the brief ordering, not the Wintermeyer doc ordering. See §5.1 for the full rollback path. |

|                                    |             |                                                                                                                             |
|------------------------------------|-------------|-----------------------------------------------------------------------------------------------------------------------------|
| **Stripe Guidance Step**           | **Status**  | **Our Implementation**                                                                                                      |
| 1 — Sum monthly fees by account    | ✅ Aligned  | §5 Step 1: Paginated GET /v1/application_fees with fee snapshotting                                                         |
| 2 — Add to customer balance        | ⚠️ Deviated | §5 Step 7: Balance debit after invoice creation. Intentional — safer failure recovery. Reviewed and approved.               |
| 3 — Create invoice with Stripe Tax | ✅ Aligned  | §5 Steps 4–6: Tax preview gate → invoice with automatic_tax.enabled → line items with txcd_10103001                         |
| 4 — Collect and report tax         | ✅ Aligned  | §9: Tax configuration + jurisdiction matrix. Tax reporting via Stripe Dashboard (see §9.5 — no custom reporting UI needed). |

**2. Project Context**

**2.1 The Problem**

SaaS platforms using Stripe Connect earn revenue by setting application_fee_amount on charges. Stripe routes these fees to the platform automatically — but there is no native Stripe mechanism to consolidate them into a formal B2B invoice and present it to connected accounts monthly. Platforms are currently doing this manually via spreadsheets, with no tax calculation and no audit trail.

This app automates that entire process inside the Stripe Dashboard as a native Stripe App, reviewed and validated against Stripe internal guidance.

**2.2 What Already Exists**

|     |                                                                               |
|-----|-------------------------------------------------------------------------------|
| ✓   | The following has already been built and is ready for the engineer to extend. |

|                                                   |            |                                                            |
|---------------------------------------------------|------------|------------------------------------------------------------|
| **Component**                                     | **Status** | **Notes**                                                  |
| Project scaffold (Node.js / TypeScript / Express) | ✅ Done    | ESM, strict TS, Zod env validation                         |
| Supabase PostgreSQL (tables created)              | ✅ Done    | account_customers + billing_runs live                      |
| Stripe + Supabase connection test                 | ✅ Done    | Both verified against test account                         |
| feeAggregation.ts                                 | ✅ Done    | Paginates application_fees, string\|Account guard in place |
| customerManager.ts                                | ✅ Done    | 3-step get-or-create. Needs address priority fix (v2).     |
| Schema migration scripts                          | ✅ Done    | migrate.ts pattern established                             |

**3. Tech Stack**

|                 |                                |                                                                                          |
|-----------------|--------------------------------|------------------------------------------------------------------------------------------|
| **Layer**       | **Technology**                 | **Notes**                                                                                |
| Stripe App (UI) | Stripe UI Extension SDK        | React + @stripe/ui-extension-sdk/ui components only. No Tailwind, MUI, or external libs. |
| Backend         | Node.js + TypeScript + Express | ESM strict mode. Hosted on Vercel serverless functions.                                  |
| Database        | PostgreSQL via Supabase        | Already provisioned. Service role key in .env.                                           |
| Stripe SDK      | stripe npm (latest)            | Platform secret key only. No Stripe-Account header anywhere.                             |
| Validation      | Zod                            | Env vars + API request/response validation.                                              |
| Rate limiting   | express-rate-limit             | NEW in v2. 5 req/min on billing run endpoints, 20 req/min on read endpoints.             |
| Logging         | pino                           | NEW in v2. Structured JSON logs. Vercel log drains for MVP.                              |
| Hosting         | Vercel                         | Backend deployed as Vercel functions. CI from GitHub.                                    |

**4. Idempotency & Resume Strategy (New in v2)**

**4.1 Database Constraint**

Add a unique constraint on billing_runs to prevent duplicate invoice creation:

*ALTER TABLE billing_runs ADD CONSTRAINT billing_runs_unique_period_account UNIQUE (period_start, period_end, connected_account_id);*

This is the primary guard. Any attempt to insert a duplicate billing run will fail at the database level regardless of application logic.

**4.2 Orchestrator Idempotency Check**

Before processing each account in runBillingCycle.ts, the orchestrator must:

- Query billing_runs for existing row with matching (period_start, period_end, connected_account_id)

- If row exists with status draft, sent, or paid → skip (already processed successfully)

- If row exists with status draft_error or failed → re-attempt (eligible for retry)

- If row exists with status pending → another process may be running — check created_at age. If \> 10 min, treat as stale and re-attempt.

- If row exists with status voided → re-attempt (invoice was voided, account should receive a new invoice for the period)

- If no row exists → proceed with normal flow

**4.3 Fee Snapshot Anti-Drift**

The gap between "Load Fees" (GET /billing/fees) and "Generate Invoices" (POST /billing/run) creates a window where new fees could arrive, causing invoices for amounts the operator did not review.

- Store the fee snapshot in billing_periods at time of Load Fees, with a fees_snapshot_at timestamp

- When POST /billing/run is called, use the stored snapshot — do not re-fetch fees

- If fees_snapshot_at is \> 30 minutes ago, the UI shows a staleness warning: "Fee data is X minutes old — refresh before generating invoices"

- The snapshot is stored as JSONB: { "acct_xxx": { "total": 125000, "currency": "aud" }, ... }

**4.4 Resume from Partial Failure**

If a billing run fails at account \#47 of 200, the billing_periods row has status: processing. On re-run:

- billing_periods row is updated (not re-created) — status back to processing

- Orchestrator iterates all accounts from fee snapshot

- Per the idempotency check (§4.2), accounts 1–46 with status draft are skipped

- Processing resumes from account \#47

- On completion: billing_periods.status → completed, billing_periods.completed_at → NOW()

**5. Invoice Flow — Step by Step (v2.1)**

|     |                                                                                                                                                                                                                                                                                                                               |
|-----|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| ⚠   | v2.1 final step order: Step 3 = INSERT billing_runs (pending). Step 4 = Tax pre-validation gate — writes draft_error to the row created in Step 3. Steps 5–6 = Create invoice + add line items. Step 7 = Customer balance debit (formerly Step 2.5 in v1). Steps 8–10 = Operator review, Finalize+Send, Webhook confirmation. |

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>1</strong></td>
<td><p><strong>Fee Aggregation ✅ Built</strong></p>
<p>GET /v1/application_fees — paginate all (limit=100, starting_after), filter by billing period (Unix timestamps). Group by fee.account (string | Account guard). Sum per account. Skip $0 accounts. Store snapshot in billing_periods.fees_snapshot. Reconciliation: cross-check fee totals against Stripe Connect Margin Reports (Dashboard → Connect → Margin Reports) for operator QA before generating invoices.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>2</strong></td>
<td><p><strong>Customer Get-or-Create ✅ Built (address fix pending)</strong></p>
<p>Check account_customers DB → Search API fallback → Create Customer. Address priority: company.address first, then support_address. tax.validate_location: immediately. Store stripe_address_source.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>3</strong></td>
<td><p><strong>Insert billing_runs Row (status: pending)</strong></p>
<p>INSERT into billing_runs with status: pending, fee total from snapshot, period dates, connected_account_id. This row anchors the idempotency check (§4.2) — the row exists for all subsequent steps including the tax gate (Step 4), which can now write draft_error directly. If INSERT fails on unique constraint, apply idempotency rules before proceeding. The billing_run_id generated here is stored in invoice metadata for webhook resolution.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>4</strong></td>
<td><p><strong>Tax Pre-validation Gate</strong></p>
<p>POST /v1/invoices/create_preview with automatic_tax.enabled: true. Switch on status: complete → proceed. requires_location_inputs → update billing_runs status: draft_error + error_message, throw. failed → update billing_runs status: draft_error + error_message, throw. default → draft_error. The billing_runs row from Step 3 exists here — all error states write correctly. On re-run, §4.2 idempotency check finds the draft_error row and re-attempts the full flow from this step.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>5</strong></td>
<td><p><strong>Create Invoice Draft</strong></p>
<p>POST /v1/invoices: collection_method: send_invoice, auto_advance: false, days_until_due: 30, automatic_tax.enabled: true, metadata: {connected_account_id, billing_run_id, billing_period}. NO Stripe-Account header. NO on_behalf_of. Store invoice.id in billing_runs.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>6</strong></td>
<td><p><strong>Add Line Items → status: draft</strong></p>
<p>POST /v1/invoiceitems: amount from fee snapshot (not re-fetched), currency, tax_code: txcd_10103001, tax_behavior: exclusive, description: "Payment processing services — [Month Year]". On success: update billing_runs.status → draft.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>7</strong></td>
<td><p><strong>Customer Balance Debit (formerly Step 2.5 in v1)</strong></p>
<p>POST /v1/customers/:id/balance_transactions: amount: fee total, description: "Platform fees — [period]", metadata: {connected_account_id, billing_run_id}. Store balance_transaction_id in billing_runs. ON ANY FAILURE AFTER THIS POINT: issue explicit credit-back with negative amount before rethrowing.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>8</strong></td>
<td><p><strong>Operator Review in Stripe App</strong></p>
<p>Platform operator reviews staged drafts in Stripe App UI. Tax preview shown per account. draft_error accounts flagged separately. Approves individually or in bulk.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>9</strong></td>
<td><p><strong>Finalize + Send</strong></p>
<p>POST /v1/invoices/:id/finalize — Stripe Tax calculates final amounts. Retrieve finalized invoice, store tax + total amounts and hosted_invoice_url. Log warning if tax = 0 (may be correct for reverse charge). POST /v1/invoices/:id/send. Update billing_runs.status → sent, set sent_at.</p></td>
</tr>
</tbody>
</table>

▼

<table>
<colgroup>
<col style="width: 7%" />
<col style="width: 92%" />
</colgroup>
<tbody>
<tr class="odd">
<td><strong>10</strong></td>
<td><p><strong>Payment Confirmation via Webhook</strong></p>
<p>invoice.paid → deduplicate by event ID → resolve billing_run_id via invoice metadata → update status: paid, set paid_at. invoice.payment_failed → status: failed. Handle out-of-order: if invoice_id not yet in billing_runs, retry after short delay using billing_run_id from invoice metadata.</p></td>
</tr>
</tbody>
</table>

**5.1 Balance Debit Rollback Path**

The following rollback logic is mandatory in the orchestrator whenever an error occurs after the balance debit (Step 7) has been recorded:

- Catch the error from any post-debit step (finalize, send, etc.)

- Issue POST /v1/customers/:id/balance_transactions with amount: -(original fee total)

- Use description: "Rollback — billing run \[billing_run_id\] failed"

- Store the credit transaction ID in billing_runs.balance_rollback_transaction_id

- Update billing_runs.status to failed with the original error message

- Log both the failure and the rollback at ERROR level

|     |                                                                                                                                                                                            |
|-----|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| ⚠   | Do NOT silently swallow rollback failures. If the credit-back call itself fails, log at CRITICAL level and alert. The account will have an orphaned debit that requires manual resolution. |

**6. Stripe App — UI Specification (v2)**

|     |                                                                                                                                                                                                                                           |
|-----|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| ⚠   | Engineer must prototype the billing dashboard in stripe.dashboard.home.overview before committing to the full table layout. If the viewport is too constrained, fall back to stripe.dashboard.app-home which provides a full-page canvas. |

**6.1 App Setup**

- Scaffold with: stripe apps create platform-billing-app

- stripe-app.json: configure permissions, CSP connect-src (backend URL), views

- All API calls from UI via createHttpClient() — not fetch()

- JWT signed request verification on every backend route

**6.2 View 1 — Billing Dashboard**

*Primary viewport: stripe.dashboard.home.overview \| Fallback: stripe.dashboard.app-home*

|                            |                                                                                                                                                                                                                  |
|----------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Element**                | **Behaviour (v2)**                                                                                                                                                                                               |
| Date range selector        | Defaults to previous calendar month. Triggers billing_periods lookup.                                                                                                                                            |
| "Load Fees" button         | Calls GET /billing/fees — runs fee aggregation, stores snapshot in billing_periods. Returns paginated results. Shows staleness warning if snapshot \> 30 min old.                                                |
| Accounts table (paginated) | Columns: Account ID \| Business Name \| Country \| Fee Total (currency) \| Invoice Status \| Action. Table supports horizontal scroll on narrow viewports. Pagination: 50 rows per page with next/prev controls. |
| Status badges              | pending (grey) \| draft (yellow) \| draft_error (red) \| sent (blue) \| paid (green) \| failed (red) \| voided (dark grey)                                                                                       |
| "Generate Invoices" button | Calls POST /billing/run using stored fee snapshot. Disabled if no snapshot or snapshot stale. Shows per-account progress. Re-entrant — safe to click if previous run failed.                                     |
| "Send All" button          | Calls POST /billing/send-all. Finalizes + sends all status: draft invoices. Disabled if no drafts. Requires explicit confirmation.                                                                               |
| draft_error rows           | Show inline error from billing_runs.error_message. Action button: "Resolve" → opens AccountDetail for manual fix.                                                                                                |
| Currency display           | Fee totals displayed in their native currency per account (AUD, GBP, NZD, USD). No cross-currency aggregation shown.                                                                                             |

**6.3 View 2 — Account Detail**

*Viewport: stripe.dashboard.customers.detail or slide-out drawer*

|                            |                                                                                                                                                                                                                                        |
|----------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Element**                | **Behaviour (v2)**                                                                                                                                                                                                                     |
| Period fee summary         | Fee total in native currency, period dates, connected account name and country.                                                                                                                                                        |
| Invoice history            | Last 6 months of billing_runs. Status badges. Period labels. Paginated if \> 6 rows.                                                                                                                                                   |
| Tax breakdown              | Tax amount, rate, taxability_reason from invoice. Zero-tax entries labelled with reason (reverse charge, etc.).                                                                                                                        |
| Tax ID management          | Shows current tax ID status. If missing for UK account: red warning "VAT ID required — 20% VAT will be charged". "Add Tax ID" button → form → POST /v1/customers/:id/tax_ids → polls customer.tax_id.updated webhook → updates status. |
| Hosted invoice link        | Link to billing_runs.invoice_hosted_url when invoice exists and status is sent or paid.                                                                                                                                                |
| "Send Invoice" button      | Individual send. Only shown for status: draft. Calls POST /billing/send/:invoiceId.                                                                                                                                                    |
| "Void Invoice" button      | Only shown for status: sent and unpaid. Calls POST /billing/void/:invoiceId. Requires confirmation.                                                                                                                                    |
| "Issue Credit Note" button | Only shown for status: paid. Calls POST /billing/credit-note/:invoiceId. Requires amount input.                                                                                                                                        |

**7. Backend API — All Endpoints**

**7.1 Billing Endpoints**

|                                                        |            |                                                                                                                                                                                                                                                                                                                                                                                             |
|--------------------------------------------------------|------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Endpoint**                                           | **Method** | **Notes (v2)**                                                                                                                                                                                                                                                                                                                                                                              |
| GET /billing/fees?period_start&period_end&limit&cursor | GET        | Paginated. Stores fee snapshot in billing_periods. Returns next_cursor if more pages.                                                                                                                                                                                                                                                                                                       |
| POST /billing/run                                      | POST       | Uses stored fee snapshot. Idempotent — checks existing billing_runs before processing each account. Rate limited: 5/min.                                                                                                                                                                                                                                                                    |
| POST /billing/send-all                                 | POST       | Finalizes + sends all status:draft for period. Requires confirmation token in body. Rate limited: 5/min. Note: if operator retries after timeout, idempotency prevents duplicate sends — finalize is a no-op on an already-finalized invoice and send returns a clean error. 5/min is sufficient; retries are safe.                                                                         |
| POST /billing/send/:invoiceId                          | POST       | Individual invoice finalize + send.                                                                                                                                                                                                                                                                                                                                                         |
| GET /billing/runs?period_start&period_end&limit&cursor | GET        | Paginated. Returns billing_runs for period. Rate limited: 20/min.                                                                                                                                                                                                                                                                                                                           |
| GET /billing/runs/:accountId?limit&cursor              | GET        | Paginated. Returns last 6 months for one connected account.                                                                                                                                                                                                                                                                                                                                 |
| POST /billing/void/:invoiceId                          | POST       | NEW in v2. Voids invoice. Only valid for status:sent + unpaid. Updates billing_runs.status to voided.                                                                                                                                                                                                                                                                                       |
| POST /billing/credit-note/:invoiceId                   | POST       | NEW in v2. Issues credit note for paid invoice. Requires { amount } in body. Validation rules: (1) amount must be \> 0 and \<= invoice.amount_paid (cap at invoice total — no overpayment credit). (2) Supports partial or full credit. (3) If amount === invoice.amount_paid, this is a full refund via credit note. Store the credit note ID in a new billing_runs.credit_note_id column. |
| POST /webhooks/stripe                                  | POST       | Verifies Stripe signature. Deduplicates by event ID via webhook_events table. Handles invoice.paid + invoice.payment_failed. Resolves billing_run via invoice metadata.billing_run_id.                                                                                                                                                                                                      |

**7.2 Middleware Stack (All Routes)**

- JWT verification — verify Stripe App signed JWT before any handler. Reject 401 if invalid.

- Rate limiting — express-rate-limit. Billing mutation routes: 5/min. Read routes: 20/min.

- Request logging — pino logger on every inbound request with method, path, duration.

- Error handler — catch-all returning structured JSON errors, never stack traces to client.

**7.3 Webhook Deduplication**

Add a webhook_events table to prevent duplicate processing:

*CREATE TABLE webhook_events (event_id VARCHAR PRIMARY KEY, event_type VARCHAR NOT NULL, processed_at TIMESTAMPTZ DEFAULT NOW());*

On every webhook: attempt INSERT into webhook_events. If unique constraint violation → event already processed → return 200 immediately without reprocessing. This handles both replay and duplicate delivery.

Out-of-order handling: if invoice.paid arrives but billing_runs.invoice_id is NULL, use invoice.metadata.billing_run_id (stored at invoice creation) to look up the billing_runs row directly.

**8. Database Schema (v2)**

|     |                                                                                                                                        |
|-----|----------------------------------------------------------------------------------------------------------------------------------------|
| ℹ   | All monetary fields are BIGINT (not INTEGER). billing_periods currency totals are per-currency JSONB only — never cross-currency sums. |

**8.1 account_customers**

|                       |             |                                                                |
|-----------------------|-------------|----------------------------------------------------------------|
| **Column**            | **Type**    | **Notes**                                                      |
| connected_account_id  | VARCHAR PK  | Stripe acct_xxx                                                |
| customer_id           | VARCHAR     | Platform-level Stripe cus_xxx                                  |
| country               | CHAR(2)     | ISO country code                                               |
| stripe_address_source | VARCHAR     | company_address \| support_address \| manual                   |
| tax_id_collected      | BOOLEAN     | Whether tax ID stored on Stripe Customer object                |
| tax_id / tax_id_value | VARCHAR     | e.g. gb_vat / GB123456789                                      |
| tax_validate_status   | VARCHAR     | supported \| unrecognized_location \| not_collecting \| failed |
| last_synced_at        | TIMESTAMPTZ | Last sync from Stripe account object                           |

**8.2 billing_runs**

|                                 |                |                                                                                                                                      |
|---------------------------------|----------------|--------------------------------------------------------------------------------------------------------------------------------------|
| **Column**                      | **Type**       | **Notes**                                                                                                                            |
| id                              | UUID PK        | gen_random_uuid()                                                                                                                    |
| period_start / period_end       | DATE           | UNIQUE with connected_account_id — prevents duplicate runs                                                                           |
| connected_account_id            | VARCHAR        | Part of unique constraint                                                                                                            |
| customer_id                     | VARCHAR        | Platform Customer used                                                                                                               |
| application_fee_total           | BIGINT         | From fee snapshot — not re-fetched at invoice time                                                                                   |
| currency                        | VARCHAR(3)     | ISO currency code                                                                                                                    |
| balance_transaction_id          | VARCHAR        | Stripe btxn_xxx — set after Step 7                                                                                                   |
| balance_rollback_transaction_id | VARCHAR        | NEW v2 — set if rollback credit was issued                                                                                           |
| invoice_id                      | VARCHAR        | Stripe in_xxx — set after Step 5                                                                                                     |
| invoice_hosted_url              | TEXT           | Stored after finalization                                                                                                            |
| status                          | VARCHAR        | pending \| draft \| draft_error \| sent \| paid \| failed \| voided                                                                  |
| tax_amount / total_amount       | BIGINT         | Set after finalization                                                                                                               |
| tax_status / error_message      | VARCHAR / TEXT | Tax validation result and human-readable error                                                                                       |
| sent_at / paid_at               | TIMESTAMPTZ    | Set by webhook handler                                                                                                               |
| credit_note_id                  | VARCHAR        | NEW v2.1 — Stripe cn_xxx. Set when credit note issued. NULL if no credit note.                                                       |
| created_at                      | TIMESTAMPTZ    | DEFAULT NOW(). Used by §4.2 idempotency check — if status is pending and created_at is \> 10 min ago, treat as stale and re-attempt. |

**8.3 billing_periods**

|                             |                       |                                                                     |
|-----------------------------|-----------------------|---------------------------------------------------------------------|
| **Column**                  | **Type**              | **Notes**                                                           |
| id                          | UUID PK               |                                                                     |
| period_start / period_end   | DATE                  |                                                                     |
| fees_snapshot               | JSONB                 | { "acct_xxx": { "total": 125000, "currency": "aud" }, ... }         |
| fees_snapshot_at            | TIMESTAMPTZ           | NEW v2 — used for staleness check (\>30 min = warn)                 |
| currency_breakdown          | JSONB                 | NEW v2 — { "aud": 125000, "gbp": 84000 }. Never cross-currency sum. |
| status                      | VARCHAR               | pending \| processing \| completed \| failed                        |
| total_accounts              | INTEGER               | Count of accounts in snapshot                                       |
| total_invoices_staged       | INTEGER               | Successfully created drafts                                         |
| total_errors                | INTEGER               | draft_error count                                                   |
| initiated_by / completed_at | VARCHAR / TIMESTAMPTZ | Operator ID + run completion time                                   |

|     |                                                                                                                                                                                                                                                                 |
|-----|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| ℹ   | Scale note: fees_snapshot JSONB is fine for MVP. For platforms with \>500 connected accounts the blob grows substantially — consider migrating to a separate fee_snapshot_items table (billing_period_id, connected_account_id, total, currency) at that point. |

**8.4 webhook_events (New in v2)**

*CREATE TABLE webhook_events (event_id VARCHAR PRIMARY KEY, event_type VARCHAR NOT NULL, processed_at TIMESTAMPTZ DEFAULT NOW());*

Deduplicates webhook delivery. INSERT on each event — if primary key conflict, skip processing and return 200.

- Index: VARCHAR PRIMARY KEY implicitly creates a B-tree index in PostgreSQL — no additional CREATE INDEX needed. The engineer does not need to add a separate index on event_id.

- TTL / cleanup: Purge rows older than 90 days on a scheduled job. Stripe replays events within 72 hours maximum, so 90 days is conservative. Without cleanup this table grows indefinitely.

**9. Tax Configuration**

**9.1 One-Time Platform Setup**

|     |                                                                                                              |
|-----|--------------------------------------------------------------------------------------------------------------|
| ⚠   | Required before going live. Must be completed by the platform operator in the Stripe Dashboard, not in code. |

- Register for Stripe Tax on the platform Stripe account

- Add tax registrations for every jurisdiction with nexus: AU, NZ, UK, US (per state as triggered)

- Set platform origin address in Tax settings — this is the seller address on all invoices

**9.2 Jurisdiction Matrix**

|     |              |          |                  |                                                                                 |               |
|-----|--------------|----------|------------------|---------------------------------------------------------------------------------|---------------|
|     | **Tax Type** | **Rate** | **Registration** | **B2B Treatment**                                                               | **Threshold** |
| 🇦🇺  | GST          | 10%      | standard         | Taxable. Collect au_abn for completeness.                                       | AUD \$75,000  |
| 🇳🇿  | GST          | 15%      | standard         | Taxable. Collect nz_gst.                                                        | NZD \$60,000  |
| 🇬🇧  | VAT          | 20%      | standard         | Reverse charge auto-applies with gb_vat. Without: 20% charged (B2C). HIGH RISK. | £90,000       |
| 🇺🇸  | Sales tax    | Varies   | per state        | Per-state SaaS rules via txcd_10103001.                                         | Varies        |

**9.3 Tax Parameters**

- Product tax code: txcd_10103001 (SaaS — business use). Confirmed by Stripe engineering.

- Tax behavior: exclusive (tax added on top of fee amount)

- automatic_tax.enabled: true on all invoices — no exceptions

- Zero tax after finalization is valid for reverse charge / zero-rate jurisdictions — log warning, do not block

**9.4 Logging Requirements (New in v2)**

The following events must be logged at structured INFO or ERROR level on every billing run:

|                           |           |                                                                  |
|---------------------------|-----------|------------------------------------------------------------------|
| **Event**                 | **Level** | **Required Fields**                                              |
| Billing run started       | INFO      | billing_period_id, period_start, period_end, account_count       |
| Fee aggregation complete  | INFO      | page_count, unique_accounts, total_by_currency                   |
| Invoice created           | INFO      | connected_account_id, invoice_id, fee_total, currency            |
| Balance debit recorded    | INFO      | connected_account_id, balance_transaction_id, amount             |
| Balance rollback issued   | ERROR     | connected_account_id, original_btxn_id, rollback_btxn_id, reason |
| Rollback failed           | CRITICAL  | connected_account_id, original_btxn_id, error — ALERT REQUIRED   |
| Invoice finalized + sent  | INFO      | invoice_id, tax_amount, total_amount, hosted_url                 |
| invoice.paid webhook      | INFO      | event_id, invoice_id, billing_run_id, amount_paid                |
| Webhook deduplication hit | INFO      | event_id, event_type — skipped processing                        |

**9.5 Tax Reporting for Return Filing (No Engineering Required)**

|     |                                                                                                                  |
|-----|------------------------------------------------------------------------------------------------------------------|
| ✓   | The engineer does not need to build any tax reporting UI. Stripe provides this out of the box via the Dashboard. |

When invoices are finalized with automatic_tax.enabled: true, all tax calculation data automatically flows into Stripe Tax Reports. The platform operator accesses these to file sales tax, VAT, and GST returns:

- Dashboard → Tax → Reports

- Reports are available per jurisdiction and per filing period

- Stripe Tax Reports is the authoritative source — it accounts for all invoices where Stripe Tax calculated the amount

- No custom reporting endpoints, no data export, no additional build work

This is Step 4 of the Stripe-recommended flow: "Collect and report tax on sales tax returns." It is fully handled by Stripe natively.

**9.6 Accounts v2 — Future Optimisation Note**

Stripe Accounts v2 (Private Preview as of this writing) will eventually allow creating Customer objects that natively tie to connected accounts, potentially replacing our manual account_customers mapping.

- Current approach: manual get-or-create in customerManager.ts with account_customers DB table — correct and production-ready for now

- If Accounts v2 reaches GA during or after build, evaluate whether it can replace customerManager.ts

- The interface boundary is clean — customerManager.ts is the only file that would change

- No work needed now. Build with the current approach as specified.

**10. Critical Rules — Do Not Deviate**

|     |                                                                             |
|-----|-----------------------------------------------------------------------------|
| ⚠   | Confirmed by two Stripe engineers. Any deviation requires written sign-off. |

|                                                      |            |                                                                                                                                                                |
|------------------------------------------------------|------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Rule**                                             | **Status** | **Reason**                                                                                                                                                     |
| No Stripe-Account header on any API call             | 🚫 Never   | Invoices live on platform account                                                                                                                              |
| No on_behalf_of on invoices                          | 🚫 Never   | Platform is the seller, not the connected account                                                                                                              |
| Tax preview gate required before invoice creation    | ✅ Always  | Never create invoice if automatic_tax.status !== complete                                                                                                      |
| Balance debit only after successful invoice creation | ✅ Always  | v2 change — prevents orphaned debits                                                                                                                           |
| Explicit credit-back rollback on post-debit failure  | ✅ Always  | Log CRITICAL if rollback itself fails                                                                                                                          |
| Idempotency check before each account in billing run | ✅ Always  | UNIQUE constraint + orchestrator check together                                                                                                                |
| Webhook deduplication via webhook_events table       | ✅ Always  | Every webhook — INSERT before processing                                                                                                                       |
| Invoice amount from fee snapshot only                | ✅ Always  | Never re-fetch fees at invoice creation time                                                                                                                   |
| Process accounts sequentially not in parallel        | ✅ Always  | Avoid Stripe rate limits                                                                                                                                       |
| tax_code: txcd_10103001 on all line items            | ✅ Always  | Confirmed by Stripe engineering                                                                                                                                |
| JWT verification on every backend route              | ✅ Always  | Stripe Apps signed request authentication                                                                                                                      |
| UI components from @stripe/ui-extension-sdk/ui only  | ✅ Always  | No Tailwind, MUI, shadcn, or external UI libs                                                                                                                  |
| Do NOT introduce per-charge tax calculations         | 🚫 Never   | Monthly invoicing exists specifically to consolidate N accounts × M charges into N Tax transactions/month. Per-charge tax would cost orders of magnitude more. |

**11. Build Order (v2)**

|        |                                         |              |                                                                                                                                                                                          |
|--------|-----------------------------------------|--------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **\#** | **Task**                                | **Priority** | **Notes**                                                                                                                                                                                |
| **1**  | Schema migration v2                     | 🔴 Critical  | UNIQUE constraint on billing_runs. Add BIGINT columns. billing_periods.fees_snapshot + currency_breakdown. webhook_events table. balance_rollback_transaction_id. credit_note_id (v2.1). |
| **2**  | Fix customerManager.ts address priority | 🔴 Critical  | company.address first. Store stripe_address_source.                                                                                                                                      |
| **3**  | customerBalanceManager.ts               | 🔴 Critical  | POST /v1/customers/:id/balance_transactions. Returns btxn_id. Include credit-back rollback function.                                                                                     |
| **4**  | invoiceBuilder.ts                       | 🔴 Critical  | Preview gate (switch statement). Create invoice from fee snapshot. Line items. Balance debit after invoice creation.                                                                     |
| **5**  | invoiceSender.ts                        | 🔴 Critical  | Finalize. Zero tax check + warning. Store hosted_url + tax amounts. Send.                                                                                                                |
| **6**  | runBillingCycle.ts                      | 🔴 Critical  | Idempotency check per account. Uses fee snapshot. Sequential processing. billing_periods state management.                                                                               |
| **7**  | Backend middleware                      | 🔴 Critical  | JWT verification. Rate limiting (express-rate-limit). pino logging. Error handler.                                                                                                       |
| **8**  | Backend routes                          | 🔴 Critical  | All billing.ts endpoints. Pagination on GET routes. Void + credit note endpoints.                                                                                                        |
| **9**  | Webhook handler                         | 🔴 Critical  | Deduplication via webhook_events. invoice.paid + invoice.payment_failed. Resolve via billing_run_id metadata.                                                                            |
| **10** | Stripe App scaffold                     | 🔴 Critical  | stripe apps create. stripe-app.json permissions + CSP + views. Prototype viewport before building table.                                                                                 |
| **11** | BillingDashboard.tsx                    | 🔴 Critical  | Paginated accounts table. Staleness warning. Generate + Send All with confirmation. Per-currency display.                                                                                |
| **12** | AccountDetail.tsx                       | 🟡 Important | Tax ID management flow. Void + credit note buttons. Invoice history paginated.                                                                                                           |
| **13** | Test mode full cycle                    | 🔴 Critical  | One account per jurisdiction (AU/NZ/UK/US). Verify tax, idempotency re-run, webhook deduplication, rollback path.                                                                        |
| **14** | Deploy to Vercel                        | 🟡 Important | Update CSP in stripe-app.json with production URL. Configure Stripe Tax + registrations in Dashboard.                                                                                    |

*v2.1 — Incorporates fixes from three rounds of Stripe engineering review, aligned against Stripe internal guidance. March 2026.*
