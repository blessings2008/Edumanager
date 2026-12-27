-- Support the reconciliation workspace's newest-first audit-history query.
-- Keep every event; this index only makes the school/session lookup efficient.

create index school_finance_reconciliation_events_session_timeline_idx
  on public.school_finance_reconciliation_events
  (school_id, reconciliation_id, created_at desc);
