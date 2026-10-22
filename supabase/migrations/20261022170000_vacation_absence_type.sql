-- Vibo fork: semesteruttag i kalendern. 'vacation' becomes a per-day absence
-- type; the salary run turns the days of its deviation window into one
-- automatic 'vacation' payslip line (amount 0, calculation_source
-- 'absence_calendar'). AGI frånvaro reads only vab/parental, so it is unaffected.
ALTER TABLE public.salary_absence_days DROP CONSTRAINT salary_absence_days_absence_type_check;
ALTER TABLE public.salary_absence_days ADD CONSTRAINT salary_absence_days_absence_type_check
  CHECK (absence_type = ANY (ARRAY['sick','vab','parental','pregnancy','care_relative','study','unpaid_leave','other_leave','vacation']));

ALTER TABLE public.salary_line_items DROP CONSTRAINT salary_line_items_calculation_source_check;
ALTER TABLE public.salary_line_items ADD CONSTRAINT salary_line_items_calculation_source_check
  CHECK (calculation_source IS NULL OR calculation_source = ANY (ARRAY['vacation_compensation','absence_calendar']));
