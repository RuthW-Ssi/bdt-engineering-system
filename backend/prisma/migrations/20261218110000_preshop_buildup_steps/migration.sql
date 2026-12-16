-- Part Production P2 (2026-12-18): the build-up (BU) order = the SYS-PRESHOP operations inside a PRE_SHOP MO, widened
-- from 1 to 5 steps. Data only, idempotent (every statement checks what exists), no-op on an empty DB (no SYS-PRESHOP
-- template — pattern 20261007100000_mo_shop_type). The existing seq-0 op (prod id 122, OP-000) keeps its id and its
-- WOs and is only renamed; 4 ops are added at seq 1..4 (all < 10, so they sort before every routing op), each linked to
-- a new system operation template (status 'system' keeps them out of the Operation Library, like OP-000-PRESHOP).
-- Work center by code, falling back to WC-HBEAM, then to the seq-0 op's own work center. Op type by key (null if absent).
-- Plan: part-production/p2-dev-plan.md §2 "preshop_buildup_steps".
-- Rollback (removes only added ops that no WO uses):
--   DELETE FROM "mrp_routing_workcenter" o USING "routing_template" t
--    WHERE o."template_id" = t."id" AND t."code" = 'SYS-PRESHOP' AND o."op_code" IN ('OP-001','OP-002','OP-003','OP-004')
--      AND NOT EXISTS (SELECT 1 FROM "work_order" w WHERE w."source_routing_op_id" = o."id");
--   DELETE FROM "operation_template" ot WHERE ot."op_code" IN ('OP-001-PRESHOP','OP-002-PRESHOP','OP-003-PRESHOP','OP-004-PRESHOP')
--      AND NOT EXISTS (SELECT 1 FROM "mrp_routing_workcenter" o WHERE o."operation_template_id" = ot."id");
--   UPDATE "mrp_routing_workcenter" o SET "name" = 'Build-up(Pre-Shop)' FROM "routing_template" t
--    WHERE o."template_id" = t."id" AND t."code" = 'SYS-PRESHOP' AND o."sequence" = 0;
--   UPDATE "operation_template" SET "name" = 'Build-up(Pre-Shop)' WHERE "op_code" = 'OP-000-PRESHOP';

-- Seq-0 op (and its operation template) renamed; id, op code, work center and WOs unchanged.
UPDATE "mrp_routing_workcenter" o
SET "name" = 'BU 1 · Tack W+F', "write_date" = CURRENT_TIMESTAMP
FROM "routing_template" t
WHERE o."template_id" = t."id" AND t."code" = 'SYS-PRESHOP' AND o."sequence" = 0
  AND o."name" IS DISTINCT FROM 'BU 1 · Tack W+F';

UPDATE "operation_template"
SET "name" = 'BU 1 · Tack W+F', "write_date" = CURRENT_TIMESTAMP
WHERE "op_code" = 'OP-000-PRESHOP' AND "name" IS DISTINCT FROM 'BU 1 · Tack W+F';

-- System operation templates for steps 2..5 (only where SYS-PRESHOP's seq-0 op exists).
WITH s ("seq", "op_code", "tpl_code", "name", "wc_code", "op_type_key", "icon") AS (VALUES
    (1, 'OP-001', 'OP-001-PRESHOP', 'BU 2 · SAW',                  'WC-HBEAM',      'weld',       'flame'),
    (2, 'OP-002', 'OP-002-PRESHOP', 'BU 3 · Flange straightening', 'WC-STRAIGHTEN', 'straighten', 'ruler'),
    (3, 'OP-003', 'OP-003-PRESHOP', 'BU 4 · End cut',              'WC-CUT-SAW',    'cut',        'scissors'),
    (4, 'OP-004', 'OP-004-PRESHOP', 'BU 5 · QC',                   'WC-HBEAM',      'inspect',    'clipboard-check')
)
INSERT INTO "operation_template" ("op_code", "name", "op_type_id", "icon", "workcenter_id", "time_mode", "status", "create_uid", "write_uid")
SELECT s."tpl_code", s."name",
       (SELECT "id" FROM "mrp_op_type" WHERE "key" = s."op_type_key"),
       s."icon",
       COALESCE((SELECT "id" FROM "mrp_workcenter" WHERE "code" = s."wc_code"),
                (SELECT "id" FROM "mrp_workcenter" WHERE "code" = 'WC-HBEAM'),
                o0."workcenter_id"),
       'by_activities', 'system', o0."create_uid", o0."create_uid"
FROM s
JOIN "routing_template" t ON t."code" = 'SYS-PRESHOP'
JOIN "mrp_routing_workcenter" o0 ON o0."template_id" = t."id" AND o0."sequence" = 0
WHERE NOT EXISTS (SELECT 1 FROM "operation_template" ot WHERE ot."op_code" = s."tpl_code");

-- Routing ops seq 1..4 on SYS-PRESHOP, linked to those templates (skipped when the op code or the sequence is taken).
WITH s ("seq", "op_code", "tpl_code", "name", "wc_code", "op_type_key", "icon") AS (VALUES
    (1, 'OP-001', 'OP-001-PRESHOP', 'BU 2 · SAW',                  'WC-HBEAM',      'weld',       'flame'),
    (2, 'OP-002', 'OP-002-PRESHOP', 'BU 3 · Flange straightening', 'WC-STRAIGHTEN', 'straighten', 'ruler'),
    (3, 'OP-003', 'OP-003-PRESHOP', 'BU 4 · End cut',              'WC-CUT-SAW',    'cut',        'scissors'),
    (4, 'OP-004', 'OP-004-PRESHOP', 'BU 5 · QC',                   'WC-HBEAM',      'inspect',    'clipboard-check')
)
INSERT INTO "mrp_routing_workcenter" ("template_id", "name", "op_code", "sequence", "workcenter_id", "time_mode",
                                      "op_type_id", "operation_template_id", "activities_snapshot", "create_uid", "write_uid")
SELECT t."id", s."name", s."op_code", s."seq", ot."workcenter_id", 'activities',
       ot."op_type_id", ot."id", '[]'::jsonb, o0."create_uid", o0."create_uid"
FROM s
JOIN "routing_template" t ON t."code" = 'SYS-PRESHOP'
JOIN "mrp_routing_workcenter" o0 ON o0."template_id" = t."id" AND o0."sequence" = 0
JOIN "operation_template" ot ON ot."op_code" = s."tpl_code"
WHERE NOT EXISTS (SELECT 1 FROM "mrp_routing_workcenter" o
                  WHERE o."template_id" = t."id" AND (o."op_code" = s."op_code" OR o."sequence" = s."seq"));
