import { stripe } from '../lib/stripe.js';
import { logger } from '../lib/logger.js';

interface DebitResult {
  balanceTransactionId: string;
}

export async function debitCustomerBalance(
  customerId: string,
  amount: number,
  currency: string,
  metadata: { connected_account_id: string; billing_run_id: string },
): Promise<DebitResult> {
  const txn = await stripe.customers.createBalanceTransaction(customerId, {
    amount,
    currency,
    description: `Platform fees — ${metadata.billing_run_id}`,
    metadata,
  });

  logger.info(
    {
      connected_account_id: metadata.connected_account_id,
      balance_transaction_id: txn.id,
      amount,
    },
    'Balance debit recorded',
  );

  return { balanceTransactionId: txn.id };
}

export async function creditBackBalance(
  customerId: string,
  amount: number,
  currency: string,
  billingRunId: string,
  connectedAccountId: string,
): Promise<{ rollbackTransactionId: string }> {
  try {
    const txn = await stripe.customers.createBalanceTransaction(customerId, {
      amount: -amount,
      currency,
      description: `Rollback — billing run ${billingRunId} failed`,
      metadata: {
        connected_account_id: connectedAccountId,
        billing_run_id: billingRunId,
        type: 'rollback',
      },
    });

    logger.error(
      {
        connected_account_id: connectedAccountId,
        original_btxn_id: billingRunId,
        rollback_btxn_id: txn.id,
        reason: 'post-debit failure rollback',
      },
      'Balance rollback issued',
    );

    return { rollbackTransactionId: txn.id };
  } catch (rollbackError) {
    logger.fatal(
      {
        connected_account_id: connectedAccountId,
        original_btxn_id: billingRunId,
        error: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
      },
      'CRITICAL: Balance rollback FAILED — orphaned debit requires manual resolution',
    );
    throw rollbackError;
  }
}
