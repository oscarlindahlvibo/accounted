-- Collective invoices: document currency.
--
-- A document is per customer AND currency (a statement never mixes currencies).
-- The paminnelseavgift stays in SEK (statutory), so fee_amount is SEK while the
-- other amounts are in `currency`. Adds the column and replaces the RPC with a
-- version that stores it; the old signature is dropped so there is one entry point.

ALTER TABLE public.collective_invoices
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'SEK'
  CHECK (currency ~ '^[A-Z]{3}$');

DROP FUNCTION IF EXISTS public.create_collective_invoice(
  uuid, uuid, uuid, text, text, text, text, date, text, numeric, numeric, numeric, numeric, text, jsonb, jsonb
);

CREATE OR REPLACE FUNCTION public.create_collective_invoice(
  p_company_id       uuid,
  p_user_id          uuid,
  p_customer_id      uuid,
  p_prefix           text,
  p_kind             text,
  p_email_to         text,
  p_subject          text,
  p_pay_by           date,
  p_fee_mode         text,
  p_fee_amount       numeric,
  p_interest_total   numeric,
  p_invoices_total   numeric,
  p_total_due        numeric,
  p_fingerprint      text,
  p_snapshot         jsonb,
  p_lines            jsonb,
  p_currency         text DEFAULT 'SEK'
)
RETURNS TABLE (collective_invoice_id uuid, number text, series_seq integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_seq    integer;
  v_number text;
  v_id     uuid;
  v_prefix text := COALESCE(p_prefix, '');
BEGIN
  -- Defense in depth: refuse companies the caller is not a member of.
  -- NULL auth.uid() (service role / pg-real superuser) is trusted.
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.company_members m
    WHERE m.user_id = auth.uid() AND m.company_id = p_company_id
  ) THEN
    RAISE EXCEPTION 'unauthorized: caller is not a member of company %', p_company_id
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.customers c WHERE c.id = p_customer_id AND c.company_id = p_company_id
  ) THEN
    RAISE EXCEPTION 'customer % not found in company %', p_customer_id, p_company_id
      USING ERRCODE = 'P0002';
  END IF;

  IF length(v_prefix) > 12 THEN
    RAISE EXCEPTION 'prefix too long' USING ERRCODE = '22023';
  END IF;

  -- Allocate the next number under a row lock (concurrent-safe, gap-free: it
  -- commits or rolls back together with the insert below).
  INSERT INTO public.collective_invoice_counters (company_id, next_number)
  VALUES (p_company_id, 2)
  ON CONFLICT (company_id) DO UPDATE
    SET next_number = public.collective_invoice_counters.next_number + 1,
        updated_at = now()
  RETURNING public.collective_invoice_counters.next_number - 1 INTO v_seq;

  v_number := v_prefix || lpad(v_seq::text, 4, '0');

  INSERT INTO public.collective_invoices (
    company_id, user_id, customer_id, number, series_seq, kind, email_to, subject,
    pay_by, fee_mode, fee_amount, interest_total, invoices_total, total_due,
    fingerprint, snapshot, currency
  ) VALUES (
    p_company_id, p_user_id, p_customer_id, v_number, v_seq, p_kind, p_email_to, p_subject,
    p_pay_by, p_fee_mode, p_fee_amount, p_interest_total, p_invoices_total, p_total_due,
    p_fingerprint, p_snapshot, COALESCE(p_currency, 'SEK')
  )
  RETURNING public.collective_invoices.id INTO v_id;

  INSERT INTO public.collective_invoice_lines (
    collective_invoice_id, company_id, invoice_id, invoice_number, due_date,
    remaining, days_overdue, interest
  )
  SELECT
    v_id, p_company_id, (l->>'invoice_id')::uuid, l->>'invoice_number', (l->>'due_date')::date,
    (l->>'remaining')::numeric, (l->>'days_overdue')::integer, (l->>'interest')::numeric
  FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) AS l;

  RETURN QUERY SELECT v_id, v_number, v_seq;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_collective_invoice(
  uuid, uuid, uuid, text, text, text, text, date, text, numeric, numeric, numeric, numeric, text, jsonb, jsonb, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_collective_invoice(
  uuid, uuid, uuid, text, text, text, text, date, text, numeric, numeric, numeric, numeric, text, jsonb, jsonb, text
) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
