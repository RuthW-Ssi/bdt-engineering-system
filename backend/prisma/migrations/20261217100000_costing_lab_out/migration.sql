INSERT INTO "cost_element" ("code", "name", "category", "is_erection", "seq") VALUES
  ('LAB-OUT', 'ค่าแรง outsource ผ่านบริษัทจัดหาแรงงาน', 'LABOR', false, 75)
ON CONFLICT ("code") DO NOTHING;
