import { z } from 'zod';

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD format');

// GET /billing/fees
export const GetFeesQuerySchema = z.object({
  period_start: dateString,
  period_end: dateString,
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});
export type GetFeesQuery = z.infer<typeof GetFeesQuerySchema>;

// POST /billing/run
export const RunBillingBodySchema = z.object({
  billing_period_id: z.string().uuid(),
  period_start: dateString,
  period_end: dateString,
});
export type RunBillingBody = z.infer<typeof RunBillingBodySchema>;

// POST /billing/send-all
export const SendAllBodySchema = z.object({
  confirmationToken: z.string().min(1, 'Confirmation token is required'),
  period_start: dateString,
  period_end: dateString,
});
export type SendAllBody = z.infer<typeof SendAllBodySchema>;

// POST /billing/send/:invoiceId
export const SendInvoiceParamsSchema = z.object({
  invoiceId: z.string().startsWith('in_'),
});
export type SendInvoiceParams = z.infer<typeof SendInvoiceParamsSchema>;

// GET /billing/runs
export const GetRunsQuerySchema = z.object({
  period_start: dateString,
  period_end: dateString,
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});
export type GetRunsQuery = z.infer<typeof GetRunsQuerySchema>;

// GET /billing/runs/:accountId
export const GetRunsByAccountParamsSchema = z.object({
  accountId: z.string().startsWith('acct_'),
});
export const GetRunsByAccountQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});
export type GetRunsByAccountParams = z.infer<typeof GetRunsByAccountParamsSchema>;
export type GetRunsByAccountQuery = z.infer<typeof GetRunsByAccountQuerySchema>;

// POST /billing/void/:invoiceId
export const VoidInvoiceParamsSchema = z.object({
  invoiceId: z.string().startsWith('in_'),
});
export type VoidInvoiceParams = z.infer<typeof VoidInvoiceParamsSchema>;

// POST /billing/credit-note/:invoiceId
export const CreditNoteParamsSchema = z.object({
  invoiceId: z.string().startsWith('in_'),
});
export const CreditNoteBodySchema = z.object({
  amount: z.number().int().positive('Amount must be a positive integer'),
});
export type CreditNoteParams = z.infer<typeof CreditNoteParamsSchema>;
export type CreditNoteBody = z.infer<typeof CreditNoteBodySchema>;
