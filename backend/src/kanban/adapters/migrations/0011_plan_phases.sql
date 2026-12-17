-- Task phaseId and dependsOn live alongside their stable keys in plans.tasks.
-- NULL keeps the original, unstructured scope until its creator supplies phases.
ALTER TABLE plans ADD COLUMN phases jsonb CHECK (jsonb_typeof(phases) = 'array');
