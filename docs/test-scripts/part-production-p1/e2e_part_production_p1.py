#!/usr/bin/env python3
"""Part Production P1 end-to-end over HTTP (LOCAL backend + LOCAL DB only).

Prereq: seed-e2e.sql loaded, backend running. Usage:
  python3 -I e2e_part_production_p1.py [--base http://localhost:3100/api/v1] [--out results.json]
Prints one line per check and writes the results JSON (used to fill the test report). Exit code 1 if any check fails.
"""
import argparse, io, json, os, subprocess, sys
import requests
from openpyxl import Workbook

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3100/api/v1')
ap.add_argument('--out', default='/tmp/pp-e2e-results.json')
ap.add_argument('--psql', default='psql -h /tmp -p 5433 -U postgres -d bdt -Atc')
args = ap.parse_args()
B = args.base
results = []


def check(step, name, expected, actual):
    ok = expected == actual
    results.append({'step': step, 'check': name, 'expected': expected, 'actual': actual, 'pass': ok})
    print(f"{'PASS' if ok else 'FAIL'}  [{step}] {name}: expected={expected!r} actual={actual!r}")
    return ok


def sql(q):
    return subprocess.run(args.psql.split() + [q], capture_output=True, text=True, check=True).stdout.strip()


def login(user):
    r = requests.post(f'{B}/auth/login', json={'login': user, 'password': 'BdtDev2026!'})
    r.raise_for_status()
    return {'Authorization': 'Bearer ' + r.json()['access_token']}


H = login('admin')
HV = login('pp_viewer')
get = lambda p, h=H, **kw: requests.get(B + p, headers=h, **kw)
post = lambda p, body=None, h=H, **kw: requests.post(B + p, headers=h, json=body, **kw)

PROJECT_ID = int(sql("select id from project where project_code='PPE2E'"))
UPLOAD_ID = int(sql("select id from cutting_plan_upload where file_id='PPE2E-PLATE-1'"))
ZONE2 = int(sql(f"select id from project_zone where project_id={PROJECT_ID} and code='Z2'"))


def xlsx(rows):
    wb = Workbook(); ws = wb.active; ws.title = 'Plates'
    ws.append(['source_plate_no', 'source_type', 'grade', 'thick_mm', 'width_mm', 'length_mm', 'weight_kg', 'heat_no', 'coil_no',
               'production_lot', 'mill_cert_no', 'supplier', 'grn_ref', 'location', 'remark'])
    for r in rows: ws.append(r)
    buf = io.BytesIO(); wb.save(buf); return buf.getvalue()


GOOD = [
    ['SC-E2E-001', 'MILL_PLATE', 'SS400', 12, 1524, 3048, None, 'H-E2E-1', None, None, 'MC-1', 'SSI', 'GRN-E2E-1', None, None],
    ['SC-E2E-002', 'MILL_PLATE', 'SM490', 12, 1524, 6096, None, 'H-E2E-2', None, None, 'MC-2', 'SSI', 'GRN-E2E-2', None, None],
    ['SC-E2E-003', 'COIL_CUT', 'SS400', 9, 1524, 6096, None, 'H-E2E-3', 'C-E2E-3', None, 'MC-3', 'SSI', 'GRN-E2E-3', None, None],
]
BAD = GOOD[:1] + [['SC-E2E-009', 'MILL_PLATE', None, 12, 1524, 3048, None, 'H9', None, None, None, None, None, None, None]]


def imp(data, dry, name='pp-e2e-plates.xlsx', h=H):
    return requests.post(f'{B}/part-production/plates/import', headers=h,
                         files={'file': (name, data, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')},
                         data={'dry_run': 'true' if dry else 'false'})

# ---------------- 1. plate import ----------------
r = get('/part-production/plates/template'); check('1 import', 'template xlsx 200', 200, r.status_code)
r = imp(xlsx(BAD), True).json()
check('1 import', 'bad file dry run: ok', False, r['ok'])
check('1 import', 'bad file dry run: error rows', [3], [e['row'] for e in r['errors']])
r = imp(xlsx(BAD), False); check('1 import', 'bad file commit -> 400', 400, r.status_code)
r = imp(xlsx(GOOD), True).json()
check('1 import', 'dry run: ok / created_count', (True, 3), (r['ok'], r['created_count']))
check('1 import', 'dry run writes nothing', '0', sql("select count(*) from pp_plate where source_plate_no like 'SC-E2E-%'"))
r = imp(xlsx(GOOD), True, h=HV); check('1 import', 'viewer cannot import (403)', 403, r.status_code)
r = imp(xlsx(GOOD), False).json()
check('1 import', 'commit: created/updated/skipped', (3, 0, 0), (r['created_count'], r['updated_count'], r['skipped_count']))
check('1 import', 'commit: import_id set', True, isinstance(r['import_id'], int))
r = imp(xlsx(GOOD), True).json()
check('1 import', 're-import dry run: unchanged 3', (0, 0, 3), (r['created_count'], r['updated_count'], r['unchanged_count']))
plates = {p['source_plate_no']: p for p in get('/part-production/plates', params={'q': 'SC-E2E'}).json()['items']}
P1, P2, P3 = plates['SC-E2E-001']['id'], plates['SC-E2E-002']['id'], plates['SC-E2E-003']['id']
check('1 import', 'weight computed 12x1524x3048x7.85e-6', 437.573, plates['SC-E2E-001']['weight_kg'])
check('1 import', 'default location', 'WH/Plate', plates['SC-E2E-001']['location'])
r = get('/part-production/plates', params={'status': 'AVAILABLE', 'thick_mm': 12, 'q': 'SC-E2E'}).json()
check('1 import', 'list filter thick 12 AVAILABLE', 2, r['total'])

# ---------------- 2. generate ----------------
r = post('/part-production/cutting-orders/generate', {'upload_id': UPLOAD_ID}).json()
check('2 generate', 'first run created/existing/tags', (3, 0, 6), (r['created'], r['existing'], r['tags_created']))
r = post('/part-production/cutting-orders/generate', {'upload_id': UPLOAD_ID}).json()
check('2 generate', 'second run is idempotent', (0, 3), (r['created'], r['existing']))
cos = get('/part-production/cutting-orders', params={'upload_id': UPLOAD_ID}).json()
check('2 generate', 'list total / page_size', (3, 50), (cos['total'], cos['page_size']))
by = {(c['nesting']['cuttingplan_number'], c['seq']): c for c in cos['items']}
CO1, CO2, CO3 = by[('PPE2E-N1', 1)]['id'], by[('PPE2E-N2', 1)]['id'], by[('PPE2E-N2', 2)]['id']
check('2 generate', 'all DRAFT', ['DRAFT'] * 3, [c['status'] for c in cos['items']])
r = requests.delete(f'{B}/cutting-plan/{UPLOAD_ID}', headers=H)
check('2 generate', 'cutting plan upload delete blocked (409)', 409, r.status_code)

# ---------------- 3. shortage before ----------------
s = get('/part-production/shortage', params={'project_id': PROJECT_ID}).json()
g = {(x['width_mm'], x['length_mm']): x for x in s['groups']}
check('3 shortage', 'N1 group co/available/short', (1, 1, 0), (g[(1524, 3048)]['co_count'], g[(1524, 3048)]['available_plates'], g[(1524, 3048)]['short']))
check('3 shortage', 'N2 group co/available/short', (2, 0, 2), (g[(1524, 6096)]['co_count'], g[(1524, 6096)]['available_plates'], g[(1524, 6096)]['short']))

# ---------------- 4. candidates + reserve ----------------
c = get(f'/part-production/cutting-orders/{CO1}/candidates').json()
items = [x for x in c['items'] if x['source_plate_no'] and x['source_plate_no'].startswith('SC-E2E')]
check('4 reserve', 'CO1 candidates (12 mm only, fitting first)', ['SC-E2E-001', 'SC-E2E-002'], [x['source_plate_no'] for x in items])
check('4 reserve', 'SC-E2E-002 problem = grade', ['grade'], [p['field'] for p in items[1]['problems']])
r = post(f'/part-production/cutting-orders/{CO1}/reserve', {'plate_id': P1}, h=HV); check('4 reserve', 'viewer cannot reserve (403)', 403, r.status_code)
r = post(f'/part-production/cutting-orders/{CO1}/reserve', {'plate_id': P1})
check('4 reserve', 'CO1 reserve SC-E2E-001', (200, 'RESERVED', P1), (r.status_code, r.json()['status'], r.json()['plate_id']))
r = post(f'/part-production/cutting-orders/{CO3}/reserve', {'plate_id': P1})
check('4 reserve', 'double reservation of SC-E2E-001 -> 409', 409, r.status_code)
r = post(f'/part-production/cutting-orders/{CO2}/reserve', {'plate_id': P2})
check('4 reserve', 'grade mismatch without reason -> 400 FIT_MISMATCH', (400, 'FIT_MISMATCH'), (r.status_code, r.json().get('code')))
r = post(f'/part-production/cutting-orders/{CO3}/reserve', {'plate_id': P3, 'override_reason': 'boss approved it'})
check('4 reserve', 'thickness mismatch -> 400 without code even with reason', (400, None), (r.status_code, r.json().get('code')))
r = post(f'/part-production/cutting-orders/{CO2}/reserve', {'plate_id': P2, 'override_reason': 'SM490 is higher grade'})
d = r.json()
check('4 reserve', 'override reserve stored', (200, 'RESERVED', 'SM490 is higher grade'), (r.status_code, d['status'], d['override_reason']))
check('4 reserve', 'override logged in CO history', True, any(h['field'] == 'override_reason' and h['new_value'] == 'SM490 is higher grade' for h in d['history']))

# ---------------- 5. issue + cut ----------------
r = post(f'/part-production/cutting-orders/{CO1}/issue')
check('5 cut', 'issue CO1', (200, 'ISSUED', 'PP/Staging'), (r.status_code, r.json()['status'], r.json()['plate']['location']))
d = get(f'/part-production/cutting-orders/{CO1}').json()
check('5 cut', 'planned_remnants (1 per plate)', [{'length_mm': 1000, 'width_mm': 1524}], d['planned_remnants'])
r = post(f'/part-production/cutting-orders/{CO1}/cut', {})
d = r.json()
check('5 cut', 'cut CO1 default remnants', (200, False, 'CUT', 1), (r.status_code, d['already'], d['status'], len(d['remnants'])))
rem = d['remnants'][0]
check('5 cut', 'remnant copies traceability', ('REMNANT', 'AVAILABLE', 'WH/Plate', P1, 'H-E2E-1', 'MC-1', 'SS400'),
      (rem['source_type'], rem['status'], rem['location'], rem['parent_plate_id'], rem['heat_no'], rem['mill_cert_no'], rem['grade']))
check('5 cut', 'parent plate CONSUMED', 'CONSUMED', get(f'/part-production/plates/{P1}').json()['status'])
r = post(f'/part-production/cutting-orders/{CO1}/cut', {})
check('5 cut', 'second cut is idempotent', (200, True), (r.status_code, r.json()['already']))
check('5 cut', 'only one remnant exists', '1', sql(f'select count(*) from pp_plate where parent_plate_id={P1}'))
pd = get(f'/part-production/plates/{P1}').json()
check('5 cut', 'plate detail child_plates', [rem['id']], [x['id'] for x in pd['child_plates']])

# ---------------- 6. labels ----------------
l = get(f'/part-production/cutting-orders/{CO1}/tags/labels').json()
check('6 labels', 'label marks / tag_part / qty', [('P-1', 1, 2), ('P-2', 2, 1)], [(x['mark'], x['tag_part'], x['qty']) for x in l['labels']])
check('6 labels', 'QR png + scan URL', (True, True), (l['labels'][0]['qr'].startswith('data:image/png;base64,'), l['labels'][0]['url'].endswith(f"/part-production/tags/{l['labels'][0]['tag_id']}")))
check('6 labels', 'co code + plate code', (f'CO-{CO1:06d}', f'BP-{P1:06d}'), (l['co']['code'], l['co']['plate_code']))
TAG_P1 = l['labels'][0]['tag_id']; TAG_P2 = l['labels'][1]['tag_id']

# ---------------- 7. sort ----------------
co2 = get(f'/part-production/cutting-orders/{CO2}').json()
tag_co2 = co2['tags'][0]['id']
r = post(f'/part-production/tags/{tag_co2}/sort', {'qty_sorted': 1}); check('7 sort', 'sort on RESERVED CO -> 409', 409, r.status_code)
r = post(f'/part-production/tags/{TAG_P1}/sort', {'qty_sorted': 3}); check('7 sort', 'sort above qty -> 400', 400, r.status_code)
r = post(f'/part-production/tags/{TAG_P1}/sort', {'qty_sorted': 2}, h=HV); check('7 sort', 'viewer cannot sort (403)', 403, r.status_code)
r = post(f'/part-production/tags/{TAG_P1}/sort', {'qty_sorted': 2})
check('7 sort', 'sort P-1 tag 2/2', (200, 2, True), (r.status_code, r.json()['qty_sorted'], r.json()['changed']))
t = get(f'/part-production/tags/{TAG_P1}').json()
check('7 sort', 'tag scan: can_sort, kit assemblies in erection order', (True, True, ['B-200', 'B-100']), (t['can_sort'], t['kit']['matched'], [a['mark'] for a in t['kit']['assemblies']]))

# ---------------- 8. kits ----------------
k = get('/part-production/kits', params={'project_id': PROJECT_ID}).json()
ka = {a['mark']: a for a in k['assemblies']}
check('8 kits', 'B-200 (zone Z1, erection 1) COMPLETE', ('COMPLETE', 2, 2, 2), (ka['B-200']['status'], ka['B-200']['demand'], ka['B-200']['cut'], ka['B-200']['sorted']))
check('8 kits', 'B-100 (zone Z2) PARTIAL', ('PARTIAL', 3, 1, 0), (ka['B-100']['status'], ka['B-100']['demand'], ka['B-100']['cut'], ka['B-100']['sorted']))
check('8 kits', 'counts', {'NO_PLATE_PARTS': 0, 'NOT_STARTED': 0, 'PARTIAL': 1, 'CUT': 0, 'COMPLETE': 1}, k['counts'])
check('8 kits', 'unmatched XX-9 tags NOT_IN_BOM', [('XX-9', 'NOT_IN_BOM'), ('XX-9', 'NOT_IN_BOM')], [(u['mark'], u['reason']) for u in k['unmatched']])
kz = get('/part-production/kits', params={'project_id': PROJECT_ID, 'zone_id': ZONE2}).json()
check('8 kits', 'zone filter after allocation', [('B-100', 'PARTIAL', 1)], [(a['mark'], a['status'], a['cut']) for a in kz['assemblies']])
kd = get(f"/part-production/kits/{ka['B-100']['id']}").json()
lines = {x['mark']: x for x in kd['lines']}
check('8 kits', 'B-100 P-1 line: reserved 1 + waiting 1', (2, 0, 1, 1, 0), (lines['P-1']['demand'], lines['P-1']['cut'], lines['P-1']['reserved'], lines['P-1']['waiting_plate'], lines['P-1']['not_nested']))
check('8 kits', 'B-100 P-2 line: cut 1 not sorted', (1, 1, 0), (lines['P-2']['demand'], lines['P-2']['cut'], lines['P-2']['sorted']))
r = post(f'/part-production/tags/{TAG_P2}/sort', {'qty_sorted': 1})
k2 = {a['mark']: a['status'] for a in get('/part-production/kits', params={'project_id': PROJECT_ID}).json()['assemblies']}
check('8 kits', 'after sorting P-2, B-100 still PARTIAL (P-1 short)', 'PARTIAL', k2['B-100'])

# ---------------- 9. shortage after, release, delete ----------------
s = get('/part-production/shortage', params={'project_id': PROJECT_ID}).json()
check('9 shortage', 'only N2 seq 2 waits; remnant 1000x1524 does not fit', [(1524, 6096, 1, 0, 1)],
      [(x['width_mm'], x['length_mm'], x['co_count'], x['available_plates'], x['short']) for x in s['groups']])
r = post(f'/part-production/cutting-orders/{CO2}/release')
check('9 release', 'release CO2 -> DRAFT, plate back AVAILABLE', (200, 'DRAFT', 'AVAILABLE'), (r.status_code, r.json()['status'], get(f'/part-production/plates/{P2}').json()['status']))
r = requests.delete(f'{B}/part-production/cutting-orders/{CO1}', headers=H); check('9 delete', 'delete CUT CO -> 409', 409, r.status_code)
r = requests.delete(f'{B}/part-production/cutting-orders/{CO3}', headers=H); check('9 delete', 'delete DRAFT CO', (200, True), (r.status_code, r.json()['deleted']))
r = post('/part-production/cutting-orders/generate', {'upload_id': UPLOAD_ID}).json()
check('9 delete', 'generate re-creates the deleted CO', (1, 2), (r['created'], r['existing']))
r = post(f'/part-production/plates/{P3}/withdraw', {'reason': 'wrong thickness'})
check('9 withdraw', 'withdraw SC-E2E-003', (200, 'WITHDRAWN'), (r.status_code, r.json()['status']))
r = post(f'/part-production/plates/{P3}/restore', {'reason': 'back to stock'})
check('9 withdraw', 'restore SC-E2E-003', (200, 'AVAILABLE'), (r.status_code, r.json()['status']))
r = requests.get(f'{B}/part-production/plates'); check('9 auth', 'no token -> 401', 401, r.status_code)

failed = [x for x in results if not x['pass']]
json.dump({'results': results, 'ids': {'project': PROJECT_ID, 'upload': UPLOAD_ID, 'co': [CO1, CO2, CO3], 'plates': [P1, P2, P3]}},
          open(args.out, 'w'), indent=1, default=str)
print(f"\n{len(results) - len(failed)}/{len(results)} checks passed -> {args.out}")
sys.exit(1 if failed else 0)
