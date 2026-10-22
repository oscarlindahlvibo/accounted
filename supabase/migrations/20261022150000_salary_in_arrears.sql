-- Vibo fork: lön i efterskott. When true, a new salary run defaults to the
-- month BEFORE today (the month earned) and its default payment_date falls in
-- the month AFTER the period (salary_pay_day of that month). The AGI period
-- already follows payment_date (lib/salary/agi/reporting-period.ts).
ALTER TABLE public.company_settings
  ADD COLUMN salary_in_arrears boolean NOT NULL DEFAULT false;
