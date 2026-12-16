-- Part Production P1 end-to-end seed (LOCAL DB ONLY — never run against QA/production).
-- Re-runnable: removes the previous PPE2E data first. Users admin / pp_viewer are upserted and kept.
-- psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p1/seed-e2e.sql
BEGIN;

-- ---------- users (password BdtDev2026! for both) ----------
INSERT INTO res_users (login, name, password, role, write_date)
VALUES ('admin', 'Admin', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'admin', now())
ON CONFLICT (login) DO NOTHING;
INSERT INTO res_users (login, name, password, role, write_date)
VALUES ('pp_viewer', 'PP Viewer', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now())
ON CONFLICT (login) DO NOTHING;
DELETE FROM user_module_permission WHERE user_id = (SELECT id FROM res_users WHERE login = 'pp_viewer');
INSERT INTO user_module_permission (user_id, module, can_view, can_create, can_update, can_delete)
SELECT id, 'part-production', true, false, false, false FROM res_users WHERE login = 'pp_viewer';

-- ---------- clean previous run ----------
CREATE TEMP TABLE e2e_co ON COMMIT DROP AS
  SELECT co.id FROM pp_cutting_order co JOIN cutting_plan_nesting n ON n.id = co.nesting_id
  JOIN cutting_plan_upload u ON u.id = n.upload_id WHERE u.file_id LIKE 'PPE2E-%';
CREATE TEMP TABLE e2e_plate ON COMMIT DROP AS
  WITH RECURSIVE fam AS (
    SELECT id FROM pp_plate WHERE source_plate_no LIKE 'SC-E2E-%'
    UNION SELECT p.id FROM pp_plate p JOIN fam ON p.parent_plate_id = fam.id
  ) SELECT id FROM fam UNION SELECT id FROM pp_plate WHERE source_co_id IN (SELECT id FROM e2e_co);
-- COs deleted during a run keep only their history rows ('deleted' old_value = 'nesting <id> seq <n>')
INSERT INTO e2e_co SELECT DISTINCT c.entity_id FROM cutting_plan_change c
  JOIN cutting_plan_nesting n ON c.old_value LIKE 'nesting ' || n.id || ' seq %'
  JOIN cutting_plan_upload u ON u.id = n.upload_id
  WHERE c.entity = 'PP_CO' AND c.field = 'deleted' AND u.file_id LIKE 'PPE2E-%';
DELETE FROM cutting_plan_change WHERE (entity = 'PP_CO' AND entity_id IN (SELECT id FROM e2e_co))
  OR (entity = 'PP_PLATE' AND entity_id IN (SELECT id FROM e2e_plate))
  OR (entity = 'PP_TAG' AND entity_id IN (SELECT t.id FROM pp_part_tag t WHERE t.co_id IN (SELECT id FROM e2e_co)));
-- P2 stock-move ledger references plates/tags (table exists from P2 on)
DELETE FROM pp_stock_move WHERE plate_id IN (SELECT id FROM e2e_plate)
  OR tag_id IN (SELECT t.id FROM pp_part_tag t WHERE t.co_id IN (SELECT id FROM e2e_co));
-- remnants (children) before parents; COs hold plates, remnants hold COs
DELETE FROM pp_plate WHERE id IN (SELECT id FROM e2e_plate) AND parent_plate_id IS NOT NULL;
DELETE FROM pp_cutting_order WHERE id IN (SELECT id FROM e2e_co);
DELETE FROM pp_plate WHERE id IN (SELECT id FROM e2e_plate);
DELETE FROM pp_plate_import WHERE file_name LIKE 'pp-e2e-%';
DELETE FROM cutting_plan_order_part WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id LIKE 'PPE2E-%');
DELETE FROM cutting_plan_remnant WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id LIKE 'PPE2E-%');
DELETE FROM cutting_plan_nesting WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id LIKE 'PPE2E-%');
DELETE FROM cutting_plan_upload WHERE file_id LIKE 'PPE2E-%';
DELETE FROM bom_assembly_part WHERE assembly_id IN (SELECT a.id FROM bom_assembly a JOIN bom_dispatch d ON d.id = a.dispatch_id JOIN project p ON p.id = d.project_id WHERE p.project_code = 'PPE2E');
DELETE FROM bom_assembly WHERE dispatch_id IN (SELECT d.id FROM bom_dispatch d JOIN project p ON p.id = d.project_id WHERE p.project_code = 'PPE2E');
DELETE FROM bom_part WHERE dispatch_id IN (SELECT d.id FROM bom_dispatch d JOIN project p ON p.id = d.project_id WHERE p.project_code = 'PPE2E');
DELETE FROM bom_dispatch WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2E');
DELETE FROM project_zone WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2E');
DELETE FROM project WHERE project_code = 'PPE2E';

-- ---------- project, zones (Z1 erected first), BOM ----------
-- B-200 sits in Z1 (erection 1), B-100 in Z2 (erection 2): erection order is the reverse of mark order,
-- so the shared mark P-1 must go to B-200 first.
DO $$
DECLARE uid int; pid int; z1 int; z2 int; d1 int; d2 int; a1 int; a2 int; p1a int; p1b int; p2 int; up int; n1 int; n2 int;
BEGIN
  SELECT id INTO uid FROM res_users WHERE login = 'admin';
  INSERT INTO project (project_code, name, state, create_uid, write_uid) VALUES ('PPE2E', 'Part Production E2E', 'active', uid, uid) RETURNING id INTO pid;
  INSERT INTO project_zone (project_id, code, label, erection_sequence) VALUES (pid, 'Z1', 'Zone 1', 1) RETURNING id INTO z1;
  INSERT INTO project_zone (project_id, code, label, erection_sequence) VALUES (pid, 'Z2', 'Zone 2', 2) RETURNING id INTO z2;

  INSERT INTO bom_dispatch (project_id, zone_id, status, create_uid, write_uid) VALUES (pid, z1, 'ready', uid, uid) RETURNING id INTO d1;
  INSERT INTO bom_dispatch (project_id, zone_id, status, create_uid, write_uid) VALUES (pid, z2, 'ready', uid, uid) RETURNING id INTO d2;
  INSERT INTO bom_assembly (dispatch_id, assembly_mark, name, qty, create_uid, write_uid) VALUES (d1, 'B-200', 'Beam 200', 1, uid, uid) RETURNING id INTO a1;
  INSERT INTO bom_assembly (dispatch_id, assembly_mark, name, qty, create_uid, write_uid) VALUES (d2, 'B-100', 'Beam 100', 1, uid, uid) RETURNING id INTO a2;
  INSERT INTO bom_part (dispatch_id, part_mark, profile, grade, qty, create_uid, write_uid) VALUES (d1, 'P-1', 'PL12*150', 'SS400', 2, uid, uid) RETURNING id INTO p1a;
  INSERT INTO bom_part (dispatch_id, part_mark, profile, grade, qty, create_uid, write_uid) VALUES (d2, 'P-1', 'PL12*150', 'SS400', 2, uid, uid) RETURNING id INTO p1b;
  INSERT INTO bom_part (dispatch_id, part_mark, profile, grade, qty, create_uid, write_uid) VALUES (d2, 'P-2', 'PL12*200', 'SS400', 1, uid, uid) RETURNING id INTO p2;
  INSERT INTO bom_assembly_part (assembly_id, part_id, qty, create_uid) VALUES (a1, p1a, 2, uid), (a2, p1b, 2, uid), (a2, p2, 1, uid);

  -- ---------- PLATE cutting plan: N1 (1 plate) + N2 (2 plates) ----------
  INSERT INTO cutting_plan_upload (file_id, project_id, zone_id, version, revision, raw_response, plan_type, create_uid)
  VALUES ('PPE2E-PLATE-1', pid, z1, '1', '0', '{}'::jsonb, 'PLATE', uid) RETURNING id INTO up;
  INSERT INTO cutting_plan_nesting (upload_id, cuttingplan_number, nc_file, count, quality, thick_mm, width_mm, length_mm, weight_kg, nesting_percent)
  VALUES (up, 'PPE2E-N1', 'N1.nc', 1, 'SS400', 12, 1524, 3048, 437.6, 61.5) RETURNING id INTO n1;
  INSERT INTO cutting_plan_nesting (upload_id, cuttingplan_number, nc_file, count, quality, thick_mm, width_mm, length_mm, weight_kg, nesting_percent)
  VALUES (up, 'PPE2E-N2', 'N2.nc', 2, 'SS400', 12, 1524, 6096, 875.2, 40.0) RETURNING id INTO n2;
  INSERT INTO cutting_plan_order_part (upload_id, nesting_id, cuttingplan_number, tag_part, order_number, project_code, nested, ordered, drawing_part_no_version_no, length_mm, width_mm, weight_kg) VALUES
    (up, n1, 'PPE2E-N1', 1, 'PPE2E-1', 'PPE2E', 2, 2, 'P-1', 600, 150, 8.478),
    (up, n1, 'PPE2E-N1', 2, 'PPE2E-1', 'PPE2E', 1, 1, 'P-2', 800, 200, 15.072),
    (up, n2, 'PPE2E-N2', 1, 'PPE2E-1', 'PPE2E', 1, 2, 'P-1', 600, 150, 8.478),
    (up, n2, 'PPE2E-N2', 2, 'PPE2E-1', NULL,    1, 2, 'XX-9', 300, 100, 2.826); -- not in the BOM; project from order number
  INSERT INTO cutting_plan_remnant (upload_id, nesting_id, cuttingplan_number, plate_number, length_mm, width_mm, count)
  VALUES (up, n1, 'PPE2E-N1', 'R-N1', 1000, 1524, 1);
END $$;
COMMIT;
