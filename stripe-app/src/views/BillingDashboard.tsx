import { useState, useCallback } from 'react';
import {
  ContextView,
  Box,
  Button,
  Inline,
  Banner,
  Badge,
  Table,
  TableHead,
  TableBody,
  TableHeaderCell,
  TableRow,
  TableCell,
  Select,
  Spinner,
  Link,
} from '@stripe/ui-extension-sdk/ui';
import { createHttpClient, STRIPE_API_KEY } from '@stripe/ui-extension-sdk/http_client';

const httpClient = createHttpClient();

interface AccountFee {
  total: number;
  currency: string;
  feeCount: number;
}

interface BillingRun {
  id: string;
  connected_account_id: string;
  status: string;
  application_fee_total: number;
  currency: string;
  error_message?: string;
  invoice_hosted_url?: string;
}

type StatusColor = 'info' | 'warning' | 'critical' | 'success' | 'pending';

function statusBadgeType(status: string): StatusColor {
  switch (status) {
    case 'pending': return 'pending';
    case 'draft': return 'warning';
    case 'draft_error': return 'critical';
    case 'failed': return 'critical';
    case 'sent': return 'info';
    case 'paid': return 'success';
    case 'voided': return 'pending';
    default: return 'pending';
  }
}

function formatAmount(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: 2,
  }).format(amount / 100);
}

function getPreviousMonth(): { start: string; end: string; label: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 1);
  const label = start.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
    label,
  };
}

const BillingDashboard = () => {
  const prevMonth = getPreviousMonth();
  const [periodStart, setPeriodStart] = useState(prevMonth.start);
  const [periodEnd, setPeriodEnd] = useState(prevMonth.end);
  const [billingPeriodId, setBillingPeriodId] = useState<string | null>(null);
  const [fees, setFees] = useState<Record<string, AccountFee>>({});
  const [runs, setRuns] = useState<BillingRun[]>([]);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null);
  const [currencyBreakdown, setCurrencyBreakdown] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const isStale = snapshotAt
    ? Date.now() - new Date(snapshotAt).getTime() > 30 * 60 * 1000
    : false;
  const staleMinutes = snapshotAt
    ? Math.round((Date.now() - new Date(snapshotAt).getTime()) / 60000)
    : 0;

  const loadFees = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await httpClient(`/billing/fees?period_start=${periodStart}&period_end=${periodEnd}&limit=100`, {
        method: 'GET',
      });
      const data = await res.json();
      setFees(data.fees);
      setBillingPeriodId(data.billing_period_id);
      setSnapshotAt(data.fees_snapshot_at);
      setCurrencyBreakdown(data.currency_breakdown);
    } catch (err: any) {
      setError(err.message ?? 'Failed to load fees');
    } finally {
      setLoading(false);
    }
  }, [periodStart, periodEnd]);

  const loadRuns = useCallback(async () => {
    try {
      const res = await httpClient(`/billing/runs?period_start=${periodStart}&period_end=${periodEnd}&limit=100`, {
        method: 'GET',
      });
      const data = await res.json();
      setRuns(data.runs);
    } catch {
      // Silently fail run loading — fees are primary
    }
  }, [periodStart, periodEnd]);

  const generateInvoices = useCallback(async () => {
    if (!billingPeriodId) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await httpClient('/billing/run', {
        method: 'POST',
        body: JSON.stringify({
          billing_period_id: billingPeriodId,
          period_start: periodStart,
          period_end: periodEnd,
        }),
      });
      const data = await res.json();
      setSuccessMsg(`Generated: ${data.processed} invoices, ${data.skipped} skipped, ${data.errors} errors`);
      await loadRuns();
    } catch (err: any) {
      setError(err.message ?? 'Failed to generate invoices');
    } finally {
      setGenerating(false);
    }
  }, [billingPeriodId, periodStart, periodEnd, loadRuns]);

  const sendAll = useCallback(async () => {
    setSending(true);
    setError(null);
    try {
      const token = crypto.randomUUID();
      const res = await httpClient('/billing/send-all', {
        method: 'POST',
        body: JSON.stringify({
          confirmationToken: token,
          period_start: periodStart,
          period_end: periodEnd,
        }),
      });
      const data = await res.json();
      setSuccessMsg(`Sent: ${data.sent} invoices`);
      await loadRuns();
    } catch (err: any) {
      setError(err.message ?? 'Failed to send invoices');
    } finally {
      setSending(false);
    }
  }, [periodStart, periodEnd, loadRuns]);

  const feeEntries = Object.entries(fees);
  const hasData = feeEntries.length > 0 || runs.length > 0;
  const draftCount = runs.filter(r => r.status === 'draft').length;

  // Merge fees and runs for display
  const displayRows: Array<{
    accountId: string;
    feeTotal: number;
    currency: string;
    status: string;
    errorMessage?: string;
    invoiceUrl?: string;
    billingRunId?: string;
  }> = [];

  if (runs.length > 0) {
    for (const run of runs) {
      displayRows.push({
        accountId: run.connected_account_id,
        feeTotal: run.application_fee_total,
        currency: run.currency,
        status: run.status,
        errorMessage: run.error_message ?? undefined,
        invoiceUrl: run.invoice_hosted_url ?? undefined,
        billingRunId: run.id,
      });
    }
  } else {
    for (const [accountId, fee] of feeEntries) {
      displayRows.push({
        accountId,
        feeTotal: fee.total,
        currency: fee.currency,
        status: 'pending',
      });
    }
  }

  return (
    <ContextView title="Platform Billing">
      <Box css={{ stack: 'y', gap: 'medium' }}>
        {/* Period selector */}
        <Box css={{ stack: 'x', gap: 'small', alignY: 'center' }}>
          <Inline css={{ font: 'caption', fontWeight: 'semibold' }}>Period:</Inline>
          <Inline css={{ font: 'caption' }}>{periodStart} to {periodEnd}</Inline>
          <Button type="primary" onPress={loadFees} disabled={loading}>
            {loading ? <Spinner /> : 'Load Fees'}
          </Button>
        </Box>

        {/* Staleness warning */}
        {isStale && snapshotAt && (
          <Banner
            type="caution"
            title="Stale fee data"
            description={`Fee data is ${staleMinutes} minutes old — refresh before generating invoices.`}
          />
        )}

        {error && (
          <Banner type="critical" title="Error" description={error} />
        )}

        {successMsg && (
          <Banner type="default" title="Success" description={successMsg} />
        )}

        {/* Currency breakdown */}
        {Object.keys(currencyBreakdown).length > 0 && (
          <Box css={{ stack: 'y', gap: 'xsmall' }}>
            <Inline css={{ font: 'caption', fontWeight: 'semibold' }}>
              Fee totals by currency:
            </Inline>
            {Object.entries(currencyBreakdown).map(([cur, total]) => (
              <Inline key={cur} css={{ font: 'caption' }}>
                {cur.toUpperCase()}: {formatAmount(total, cur)}
              </Inline>
            ))}
            <Inline css={{ font: 'caption', color: 'secondary' }}>
              Cross-check against Stripe Connect Margin Reports (Dashboard → Connect → Margin Reports).
            </Inline>
          </Box>
        )}

        {/* Accounts table */}
        {hasData && (
          <Box css={{ overflow: 'auto' }}>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Account</TableHeaderCell>
                  <TableHeaderCell>Fee Total</TableHeaderCell>
                  <TableHeaderCell>Status</TableHeaderCell>
                  <TableHeaderCell>Action</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {displayRows.map((row) => (
                  <TableRow key={row.accountId}>
                    <TableCell>
                      <Inline css={{ font: 'caption' }}>{row.accountId}</Inline>
                    </TableCell>
                    <TableCell>
                      <Inline css={{ font: 'caption' }}>
                        {formatAmount(row.feeTotal, row.currency)}
                      </Inline>
                    </TableCell>
                    <TableCell>
                      <Badge type={statusBadgeType(row.status)}>{row.status}</Badge>
                      {row.errorMessage && (
                        <Inline css={{ font: 'caption', color: 'critical' }}>
                          {' '}{row.errorMessage}
                        </Inline>
                      )}
                    </TableCell>
                    <TableCell>
                      {row.status === 'draft_error' && (
                        <Button type="destructive" size="small">Resolve</Button>
                      )}
                      {row.invoiceUrl && (
                        <Link href={row.invoiceUrl} target="_blank">View Invoice</Link>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}

        {/* Action buttons */}
        {hasData && (
          <Box css={{ stack: 'x', gap: 'small' }}>
            <Button
              type="primary"
              onPress={generateInvoices}
              disabled={generating || !billingPeriodId || isStale}
            >
              {generating ? <Spinner /> : 'Generate Invoices'}
            </Button>
            {draftCount > 0 && (
              <Button
                type="primary"
                onPress={sendAll}
                disabled={sending}
              >
                {sending ? <Spinner /> : `Send All (${draftCount})`}
              </Button>
            )}
          </Box>
        )}
      </Box>
    </ContextView>
  );
};

export default BillingDashboard;
