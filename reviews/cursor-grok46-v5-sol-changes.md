# Adversarial review — Sol 5.6 FAIL on v5 plan changes (and paper L / P)

**Reviewer:** Cursor Grok 4.6  
**Repo:** `Lajij/Invoicing---Stripe-App`  
**This PR’s only file:** `reviews/cursor-grok46-v5-sol-changes.md`  
**What was attacked:** Sol 5.6’s required *plan* changes after the v5 FAIL, plus paper designs **L** and **P**. Not the March scaffold. Not product/app code.  
**What was not in this workspace:** the Cursor workspace v5 plan text itself (sections 4.3 / 6 / 7 / 8 “Target money path”). This repo still has `platform_billing_app_brief.md` v2.1 and the March HEAD. Sol’s quoted findings and the two paper designs were reviewed against current Stripe docs.  
**Method:** Re-read Stripe docs listed below. No Stripe contact. No live install. No invoice builder hire. No A2. No attempt to revive customer-balance credit.

**Locked intent used as the yardstick**

- Amount due = tax only.
- Include destination-charge application fees.
- Signed built-in Administrator of the installing platform.
- Sold to SaaS platforms; JJ is the vendor.
- Stay on `2025-02-24.acacia`.
- No `Stripe-Account`. No `on_behalf_of`. No per-charge tax. No `application_fee_amount` on these invoices.
- No customer-balance credit (A1 is terminated; do not save it).
- Do not recommend A2 (charge the fee again).

**Docs opened**

- [Customer credit balance](https://docs.stripe.com/invoicing/customer/balance)
- [Pay an invoice (`2025-02-24.acacia`)](https://docs.stripe.com/api/invoices/pay?api-version=2025-02-24.acacia)
- [Pay an invoice (`2025-03-31.basil`)](https://docs.stripe.com/api/invoices/pay?api-version=2025-03-31.basil)
- [Attach payment](https://docs.stripe.com/api/invoices/attach_payment) — **404 on Acacia**
- [Create a credit note (`2025-02-24.acacia`)](https://docs.stripe.com/api/credit_notes/create?api-version=2025-02-24.acacia)
- [Programmatic credit notes](https://docs.stripe.com/invoicing/integration/programmatic-credit-notes)
- [Post-payment `out_of_band_amount` requirement (2019-12-03)](https://docs.stripe.com/changelog/2019-12-03/post-payment-credit-note-requirement)
- [Application Fee Refund object](https://docs.stripe.com/api/fee_refunds/object)
- [Event types](https://docs.stripe.com/api/events/types) (`application_fee.refunded`, `charge.refunded`)
- [Destination charges / fee refunds](https://docs.stripe.com/connect/destination-charges)
- [Tax on invoices](https://docs.stripe.com/tax/invoicing)
- [Tax reports](https://docs.stripe.com/tax/reports)
- [Tax Transactions `create_from_calculation`](https://docs.stripe.com/api/tax/transactions/create_from_calculation)
- [AU invoicing](https://docs.stripe.com/invoicing/australia-invoicing)
- [Basil 2025-03-31: partial payments; `paid_out_of_band` removed from Invoice object](https://docs.stripe.com/changelog/basil/2025-03-31/add-support-for-multiple-partial-payments-on-invoices)
- [Dahlia 2026-05-27: `amount_paid_off_stripe`](https://docs.stripe.com/changelog/dahlia/2026-05-27/invoice-object-amount-paid-off-stripe-property)

---

## Verdict on Sol’s P0 (replace v5 with a termination memo)

# AGREE

A terminated money path that is still written as §§4.3, 6, 7, 8 “Target money path” is an executable specification. That is how the last brief shipped a debit when the lock was a credit. After A1 / customer-balance credit is killed, those sections are not “context.” They are a builder script.

Replace v5 with a short termination memo. Optional T19 spike brief only as an audit artefact on disposable fixtures, labeled **not a specification**. Archive the failed design as historical. Do not give the current v5 text to an invoice builder.

---

## Sol findings — CONFIRMED / REJECTED / NARROWED

| Sol finding | Verdict | One sentence |
|-------------|---------|--------------|
| **P0 — killed build still written as the executable plan** (§§4.3, 6, 7, 8 “Target money path”); replace with termination memo + optional T19 spike brief; archive as historical “not a specification” | **CONFIRMED** | A plan that still tells someone *how to post money* after the money path is dead will be followed; termination has to delete the steps, not footnote them. |
| **P1 — R-C / R-D still open (double compensation).** Caller must supply Credit Note allocation; `fr_…` already returned the fee; “persist what Stripe returns” is wrong; `out_of_band_amount=0` can double-pay | **CONFIRMED**, **NARROWED** on *when* `fr_` has already moved the fee | Acacia credit-note docs require the *caller* to split `refund_amount` / `credit_amount` / `out_of_band_amount` so they sum to the post-payment credit-note total; Stripe does not inspect `fee_refund` objects when you create a credit note, so “persist the response” cannot discover a prior `fr_`. **Narrow:** `fr_` exists only after `application_fee.refunded` (direct fee refund or `refund_application_fee=true`). A plain `charge.refunded` does **not** return the application fee by default. **`out_of_band_amount=0`:** on Acacia (post [2019-12-03](https://docs.stripe.com/changelog/2019-12-03/post-payment-credit-note-requirement)) a leftover that is not allocated **errors** rather than silently going out-of-band; the double-pay is when the builder fills that hole with `refund_amount` (refunds the *invoice charge*, not the `fr_`) or `credit_amount` (customer balance — terminated). |
| **P1 — `paid_out_of_band` cannot mark only the fee.** Acacia `invoices/pay` boolean pays the whole invoice. Delete or label disproved | **CONFIRMED** | [`invoices/pay` on `2025-02-24.acacia`](https://docs.stripe.com/api/invoices/pay?api-version=2025-02-24.acacia): `paid_out_of_band` is a boolean, “no charge being made,” no amount; the invoice object’s `paid_out_of_band` is likewise boolean. Same boolean is still the `/pay` parameter on Basil. [`/attach_payment` is 404 on Acacia](https://docs.stripe.com/api/invoices/attach_payment?api-version=2025-02-24.acacia). |
| **P1 — T36.** A DB fence cannot stop a paused isolate’s later Stripe POST. Rewrite as late-write reconciliation | **CONFIRMED**, **NARROWED** on the rewrite | A row written before `await stripe.*` cannot un-send a POST that already left a frozen or retried isolate. **Narrow:** late-write reconciliation *detects* orphans; it does not prevent the second POST. The Stripe-side prevent for *the same logical step* is a stable `Idempotency-Key`. Write both: idempotent POST + reconcile extras. Do not call a DB fence a close. |
| **P2 — Plan must not say T19 “proved” the steal.** Spike never ran; Stripe docs make it non-closable | **CONFIRMED** | [Customer credit balance](https://docs.stripe.com/invoicing/customer/balance): credit “automatically applies to the next finalized invoice” and “You can’t choose a specific invoice.” That makes steal **possible by default**, not **observed**. An unrun spike cannot prove it. Docs also cannot close “impossible.” Closable wording is only: “untargetable; do not build.” |
| **Round-4: A1 / T19 CLOSED by termination** | **NARROWED** | Termination is a *do-not-build* close. It is not a close of “we proved steal” and it does not create a replacement money path. |
| **Round-4: BT signs CLOSED** (built-in Administrator of the installing platform) | **NARROWED** | Acceptable as a product lock (who may press Generate). It is not a money-path close and it does not make the terminated design shippable. |
| **Round-4: refund discovery CLOSED** | **NARROWED** | [`application_fee.refunded`](https://docs.stripe.com/api/events/types) is a real discovery event (charge refund with `refund_application_fee`, or a direct fee refund; includes partials). Discovery ≠ settlement. R-C / R-D stay open. |
| **Round-4: R-C / R-D STILL OPEN** | **CONFIRMED** | See P1 above. This is still the refund money bug. |
| **Round-4: sub-minimum CLOSED** | **NARROWED** | Stripe’s [minimum chargeable amount](https://docs.stripe.com/invoicing/customer/balance) / `invoice_too_small` is real. Tax-only `amount_due` hits that floor more often, not less. Closable only as a written skip/defer rule, not as “Stripe will just collect it.” |
| **Round-4: Vercel fencing STILL OPEN** | **CONFIRMED** | Same as T36. Still open until the plan is late-write + idempotency, not a mutex row. |
| **Round-4: bill-to CLOSED** | **CONFIRMED** as scope | Matches locked “no `on_behalf_of` / no `Stripe-Account`”: platform is the seller on the invoice. Not a money-path close. |
| **Round-4: UK VAT CLOSED for v1** | **CONFIRMED** as a scope cut | Closing UK for v1 does not invent a tax-only Acacia invoice. Do not reopen it to “save” L or P. |
| **Round-4: live-key CLOSED** | **CONFIRMED** as a gate | `sk_test_` only is a correct v1 lock. It does not make the money path exist. |
| **Sol: do not hire an invoice builder; do not give v5 to one. T19 spike only as audit artefact on disposable fixtures** | **CONFIRMED** | There is no remaining Acacia path that satisfies the locks (see P0-NEW below). A builder given v5 will either revive the killed credit or ship L/P as if they were specified. |

Nothing in Sol’s *new* findings is **REJECTED**.

---

## Paper L — tax-only charged line

**What L claims:** charged line = tax; fee is informational / custom field; tax via `create_preview` then `automatic_tax=off` on the sent invoice (loses Tax Reports on that invoice) **or** standalone Tax API (external report row). Kill if the product needs invoice-driven Tax Reports or if the PDF is not a valid tax invoice.

# KILL

Sol’s two kill conditions are both true for this product.

**Tax Reports on the sent invoice — lost.** [Tax reports](https://docs.stripe.com/tax/reports) record (1) Stripe objects finalized with `automatic_tax[enabled]=true` and (2) Tax Transactions created with the standalone API. `create_preview` is not in the “increases tax reported” list. An invoice finalized with `automatic_tax=off` does not write an invoice-typed tax transaction. Copying a preview number onto a tax-off invoice is a handwritten amount, not Stripe Tax on that document.

**Standalone Tax API is a different row, not a rescue of L’s PDF.** [`tax.transactions.create_from_calculation`](https://docs.stripe.com/api/tax/transactions/create_from_calculation) *does* appear in Tax Reports (`type` can be `external`). A *monthly* calculation on the fee total is not per-charge tax (lock respected). It still does not put GST on the hosted invoice as Stripe Tax line items. Reports and the PDF diverge: report says “fee + tax on `txcd_10103001`”; PDF says the only charged line is the tax.

**The PDF is not a tax invoice of the fee.** Stripe’s [AU invoicing guide](https://docs.stripe.com/invoicing/australia-invoicing) (guidance, not legal advice) wants: description of the *item sold*, GST amount, total including GST, and for sales ≥ AUD 1,000 GST per line plus buyer identity. Custom fields are for extras (PO, “Tax Invoice” subtitle), not the consideration. A single charged line equal to GST, with the fee in a custom field, does not show price excluding GST + GST + total for the supply. The hosted invoice would look like you sold “tax.”

**L can move cash. It cannot be the product.** Collecting only tax is mechanically possible (one exclusive line = tax amount, `automatic_tax=off`, customer pays that). That is a payment request, not the Wintermeyer / brief promise of invoice-driven Stripe Tax Reports plus a tax invoice of application fees. Sold-to-SaaS-platforms + JJ-as-vendor dies if the document is not a tax invoice.

Do not keep L in the plan as an implementation option. If anyone writes it down again, label it **historical research, not a specification.**

---

## Paper P — `paid_out_of_band` on the fee portion

**What P claims:** mark only the already-collected fee as paid out of band so `amount_due` is tax. Already written as likely impossible. Confirm, or find an amount-bearing **Acacia** equivalent that is not customer balance, not A2, and not a Basil upgrade.

# IMPOSSIBLE

**Acacia `/pay` is whole-invoice boolean.** [`paid_out_of_band` on `2025-02-24.acacia`](https://docs.stripe.com/api/invoices/pay?api-version=2025-02-24.acacia): optional boolean; “This will result in no charge being made.” No amount. Invoice object field is the same boolean. There is no “pay $fee of this invoice out of band, leave $tax.”

**Basil did not add an amount to `/pay`.** [Basil `2025-03-31`](https://docs.stripe.com/changelog/basil/2025-03-31/add-support-for-multiple-partial-payments-on-invoices) **removed** `paid_out_of_band` from the Invoice *object*. [`/pay` on Basil](https://docs.stripe.com/api/invoices/pay?api-version=2025-03-31.basil) still takes the same boolean. Partial / amount-bearing out-of-band is a **different API**: Invoice Payments + Payment Records + [`attach_payment`](https://docs.stripe.com/api/invoices/attach_payment) (Basil+). That URL is **404** on `api-version=2025-02-24.acacia`. [Dahlia `amount_paid_off_stripe`](https://docs.stripe.com/changelog/dahlia/2026-05-27/invoice-object-amount-paid-off-stripe-property) is a later *read* property computed from Payment Records, not an Acacia pay parameter.

**No Acacia amount-bearing equivalent that stays inside the locks.**

| Candidate | Why it is not an Acacia P |
|-----------|---------------------------|
| Customer balance credit | Terminated. Docs: applies to the *next* invoice; cannot target this one. |
| A2 (invoice fee+tax, collect both) | Forbidden. Charges the fee again. |
| Credit note `out_of_band_amount` | Amount-bearing, but it adjusts a *finalized* invoice after the fact. It does not leave an *open* invoice at tax-only while showing a fee line. |
| Negative invoice item | [Incompatible with automatic tax](https://docs.stripe.com/api/invoices/update?api-version=2024-10-28.acacia) (“negative amounts”). Also a back-door discount, not “fee already collected.” |
| Two invoices (fee invoice OOB-paid + tax invoice) | Each `/pay` is still all-or-nothing. The tax invoice has no fee as the supply (same PDF failure as L). Not one tax invoice. |
| Basil `attach_payment` / Payment Record of `fee` then collect tax | Amount-bearing **exists** — as a **Basil upgrade**. Locked out. |

Label P **disproved** and delete it from any executable section. Do not leave “likely impossible” as a live option.

---

## Ranked P0 / P1 this review adds

### P0

| ID | What breaks | Who loses | Paper edit |
|----|-------------|-----------|------------|
| **P0-NEW-1** | After A1 is dead, L is killed, and P is impossible, **no Acacia money path** satisfies: tax-only due **and** dest-charge fees already collected **and** no customer-balance credit **and** no A2 **and** no `application_fee_amount` on these invoices **and** invoice-driven Stripe Tax Reports **and** a hosted PDF that can be a tax invoice of the fee. | Connected accounts (wrong amount due), platforms (GST/VAT on the wrong document), JJ (ships a product he cannot defend). | Termination memo must say this deadlock in one paragraph. Do not hide it behind “open questions.” |
| **P0-NEW-2** (Sol P0, restated) | v5 still contains an executable Target money path for a killed design. | Next reader implements the corpse. | Delete §§4.3 / 6 / 7 / 8 as spec. Archive. |

### P1

| ID | What breaks | Who loses | Paper edit |
|----|-------------|-----------|------------|
| **P1-NEW-1** | Credit note `refund` / `refund_amount` create or link a refund of the **invoice’s charge**. They cannot represent an application `fee_refund` (`fr_`). | Platform pays the fee twice (once via `fr_`, once via invoice refund) or refunds tax the account already paid. | Write the allocation rule: `out_of_band_amount` = sum of discovered `fr_` for billed `fee_xxx`; `refund_amount` only for tax actually collected on *this* invoice; `credit_amount` = 0 (balance terminated). Never “persist Stripe’s default.” |
| **P1-NEW-2** | `create_preview` is not a Tax Report row. Anyone who revives L with “preview then tax-off” will file from a report that does not contain the sent invoice. | Wrong or missing GST/VAT in Stripe Tax exports. | If L is archived, say this. Do not allow “preview is the report.” |
| **P1-NEW-3** | T36 rewrite that is *only* late-write leaves a second `in_` / second charge in the world. | Duplicate tax invoices; duplicate collection. | Late-write **plus** `Idempotency-Key` `billing_run:{id}:{step}` on every money POST. Fence row is commentary. |

No new P2 beyond Sol’s T19 wording.

---

## Required paper edits (not code)

1. **Replace v5 with a termination memo.** One page: A1 / customer-balance credit is dead; L is killed; P is impossible on Acacia; there is no Target money path. Stop.
2. **Archive** the failed design (old §§4.3, 6, 7, 8 and any “how to post the invoice” steps) under a title that says **historical — not a specification.**
3. **Optional T19 spike brief only.** Disposable test fixtures. Label: never ran; docs say next-invoice apply; not proof; not a spec; not a close of steal.
4. **Delete P** or stamp **DISPROVED**. Do not say “likely impossible.”
5. **Delete L** or stamp **KILLED — not a tax invoice / not invoice-driven Tax Reports.**
6. **R-C / R-D:** caller supplies the three-way split. `fr_` is not an invoice refund. `out_of_band_amount=0` is forbidden as a default. `credit_amount` stays 0.
7. **T36:** late-write reconciliation + idempotency keys. Remove “DB fence prevents the Stripe POST.”
8. **Round-4 table:** keep UK / live-key / bill-to / Administrator as *scope* closes. Re-label A1/T19 as *terminated, not proved*. Keep R-C/R-D and Vercel fencing **OPEN**.
9. **Do not hire from this document.** Do not hand v5 to an invoice builder.

---

## One decision for JJ

**Must the hosted Stripe PDF be a legal tax invoice of the application fee, with Stripe Tax Reports driven by that invoice?**

- If **yes** (the product you are selling): there is **no** `2025-02-24.acacia` design under the other locks. Do not hire. Do not start L, P, A1, or A2.
- If **no**: you are selling a tax-*collection* notice plus a separate Tax API row. That is a different product. It is still not a one-week build, and it is not v5.

Reply with one sentence: “Hosted PDF must be a tax invoice” or “Hosted PDF is only a request to pay tax.” Until that sentence exists, every money-path draft is fan fiction.

---

## Hire anyone this week?

No. The last plan still reads like a build: create this invoice, mark that fee paid, write that credit note. Stripe will not mark part of an invoice paid. Putting only the tax on the invoice means the PDF is not a tax invoice of the fees, and Stripe’s tax reports will not come from that invoice. The old “put a credit on the customer” path is closed on purpose, and you must not charge the fee a second time. There is nothing for a contractor to implement without breaking one of those rules. Write the one-page stop notice, keep any T19 experiment off production and off the spec, and do not hire until you decide whether the Stripe PDF has to be a real tax invoice.
