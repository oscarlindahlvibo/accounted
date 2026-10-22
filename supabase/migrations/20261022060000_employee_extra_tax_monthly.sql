-- Vibo fork: voluntary extra tax withheld every month (kr), set per employee.
-- Applied on top of the table tax at every salary-run calculation (see
-- src/lib/salary/extra-tax.ts), so it needs no manual override per run.
ALTER TABLE public.employees
  ADD COLUMN extra_tax_monthly numeric(12,2) NOT NULL DEFAULT 0
  CONSTRAINT employees_extra_tax_monthly_nonneg CHECK (extra_tax_monthly >= 0);
