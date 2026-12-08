-- Finance mutations must go through permission-checked database operations.
-- Keep browser access read-only; security-definer RPCs remain the write boundary.
-- Repository-only migration. Do not apply to production without explicit approval.

revoke insert, update on public.fee_categories, public.fee_structures from authenticated;
revoke insert on public.student_invoices, public.student_fee_adjustments from authenticated;
revoke insert, update, delete on public.student_invoice_lines from authenticated;

comment on table public.fee_categories is
  'School fee categories. Browser roles are read-only; mutations require audited finance RPCs.';
comment on table public.fee_structures is
  'School fee schedules. Browser roles are read-only; mutations require audited finance RPCs.';
comment on table public.student_invoices is
  'Student fee invoices. Browser roles are read-only; draft creation and issue require finance RPCs.';
comment on table public.student_invoice_lines is
  'Invoice line items. Browser roles are read-only; draft creation requires the atomic finance RPC.';
comment on table public.student_fee_adjustments is
  'Invoice adjustments. Browser roles are read-only; creation and review require finance RPCs.';
