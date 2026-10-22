-- Vibo fork: Fora (kollektivavtalsförsäkringar) reporting. An employee is
-- reportable when fora_fok_id (the agreement's FOK id from Fora, e.g.
-- FOK301123) is set; fora_start_date is the agreement markup's start date as
-- Fora knows it (it can differ from employment_start).
ALTER TABLE public.employees
  ADD COLUMN fora_fok_id text
    CONSTRAINT employees_fora_fok_id_format CHECK (fora_fok_id IS NULL OR fora_fok_id ~ '^FOK[0-9]{4,10}$'),
  ADD COLUMN fora_start_date date;
