-- A posted bank/cash ledger movement can only be matched once across all
-- reconciliation sessions. The unique index also protects concurrent matches.
create unique index if not exists school_finance_reconciliation_ledger_line_once_idx
  on public.school_finance_reconciliation_lines(school_id,matched_journal_line_id)
  where matched_journal_line_id is not null;
