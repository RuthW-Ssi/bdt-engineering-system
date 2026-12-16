-- CNC capability check end-to-end seed (LOCAL DB ONLY — never run against QA/production).
-- Own project PPCAPE2E + machines CAPE-PL1..PL6; re-runnable (removes the previous run first).
-- Shared things it creates only when missing: users admin / cap_* (password BdtDev2026!). The capability criteria
-- (24 rows) come from migration 20261219100000_cnc_capability_check and are never touched.
-- psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/cnc-capability/seed-e2e-cap.sql
BEGIN;

-- ---------- users ----------
INSERT INTO res_users (login, name, password, role, write_date)
VALUES ('admin', 'Admin', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'admin', now())
ON CONFLICT (login) DO NOTHING;
INSERT INTO res_users (login, name, password, role, write_date) VALUES
  ('cap_planner', 'Cap Planner (records tests, issues COs, no delete)', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now()),
  ('cap_qc',      'Cap QC (re-measures, no delete)',                    '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now()),
  ('cap_lead',    'Cap Lead (machine-capability delete = void + override)', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now()),
  ('cap_viewer',  'Cap Viewer (view only)',                             '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now())
ON CONFLICT (login) DO NOTHING;
DELETE FROM user_module_permission WHERE user_id IN (SELECT id FROM res_users WHERE login LIKE 'cap\_%');
INSERT INTO user_module_permission (user_id, module, can_view, can_create, can_update, can_delete)
SELECT u.id, v.module, v.v, v.c, v.u, v.d FROM res_users u JOIN (VALUES
  ('cap_planner', 'part-production',   true, false, true,  false),
  ('cap_planner', 'machine-capability', true, true,  false, false),
  ('cap_qc',      'part-production',   true, false, false, false),
  ('cap_qc',      'machine-capability', true, false, true,  false),
  ('cap_lead',    'part-production',   true, true,  true,  false),
  ('cap_lead',    'machine-capability', true, true,  true,  true),
  ('cap_viewer',  'part-production',   true, false, false, false),
  ('cap_viewer',  'machine-capability', true, false, false, false)
) v(login, module, v, c, u, d) ON u.login = v.login;

-- ---------- clean previous run ----------
CREATE TEMP TABLE cap_co ON COMMIT DROP AS
  SELECT co.id FROM pp_cutting_order co JOIN cutting_plan_nesting n ON n.id = co.nesting_id
  JOIN cutting_plan_upload u ON u.id = n.upload_id WHERE u.file_id = 'PPCAPE2E-PLATE-1';
CREATE TEMP TABLE cap_plate ON COMMIT DROP AS SELECT id FROM pp_plate WHERE source_plate_no LIKE 'CAPE-%';
DELETE FROM cutting_plan_change WHERE (entity = 'PP_CO' AND entity_id IN (SELECT id FROM cap_co)) OR (entity = 'PP_PLATE' AND entity_id IN (SELECT id FROM cap_plate));
DELETE FROM pp_stock_move WHERE plate_id IN (SELECT id FROM cap_plate)
   OR tag_id IN (SELECT id FROM pp_part_tag WHERE co_id IN (SELECT id FROM cap_co));
DELETE FROM pp_cutting_order WHERE id IN (SELECT id FROM cap_co);   -- cascades tags
DELETE FROM pp_plate WHERE id IN (SELECT id FROM cap_plate);
DELETE FROM cutting_plan_order_part WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id = 'PPCAPE2E-PLATE-1');
DELETE FROM cutting_plan_remnant WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id = 'PPCAPE2E-PLATE-1');
DELETE FROM cutting_plan_nesting WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id = 'PPCAPE2E-PLATE-1');
DELETE FROM cutting_plan_upload WHERE file_id = 'PPCAPE2E-PLATE-1';
DELETE FROM project_zone WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPCAPE2E');
DELETE FROM project WHERE project_code = 'PPCAPE2E';
DELETE FROM mcap_test WHERE machine_id IN (SELECT id FROM equipment_resource WHERE code LIKE 'CAPE-%');   -- cascades measurements
DELETE FROM maintenance_log WHERE machine_id IN (SELECT id FROM equipment_resource WHERE code LIKE 'CAPE-%');
DELETE FROM equipment_resource WHERE code LIKE 'CAPE-%';                                                     -- cascades mcap_machine

-- ---------- machines ----------
-- PL1 ENFORCE (main flow) · PL2 OFF · PL3 WARN (+ 3 days of identical QUICK readings) · PL4 not configured · PL5 ENFORCE with seeded history · PL6 spare
-- PL1..PL3 and PL5 are configured through the API by the script (PL5 row exists here so its history can reference it); the script sets every
-- machine back to OFF at the end, because an ENFORCE machine makes P1 / P2 plasma Cutting Orders need a machine_id.
INSERT INTO equipment_resource (code, name, type, active, write_date) VALUES
  ('CAPE-PL1', 'CAP E2E Plasma 1 (ENFORCE)', 'machine', true, now()), ('CAPE-PL2', 'CAP E2E Plasma 2 (OFF)', 'machine', true, now()),
  ('CAPE-PL3', 'CAP E2E Plasma 3 (WARN)', 'machine', true, now()),    ('CAPE-PL4', 'CAP E2E Plasma 4 (no config)', 'machine', true, now()),
  ('CAPE-PL5', 'CAP E2E Plasma 5 (history)', 'machine', true, now());
INSERT INTO mcap_machine (machine_id, mode, technologies, write_uid, write_date)
SELECT id, 'OFF', ARRAY['PLASMA'], (SELECT id FROM res_users WHERE login = 'admin'), now() FROM equipment_resource WHERE code = 'CAPE-PL5';

-- photo_key is UNIQUE (one photo = one test): every seeded test gets its own key
-- PL5 history (Asia/Bangkok today = d0): QUICK today PASS · WEEKLY CONFIRMED on d0-9 (due d0-2 = 2 days overdue = inside the grace) · MONTHLY CONFIRMED d0-5
DO $$
DECLARE d0 date := (now() AT TIME ZONE 'Asia/Bangkok')::date; uid int; m5 int; m3 int; t int; k int;
BEGIN
  SELECT id INTO uid FROM res_users WHERE login = 'admin';
  SELECT id INTO m5 FROM equipment_resource WHERE code = 'CAPE-PL5';
  SELECT id INTO m3 FROM equipment_resource WHERE code = 'CAPE-PL3';
  INSERT INTO mcap_test (machine_id, level, technology, thick_mm, trigger, tested_at, shift_date, operator_uid, photo_key, result, criteria_snapshot, qc_status)
  VALUES (m5, 'QUICK', 'PLASMA', 16, 'SHIFT_START', now(), d0, uid, 'capability/seed/e2e-pl5-quick.jpg', 'PASS', '[]'::jsonb, 'NONE');
  INSERT INTO mcap_test (machine_id, level, technology, thick_mm, trigger, tested_at, shift_date, operator_uid, photo_key, result, criteria_snapshot, qc_status, qc_result, qc_uid, qc_at, max_reliable_len_mm)
  VALUES (m5, 'WEEKLY', 'PLASMA', 16, 'SCHEDULED', now() - interval '9 days', d0 - 9, uid, 'capability/seed/e2e-pl5-weekly.jpg', 'PASS', '[]'::jsonb, 'CONFIRMED', 'PASS', uid, now() - interval '9 days', 5000);
  INSERT INTO mcap_test (machine_id, level, technology, thick_mm, trigger, tested_at, shift_date, operator_uid, photo_key, result, criteria_snapshot, qc_status, qc_result, qc_uid, qc_at)
  VALUES (m5, 'MONTHLY', 'PLASMA', 16, 'SCHEDULED', now() - interval '5 days', d0 - 5, uid, 'capability/seed/e2e-pl5-monthly.jpg', 'PASS', '[]'::jsonb, 'CONFIRMED', 'PASS', uid, now() - interval '5 days');
  -- PL3: the same QUICK readings on each of the 3 previous days (what the script posts today => IDENTICAL_VALUES)
  FOR k IN 1..3 LOOP
    INSERT INTO mcap_test (machine_id, level, technology, thick_mm, trigger, tested_at, shift_date, operator_uid, photo_key, result, criteria_snapshot, qc_status)
    VALUES (m3, 'QUICK', 'PLASMA', 16, 'SHIFT_START', now() - make_interval(days => k), d0 - k, uid, 'capability/seed/e2e-pl3-quick-' || k || '.jpg', 'PASS', '[]'::jsonb, 'NONE') RETURNING id INTO t;
    INSERT INTO mcap_measurement (test_id, source, metric, sample_no, nominal, measured, verdict) VALUES
      (t, 'OPERATOR', 'KERF_MM', 1, NULL, 2.0, 'INFO'), (t, 'OPERATOR', 'SIZE_DEV_MM', 1, 100, 100.4, 'PASS'),
      (t, 'OPERATOR', 'SIZE_DEV_MM', 2, 100, 99.7, 'PASS'), (t, 'OPERATOR', 'SQUARENESS_MM', 1, NULL, 0.6, 'PASS');
  END LOOP;
END $$;

-- ---------- project + PLATE cutting plan: N1 Plasma 16 mm x4 plates (CO1..CO4), N2 Gas 20 mm x1 plate (CO5) ----------
DO $$
DECLARE uid int; pid int; z1 int; up int; n1 int; n2 int;
BEGIN
  SELECT id INTO uid FROM res_users WHERE login = 'admin';
  INSERT INTO project (project_code, name, state, create_uid, write_uid) VALUES ('PPCAPE2E', 'CNC capability E2E', 'active', uid, uid) RETURNING id INTO pid;
  INSERT INTO project_zone (project_id, code, label, erection_sequence) VALUES (pid, 'Z1', 'Zone 1', 1) RETURNING id INTO z1;
  INSERT INTO cutting_plan_upload (file_id, project_id, zone_id, version, revision, raw_response, plan_type, create_uid)
  VALUES ('PPCAPE2E-PLATE-1', pid, z1, '1', '0', '{}'::jsonb, 'PLATE', uid) RETURNING id INTO up;
  INSERT INTO cutting_plan_nesting (upload_id, cuttingplan_number, nc_file, count, quality, thick_mm, width_mm, length_mm, weight_kg, nesting_percent, technology)
  VALUES (up, 'PPCAPE2E-N1', 'N1.nc', 4, 'SS400', 16, 1524, 6096, 1167.0, 55.0, 'Plasma [PlainCuttingUnit]') RETURNING id INTO n1;
  INSERT INTO cutting_plan_nesting (upload_id, cuttingplan_number, nc_file, count, quality, thick_mm, width_mm, length_mm, weight_kg, nesting_percent, technology)
  VALUES (up, 'PPCAPE2E-N2', 'N2.nc', 1, 'SS400', 20, 1524, 6096, 1458.0, 52.0, 'Gas [PlainCuttingUnit]') RETURNING id INTO n2;
  INSERT INTO cutting_plan_order_part (upload_id, nesting_id, cuttingplan_number, tag_part, order_number, project_code, nested, ordered, drawing_part_no_version_no, length_mm, width_mm, weight_kg) VALUES
    (up, n1, 'PPCAPE2E-N1', 1, 'PPCAPE2E-1', 'PPCAPE2E', 2, 8, 'W-1', 4800, 400, 241.0),
    (up, n1, 'PPCAPE2E-N1', 2, 'PPCAPE2E-1', 'PPCAPE2E', 4, 16, 'S-1', 1200, 150, 22.6),
    (up, n2, 'PPCAPE2E-N2', 1, 'PPCAPE2E-1', 'PPCAPE2E', 2, 2, 'F-1', 6000, 200, 188.4);
  INSERT INTO pp_plate (source_plate_no, source_type, grade, thick_mm, width_mm, length_mm, weight_kg, heat_no, mill_cert_no, supplier, grn_ref, location, status, create_uid, write_date)
  SELECT 'CAPE-P' || g, 'MILL_PLATE', 'SS400', 16, 1524, 6096, 1167.0, 'H-CAPE', 'MC-CAPE-' || g, 'SSI', 'GRN-CAPE', 'WH/Plate', 'AVAILABLE', uid, now() FROM generate_series(1, 4) g;
  INSERT INTO pp_plate (source_plate_no, source_type, grade, thick_mm, width_mm, length_mm, weight_kg, heat_no, mill_cert_no, supplier, grn_ref, location, status, create_uid, write_date)
  VALUES ('CAPE-G1', 'MILL_PLATE', 'SS400', 20, 1524, 6096, 1458.0, 'H-CAPE-G', 'MC-CAPE-G', 'SSI', 'GRN-CAPE', 'WH/Plate', 'AVAILABLE', uid, now());
END $$;
COMMIT;
