-- Synthetic fixture for a local database with migrations applied and one test admin.
BEGIN;

INSERT INTO resources (id, name, unit) VALUES
  ('heat', 'Тепло', 'Gcal') ON CONFLICT (id) DO NOTHING;

INSERT INTO regions (id, name) VALUES
  ('card-handoff-region', 'Тестовый регион');

INSERT INTO office_types (id, name) VALUES
  ('card-handoff-office', 'Тестовое отделение');

INSERT INTO offices (id, region_id, office_type_id, name, address, timezone, area_m2, heated_area_m2, heated_area_source, placement_type, weather_series_id) VALUES
  ('pilot-183038', 'card-handoff-region', 'card-handoff-office', 'Демо с индивидуальным учётом', 'Демонстрационный адрес', 'Europe/Moscow', 225, 183, 'synthetic', 'detached', 'era5land-183038-2024-2025'),
  ('pilot-422540', 'card-handoff-region', 'card-handoff-office', 'Демо с общим счётчиком', 'Демонстрационный адрес', 'Europe/Moscow', 160, 142, 'synthetic', 'embedded', 'era5land-422540-2024-2025');

INSERT INTO office_resources (id, office_id, resource_id) VALUES
  ('pilot-183038-heat', 'pilot-183038', 'heat'),
  ('pilot-422540-heat', 'pilot-422540', 'heat');

INSERT INTO meters (id, office_resource_id, serial_number, active_from, measurement_scope, include_in_total, heat_load_type) VALUES
  ('pilot-183038-heat-m1', 'pilot-183038-heat', 'SYN-183038-heat-1', '2024-01-01T00:00:00+03:00', 'office', TRUE, 'heating'),
  ('pilot-422540-heat-m1', 'pilot-422540-heat', 'SYN-422540-heat-1', '2024-01-01T00:00:00+03:00', 'building', FALSE, 'heating');

INSERT INTO contracts (id, office_resource_id, valid_from, payment_type, author_id) VALUES
  ('pilot-183038-heat-contract', 'pilot-183038-heat', '2024-01-01', 'metered', (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)),
  ('pilot-422540-heat-contract', 'pilot-422540-heat', '2024-01-01', 'metered', (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1));

INSERT INTO tariffs (id, contract_id, valid_from, rate_rub_per_unit, author_id) VALUES
  ('pilot-183038-heat-tariff', 'pilot-183038-heat-contract', '2024-01-01', '3000', (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)),
  ('pilot-422540-heat-tariff', 'pilot-422540-heat-contract', '2024-01-01', '3000', (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1));

INSERT INTO readings (id, meter_id, observed_at, voided) VALUES
  ('pilot-183038-heat-m1-20250201', 'pilot-183038-heat-m1', '2025-02-01T00:00:00+03:00', FALSE),
  ('pilot-183038-heat-m1-20250301', 'pilot-183038-heat-m1', '2025-03-01T00:00:00+03:00', FALSE),
  ('pilot-183038-heat-m1-20250401', 'pilot-183038-heat-m1', '2025-04-01T00:00:00+03:00', FALSE),
  ('pilot-422540-heat-m1-20250101', 'pilot-422540-heat-m1', '2025-01-01T00:00:00+03:00', FALSE),
  ('pilot-422540-heat-m1-20250201', 'pilot-422540-heat-m1', '2025-02-01T00:00:00+03:00', FALSE);

INSERT INTO reading_revisions (id, reading_id, revision, observed_at, value, quality, source, voided, author_id) VALUES
  ('pilot-183038-heat-m1-20250201-r1', 'pilot-183038-heat-m1-20250201', 1, '2025-02-01T00:00:00+03:00', '223.372418', 'observed', 'synthetic', FALSE, (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)),
  ('pilot-183038-heat-m1-20250301-r1', 'pilot-183038-heat-m1-20250301', 1, '2025-03-01T00:00:00+03:00', '238.175573', 'observed', 'synthetic', FALSE, (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)),
  ('pilot-183038-heat-m1-20250401-r1', 'pilot-183038-heat-m1-20250401', 1, '2025-04-01T00:00:00+03:00', '249.751848', 'observed', 'synthetic', FALSE, (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)),
  ('pilot-422540-heat-m1-20250101-r1', 'pilot-422540-heat-m1-20250101', 1, '2025-01-01T00:00:00+03:00', '252.841692', 'observed', 'synthetic', FALSE, (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)),
  ('pilot-422540-heat-m1-20250201-r1', 'pilot-422540-heat-m1-20250201', 1, '2025-02-01T00:00:00+03:00', '276.529521', 'observed', 'synthetic', FALSE, (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1));

COMMIT;
