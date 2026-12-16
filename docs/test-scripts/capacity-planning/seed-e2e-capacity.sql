-- Capacity Planning end-to-end seed (LOCAL DB ONLY — never run against QA/production).
-- Users admin / cpl_* (password BdtDev2026!) and their grants; removes every scenario of the test plant TST (and its change log)
-- so the BIF master plan is never touched. CAP-* rates are NOT seeded here: run `pnpm seed:capacity-rates --approve` once.
-- psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/test-scripts/capacity-planning/seed-e2e-capacity.sql
BEGIN;
INSERT INTO res_users (login, name, password, role, write_date)
VALUES ('admin', 'Admin', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'admin', now())
ON CONFLICT (login) DO NOTHING;
INSERT INTO res_users (login, name, password, role, write_date) VALUES
  ('cpl_planner', 'CPL Planner (view/create/update + costs:view, no delete)', '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'planning', now()),
  ('cpl_lead',    'CPL Lead (all actions incl. approve)',                     '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'planning', now()),
  ('cpl_viewer',  'CPL Viewer (view only, no costs:view)',                    '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now()),
  ('cpl_none',    'CPL None (no capacity-planning grant)',                    '$2b$10$51GqatbcxoK9p6lbnWF6P.shhjx3CQCVROLmLWe3Um15IWYUfm3Em', 'production', now())
ON CONFLICT (login) DO NOTHING;
DELETE FROM user_module_permission WHERE user_id IN (SELECT id FROM res_users WHERE login LIKE 'cpl\_%');
INSERT INTO user_module_permission (user_id, module, can_view, can_create, can_update, can_delete)
SELECT u.id, v.module, v.v, v.c, v.u, v.d FROM res_users u JOIN (VALUES
  ('cpl_planner', 'capacity-planning', true, true,  true,  false),
  ('cpl_planner', 'costs',             true, false, false, false),
  ('cpl_lead',    'capacity-planning', true, true,  true,  true),
  ('cpl_lead',    'costs',             true, false, false, false),
  ('cpl_viewer',  'capacity-planning', true, false, false, false),
  ('cpl_none',    'costs',             true, false, false, false)
) v(login, module, v, c, u, d) ON u.login = v.login;

DELETE FROM cutting_plan_change WHERE entity IN ('CAP_SCN', 'CAP_LINE', 'CAP_CAP', 'CAP_DEC')
  AND entity_id IN (SELECT id FROM cap_scenario WHERE plant = 'TST');
DELETE FROM cap_scenario WHERE plant = 'TST';   -- cascades lines, capacity, decisions
UPDATE cost_rate SET value = 76554 WHERE rate_code = 'CAP-THBT-PEB' AND version = 1;   -- undo a run that died mid rate-change check
COMMIT;
