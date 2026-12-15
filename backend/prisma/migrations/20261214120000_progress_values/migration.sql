-- Progress stages, slice B (2026-12-14, wiki project-progress-stages-plan): move the old fixed values onto stages / phases.
-- 1. pcs / kg values into bom_assembly_stage_progress   2. dates into bom_assembly_phase_date
-- 3. History field names   4. verify (abort on mismatch) + NOTICEs.
-- bom_assembly_progress is left as it is (unused, dropped later).

-- 1a. loaded_pcs → the project's "Loaded" stage; erected_pcs → "Erected". Raw values (rollups clamp).
INSERT INTO "bom_assembly_stage_progress" ("assembly_id", "stage_id", "pct", "pcs", "write_uid", "write_date")
SELECT bp."assembly_id", s."id", 0, bp."loaded_pcs", bp."write_uid", bp."write_date"
FROM "bom_assembly_progress" bp
JOIN "bom_assembly" a ON a."id" = bp."assembly_id"
JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
JOIN "project_fab_stage" s ON s."project_id" = d."project_id" AND s."legacy_key" = 'loaded_pcs'
WHERE bp."loaded_pcs" > 0
ON CONFLICT DO NOTHING;

INSERT INTO "bom_assembly_stage_progress" ("assembly_id", "stage_id", "pct", "pcs", "write_uid", "write_date")
SELECT bp."assembly_id", s."id", 0, bp."erected_pcs", bp."write_uid", bp."write_date"
FROM "bom_assembly_progress" bp
JOIN "bom_assembly" a ON a."id" = bp."assembly_id"
JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
JOIN "project_fab_stage" s ON s."project_id" = d."project_id" AND s."legacy_key" = 'erected_pcs'
WHERE bp."erected_pcs" > 0
ON CONFLICT DO NOTHING;

-- 1b. Paid → the mark's weight in kg; Not Disbursed / Disbursed → no row (0 kg).
-- A Paid mark with no weight gets no row either (counted in a NOTICE below).
INSERT INTO "bom_assembly_stage_progress" ("assembly_id", "stage_id", "pct", "kg", "write_uid", "write_date")
SELECT bp."assembly_id", s."id", 0, a."weight_kg", bp."write_uid", bp."write_date"
FROM "bom_assembly_progress" bp
JOIN "bom_assembly" a ON a."id" = bp."assembly_id"
JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
JOIN "project_fab_stage" s ON s."project_id" = d."project_id" AND s."legacy_key" = 'payment_status'
WHERE bp."payment_status" = 'Paid' AND a."weight_kg" > 0
ON CONFLICT DO NOTHING;

-- 2. Dates: one row per mark × phase when either date of the pair is set.
INSERT INTO "bom_assembly_phase_date" ("assembly_id", "phase_id", "plan_date", "actual_date", "write_uid", "write_date")
SELECT bp."assembly_id", ph."id", v."plan_date", v."actual_date", bp."write_uid", bp."write_date"
FROM "bom_assembly_progress" bp
JOIN "bom_assembly" a ON a."id" = bp."assembly_id"
JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
CROSS JOIN LATERAL (VALUES
  ('fabrication', bp."fab_plan_finish_date", bp."fab_actual_finish_date"),
  ('transport', bp."plan_load_date", bp."actual_load_date"),
  ('erection', bp."erection_plan_finish_date", bp."erection_actual_finish_date")) v("key", "plan_date", "actual_date")
JOIN "project_progress_phase" ph ON ph."project_id" = d."project_id" AND ph."legacy_key" = v."key"
WHERE v."plan_date" IS NOT NULL OR v."actual_date" IS NOT NULL
ON CONFLICT DO NOTHING;

-- 3. History entries now name the stage / phase. payment_status entries stay as they are
-- (old text; History labels them "Material Payment (old status)").
UPDATE "progress_change_entry" e SET "field" = 'stage:' || s."id"
FROM "bom_assembly" a, "bom_dispatch" d, "project_fab_stage" s
WHERE a."id" = e."assembly_id" AND d."id" = a."dispatch_id" AND s."project_id" = d."project_id"
  AND ((e."field" = 'loaded_pcs' AND s."legacy_key" = 'loaded_pcs') OR (e."field" = 'erected_pcs' AND s."legacy_key" = 'erected_pcs'));

UPDATE "progress_change_entry" e SET "field" = 'phase:' || ph."id" || ':' || m."which"
FROM "bom_assembly" a, "bom_dispatch" d, "project_progress_phase" ph,
  (VALUES
    ('fab_plan_finish_date', 'fabrication', 'plan'), ('fab_actual_finish_date', 'fabrication', 'actual'),
    ('plan_load_date', 'transport', 'plan'), ('actual_load_date', 'transport', 'actual'),
    ('erection_plan_finish_date', 'erection', 'plan'), ('erection_actual_finish_date', 'erection', 'actual')) m("field", "key", "which")
WHERE a."id" = e."assembly_id" AND d."id" = a."dispatch_id" AND ph."project_id" = d."project_id"
  AND e."field" = m."field" AND ph."legacy_key" = m."key";

-- 4. Verify. Per-mark old vs new values, then the four phase rollups per project and per zone.
CREATE TEMP TABLE "_m2_marks" AS
SELECT a."id" AS assembly_id, d."project_id", d."zone_id", (d."source" = 'BIM_PLACEHOLDER') AS is_placeholder,
  COALESCE(a."weight_kg", 0)::numeric AS w,
  GREATEST(1, COALESCE(ROUND(a."qty")::int, 1)) AS q,
  COALESCE(bp."loaded_pcs", 0) AS loaded_old, COALESCE(bp."erected_pcs", 0) AS erected_old,
  (COALESCE(bp."payment_status", 'Not Disbursed') = 'Paid') AS paid_old,
  COALESCE(spl."pcs", 0) AS loaded_new, COALESCE(spe."pcs", 0) AS erected_new, COALESCE(spp."kg", 0) AS kg_new,
  COALESCE((SELECT SUM(s."weight" * COALESCE(sp."pct", 0)) FROM "project_fab_stage" s
    JOIN "project_progress_phase" fp ON fp."id" = s."phase_id" AND fp."legacy_key" = 'fabrication'
    LEFT JOIN "bom_assembly_stage_progress" sp ON sp."stage_id" = s."id" AND sp."assembly_id" = a."id"
    WHERE s."project_id" = d."project_id" AND s."active"), 0) AS fab10000
FROM "bom_assembly" a
JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
LEFT JOIN "bom_assembly_progress" bp ON bp."assembly_id" = a."id"
LEFT JOIN "project_fab_stage" sl ON sl."project_id" = d."project_id" AND sl."legacy_key" = 'loaded_pcs'
LEFT JOIN "bom_assembly_stage_progress" spl ON spl."assembly_id" = a."id" AND spl."stage_id" = sl."id"
LEFT JOIN "project_fab_stage" se ON se."project_id" = d."project_id" AND se."legacy_key" = 'erected_pcs'
LEFT JOIN "bom_assembly_stage_progress" spe ON spe."assembly_id" = a."id" AND spe."stage_id" = se."id"
LEFT JOIN "project_fab_stage" sp0 ON sp0."project_id" = d."project_id" AND sp0."legacy_key" = 'payment_status'
LEFT JOIN "bom_assembly_stage_progress" spp ON spp."assembly_id" = a."id" AND spp."stage_id" = sp0."id"
WHERE a."status" = 'ACTIVE';

DO $$
DECLARE n INTEGER; r RECORD;
BEGIN
  SELECT count(*) INTO n FROM "bom_assembly_progress" WHERE "payment_status" NOT IN ('Not Disbursed', 'Disbursed', 'Paid');
  IF n > 0 THEN RAISE EXCEPTION 'progress values: % row(s) with an unknown payment_status', n; END IF;

  -- per assembly: pcs equal
  SELECT count(*) INTO n FROM "bom_assembly_progress" bp
    JOIN "bom_assembly" a ON a."id" = bp."assembly_id" JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
    JOIN "project_fab_stage" sl ON sl."project_id" = d."project_id" AND sl."legacy_key" = 'loaded_pcs'
    JOIN "project_fab_stage" se ON se."project_id" = d."project_id" AND se."legacy_key" = 'erected_pcs'
    LEFT JOIN "bom_assembly_stage_progress" spl ON spl."assembly_id" = bp."assembly_id" AND spl."stage_id" = sl."id"
    LEFT JOIN "bom_assembly_stage_progress" spe ON spe."assembly_id" = bp."assembly_id" AND spe."stage_id" = se."id"
    WHERE COALESCE(spl."pcs", 0) <> bp."loaded_pcs" OR COALESCE(spe."pcs", 0) <> bp."erected_pcs";
  IF n > 0 THEN RAISE EXCEPTION 'progress values: % mark(s) whose loaded / erected pcs differ after the move', n; END IF;

  -- per assembly: the 6 dates equal their phase_date column
  SELECT count(*) INTO n FROM "bom_assembly_progress" bp
    JOIN "bom_assembly" a ON a."id" = bp."assembly_id" JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
    CROSS JOIN LATERAL (VALUES
      ('fabrication', bp."fab_plan_finish_date", bp."fab_actual_finish_date"),
      ('transport', bp."plan_load_date", bp."actual_load_date"),
      ('erection', bp."erection_plan_finish_date", bp."erection_actual_finish_date")) v("key", "plan_date", "actual_date")
    JOIN "project_progress_phase" ph ON ph."project_id" = d."project_id" AND ph."legacy_key" = v."key"
    LEFT JOIN "bom_assembly_phase_date" pd ON pd."assembly_id" = bp."assembly_id" AND pd."phase_id" = ph."id"
    WHERE pd."plan_date" IS DISTINCT FROM v."plan_date" OR pd."actual_date" IS DISTINCT FROM v."actual_date";
  IF n > 0 THEN RAISE EXCEPTION 'progress values: % mark/phase pair(s) whose dates differ after the move', n; END IF;

  -- per assembly with weight: (Paid ? 100 : 0) = least(kg, w) / w × 100
  SELECT count(*) INTO n FROM "bom_assembly_progress" bp
    JOIN "bom_assembly" a ON a."id" = bp."assembly_id" JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
    JOIN "project_fab_stage" s ON s."project_id" = d."project_id" AND s."legacy_key" = 'payment_status'
    LEFT JOIN "bom_assembly_stage_progress" sp ON sp."assembly_id" = bp."assembly_id" AND sp."stage_id" = s."id"
    WHERE a."weight_kg" > 0
      AND ABS((CASE WHEN bp."payment_status" = 'Paid' THEN 100 ELSE 0 END) - LEAST(COALESCE(sp."kg", 0), a."weight_kg") / a."weight_kg" * 100) > 0.005;
  IF n > 0 THEN RAISE EXCEPTION 'progress values: % mark(s) whose paid %% differs after the move', n; END IF;

  -- new row counts = non-zero / non-null sources
  SELECT (SELECT count(*) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."legacy_key" = 'loaded_pcs' AND sp."pcs" IS NOT NULL)
       - (SELECT count(*) FROM "bom_assembly_progress" WHERE "loaded_pcs" > 0) INTO n;
  IF n <> 0 THEN RAISE EXCEPTION 'progress values: loaded rows differ by %', n; END IF;
  SELECT (SELECT count(*) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."legacy_key" = 'erected_pcs' AND sp."pcs" IS NOT NULL)
       - (SELECT count(*) FROM "bom_assembly_progress" WHERE "erected_pcs" > 0) INTO n;
  IF n <> 0 THEN RAISE EXCEPTION 'progress values: erected rows differ by %', n; END IF;
  SELECT (SELECT count(*) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."legacy_key" = 'payment_status' AND sp."kg" IS NOT NULL)
       - (SELECT count(*) FROM "bom_assembly_progress" bp JOIN "bom_assembly" a ON a."id" = bp."assembly_id" WHERE bp."payment_status" = 'Paid' AND a."weight_kg" > 0) INTO n;
  IF n <> 0 THEN RAISE EXCEPTION 'progress values: paid rows differ by %', n; END IF;
  SELECT (SELECT count(*) FROM "bom_assembly_phase_date")
       - (SELECT count(*) FROM "bom_assembly_progress" WHERE "fab_plan_finish_date" IS NOT NULL OR "fab_actual_finish_date" IS NOT NULL)
       - (SELECT count(*) FROM "bom_assembly_progress" WHERE "plan_load_date" IS NOT NULL OR "actual_load_date" IS NOT NULL)
       - (SELECT count(*) FROM "bom_assembly_progress" WHERE "erection_plan_finish_date" IS NOT NULL OR "erection_actual_finish_date" IS NOT NULL) INTO n;
  IF n <> 0 THEN RAISE EXCEPTION 'progress values: date rows differ by %', n; END IF;

  -- no history entry left with one of the 8 old non-payment names
  SELECT count(*) INTO n FROM "progress_change_entry" WHERE "field" IN (
    'loaded_pcs', 'erected_pcs', 'fab_plan_finish_date', 'fab_actual_finish_date', 'plan_load_date', 'actual_load_date',
    'erection_plan_finish_date', 'erection_actual_finish_date');
  IF n > 0 THEN RAISE EXCEPTION 'progress values: % history entr(ies) still carry an old field name', n; END IF;

  -- the four phase rollups, old formula vs new formula, per project (no BIM placeholder) and per zone, 2dp
  SELECT count(*) INTO n FROM (
    SELECT project_id, NULL::int AS zone_id, SUM(q) AS sq, SUM(w) AS sw,
      SUM(LEAST(q, loaded_old)) AS lo, SUM(LEAST(q, loaded_new)) AS ln,
      SUM(LEAST(q, erected_old)) AS eo, SUM(LEAST(q, erected_new)) AS en,
      SUM(w * CASE WHEN paid_old THEN 100 ELSE 0 END) AS po,
      SUM(w * CASE WHEN w > 0 THEN LEAST(kg_new, w) / w * 100 ELSE 0 END) AS pn,
      SUM(w * fab10000) AS fo, SUM(w * fab10000) AS fnew
    FROM "_m2_marks" WHERE NOT is_placeholder GROUP BY project_id
    UNION ALL
    SELECT project_id, zone_id, SUM(q), SUM(w),
      SUM(LEAST(q, loaded_old)), SUM(LEAST(q, loaded_new)), SUM(LEAST(q, erected_old)), SUM(LEAST(q, erected_new)),
      SUM(w * CASE WHEN paid_old THEN 100 ELSE 0 END), SUM(w * CASE WHEN w > 0 THEN LEAST(kg_new, w) / w * 100 ELSE 0 END),
      SUM(w * fab10000), SUM(w * fab10000)
    FROM "_m2_marks" GROUP BY project_id, zone_id
  ) g
  WHERE ROUND(100.0 * lo / NULLIF(sq, 0), 2) IS DISTINCT FROM ROUND(100.0 * ln / NULLIF(sq, 0), 2)
     OR ROUND(100.0 * eo / NULLIF(sq, 0), 2) IS DISTINCT FROM ROUND(100.0 * en / NULLIF(sq, 0), 2)
     OR ROUND(po / NULLIF(sw, 0), 2) IS DISTINCT FROM ROUND(pn / NULLIF(sw, 0), 2)
     OR ROUND(fo / NULLIF(sw, 0) / 100, 2) IS DISTINCT FROM ROUND(fnew / NULLIF(sw, 0) / 100, 2);
  IF n > 0 THEN RAISE EXCEPTION 'progress values: % project/zone rollup(s) differ between the old and the new formula', n; END IF;

  -- NOTICE (a): Paid marks with no weight → 0 kg now.
  SELECT count(*) INTO n FROM "bom_assembly_progress" bp JOIN "bom_assembly" a ON a."id" = bp."assembly_id"
    WHERE bp."payment_status" = 'Paid' AND COALESCE(a."weight_kg", 0) <= 0;
  RAISE NOTICE 'M2 (a): % Paid mark(s) with no weight become 0 kg (of those, % ACTIVE)', n,
    (SELECT count(*) FROM "bom_assembly_progress" bp JOIN "bom_assembly" a ON a."id" = bp."assembly_id"
      WHERE bp."payment_status" = 'Paid' AND COALESCE(a."weight_kg", 0) <= 0 AND a."status" = 'ACTIVE');

  -- NOTICE (b): "Done" per project — old = erected all pieces; new = every phase at 100%.
  FOR r IN
    SELECT p."project_code" AS code,
      COUNT(*) FILTER (WHERE m.erected_old >= m.q) AS done_old,
      COUNT(*) FILTER (WHERE m.fab10000 >= 10000 AND m.loaded_new >= m.q AND m.erected_new >= m.q AND m.w > 0 AND m.kg_new >= m.w) AS done_new
    FROM "_m2_marks" m JOIN "project" p ON p."id" = m.project_id
    WHERE NOT m.is_placeholder GROUP BY p."project_code" ORDER BY p."project_code"
  LOOP
    IF r.done_old > 0 OR r.done_new > 0 THEN
      RAISE NOTICE 'M2 (b): project % Done old=% new=%', r.code, r.done_old, r.done_new;
    END IF;
  END LOOP;
END $$;

DROP TABLE "_m2_marks";
