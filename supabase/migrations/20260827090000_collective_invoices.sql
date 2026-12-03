-- Samlingsfaktura / samlingspaminnelse (extension: collective-invoice).
--
-- One document per customer that bundles that customer's open invoices (both
-- overdue and not yet due) with its own sequential number. It is NOT an
-- invoice in the ML sense and never touches the receivables per invoice: the
-- original invoices stay untouched. The only ledger effect is the optional
-- paminnelseavgift, booked by the application through lib/bookkeeping/engine.ts
-- (source_type 'reminder_fee', source_id = collective_invoices.id).
--
-- Numbering: a separate per-company series (prefix + zero-padded counter).
-- The number is allocated INSIDE create_collective_invoice(), in the same
-- transaction that inserts the row, so a rolled-back insert never burns a
-- number and the series has no gaps. A document whose e-mail failed keeps its
-- number with status 'failed' (the document exists; it was just not delivered).
--
-- Rows are räkenskapsinformation support material for the fee verifikat: there
-- is deliberately NO delete policy.

-- =============================================================================
-- 1. counters
-- =============================================================================
CREATE TABLE public.collective_invoice_counters (
  company_id   uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  next_number  integer NOT NULL DEFAULT 1 CHECK (next_number >= 1),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.collective_invoice_counters ENABLE ROW LEVEL SECURITY;

CREATE POLICY "view own-company collective invoice counters"
  ON public.collective_invoice_counters FOR SELECT
  USING (company_id IN (SELECT user_company_ids()));
-- No insert/update policies: only create_collective_invoice() (SECURITY DEFINER) advances it.

-- =============================================================================
-- 2. collective_invoices
-- =============================================================================
CREATE TABLE public.collective_invoices (
  id                     uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  company_id             uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id                uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  customer_id            uuid NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
  number                 text NOT NULL,
  series_seq             integer NOT NULL,
  kind                   text NOT NULL CHECK (kind IN ('invoice', 'reminder')),
  status                 text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'failed')),
  email_to               text,
  subject                text,
  pay_by                 date NOT NULL,
  fee_mode               text NOT NULL CHECK (fee_mode IN ('none', 'per_document', 'per_invoice')),
  fee_amount             numeric(10,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  interest_total         numeric(12,2) NOT NULL DEFAULT 0 CHECK (interest_total >= 0),
  invoices_total         numeric(12,2) NOT NULL DEFAULT 0,
  total_due              numeric(12,2) NOT NULL DEFAULT 0,
  fingerprint            text NOT NULL,
  snapshot               jsonb NOT NULL,
  fee_journal_entry_id   uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
  error_message          text,
  sent_at                timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT collective_invoices_number_unique UNIQUE (company_id, number),
  CONSTRAINT collective_invoices_seq_unique UNIQUE (company_id, series_seq)
);

ALTER TABLE public.collective_invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY "view own-company collective invoices"
  ON public.collective_invoices FOR SELECT USING (company_id IN (SELECT user_company_ids()));
CREATE POLICY "insert own-company collective invoices"
  ON public.collective_invoices FOR INSERT WITH CHECK (company_id IN (SELECT user_company_ids()));
CREATE POLICY "update own-company collective invoices"
  ON public.collective_invoices FOR UPDATE USING (company_id IN (SELECT user_company_ids()));
-- Intentionally no DELETE policy (retention).

CREATE INDEX idx_collective_invoices_company_created
  ON public.collective_invoices (company_id, created_at DESC);
CREATE INDEX idx_collective_invoices_customer
  ON public.collective_invoices (company_id, customer_id, created_at DESC);

CREATE TRIGGER trg_collective_invoices_updated_at
  BEFORE UPDATE ON public.collective_invoices
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- =============================================================================
-- 3. collective_invoice_lines (which invoices a document covered)
-- =============================================================================
CREATE TABLE public.collective_invoice_lines (
  id                      uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  collective_invoice_id   uuid NOT NULL REFERENCES public.collective_invoices(id) ON DELETE CASCADE,
  company_id              uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  invoice_id              uuid NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  invoice_number          text NOT NULL,
  due_date                date NOT NULL,
  remaining               numeric(12,2) NOT NULL,
  days_overdue            integer NOT NULL DEFAULT 0 CHECK (days_overdue >= 0),
  interest                numeric(12,2) NOT NULL DEFAULT 0 CHECK (interest >= 0),
  CONSTRAINT collective_invoice_lines_unique UNIQUE (collective_invoice_id, invoice_id)
);

ALTER TABLE public.collective_invoice_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY "view own-company collective invoice lines"
  ON public.collective_invoice_lines FOR SELECT USING (company_id IN (SELECT user_company_ids()));
CREATE POLICY "insert own-company collective invoice lines"
  ON public.collective_invoice_lines FOR INSERT WITH CHECK (company_id IN (SELECT user_company_ids()));

CREATE INDEX idx_collective_invoice_lines_invoice
  ON public.collective_invoice_lines (company_id, invoice_id);

-- =============================================================================
-- 4. create_collective_invoice(): allocate the number and insert atomically
-- =============================================================================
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
  p_lines            jsonb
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
    fingerprint, snapshot
  ) VALUES (
    p_company_id, p_user_id, p_customer_id, v_number, v_seq, p_kind, p_email_to, p_subject,
    p_pay_by, p_fee_mode, p_fee_amount, p_interest_total, p_invoices_total, p_total_due,
    p_fingerprint, p_snapshot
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
  uuid, uuid, uuid, text, text, text, text, date, text, numeric, numeric, numeric, numeric, text, jsonb, jsonb
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_collective_invoice(
  uuid, uuid, uuid, text, text, text, text, date, text, numeric, numeric, numeric, numeric, text, jsonb, jsonb
) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
