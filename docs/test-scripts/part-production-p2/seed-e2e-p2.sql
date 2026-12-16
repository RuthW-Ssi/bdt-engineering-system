-- Part Production P2 end-to-end seed (LOCAL DB ONLY — never run against QA/production).
-- Own project PPE2EP2 (P1's PPE2E is left alone, so the P1 and P2 e2e can be re-run in any order and the P1 seed never
-- trips over P2 foreign keys). Re-runnable: removes the previous PPE2EP2 data first. Shared infrastructure it creates
-- only if missing: users admin / pp_viewer / pp_planner, work centers, routing templates SYS-PRESHOP (5 BU ops, as the
-- A1 migration 20261218110000 leaves them) and RT-PPE2EP2 (one fit-up op).
-- psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p2/seed-e2e-p2.sql
BEGIN;

-- ---------- users (password BdtDev2026! for all) ----------
INSERT INTO res_users (login, name, password, role, write_date)
VALUES ('admin', 'Admin', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'admin', now())
ON CONFLICT (login) DO NOTHING;
INSERT INTO res_users (login, name, password, role, write_date) VALUES
  ('pp_viewer',  'PP Viewer',  '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now()),
  ('pp_planner', 'PP Planner', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now())
ON CONFLICT (login) DO NOTHING;
DELETE FROM user_module_permission WHERE user_id IN (SELECT id FROM res_users WHERE login IN ('pp_viewer', 'pp_planner'));
-- viewer: part-production view only
INSERT INTO user_module_permission (user_id, module, can_view, can_create, can_update, can_delete)
SELECT id, 'part-production', true, false, false, false FROM res_users WHERE login = 'pp_viewer';
-- planner: part-production view/create/update (NO delete = no gate override / void / settings) + orders view/update (WO release)
INSERT INTO user_module_permission (user_id, module, can_view, can_create, can_update, can_delete)
SELECT id, 'part-production', true, true, true, false FROM res_users WHERE login = 'pp_planner';
INSERT INTO user_module_permission (user_id, module, can_view, can_create, can_update, can_delete)
SELECT id, 'orders', true, false, true, false FROM res_users WHERE login = 'pp_planner';

-- ---------- clean previous run (project PPE2EP2) ----------
CREATE TEMP TABLE e2e_co ON COMMIT DROP AS
  SELECT co.id FROM pp_cutting_order co JOIN cutting_plan_nesting n ON n.id = co.nesting_id
  JOIN cutting_plan_upload u ON u.id = n.upload_id WHERE u.file_id LIKE 'PPE2EP2-%';
CREATE TEMP TABLE e2e_plate ON COMMIT DROP AS
  WITH RECURSIVE fam AS (
    SELECT id FROM pp_plate WHERE source_plate_no LIKE 'P2E-%'
    UNION SELECT p.id FROM pp_plate p JOIN fam ON p.parent_plate_id = fam.id
  ) SELECT id FROM fam UNION SELECT id FROM pp_plate WHERE source_co_id IN (SELECT id FROM e2e_co);
CREATE TEMP TABLE e2e_tag ON COMMIT DROP AS SELECT id FROM pp_part_tag WHERE co_id IN (SELECT id FROM e2e_co);
CREATE TEMP TABLE e2e_issue ON COMMIT DROP AS
  SELECT i.id FROM pp_kit_issue i JOIN project p ON p.id = i.project_id WHERE p.project_code = 'PPE2EP2';
CREATE TEMP TABLE e2e_bu ON COMMIT DROP AS
  SELECT b.id FROM pp_bu_piece b JOIN project p ON p.id = b.project_id WHERE p.project_code = 'PPE2EP2';
CREATE TEMP TABLE e2e_wo ON COMMIT DROP AS
  SELECT w.id FROM work_order w JOIN manufacturing_order m ON m.id = w.mo_id WHERE m.mo_code = 'MO-PPE2EP2';

DELETE FROM cutting_plan_change WHERE
     (entity = 'PP_CO' AND entity_id IN (SELECT id FROM e2e_co))
  OR (entity = 'PP_PLATE' AND entity_id IN (SELECT id FROM e2e_plate))
  OR (entity = 'PP_TAG' AND entity_id IN (SELECT id FROM e2e_tag))
  OR (entity = 'PP_KIT_ISSUE' AND entity_id IN (SELECT id FROM e2e_issue))
  OR (entity = 'PP_BU' AND entity_id IN (SELECT id FROM e2e_bu))
  OR (entity = 'PP_ASM_PIECE' AND entity_id IN (SELECT id FROM pp_assembly_piece WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2EP2')))
  OR (entity = 'PP_WO_GATE' AND entity_id IN (SELECT id FROM e2e_wo))
  OR (entity IN ('PP_ROLE', 'PP_SETTING') AND entity_id IN (SELECT id FROM project WHERE project_code = 'PPE2EP2'));
DELETE FROM pp_stock_move WHERE plate_id IN (SELECT id FROM e2e_plate) OR tag_id IN (SELECT id FROM e2e_tag) OR bu_piece_id IN (SELECT id FROM e2e_bu);
DELETE FROM pp_assembly_piece WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2EP2');   -- Kit-FIT issue creates assembly pieces (S30-ASMQR)
DELETE FROM pp_kit_issue_line WHERE issue_id IN (SELECT id FROM e2e_issue);
DELETE FROM pp_bu_piece WHERE id IN (SELECT id FROM e2e_bu);
DELETE FROM pp_kit_issue WHERE id IN (SELECT id FROM e2e_issue);
DELETE FROM pp_part_role WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2EP2');
DELETE FROM pp_project_setting WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2EP2');
DELETE FROM manufacturing_order WHERE mo_code = 'MO-PPE2EP2';   -- cascades work orders, marks, events
-- COs hold plates (plate_id) and remnant plates hold the CO that made them (source_co_id), and a CO can cut a remnant:
-- peel the chain from the leaves until nothing is left (a CO delete cascades its tags).
DO $$
DECLARE n int;
BEGIN
  LOOP
    n := 0;
    DELETE FROM pp_cutting_order c WHERE c.id IN (SELECT id FROM e2e_co) AND NOT EXISTS (SELECT 1 FROM pp_plate p WHERE p.source_co_id = c.id);
    GET DIAGNOSTICS n = ROW_COUNT;
    DELETE FROM pp_plate p WHERE p.id IN (SELECT id FROM e2e_plate)
      AND NOT EXISTS (SELECT 1 FROM pp_cutting_order c WHERE c.plate_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM pp_plate k WHERE k.parent_plate_id = p.id);
    IF NOT FOUND AND n = 0 THEN EXIT; END IF;
  END LOOP;
END $$;
DELETE FROM pp_plate_import WHERE file_name LIKE 'pp-e2e-p2-%';
DELETE FROM pp_location WHERE code LIKE 'E2E/%';                     -- locations the script creates
DELETE FROM cutting_plan_order_part WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id LIKE 'PPE2EP2-%');
DELETE FROM cutting_plan_remnant WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id LIKE 'PPE2EP2-%');
DELETE FROM cutting_plan_nesting WHERE upload_id IN (SELECT id FROM cutting_plan_upload WHERE file_id LIKE 'PPE2EP2-%');
DELETE FROM cutting_plan_upload WHERE file_id LIKE 'PPE2EP2-%';
DELETE FROM bom_assembly_part WHERE assembly_id IN (SELECT a.id FROM bom_assembly a JOIN bom_dispatch d ON d.id = a.dispatch_id JOIN project p ON p.id = d.project_id WHERE p.project_code = 'PPE2EP2');
DELETE FROM bom_assembly WHERE dispatch_id IN (SELECT d.id FROM bom_dispatch d JOIN project p ON p.id = d.project_id WHERE p.project_code = 'PPE2EP2');
DELETE FROM bom_part WHERE dispatch_id IN (SELECT d.id FROM bom_dispatch d JOIN project p ON p.id = d.project_id WHERE p.project_code = 'PPE2EP2');
DELETE FROM bom_dispatch WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2EP2');
DELETE FROM project_zone WHERE project_id IN (SELECT id FROM project WHERE project_code = 'PPE2EP2');
DELETE FROM project WHERE project_code = 'PPE2EP2';

-- ---------- shared infrastructure (only when missing) ----------
INSERT INTO mrp_workcenter (code, name, create_uid, write_uid)
SELECT v.code, v.name, u.id, u.id FROM (VALUES
  ('WC-HBEAM', 'H-beam line'), ('WC-STRAIGHTEN', 'Straightening'), ('WC-CUT-SAW', 'Saw cutting'), ('WC-FIT-WELD', 'Fit-up and weld')
) v(code, name), res_users u WHERE u.login = 'admin'
ON CONFLICT (code) DO NOTHING;

INSERT INTO routing_template (code, name, create_uid, write_uid)
SELECT v.code, v.name, u.id, u.id FROM (VALUES ('SYS-PRESHOP', 'Pre-shop (system)'), ('RT-PPE2EP2', 'PP E2E fit-up')) v(code, name), res_users u
WHERE u.login = 'admin' ON CONFLICT (code) DO NOTHING;

INSERT INTO mrp_routing_workcenter (template_id, name, op_code, sequence, workcenter_id, time_mode, create_uid, write_uid)
SELECT t.id, v.name, v.op_code, v.seq, w.id, 'activities', u.id, u.id
FROM (VALUES
  ('SYS-PRESHOP', 'BU 1 · Tack W+F',           'OP-000', 0,  'WC-HBEAM'),
  ('SYS-PRESHOP', 'BU 2 · SAW',                'OP-001', 1,  'WC-HBEAM'),
  ('SYS-PRESHOP', 'BU 3 · Flange straightening','OP-002', 2,  'WC-STRAIGHTEN'),
  ('SYS-PRESHOP', 'BU 4 · End cut',            'OP-003', 3,  'WC-CUT-SAW'),
  ('SYS-PRESHOP', 'BU 5 · QC',                 'OP-004', 4,  'WC-HBEAM'),
  ('RT-PPE2EP2',  'Fit-up',                    'OP-010', 10, 'WC-FIT-WELD')
) v(tpl, name, op_code, seq, wc)
JOIN routing_template t ON t.code = v.tpl
JOIN mrp_workcenter w ON w.code = v.wc
CROSS JOIN (SELECT id FROM res_users WHERE login = 'admin') u
WHERE NOT EXISTS (SELECT 1 FROM mrp_routing_workcenter o WHERE o.template_id = t.id AND (o.op_code = v.op_code OR o.sequence = v.seq));

-- ---------- project, zone, BU assembly H-1 (PRE_SHOP dispatch) ----------
-- H-1 x2 sets: web W-1 PL16*400 L6000 x1/set, flange F-1 PL20*200 L6000 x2/set, stiffener S-1 PL16*150 L380 x2/set.
-- Geometry suggestion: W-1 + F-1 are the long plates (>= 85% of 6000), W-1 is the only 1/set -> WEB, F-1 -> FLANGE (2/set), S-1 stays FIT.
DO $$
DECLARE uid int; pid int; z1 int; d1 int; a1 int; pw int; pf int; ps int; up int; n1 int; n2 int; n3 int; mo int; rt_pre int; rt_fit int;
BEGIN
  SELECT id INTO uid FROM res_users WHERE login = 'admin';
  INSERT INTO project (project_code, name, state, create_uid, write_uid) VALUES ('PPE2EP2', 'Part Production P2 E2E', 'active', uid, uid) RETURNING id INTO pid;
  INSERT INTO project_zone (project_id, code, label, erection_sequence) VALUES (pid, 'Z1', 'Zone 1', 1) RETURNING id INTO z1;
  INSERT INTO bom_dispatch (project_id, zone_id, status, source, create_uid, write_uid) VALUES (pid, z1, 'ready', 'PRE_SHOP', uid, uid) RETURNING id INTO d1;
  INSERT INTO bom_assembly (dispatch_id, assembly_mark, name, qty, create_uid, write_uid) VALUES (d1, 'H-1', 'H beam 1', 2, uid, uid) RETURNING id INTO a1;
  INSERT INTO bom_part (dispatch_id, part_mark, profile, grade, qty, length_mm, create_uid, write_uid) VALUES (d1, 'W-1', 'PL16*400', 'SS400', 2, 6000, uid, uid) RETURNING id INTO pw;
  INSERT INTO bom_part (dispatch_id, part_mark, profile, grade, qty, length_mm, create_uid, write_uid) VALUES (d1, 'F-1', 'PL20*200', 'SS400', 4, 6000, uid, uid) RETURNING id INTO pf;
  INSERT INTO bom_part (dispatch_id, part_mark, profile, grade, qty, length_mm, create_uid, write_uid) VALUES (d1, 'S-1', 'PL16*150', 'SS400', 4, 380, uid, uid) RETURNING id INTO ps;
  INSERT INTO bom_assembly_part (assembly_id, part_id, qty, create_uid) VALUES (a1, pw, 1, uid), (a1, pf, 2, uid), (a1, ps, 2, uid);

  -- ---------- PLATE cutting plan: N1 web plate (leaves a 1000 x 1524 remnant), N2 two flange plates,
-- N3 stiffeners cut from THAT remnant (16 mm, 1524 x 1000; 5 pieces nested, 4 needed) so the heat trace has a remnant leg ----------
  INSERT INTO cutting_plan_upload (file_id, project_id, zone_id, version, revision, raw_response, plan_type, create_uid)
  VALUES ('PPE2EP2-PLATE-1', pid, z1, '1', '0', '{}'::jsonb, 'PLATE', uid) RETURNING id INTO up;
  INSERT INTO cutting_plan_nesting (upload_id, cuttingplan_number, nc_file, count, quality, thick_mm, width_mm, length_mm, weight_kg, nesting_percent, technology)
  VALUES (up, 'PPE2EP2-N1', 'N1.nc', 1, 'SS400', 16, 1524, 6096, 1167.0, 55.0, 'Plasma [PlainCuttingUnit]') RETURNING id INTO n1;
  INSERT INTO cutting_plan_nesting (upload_id, cuttingplan_number, nc_file, count, quality, thick_mm, width_mm, length_mm, weight_kg, nesting_percent, technology)
  VALUES (up, 'PPE2EP2-N2', 'N2.nc', 2, 'SS400', 20, 1524, 6096, 1458.0, 52.0, 'Plasma [PlainCuttingUnit]') RETURNING id INTO n2;
  INSERT INTO cutting_plan_nesting (upload_id, cuttingplan_number, nc_file, count, quality, thick_mm, width_mm, length_mm, weight_kg, nesting_percent, technology)
  VALUES (up, 'PPE2EP2-N3', 'N3.nc', 1, 'SS400', 16, 1524, 1000, 191.4, 60.0, 'Plasma [PlainCuttingUnit]') RETURNING id INTO n3;
  INSERT INTO cutting_plan_order_part (upload_id, nesting_id, cuttingplan_number, tag_part, order_number, project_code, nested, ordered, drawing_part_no_version_no, length_mm, width_mm, weight_kg) VALUES
    (up, n1, 'PPE2EP2-N1', 1, 'PPE2EP2-1', 'PPE2EP2', 2, 2, 'W-1', 6000, 400, 301.4),
    (up, n2, 'PPE2EP2-N2', 1, 'PPE2EP2-1', 'PPE2EP2', 2, 4, 'F-1', 6000, 200, 188.4),
    (up, n3, 'PPE2EP2-N3', 1, 'PPE2EP2-1', 'PPE2EP2', 5, 4, 'S-1', 380, 150, 4.5);
  INSERT INTO cutting_plan_remnant (upload_id, nesting_id, cuttingplan_number, plate_number, length_mm, width_mm, count)
  VALUES (up, n1, 'PPE2EP2-N1', 'R-N1', 1000, 1524, 1);

  -- ---------- PRE_SHOP MO: 5 SYS-PRESHOP (BU) ops + 1 own fit-up op; WOs per op ----------
  SELECT id INTO rt_pre FROM routing_template WHERE code = 'SYS-PRESHOP';
  SELECT id INTO rt_fit FROM routing_template WHERE code = 'RT-PPE2EP2';
  INSERT INTO manufacturing_order (mo_code, shop_type, has_preshop_op, routing_template_id, status, project_id, zone_id, create_uid, write_uid, write_date)
  VALUES ('MO-PPE2EP2', 'PRE_SHOP', true, rt_fit, 'CONFIRMED', pid, z1, uid, uid, now()) RETURNING id INTO mo;
  INSERT INTO mo_assembly_line (mo_id, bom_assembly_id, qty) VALUES (mo, a1, 2);

  -- wo_code, op_code, qty_planned
  INSERT INTO work_order (wo_code, mo_id, source_routing_op_id, sequence, work_center_id, expected_duration_min, setup_time_min, created_by, updated_at, team_headcount)
  SELECT v.wo_code, mo, o.id, o.sequence, o.workcenter_id, 60, 0, 'seed', now(), 1
  FROM (VALUES
    ('WO-P2E-A', 'OP-000'), ('WO-P2E-B', 'OP-000'), ('WO-P2E-D', 'OP-000'), ('WO-P2E-E', 'OP-000'),
    ('WO-P2E-F', 'OP-004'), ('WO-P2E-G', 'OP-010')
  ) v(wo_code, op_code)
  JOIN mrp_routing_workcenter o ON o.op_code = v.op_code AND o.template_id IN (rt_pre, rt_fit);
  INSERT INTO work_order_mark (work_order_id, bom_assembly_id, bom_dispatch_id_snapshot, qty_planned, created_by)
  SELECT w.id, a1, d1, CASE WHEN w.wo_code = 'WO-P2E-G' THEN 2 ELSE 1 END, 'seed' FROM work_order w WHERE w.mo_id = mo;
END $$;
COMMIT;
