-- Apply once to a disposable test database after migrations and test admin creation.
BEGIN;

INSERT INTO resources (id, name, unit) VALUES
  ('electricity', 'Электричество', 'kWh'), ('water', 'Вода', 'm3') ON CONFLICT (id) DO NOTHING;
INSERT INTO regions (id, name) VALUES ('utilities-handoff-region', 'Тестовый регион');
INSERT INTO office_types (id, name) VALUES ('utilities-handoff-office', 'Тестовое почтовое отделение');
INSERT INTO offices (id, region_id, office_type_id, name, address, timezone, area_m2) VALUES
  ('pilot-184635', 'utilities-handoff-region', 'utilities-handoff-office',
   'Демо электричества и воды', 'Демонстрационный адрес', 'Europe/Moscow', 166);

INSERT INTO office_resources (id, office_id, resource_id) VALUES
  ('pilot-184635-electricity', 'pilot-184635', 'electricity'), ('pilot-184635-water', 'pilot-184635', 'water');
INSERT INTO meters (id, office_resource_id, serial_number, active_from, measurement_scope, include_in_total, heat_load_type) VALUES
  ('pilot-184635-electricity-m1', 'pilot-184635-electricity', 'SYN-184635-EL', '2025-06-01T00:00:00+03:00', 'office', TRUE, 'unknown'),
  ('pilot-184635-water-m1', 'pilot-184635-water', 'SYN-184635-W', '2025-06-01T00:00:00+03:00', 'office', TRUE, 'unknown');

INSERT INTO readings (id, meter_id, observed_at, voided) VALUES
  ('pilot-184635-el-jun', 'pilot-184635-electricity-m1', '2025-06-01T00:00:00+03:00', FALSE),
  ('pilot-184635-el-jul', 'pilot-184635-electricity-m1', '2025-07-01T00:00:00+03:00', FALSE),
  ('pilot-184635-w-jun', 'pilot-184635-water-m1', '2025-06-01T00:00:00+03:00', FALSE),
  ('pilot-184635-w-jul', 'pilot-184635-water-m1', '2025-07-01T00:00:00+03:00', FALSE),
  ('pilot-184635-w-aug', 'pilot-184635-water-m1', '2025-08-01T00:00:00+03:00', FALSE);

INSERT INTO reading_revisions (id, reading_id, revision, observed_at, value, quality, source, voided, author_id)
SELECT input.id || '-r1', input.id, 1, readings.observed_at, input.value, 'observed', 'synthetic', FALSE,
       (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)
FROM (VALUES
  ('pilot-184635-el-jun', 10000.000000), ('pilot-184635-el-jul', 13373.992700),
  ('pilot-184635-w-jun', 100.000000), ('pilot-184635-w-jul', 116.721000), ('pilot-184635-w-aug', 138.840700)
) AS input(id, value) JOIN readings ON readings.id = input.id;

COMMIT;
