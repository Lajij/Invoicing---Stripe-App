import { stripe } from '../lib/stripe.js';
import { supabase } from '../db/supabase.js';
import { logger } from '../lib/logger.js';
import { debitCustomerBalance, creditBackBalance } from './customerBalanceManager.js';

export class TaxValidationError extends Error {
  constructor(public readonly taxStatus: string) {
    super(`Tax validation failed: ${taxStatus}`);
    this.name = 'TaxValidationError';
  }
}

interface BuildInvoiceParams {
  billingRunId: string;
  customerId: string;
  connectedAccountId: string;
  feeTotal: number;
  currency: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
}

/**
 * Steps 4–7 of the invoice flow.
 * The billing_runs row (Step 3) MUST already exist before calling this function.
 * billingRunId is the UUID created by runBillingCycle in Step 3.
 */
export async function buildInvoice(params: BuildInvoiceParams): Promise<void> {
  const {
    billingRunId,
    customerId,
    connectedAccountId,
    feeTotal,
    currency,
    periodLabel,
    periodStart,
    periodEnd,
  } = params;

  // --- Step 4: Tax Pre-validation Gate ---
  const preview = await stripe.invoices.createPreview({
    customer: customerId,
    automatic_tax: { enabled: true },
  });

  const taxStatus = (preview as any).automatic_tax?.status;

  switch (taxStatus) {
    case 'complete':
      break;
    case 'requires_location_inputs':
    case 'failed':
      await supabase
        .from('billing_runs')
        .update({
          status: 'draft_error',
          error_message: `Tax validation: ${taxStatus}`,
          tax_status: taxStatus,
        })
        .eq('id', billingRunId);
      throw new TaxValidationError(taxStatus);
    default:
      await supabase
        .from('billing_runs')
        .update({
          status: 'draft_error',
          error_message: `Unknown tax status: ${taxStatus ?? 'undefined'}`,
        })
        .eq('id', billingRunId);
      throw new TaxValidationError(taxStatus ?? 'unknown');
  }

  // --- Step 5: Create Invoice Draft ---
  const invoice = await stripe.invoices.create({
    customer: customerId,
    collection_method: 'send_invoice',
    auto_advance: false,
    days_until_due: 30,
    automatic_tax: { enabled: true },
    metadata: {
      connected_account_id: connectedAccountId,
      billing_run_id: billingRunId,
      billing_period: `${periodStart}_${periodEnd}`,
    },
  });

  await supabase
    .from('billing_runs')
    .update({ invoice_id: invoice.id })
    .eq('id', billingRunId);

  logger.info(
    { connected_account_id: connectedAccountId, invoice_id: invoice.id, fee_total: feeTotal, currency },
    'Invoice created',
  );

  // --- Step 6: Add Line Items ---
  await stripe.invoiceItems.create({
    customer: customerId,
    invoice: invoice.id,
    amount: feeTotal,
    currency,
    tax_code: 'txcd_10103001',
    tax_behavior: 'exclusive',
    description: `Payment processing services — ${periodLabel}`,
  });

  await supabase
    .from('billing_runs')
    .update({ status: 'draft' })
    .eq('id', billingRunId);

  // --- Step 7: Customer Balance Debit ---
  let balanceDebitDone = false;
  try {
    const { balanceTransactionId } = await debitCustomerBalance(
      customerId,
      feeTotal,
      currency,
      { connected_account_id: connectedAccountId, billing_run_id: billingRunId },
    );

    balanceDebitDone = true;

    await supabase
      .from('billing_runs')
      .update({ balance_transaction_id: balanceTransactionId })
      .eq('id', billingRunId);
  } catch (debitError) {
    if (!balanceDebitDone) throw debitError;

    // Debit succeeded but DB update or later step failed — rollback
    try {
      const { rollbackTransactionId } = await creditBackBalance(
        customerId,
        feeTotal,
        currency,
        billingRunId,
        connectedAccountId,
      );

      await supabase
        .from('billing_runs')
        .update({
          status: 'failed',
          balance_rollback_transaction_id: rollbackTransactionId,
          error_message: debitError instanceof Error ? debitError.message : String(debitError),
        })
        .eq('id', billingRunId);
    } catch (rollbackError) {
      await supabase
        .from('billing_runs')
        .update({
          status: 'failed',
          error_message: `CRITICAL: Debit rollback failed. Original: ${
            debitError instanceof Error ? debitError.message : String(debitError)
          }. Rollback: ${
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          }`,
        })
        .eq('id', billingRunId);
    }
    throw debitError;
  }
}
