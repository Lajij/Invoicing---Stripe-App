import { supabase } from './supabase.js';
import { logger } from '../lib/logger.js';

const MIGRATIONS: { name: string; sql: string }[] = [
  {
    name: 'create_account_customers',
    sql: `
      CREATE TABLE IF NOT EXISTS account_customers (
        connected_account_id VARCHAR PRIMARY KEY,
        customer_id VARCHAR NOT NULL,
        country CHAR(2),
        stripe_address_source VARCHAR,
        tax_id_collected BOOLEAN DEFAULT false,
        tax_id VARCHAR,
        tax_id_value VARCHAR,
        tax_validate_status VARCHAR,
        last_synced_at TIMESTAMPTZ DEFAULT NOW()
      );
    `,
  },
  {
    name: 'create_billing_runs',
    sql: `
      CREATE TABLE IF NOT EXISTS billing_runs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        period_start DATE NOT NULL,
        period_end DATE NOT NULL,
        connected_account_id VARCHAR NOT NULL,
        customer_id VARCHAR,
        application_fee_total BIGINT,
        currency VARCHAR(3),
        balance_transaction_id VARCHAR,
        balance_rollback_transaction_id VARCHAR,
        invoice_id VARCHAR,
        invoice_hosted_url TEXT,
        status VARCHAR NOT NULL DEFAULT 'pending',
        tax_amount BIGINT,
        total_amount BIGINT,
        tax_status VARCHAR,
        error_message TEXT,
        sent_at TIMESTAMPTZ,
        paid_at TIMESTAMPTZ,
        credit_note_id VARCHAR,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT billing_runs_unique_period_account
          UNIQUE (period_start, period_end, connected_account_id)
      );
    `,
  },
  {
    name: 'create_billing_periods',
    sql: `
      CREATE TABLE IF NOT EXISTS billing_periods (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        period_start DATE NOT NULL,
        period_end DATE NOT NULL,
        fees_snapshot JSONB,
        fees_snapshot_at TIMESTAMPTZ,
        currency_breakdown JSONB,
        status VARCHAR NOT NULL DEFAULT 'pending',
        total_accounts INTEGER DEFAULT 0,
        total_invoices_staged INTEGER DEFAULT 0,
        total_errors INTEGER DEFAULT 0,
        initiated_by VARCHAR,
        completed_at TIMESTAMPTZ,
        CONSTRAINT billing_periods_unique_period
          UNIQUE (period_start, period_end)
      );
    `,
  },
  {
    name: 'create_webhook_events',
    sql: `
      CREATE TABLE IF NOT EXISTS webhook_events (
        event_id VARCHAR PRIMARY KEY,
        event_type VARCHAR NOT NULL,
        processed_at TIMESTAMPTZ DEFAULT NOW()
      );
    `,
  },
  {
    name: 'ensure_billing_runs_created_at',
    sql: `
      ALTER TABLE billing_runs
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
    `,
  },
  {
    name: 'ensure_billing_runs_rollback_col',
    sql: `
      ALTER TABLE billing_runs
        ADD COLUMN IF NOT EXISTS balance_rollback_transaction_id VARCHAR;
    `,
  },
  {
    name: 'ensure_billing_runs_credit_note_col',
    sql: `
      ALTER TABLE billing_runs
        ADD COLUMN IF NOT EXISTS credit_note_id VARCHAR;
    `,
  },
];

export async function runMigrations(): Promise<void> {
  logger.info('Starting database migrations...');

  for (const migration of MIGRATIONS) {
    logger.info({ migration: migration.name }, `Running migration: ${migration.name}`);
    const { error } = await supabase.rpc('exec_sql', { sql: migration.sql }).single();
    if (error) {
      // Supabase JS doesn't have a raw SQL exec — use the REST SQL endpoint
      // Fall back to running via supabase.from() if rpc is not set up
      logger.warn(
        { migration: migration.name, error: error.message },
        'RPC exec_sql not available — run migrations directly in Supabase SQL Editor',
      );
    } else {
      logger.info({ migration: migration.name }, 'Migration completed');
    }
  }

  logger.info('All migrations processed');
}

// Run directly when called as a script
runMigrations().catch((err) => {
  logger.error(err, 'Migration failed');
  process.exit(1);
});
