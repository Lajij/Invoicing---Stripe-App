import crypto from 'node:crypto';
import { supabase } from '../db/supabase.js';
import { logger } from '../lib/logger.js';
import { getOrCreateCustomer } from './customerManager.js';
import { buildInvoice, TaxValidationError } from './invoiceBuilder.js';
import type { AccountFeeSnapshot } from './feeAggregation.js';

const STALE_PENDING_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes

type BillingRunStatus = 'pending' | 'draft' | 'draft_error' | 'sent' | 'paid' | 'failed' | 'voided';

interface BillingRunRow {
  id: string;
  status: BillingRunStatus;
  created_at: string;
}

/**
 * Idempotency rules per §4.2.
 * Returns 'skip' | 'retry' | 'proceed'.
 */
function resolveIdempotency(existing: BillingRunRow | null): 'skip' | 'retry' | 'proceed' {
  if (!existing) return 'proceed';

  const { status, created_at } = existing;

  if (['draft', 'sent', 'paid'].includes(status)) return 'skip';

  if (['draft_error', 'failed', 'voided'].includes(status)) return 'retry';

  if (status === 'pending') {
    const age = Date.now() - new Date(created_at).getTime();
    return age > STALE_PENDING_THRESHOLD_MS ? 'retry' : 'skip';
  }

  return 'proceed';
}

function formatPeriodLabel(periodStart: string, periodEnd: string): string {
  const start = new Date(periodStart);
  return start.toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

interface RunBillingCycleParams {
  billingPeriodId: string;
  periodStart: string;
  periodEnd: string;
  operatorId: string;
}

export async function runBillingCycle(params: RunBillingCycleParams): Promise<{
  processed: number;
  skipped: number;
  errors: number;
}> {
  const { billingPeriodId, periodStart, periodEnd, operatorId } = params;

  // Load fee snapshot from billing_periods
  const { data: period, error: periodError } = await supabase
    .from('billing_periods')
    .select('fees_snapshot, fees_snapshot_at, total_accounts')
    .eq('id', billingPeriodId)
    .single();

  if (periodError || !period?.fees_snapshot) {
    throw new Error('No fee snapshot found for billing period');
  }

  const snapshot = period.fees_snapshot as Record<string, AccountFeeSnapshot>;
  const accountIds = Object.keys(snapshot);

  logger.info(
    {
      billing_period_id: billingPeriodId,
      period_start: periodStart,
      period_end: periodEnd,
      account_count: accountIds.length,
    },
    'Billing run started',
  );

  // Update billing_periods status to processing
  await supabase
    .from('billing_periods')
    .update({ status: 'processing', initiated_by: operatorId })
    .eq('id', billingPeriodId);

  let processed = 0;
  let skipped = 0;
  let errors = 0;

  // Process accounts SEQUENTIALLY (§10 — avoid Stripe rate limits)
  for (const accountId of accountIds) {
    try {
      await processAccount({
        accountId,
        feeSnapshot: snapshot[accountId],
        periodStart,
        periodEnd,
        billingPeriodId,
      });
      processed++;

      // Increment staged count
      await supabase.rpc('increment_billing_period_staged', {
        p_id: billingPeriodId,
      }).catch(() => {
        // Fallback if RPC not available: raw update
        supabase
          .from('billing_periods')
          .update({ total_invoices_staged: processed })
          .eq('id', billingPeriodId);
      });
    } catch (err) {
      if (err instanceof SkipAccountError) {
        skipped++;
        continue;
      }

      errors++;
      logger.error(
        {
          connected_account_id: accountId,
          error: err instanceof Error ? err.message : String(err),
        },
        'Failed to process account in billing cycle',
      );

      // Increment error count
      await supabase
        .from('billing_periods')
        .update({ total_errors: errors })
        .eq('id', billingPeriodId);
    }
  }

  // Finalize billing_periods status
  const finalStatus = errors > 0 && processed === 0 ? 'failed' : 'completed';
  await supabase
    .from('billing_periods')
    .update({
      status: finalStatus,
      completed_at: new Date().toISOString(),
      total_invoices_staged: processed,
      total_errors: errors,
    })
    .eq('id', billingPeriodId);

  logger.info(
    { billing_period_id: billingPeriodId, processed, skipped, errors },
    `Billing run ${finalStatus}`,
  );

  return { processed, skipped, errors };
}

class SkipAccountError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SkipAccountError';
  }
}

interface ProcessAccountParams {
  accountId: string;
  feeSnapshot: AccountFeeSnapshot;
  periodStart: string;
  periodEnd: string;
  billingPeriodId: string;
}

async function processAccount(params: ProcessAccountParams): Promise<void> {
  const { accountId, feeSnapshot, periodStart, periodEnd } = params;

  // --- Idempotency check (§4.2) ---
  const { data: existingRun } = await supabase
    .from('billing_runs')
    .select('id, status, created_at')
    .eq('period_start', periodStart)
    .eq('period_end', periodEnd)
    .eq('connected_account_id', accountId)
    .maybeSingle();

  const action = resolveIdempotency(existingRun as BillingRunRow | null);

  if (action === 'skip') {
    logger.debug({ connected_account_id: accountId, status: existingRun?.status }, 'Skipping — already processed');
    throw new SkipAccountError(`Already processed with status: ${existingRun?.status}`);
  }

  // If retrying, delete the old failed/error row so we can re-insert
  if (action === 'retry' && existingRun) {
    await supabase
      .from('billing_runs')
      .delete()
      .eq('id', existingRun.id);
  }

  // --- Step 2: Get or create customer ---
  const { customerId } = await getOrCreateCustomer(accountId);

  // --- Step 3: INSERT billing_runs row (status: pending) ---
  const billingRunId = crypto.randomUUID();

  const { error: insertError } = await supabase
    .from('billing_runs')
    .insert({
      id: billingRunId,
      period_start: periodStart,
      period_end: periodEnd,
      connected_account_id: accountId,
      customer_id: customerId,
      application_fee_total: feeSnapshot.total,
      currency: feeSnapshot.currency,
      status: 'pending',
    });

  if (insertError) {
    if (insertError.code === '23505') {
      // Unique constraint violation — another process beat us
      logger.warn({ connected_account_id: accountId }, 'Concurrent insert detected, skipping');
      throw new SkipAccountError('Concurrent insert');
    }
    throw new Error(`Failed to insert billing run: ${insertError.message}`);
  }

  // --- Steps 4–7: Tax gate → Invoice → Line items → Balance debit ---
  await buildInvoice({
    billingRunId,
    customerId,
    connectedAccountId: accountId,
    feeTotal: feeSnapshot.total,
    currency: feeSnapshot.currency,
    periodLabel: formatPeriodLabel(periodStart, periodEnd),
    periodStart,
    periodEnd,
  });
}
