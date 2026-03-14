import type Stripe from 'stripe';
import { stripe } from '../lib/stripe.js';
import { supabase } from '../db/supabase.js';
import { logger } from '../lib/logger.js';

export interface AccountFeeSnapshot {
  total: number;
  currency: string;
  feeCount: number;
}

export interface FeeAggregationResult {
  snapshot: Record<string, AccountFeeSnapshot>;
  currencyBreakdown: Record<string, number>;
  totalAccounts: number;
  pageCount: number;
}

function resolveAccountId(account: string | Stripe.Account): string {
  return typeof account === 'string' ? account : account.id;
}

export async function aggregateFees(
  periodStart: number,
  periodEnd: number,
): Promise<FeeAggregationResult> {
  const accountFees: Record<string, AccountFeeSnapshot> = {};
  let hasMore = true;
  let startingAfter: string | undefined;
  let pageCount = 0;

  while (hasMore) {
    const params: Stripe.ApplicationFeeListParams = {
      limit: 100,
      created: { gte: periodStart, lt: periodEnd },
      ...(startingAfter && { starting_after: startingAfter }),
    };

    const fees = await stripe.applicationFees.list(params);
    pageCount++;

    for (const fee of fees.data) {
      const accountId = resolveAccountId(fee.account);

      if (!accountFees[accountId]) {
        accountFees[accountId] = { total: 0, currency: fee.currency, feeCount: 0 };
      }

      accountFees[accountId].total += fee.amount;
      accountFees[accountId].feeCount++;
    }

    hasMore = fees.has_more;
    if (fees.data.length > 0) {
      startingAfter = fees.data[fees.data.length - 1].id;
    }
  }

  // Remove $0 accounts
  for (const [accountId, data] of Object.entries(accountFees)) {
    if (data.total === 0) {
      delete accountFees[accountId];
    }
  }

  const currencyBreakdown: Record<string, number> = {};
  for (const data of Object.values(accountFees)) {
    currencyBreakdown[data.currency] =
      (currencyBreakdown[data.currency] ?? 0) + data.total;
  }

  const totalAccounts = Object.keys(accountFees).length;

  logger.info(
    { pageCount, totalAccounts, currencyBreakdown },
    'Fee aggregation complete',
  );

  return { snapshot: accountFees, currencyBreakdown, totalAccounts, pageCount };
}

export async function storeFeeSnapshot(
  periodStart: string,
  periodEnd: string,
  result: FeeAggregationResult,
): Promise<{ billingPeriodId: string }> {
  const { data: existing } = await supabase
    .from('billing_periods')
    .select('id')
    .eq('period_start', periodStart)
    .eq('period_end', periodEnd)
    .maybeSingle();

  if (existing) {
    await supabase
      .from('billing_periods')
      .update({
        fees_snapshot: result.snapshot,
        fees_snapshot_at: new Date().toISOString(),
        currency_breakdown: result.currencyBreakdown,
        status: 'pending',
        total_accounts: result.totalAccounts,
        total_invoices_staged: 0,
        total_errors: 0,
      })
      .eq('id', existing.id);

    return { billingPeriodId: existing.id };
  }

  const { data: inserted, error } = await supabase
    .from('billing_periods')
    .insert({
      period_start: periodStart,
      period_end: periodEnd,
      fees_snapshot: result.snapshot,
      fees_snapshot_at: new Date().toISOString(),
      currency_breakdown: result.currencyBreakdown,
      status: 'pending',
      total_accounts: result.totalAccounts,
      total_invoices_staged: 0,
      total_errors: 0,
    })
    .select('id')
    .single();

  if (error) throw new Error(`Failed to store fee snapshot: ${error.message}`);

  return { billingPeriodId: inserted.id };
}
