import { Router } from 'express';
import { supabase } from '../db/supabase.js';
import { stripe } from '../lib/stripe.js';
import { logger } from '../lib/logger.js';
import { billingMutationLimiter, billingReadLimiter } from '../middleware/rateLimiter.js';
import { aggregateFees, storeFeeSnapshot } from '../services/feeAggregation.js';
import { runBillingCycle } from '../services/runBillingCycle.js';
import { finalizeAndSendInvoice } from '../services/invoiceSender.js';
import {
  GetFeesQuerySchema,
  RunBillingBodySchema,
  SendAllBodySchema,
  SendInvoiceParamsSchema,
  GetRunsQuerySchema,
  GetRunsByAccountParamsSchema,
  GetRunsByAccountQuerySchema,
  VoidInvoiceParamsSchema,
  CreditNoteParamsSchema,
  CreditNoteBodySchema,
} from '../schemas/billing.js';

export const billingRouter = Router();

// GET /billing/fees — aggregate and snapshot fees
billingRouter.get('/fees', billingReadLimiter, async (req, res, next) => {
  try {
    const query = GetFeesQuerySchema.parse(req.query);

    const periodStartUnix = Math.floor(new Date(query.period_start).getTime() / 1000);
    const periodEndUnix = Math.floor(new Date(query.period_end).getTime() / 1000);

    const result = await aggregateFees(periodStartUnix, periodEndUnix);
    const { billingPeriodId } = await storeFeeSnapshot(
      query.period_start,
      query.period_end,
      result,
    );

    logger.info(
      { total_by_currency: result.currencyBreakdown },
      'Fee aggregation stored — cross-check against Stripe Connect Margin Reports (Dashboard → Connect → Margin Reports)',
    );

    // Paginate the snapshot for UI display
    const entries = Object.entries(result.snapshot);
    const startIndex = query.cursor
      ? entries.findIndex(([id]) => id === query.cursor) + 1
      : 0;
    const page = entries.slice(startIndex, startIndex + query.limit);
    const nextCursor = page.length === query.limit
      ? page[page.length - 1][0]
      : undefined;

    res.json({
      billing_period_id: billingPeriodId,
      fees: Object.fromEntries(page),
      total_accounts: result.totalAccounts,
      currency_breakdown: result.currencyBreakdown,
      fees_snapshot_at: new Date().toISOString(),
      next_cursor: nextCursor,
    });
  } catch (err) {
    next(err);
  }
});

// POST /billing/run — execute billing cycle from stored snapshot
billingRouter.post('/run', billingMutationLimiter, async (req, res, next) => {
  try {
    const body = RunBillingBodySchema.parse(req.body);
    const operatorId = (req as any).stripeAppUser?.user_id ?? 'unknown';

    // Staleness check
    const { data: period } = await supabase
      .from('billing_periods')
      .select('fees_snapshot_at')
      .eq('id', body.billing_period_id)
      .single();

    if (period?.fees_snapshot_at) {
      const ageMs = Date.now() - new Date(period.fees_snapshot_at).getTime();
      if (ageMs > 30 * 60 * 1000) {
        res.status(400).json({
          error: 'Fee snapshot is stale',
          message: `Fee data is ${Math.round(ageMs / 60000)} minutes old — refresh before generating invoices`,
        });
        return;
      }
    }

    const result = await runBillingCycle({
      billingPeriodId: body.billing_period_id,
      periodStart: body.period_start,
      periodEnd: body.period_end,
      operatorId,
    });

    res.json({
      status: 'completed',
      processed: result.processed,
      skipped: result.skipped,
      errors: result.errors,
    });
  } catch (err) {
    next(err);
  }
});

// POST /billing/send-all — finalize + send all draft invoices for period
billingRouter.post('/send-all', billingMutationLimiter, async (req, res, next) => {
  try {
    const body = SendAllBodySchema.parse(req.body);

    const { data: drafts, error } = await supabase
      .from('billing_runs')
      .select('id, invoice_id')
      .eq('period_start', body.period_start)
      .eq('period_end', body.period_end)
      .eq('status', 'draft')
      .not('invoice_id', 'is', null);

    if (error) throw new Error(`Failed to fetch drafts: ${error.message}`);
    if (!drafts || drafts.length === 0) {
      res.json({ status: 'no_drafts', sent: 0 });
      return;
    }

    let sent = 0;
    let sendErrors = 0;

    for (const run of drafts) {
      try {
        await finalizeAndSendInvoice(run.id, run.invoice_id);
        sent++;
      } catch (err) {
        sendErrors++;
        logger.error(
          { billing_run_id: run.id, invoice_id: run.invoice_id, error: (err as Error).message },
          'Failed to finalize/send invoice',
        );
      }
    }

    res.json({ status: 'completed', sent, errors: sendErrors });
  } catch (err) {
    next(err);
  }
});

// POST /billing/send/:invoiceId — individual finalize + send
billingRouter.post('/send/:invoiceId', billingMutationLimiter, async (req, res, next) => {
  try {
    const params = SendInvoiceParamsSchema.parse(req.params);

    const { data: run } = await supabase
      .from('billing_runs')
      .select('id, status')
      .eq('invoice_id', params.invoiceId)
      .single();

    if (!run) {
      res.status(404).json({ error: 'Billing run not found for invoice' });
      return;
    }

    if (run.status !== 'draft') {
      res.status(400).json({ error: `Cannot send invoice with status: ${run.status}` });
      return;
    }

    await finalizeAndSendInvoice(run.id, params.invoiceId);

    res.json({ status: 'sent', invoice_id: params.invoiceId });
  } catch (err) {
    next(err);
  }
});

// GET /billing/runs — list billing runs for a period
billingRouter.get('/runs', billingReadLimiter, async (req, res, next) => {
  try {
    const query = GetRunsQuerySchema.parse(req.query);

    let dbQuery = supabase
      .from('billing_runs')
      .select('*')
      .eq('period_start', query.period_start)
      .eq('period_end', query.period_end)
      .order('created_at', { ascending: true })
      .limit(query.limit);

    if (query.cursor) {
      dbQuery = dbQuery.gt('id', query.cursor);
    }

    const { data, error } = await dbQuery;
    if (error) throw new Error(`Failed to fetch billing runs: ${error.message}`);

    const nextCursor = data && data.length === query.limit
      ? data[data.length - 1].id
      : undefined;

    res.json({ runs: data ?? [], next_cursor: nextCursor });
  } catch (err) {
    next(err);
  }
});

// GET /billing/runs/:accountId — billing history for one account
billingRouter.get('/runs/:accountId', billingReadLimiter, async (req, res, next) => {
  try {
    const params = GetRunsByAccountParamsSchema.parse(req.params);
    const query = GetRunsByAccountQuerySchema.parse(req.query);

    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    let dbQuery = supabase
      .from('billing_runs')
      .select('*')
      .eq('connected_account_id', params.accountId)
      .gte('period_start', sixMonthsAgo.toISOString().slice(0, 10))
      .order('period_start', { ascending: false })
      .limit(query.limit);

    if (query.cursor) {
      dbQuery = dbQuery.lt('id', query.cursor);
    }

    const { data, error } = await dbQuery;
    if (error) throw new Error(`Failed to fetch runs: ${error.message}`);

    const nextCursor = data && data.length === query.limit
      ? data[data.length - 1].id
      : undefined;

    res.json({ runs: data ?? [], next_cursor: nextCursor });
  } catch (err) {
    next(err);
  }
});

// POST /billing/void/:invoiceId — void an unpaid invoice
billingRouter.post('/void/:invoiceId', billingMutationLimiter, async (req, res, next) => {
  try {
    const params = VoidInvoiceParamsSchema.parse(req.params);

    const { data: run } = await supabase
      .from('billing_runs')
      .select('id, status')
      .eq('invoice_id', params.invoiceId)
      .single();

    if (!run) {
      res.status(404).json({ error: 'Billing run not found for invoice' });
      return;
    }

    if (run.status !== 'sent') {
      res.status(400).json({ error: `Can only void sent invoices, current status: ${run.status}` });
      return;
    }

    await stripe.invoices.voidInvoice(params.invoiceId);

    await supabase
      .from('billing_runs')
      .update({ status: 'voided' })
      .eq('id', run.id);

    res.json({ status: 'voided', invoice_id: params.invoiceId });
  } catch (err) {
    next(err);
  }
});

// POST /billing/credit-note/:invoiceId — issue credit note for paid invoice
billingRouter.post('/credit-note/:invoiceId', billingMutationLimiter, async (req, res, next) => {
  try {
    const params = CreditNoteParamsSchema.parse(req.params);
    const body = CreditNoteBodySchema.parse(req.body);

    const { data: run } = await supabase
      .from('billing_runs')
      .select('id, status')
      .eq('invoice_id', params.invoiceId)
      .single();

    if (!run) {
      res.status(404).json({ error: 'Billing run not found for invoice' });
      return;
    }

    if (run.status !== 'paid') {
      res.status(400).json({ error: `Can only issue credit notes for paid invoices, current status: ${run.status}` });
      return;
    }

    // Validate amount against invoice
    const invoice = await stripe.invoices.retrieve(params.invoiceId);
    if (body.amount > (invoice.amount_paid ?? 0)) {
      res.status(400).json({
        error: `Amount ${body.amount} exceeds invoice amount_paid ${invoice.amount_paid}`,
      });
      return;
    }

    const creditNote = await stripe.creditNotes.create({
      invoice: params.invoiceId,
      lines: [
        {
          type: 'custom_line_item',
          unit_amount: body.amount,
          quantity: 1,
          description: 'Platform fee credit',
        },
      ],
    });

    await supabase
      .from('billing_runs')
      .update({ credit_note_id: creditNote.id })
      .eq('id', run.id);

    res.json({
      status: 'credit_note_issued',
      credit_note_id: creditNote.id,
      amount: body.amount,
    });
  } catch (err) {
    next(err);
  }
});
