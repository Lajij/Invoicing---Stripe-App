-- Platform Billing App — Schema Migration v2
-- Run in Supabase SQL Editor

-- 1. account_customers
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

-- 2. billing_runs with UNIQUE constraint and all v2/v2.1 columns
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

-- Ensure columns exist if table was created in v1
ALTER TABLE billing_runs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE billing_runs ADD COLUMN IF NOT EXISTS balance_rollback_transaction_id VARCHAR;
ALTER TABLE billing_runs ADD COLUMN IF NOT EXISTS credit_note_id VARCHAR;

-- 3. billing_periods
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

-- 4. webhook_events (VARCHAR PK creates implicit B-tree index)
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id VARCHAR PRIMARY KEY,
  event_type VARCHAR NOT NULL,
  processed_at TIMESTAMPTZ DEFAULT NOW()
);
