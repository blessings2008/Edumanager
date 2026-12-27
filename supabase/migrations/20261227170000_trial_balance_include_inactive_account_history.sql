-- Historical posted balances must remain visible after an account is deactivated.
-- Deactivation blocks future postings; it must never erase prior ledger activity.

create or replace view public.school_finance_trial_balance
with (security_invoker=true) as
select
  a.school_id,
  a.id as account_id,
  a.account_code,
  a.account_name,
  a.account_type,
  a.normal_balance,
  coalesce(sum(case when j.id is not null then l.debit else 0 end),0)::numeric(16,2) as debit_total,
  coalesce(sum(case when j.id is not null then l.credit else 0 end),0)::numeric(16,2) as credit_total,
  (coalesce(sum(case when j.id is not null then l.debit else 0 end),0)-coalesce(sum(case when j.id is not null then l.credit else 0 end),0))::numeric(16,2) as net_debit_balance,
  (coalesce(sum(case when j.id is not null then l.credit else 0 end),0)-coalesce(sum(case when j.id is not null then l.debit else 0 end),0))::numeric(16,2) as net_credit_balance
from public.school_chart_of_accounts a
left join public.school_finance_journal_lines l
  on l.school_id=a.school_id and l.account_id=a.id
left join public.school_finance_journal_entries j
  on j.school_id=l.school_id and j.id=l.journal_entry_id and j.status='posted'
group by a.school_id,a.id,a.account_code,a.account_name,a.account_type,a.normal_balance;

grant select on public.school_finance_trial_balance to authenticated;
