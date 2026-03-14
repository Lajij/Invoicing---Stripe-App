/**
 * Supabase connection test.
 * Run: npx tsx scripts/test-supabase.ts
 * Requires: .env with SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
 */
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.');
  console.error('Copy .env.example to .env and fill in your Supabase credentials.');
  process.exit(1);
}

const supabase = createClient(url, key);

async function testConnection() {
  console.log('Testing Supabase connection...');

  try {
    // Try a simple query - billing_periods may be empty, that's OK
    const { data, error } = await supabase
      .from('billing_periods')
      .select('id')
      .limit(1);

    if (error) {
      // Table might not exist yet (migration not run)
      if (error.code === '42P01' || error.message?.includes('does not exist')) {
        console.log('Connection OK. Table billing_periods does not exist yet — run migration first.');
        return;
      }
      throw error;
    }

    console.log('Connection OK. billing_periods exists.');
    console.log('Sample rows:', data?.length ?? 0);
  } catch (err) {
    console.error('Connection failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

testConnection();
