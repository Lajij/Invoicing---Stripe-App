import { Router } from 'express';
import type Stripe from 'stripe';
import { stripe } from '../lib/stripe.js';
import { supabase } from '../db/supabase.js';
import { logger } from '../lib/logger.js';
import { env } from '../config/env.js';

export const webhookRouter = Router();

webhookRouter.post('/stripe', async (req, res, next) => {
  let event: Stripe.Event;

  // 1. Verify Stripe signature
  try {
    const sig = req.headers['stripe-signature'];
    if (!sig) {
      res.status(400).json({ error: 'Missing stripe-signature header' });
      return;
    }
    event = stripe.webhooks.constructEvent(req.body, sig, env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    logger.warn({ error: (err as Error).message }, 'Webhook signature verification failed');
    res.status(400).json({ error: 'Invalid signature' });
    return;
  }

  // 2. Deduplicate by event ID
  const { error: dedupeError } = await supabase
    .from('webhook_events')
    .insert({ event_id: event.id, event_type: event.type });

  if (dedupeError) {
    if (dedupeError.code === '23505') {
      logger.info(
        { event_id: event.id, event_type: event.type },
        'Webhook deduplication hit — skipped processing',
      );
      res.json({ received: true, deduplicated: true });
      return;
    }
    logger.error({ error: dedupeError.message }, 'Failed to insert webhook event');
  }

  try {
    switch (event.type) {
      // 3. Handle invoice.paid
      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice;
        const billingRunId = invoice.metadata?.billing_run_id;

        if (!billingRunId) {
          logger.warn({ invoice_id: invoice.id }, 'invoice.paid missing billing_run_id in metadata');
          break;
        }

        await supabase
          .from('billing_runs')
          .update({
            status: 'paid',
            paid_at: new Date().toISOString(),
          })
          .eq('id', billingRunId);

        logger.info(
          {
            event_id: event.id,
            invoice_id: invoice.id,
            billing_run_id: billingRunId,
            amount_paid: invoice.amount_paid,
          },
          'invoice.paid processed',
        );
        break;
      }

      // 4. Handle invoice.payment_failed
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const billingRunId = invoice.metadata?.billing_run_id;

        if (!billingRunId) {
          logger.warn({ invoice_id: invoice.id }, 'invoice.payment_failed missing billing_run_id');
          break;
        }

        await supabase
          .from('billing_runs')
          .update({
            status: 'failed',
            error_message: 'Payment failed',
          })
          .eq('id', billingRunId);

        logger.error(
          { event_id: event.id, invoice_id: invoice.id, billing_run_id: billingRunId },
          'invoice.payment_failed processed',
        );
        break;
      }

      // 5. Handle customer.tax_id.updated
      case 'customer.tax_id.updated': {
        const taxId = event.data.object as Stripe.TaxId;
        const customerId = typeof taxId.customer === 'string'
          ? taxId.customer
          : taxId.customer?.id;

        if (!customerId) {
          logger.warn({ event_id: event.id }, 'customer.tax_id.updated missing customer_id');
          break;
        }

        await supabase
          .from('account_customers')
          .update({
            tax_id_collected: true,
            tax_id: taxId.type,
            tax_id_value: taxId.value,
            last_synced_at: new Date().toISOString(),
          })
          .eq('customer_id', customerId);

        logger.info(
          { event_id: event.id, customer_id: customerId, tax_id_type: taxId.type },
          'customer.tax_id.updated processed',
        );
        break;
      }

      default:
        logger.debug({ event_type: event.type }, 'Unhandled webhook event type');
    }

    res.json({ received: true });
  } catch (err) {
    logger.error(
      { event_id: event.id, event_type: event.type, error: (err as Error).message },
      'Webhook handler error',
    );
    res.status(500).json({ error: 'Webhook processing failed' });
  }
});
