import { useState, useEffect, useCallback } from 'react';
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
  TextField,
  Select,
  Spinner,
  Link,
  Divider,
} from '@stripe/ui-extension-sdk/ui';
import { createHttpClient, STRIPE_API_KEY } from '@stripe/ui-extension-sdk/http_client';
import type { ExtensionContextValue } from '@stripe/ui-extension-sdk/context';

const httpClient = createHttpClient();

interface BillingRun {
  id: string;
  period_start: string;
  period_end: string;
  status: string;
  application_fee_total: number;
  currency: string;
  tax_amount: number | null;
  total_amount: number | null;
  invoice_hosted_url: string | null;
  error_message: string | null;
  sent_at: string | null;
  paid_at: string | null;
  invoice_id: string | null;
}

interface AccountInfo {
  connected_account_id: string;
  customer_id: string;
  country: string | null;
  tax_id_collected: boolean;
  tax_id: string | null;
  tax_id_value: string | null;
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

function formatAmount(amount: number | null, currency: string): string {
  if (amount == null) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: 2,
  }).format(amount / 100);
}

function formatPeriod(start: string, end: string): string {
  const d = new Date(start);
  return d.toLocaleString('en-US', { month: 'short', year: 'numeric' });
}

const TAX_ID_TYPES = [
  { value: 'gb_vat', label: 'UK VAT (gb_vat)' },
  { value: 'au_abn', label: 'Australia ABN (au_abn)' },
  { value: 'nz_gst', label: 'New Zealand GST (nz_gst)' },
  { value: 'us_ein', label: 'US EIN (us_ein)' },
  { value: 'eu_vat', label: 'EU VAT (eu_vat)' },
];

const AccountDetail = ({ environment }: ExtensionContextValue) => {
  const [accountId] = useState<string>(() => {
    // Extract connected account ID from the context or URL
    return (environment as any)?.objectContext?.id ?? '';
  });

  const [runs, setRuns] = useState<BillingRun[]>([]);
  const [accountInfo, setAccountInfo] = useState<AccountInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Tax ID form state
  const [showTaxForm, setShowTaxForm] = useState(false);
  const [taxIdType, setTaxIdType] = useState('gb_vat');
  const [taxIdValue, setTaxIdValue] = useState('');
  const [submittingTaxId, setSubmittingTaxId] = useState(false);

  // Credit note form state
  const [creditNoteRunId, setCreditNoteRunId] = useState<string | null>(null);
  const [creditNoteInvoiceId, setCreditNoteInvoiceId] = useState<string | null>(null);
  const [creditAmount, setCreditAmount] = useState('');
  const [submittingCredit, setSubmittingCredit] = useState(false);

  // Void confirmation
  const [voidConfirmId, setVoidConfirmId] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);

  const loadData = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const res = await httpClient(`/billing/runs/${accountId}?limit=12`, {
        method: 'GET',
      });
      const data = await res.json();
      setRuns(data.runs);
    } catch (err: any) {
      setError(err.message ?? 'Failed to load billing history');
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const sendInvoice = useCallback(async (invoiceId: string) => {
    setError(null);
    try {
      await httpClient(`/billing/send/${invoiceId}`, { method: 'POST' });
      setSuccessMsg('Invoice sent');
      await loadData();
    } catch (err: any) {
      setError(err.message ?? 'Failed to send invoice');
    }
  }, [loadData]);

  const voidInvoice = useCallback(async (invoiceId: string) => {
    setVoiding(true);
    setError(null);
    try {
      await httpClient(`/billing/void/${invoiceId}`, { method: 'POST' });
      setSuccessMsg('Invoice voided');
      setVoidConfirmId(null);
      await loadData();
    } catch (err: any) {
      setError(err.message ?? 'Failed to void invoice');
    } finally {
      setVoiding(false);
    }
  }, [loadData]);

  const submitTaxId = useCallback(async () => {
    if (!accountInfo?.customer_id || !taxIdValue.trim()) return;
    setSubmittingTaxId(true);
    setError(null);
    try {
      await httpClient(`/v1/customers/${accountInfo.customer_id}/tax_ids`, {
        method: 'POST',
        body: JSON.stringify({ type: taxIdType, value: taxIdValue.trim() }),
      });
      setSuccessMsg('Tax ID submitted — will update after webhook confirmation');
      setShowTaxForm(false);
      setTaxIdValue('');
    } catch (err: any) {
      setError(err.message ?? 'Failed to add Tax ID');
    } finally {
      setSubmittingTaxId(false);
    }
  }, [accountInfo, taxIdType, taxIdValue]);

  const submitCreditNote = useCallback(async () => {
    if (!creditNoteInvoiceId || !creditAmount) return;
    setSubmittingCredit(true);
    setError(null);
    try {
      const res = await httpClient(`/billing/credit-note/${creditNoteInvoiceId}`, {
        method: 'POST',
        body: JSON.stringify({ amount: parseInt(creditAmount, 10) }),
      });
      const data = await res.json();
      setSuccessMsg(`Credit note issued: ${data.credit_note_id}`);
      setCreditNoteRunId(null);
      setCreditNoteInvoiceId(null);
      setCreditAmount('');
      await loadData();
    } catch (err: any) {
      setError(err.message ?? 'Failed to issue credit note');
    } finally {
      setSubmittingCredit(false);
    }
  }, [creditNoteInvoiceId, creditAmount, loadData]);

  const showVatWarning =
    accountInfo?.country === 'GB' && !accountInfo?.tax_id_collected;

  return (
    <ContextView title="Account Billing Detail">
      <Box css={{ stack: 'y', gap: 'medium' }}>
        {loading && <Spinner />}

        {error && <Banner type="critical" title="Error" description={error} />}
        {successMsg && <Banner type="default" title="Success" description={successMsg} />}

        {/* Tax ID Warning */}
        {showVatWarning && (
          <Banner
            type="critical"
            title="VAT ID required"
            description="VAT ID required — 20% VAT will be charged without a valid UK VAT number."
          />
        )}

        {/* Tax ID Section */}
        <Box css={{ stack: 'y', gap: 'small' }}>
          <Inline css={{ font: 'subtitle', fontWeight: 'semibold' }}>Tax ID</Inline>
          {accountInfo?.tax_id_collected ? (
            <Inline css={{ font: 'caption' }}>
              {accountInfo.tax_id}: {accountInfo.tax_id_value}
            </Inline>
          ) : (
            <Box css={{ stack: 'y', gap: 'small' }}>
              <Inline css={{ font: 'caption', color: 'secondary' }}>No Tax ID on file</Inline>
              {!showTaxForm ? (
                <Button type="secondary" size="small" onPress={() => setShowTaxForm(true)}>
                  Add Tax ID
                </Button>
              ) : (
                <Box css={{ stack: 'y', gap: 'small' }}>
                  <Select
                    label="Tax ID Type"
                    value={taxIdType}
                    onChange={(e) => setTaxIdType(e.target.value)}
                  >
                    {TAX_ID_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>{t.label}</option>
                    ))}
                  </Select>
                  <TextField
                    label="Tax ID Value"
                    placeholder="e.g. GB123456789"
                    value={taxIdValue}
                    onChange={(e) => setTaxIdValue(e.target.value)}
                  />
                  <Box css={{ stack: 'x', gap: 'small' }}>
                    <Button
                      type="primary"
                      size="small"
                      onPress={submitTaxId}
                      disabled={submittingTaxId || !taxIdValue.trim()}
                    >
                      {submittingTaxId ? <Spinner /> : 'Submit'}
                    </Button>
                    <Button type="secondary" size="small" onPress={() => setShowTaxForm(false)}>
                      Cancel
                    </Button>
                  </Box>
                </Box>
              )}
            </Box>
          )}
        </Box>

        <Divider />

        {/* Invoice History */}
        <Box css={{ stack: 'y', gap: 'small' }}>
          <Inline css={{ font: 'subtitle', fontWeight: 'semibold' }}>Invoice History</Inline>

          {runs.length === 0 && !loading && (
            <Inline css={{ font: 'caption', color: 'secondary' }}>No billing history found</Inline>
          )}

          {runs.length > 0 && (
            <Box css={{ overflow: 'auto' }}>
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Period</TableHeaderCell>
                    <TableHeaderCell>Fee</TableHeaderCell>
                    <TableHeaderCell>Tax</TableHeaderCell>
                    <TableHeaderCell>Total</TableHeaderCell>
                    <TableHeaderCell>Status</TableHeaderCell>
                    <TableHeaderCell>Actions</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow key={run.id}>
                      <TableCell>
                        <Inline css={{ font: 'caption' }}>
                          {formatPeriod(run.period_start, run.period_end)}
                        </Inline>
                      </TableCell>
                      <TableCell>
                        <Inline css={{ font: 'caption' }}>
                          {formatAmount(run.application_fee_total, run.currency)}
                        </Inline>
                      </TableCell>
                      <TableCell>
                        <Inline css={{ font: 'caption' }}>
                          {formatAmount(run.tax_amount, run.currency)}
                        </Inline>
                      </TableCell>
                      <TableCell>
                        <Inline css={{ font: 'caption' }}>
                          {formatAmount(run.total_amount, run.currency)}
                        </Inline>
                      </TableCell>
                      <TableCell>
                        <Badge type={statusBadgeType(run.status)}>{run.status}</Badge>
                        {run.error_message && (
                          <Inline css={{ font: 'caption', color: 'critical' }}>
                            {' '}{run.error_message}
                          </Inline>
                        )}
                      </TableCell>
                      <TableCell>
                        <Box css={{ stack: 'x', gap: 'xsmall', wrap: 'wrap' }}>
                          {/* Send — only for draft */}
                          {run.status === 'draft' && run.invoice_id && (
                            <Button
                              type="primary"
                              size="small"
                              onPress={() => sendInvoice(run.invoice_id!)}
                            >
                              Send
                            </Button>
                          )}

                          {/* Void — only for sent */}
                          {run.status === 'sent' && run.invoice_id && (
                            <>
                              {voidConfirmId === run.id ? (
                                <Box css={{ stack: 'x', gap: 'xsmall' }}>
                                  <Button
                                    type="destructive"
                                    size="small"
                                    onPress={() => voidInvoice(run.invoice_id!)}
                                    disabled={voiding}
                                  >
                                    {voiding ? <Spinner /> : 'Confirm Void'}
                                  </Button>
                                  <Button
                                    type="secondary"
                                    size="small"
                                    onPress={() => setVoidConfirmId(null)}
                                  >
                                    Cancel
                                  </Button>
                                </Box>
                              ) : (
                                <Button
                                  type="destructive"
                                  size="small"
                                  onPress={() => setVoidConfirmId(run.id)}
                                >
                                  Void
                                </Button>
                              )}
                            </>
                          )}

                          {/* Credit note — only for paid */}
                          {run.status === 'paid' && run.invoice_id && (
                            <>
                              {creditNoteRunId === run.id ? (
                                <Box css={{ stack: 'y', gap: 'xsmall' }}>
                                  <TextField
                                    label="Amount (minor units)"
                                    placeholder="e.g. 5000"
                                    value={creditAmount}
                                    onChange={(e) => setCreditAmount(e.target.value)}
                                  />
                                  <Box css={{ stack: 'x', gap: 'xsmall' }}>
                                    <Button
                                      type="primary"
                                      size="small"
                                      onPress={submitCreditNote}
                                      disabled={submittingCredit || !creditAmount}
                                    >
                                      {submittingCredit ? <Spinner /> : 'Issue'}
                                    </Button>
                                    <Button
                                      type="secondary"
                                      size="small"
                                      onPress={() => {
                                        setCreditNoteRunId(null);
                                        setCreditNoteInvoiceId(null);
                                        setCreditAmount('');
                                      }}
                                    >
                                      Cancel
                                    </Button>
                                  </Box>
                                </Box>
                              ) : (
                                <Button
                                  type="secondary"
                                  size="small"
                                  onPress={() => {
                                    setCreditNoteRunId(run.id);
                                    setCreditNoteInvoiceId(run.invoice_id);
                                  }}
                                >
                                  Credit Note
                                </Button>
                              )}
                            </>
                          )}

                          {/* Invoice link */}
                          {run.invoice_hosted_url && (
                            <Link href={run.invoice_hosted_url} target="_blank">
                              View
                            </Link>
                          )}
                        </Box>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Box>
          )}
        </Box>
      </Box>
    </ContextView>
  );
};

export default AccountDetail;
