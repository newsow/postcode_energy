-- Apply after seed.sql to a disposable database to exercise the three-month electricity window.
BEGIN;

UPDATE meters
SET active_from = '2025-04-01T00:00:00+03:00'
WHERE id = 'pilot-184635-electricity-m1';

INSERT INTO readings (id, meter_id, observed_at, voided) VALUES
  ('pilot-184635-el-apr', 'pilot-184635-electricity-m1', '2025-04-01T00:00:00+03:00', FALSE),
  ('pilot-184635-el-may', 'pilot-184635-electricity-m1', '2025-05-01T00:00:00+03:00', FALSE);

-- The June boundary is 10000 kWh. The synthetic April and May consumption totals
-- are 3466.7826 and 3542.1021 kWh respectively.
INSERT INTO reading_revisions (id, reading_id, revision, observed_at, value, quality, source, voided, author_id)
SELECT input.id || '-r1', input.id, 1, readings.observed_at, input.value, 'observed', 'synthetic', FALSE,
       (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)
FROM (VALUES
  ('pilot-184635-el-apr', 2991.115300), ('pilot-184635-el-may', 6457.897900)
) AS input(id, value) JOIN readings ON readings.id = input.id;

COMMIT;
