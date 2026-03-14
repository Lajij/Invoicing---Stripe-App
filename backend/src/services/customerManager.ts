import type Stripe from 'stripe';
import { stripe } from '../lib/stripe.js';
import { supabase } from '../db/supabase.js';
import { logger } from '../lib/logger.js';

interface CustomerRecord {
  customerId: string;
  country: string | null;
  addressSource: string;
}

function extractAddress(
  account: Stripe.Account,
): { address: Stripe.Address | null; source: string } {
  if (account.company?.address?.line1) {
    return { address: account.company.address, source: 'company_address' };
  }
  if ((account as any).support_address?.line1) {
    return { address: (account as any).support_address, source: 'support_address' };
  }
  return { address: null, source: 'none' };
}

async function findExistingCustomer(
  connectedAccountId: string,
): Promise<CustomerRecord | null> {
  const { data } = await supabase
    .from('account_customers')
    .select('customer_id, country, stripe_address_source')
    .eq('connected_account_id', connectedAccountId)
    .maybeSingle();

  if (data) {
    return {
      customerId: data.customer_id,
      country: data.country,
      addressSource: data.stripe_address_source,
    };
  }
  return null;
}

async function searchStripeCustomer(
  connectedAccountId: string,
): Promise<string | null> {
  const result = await stripe.customers.search({
    query: `metadata["connected_account_id"]:"${connectedAccountId}"`,
    limit: 1,
  });
  return result.data.length > 0 ? result.data[0].id : null;
}

export async function getOrCreateCustomer(
  connectedAccountId: string,
): Promise<CustomerRecord> {
  // Step 1: Check local DB
  const existing = await findExistingCustomer(connectedAccountId);
  if (existing) {
    logger.debug({ connectedAccountId }, 'Customer found in DB');
    return existing;
  }

  // Step 2: Search Stripe
  const searchResult = await searchStripeCustomer(connectedAccountId);
  if (searchResult) {
    logger.info({ connectedAccountId, customerId: searchResult }, 'Customer found via Stripe search');
    const customer = await stripe.customers.retrieve(searchResult);
    if (customer.deleted) throw new Error(`Customer ${searchResult} is deleted`);

    const record: CustomerRecord = {
      customerId: customer.id,
      country: customer.address?.country ?? null,
      addressSource: 'existing',
    };

    await supabase.from('account_customers').upsert({
      connected_account_id: connectedAccountId,
      customer_id: record.customerId,
      country: record.country,
      stripe_address_source: record.addressSource,
      last_synced_at: new Date().toISOString(),
    });

    return record;
  }

  // Step 3: Create new customer with address from connected account
  const account = await stripe.accounts.retrieve(connectedAccountId);
  const { address, source } = extractAddress(account);

  const customerParams: Stripe.CustomerCreateParams = {
    name: account.business_profile?.name ?? account.company?.name ?? connectedAccountId,
    email: account.email ?? undefined,
    metadata: { connected_account_id: connectedAccountId },
    tax: { validate_location: 'immediately' },
  };

  if (address) {
    customerParams.address = {
      line1: address.line1 ?? undefined,
      line2: address.line2 ?? undefined,
      city: address.city ?? undefined,
      state: address.state ?? undefined,
      postal_code: address.postal_code ?? undefined,
      country: address.country ?? undefined,
    };
  }

  const customer = await stripe.customers.create(customerParams);

  logger.info(
    { connectedAccountId, customerId: customer.id, addressSource: source },
    'Customer created',
  );

  const record: CustomerRecord = {
    customerId: customer.id,
    country: customer.address?.country ?? address?.country ?? null,
    addressSource: source,
  };

  await supabase.from('account_customers').upsert({
    connected_account_id: connectedAccountId,
    customer_id: record.customerId,
    country: record.country,
    stripe_address_source: record.addressSource,
    tax_validate_status: customer.tax?.automatic_tax,
    last_synced_at: new Date().toISOString(),
  });

  return record;
}
