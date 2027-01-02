-- Permit the existing "other" payment method to post to an explicitly
-- selected school cash, bank, or mobile-money account. Keep named methods
-- restricted to their corresponding system account. Update the internal
-- implementation because public.post_allocated_fee_receipt is now an
-- invoker wrapper into private_rpc.

CREATE OR REPLACE FUNCTION private_rpc.post_allocated_fee_receipt(
  p_school_id uuid,
  p_payment_id uuid,
  p_period_id uuid,
  p_deposit_account_id uuid,
  p_entry_date date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private, auth, pg_temp
AS $function$
DECLARE
  payment_row public.fee_payments%rowtype;
  deposit_key text;
  receivable_id uuid;
  allocated numeric;
  existing public.school_finance_journal_entries%rowtype;
BEGIN
  IF auth.uid() IS NULL OR NOT private.has_school_permission(p_school_id,'finance:write') THEN
    RAISE EXCEPTION 'Finance write permission required';
  END IF;

  SELECT * INTO payment_row
  FROM public.fee_payments
  WHERE school_id=p_school_id AND id=p_payment_id
  FOR UPDATE;

  IF NOT FOUND OR payment_row.status<>'confirmed' OR payment_row.account_student_id IS NULL THEN
    RAISE EXCEPTION 'A confirmed student-account payment is required';
  END IF;

  SELECT * INTO existing
  FROM public.school_finance_journal_entries
  WHERE school_id=p_school_id AND idempotency_key='fee-receipt:'||p_payment_id::text;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'id',existing.id,'entryNumber',existing.entry_number,
      'status',existing.status,'alreadyPosted',true
    );
  END IF;

  deposit_key := CASE payment_row.payment_method
    WHEN 'cash' THEN 'cash_on_hand'
    WHEN 'bank_transfer' THEN 'bank_accounts'
    WHEN 'cheque' THEN 'bank_accounts'
    WHEN 'airtel_money' THEN 'mobile_money_clearing'
    WHEN 'mpamba' THEN 'mobile_money_clearing'
    WHEN 'mobile_money' THEN 'mobile_money_clearing'
    WHEN 'paychangu' THEN 'paychangu_clearing'
    ELSE NULL
  END;

  IF payment_row.payment_method='other' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.school_chart_of_accounts
      WHERE school_id=p_school_id
        AND id=p_deposit_account_id
        AND system_key IN ('cash_on_hand','bank_accounts','mobile_money_clearing')
        AND account_type='asset'
        AND is_active
        AND allow_posting
    ) THEN
      RAISE EXCEPTION 'Select an active school cash, bank or mobile-money deposit account';
    END IF;
  ELSIF deposit_key IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.school_chart_of_accounts
    WHERE school_id=p_school_id
      AND id=p_deposit_account_id
      AND system_key=deposit_key
      AND account_type='asset'
      AND is_active
      AND allow_posting
  ) THEN
    RAISE EXCEPTION 'Select a matching deposit account for the payment method';
  END IF;

  SELECT id INTO receivable_id
  FROM public.school_chart_of_accounts
  WHERE school_id=p_school_id
    AND system_key='student_fee_receivables'
    AND account_type='asset'
    AND is_active
    AND allow_posting;

  IF receivable_id IS NULL THEN
    RAISE EXCEPTION 'Student receivables account is unavailable';
  END IF;

  SELECT coalesce(sum(amount),0) INTO allocated
  FROM public.fee_payment_charge_allocations
  WHERE school_id=p_school_id AND payment_id=p_payment_id;

  IF allocated<=0 OR allocated<>payment_row.amount THEN
    RAISE EXCEPTION 'Allocate the full receipt before posting';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.fee_payment_charge_allocations a
    JOIN public.student_fee_charges c
      ON c.school_id=a.school_id AND c.id=a.charge_id
    WHERE a.school_id=p_school_id
      AND a.payment_id=p_payment_id
      AND (
        c.student_id<>payment_row.account_student_id
        OR c.academic_year_id<>payment_row.account_academic_year_id
        OR c.currency_code<>payment_row.currency_code
        OR NOT EXISTS (
          SELECT 1
          FROM public.school_finance_journal_entries j
          WHERE j.school_id=p_school_id
            AND j.source_type='fee_charge'
            AND j.source_id=c.id
            AND j.status='posted'
        )
      )
  ) THEN
    RAISE EXCEPTION 'Every allocated charge must have a posted accrual journal';
  END IF;

  RETURN public.post_school_finance_journal(
    p_school_id,p_period_id,p_entry_date,
    'Student fee receipt '||payment_row.receipt_number,
    'fee_payment',p_payment_id,'fee-receipt:'||p_payment_id::text,
    jsonb_build_array(
      jsonb_build_object(
        'accountId',p_deposit_account_id,'debit',payment_row.amount,
        'credit',0,'description','Receipt deposit'
      ),
      jsonb_build_object(
        'accountId',receivable_id,'debit',0,
        'credit',payment_row.amount,'description','Clear student receivables'
      )
    )
  );
END;
$function$;
