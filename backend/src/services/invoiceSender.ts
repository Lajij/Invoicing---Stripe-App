import { stripe } from '../lib/stripe.js';
import { supabase } from '../db/supabase.js';
import { logger } from '../lib/logger.js';

export async function finalizeAndSendInvoice(
  billingRunId: string,
  invoiceId: string,
): Promise<void> {
  // Finalize — Stripe Tax calculates final amounts
  const finalized = await stripe.invoices.finalizeInvoice(invoiceId);

  const taxAmount = finalized.tax ?? 0;
  const totalAmount = finalized.total;
  const hostedUrl = finalized.hosted_invoice_url;

  if (taxAmount === 0) {
    logger.warn(
      { invoice_id: invoiceId, total_amount: totalAmount },
      'Tax amount is 0 after finalization — may be correct for reverse charge / zero-rate',
    );
  }

  await supabase
    .from('billing_runs')
    .update({
      tax_amount: taxAmount,
      total_amount: totalAmount,
      invoice_hosted_url: hostedUrl,
    })
    .eq('id', billingRunId);

  // Send
  await stripe.invoices.sendInvoice(invoiceId);

  await supabase
    .from('billing_runs')
    .update({
      status: 'sent',
      sent_at: new Date().toISOString(),
    })
    .eq('id', billingRunId);

  logger.info(
    {
      invoice_id: invoiceId,
      tax_amount: taxAmount,
      total_amount: totalAmount,
      hosted_url: hostedUrl,
    },
    'Invoice finalized and sent',
  );
}
