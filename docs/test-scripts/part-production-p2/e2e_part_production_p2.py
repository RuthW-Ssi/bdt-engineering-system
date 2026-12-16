#!/usr/bin/env python3
"""Part Production P2 end-to-end over HTTP (LOCAL backend + LOCAL DB only).

Prereq: seed-e2e-p2.sql loaded (project PPE2EP2), backend running. Usage:
  python3 -I e2e_part_production_p2.py [--base http://localhost:3100/api/v1] [--out /tmp/pp-e2e-p2-results.json]
Prints one line per check and writes the results JSON (used to fill the test report). Exit code 1 if any check fails.

Flow: plate import -> roles -> Cutting Orders (web / flanges, then stiffeners from the web's remnant) -> sort ->
kit gate BLOCK -> Kit-BU issue -> WO release -> concurrency on the last set -> void -> BU done -> transfers -> Kit-FIT
issue -> fit-up WO release -> void refused -> override / WARN / OFF -> trace -> stock move ledger -> permissions.
"""
import argparse, io, json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
import requests
from openpyxl import Workbook

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3100/api/v1')
ap.add_argument('--out', default='/tmp/pp-e2e-p2-results.json')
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
HV = login('pp_viewer')    # part-production view only
HP = login('pp_planner')   # part-production view/create/update + orders update, NO delete
get = lambda p, h=H, **kw: requests.get(B + p, headers=h, **kw)
post = lambda p, body=None, h=H, **kw: requests.post(B + p, headers=h, json=body, **kw)
put = lambda p, body=None, h=H: requests.put(B + p, headers=h, json=body)
PP = '/part-production'

PID = int(sql("select id from project where project_code='PPE2EP2'"))
UPLOAD = int(sql("select id from cutting_plan_upload where file_id='PPE2EP2-PLATE-1'"))
ZONE = int(sql(f"select id from project_zone where project_id={PID} and code='Z1'"))
ASM = int(sql(f"select a.id from bom_assembly a join bom_dispatch d on d.id=a.dispatch_id where d.project_id={PID} and a.assembly_mark='H-1'"))
WO = {c: int(i) for c, i in (r.split('|') for r in sql("select replace(wo_code,'WO-P2E-',''), id from work_order where wo_code like 'WO-P2E-%'").split('\n'))}


def xlsx(rows):
    wb = Workbook(); ws = wb.active; ws.title = 'Plates'
    ws.append(['source_plate_no', 'source_type', 'grade', 'thick_mm', 'width_mm', 'length_mm', 'weight_kg', 'heat_no', 'coil_no',
               'production_lot', 'mill_cert_no', 'supplier', 'grn_ref', 'location', 'remark'])
    for r in rows: ws.append(r)
    buf = io.BytesIO(); wb.save(buf); return buf.getvalue()


def plate_row(no, thick, length, heat, loc=None):
    return [no, 'MILL_PLATE', 'SS400', thick, 1524, length, None, heat, None, None, 'MC-' + no, 'SSI', 'GRN-' + no, loc, None]


GOOD = [plate_row('P2E-W1', 16, 6096, 'H-P2-W'), plate_row('P2E-F1', 20, 6096, 'H-P2-F1'), plate_row('P2E-F2', 20, 6096, 'H-P2-F2'),
        plate_row('P2E-X1', 25, 3048, 'H-P2-X')]   # X1 = spare plate for the transfer checks (25 mm: matches no nesting)


def imp(rows, dry):
    return requests.post(f'{B}{PP}/plates/import', headers=H,
                         files={'file': ('pp-e2e-p2-plates.xlsx', xlsx(rows), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')},
                         data={'dry_run': 'true' if dry else 'false'})


def kit(stage=None):
    a = get(f'{PP}/kits', params={'project_id': PID}).json()['assemblies'][0]
    return a if stage is None else a['kits'][stage]


def kit_nums(stage):
    k = kit(stage)
    return (k['status'], k['sets_issued'], k['sets_ready'])


def moves(item_type, item_id):
    items = get(f'{PP}/stock/moves', params={'item_type': item_type, 'item_id': item_id}).json()['items']
    return [(m['reason'], m['from_location'], m['to_location']) for m in reversed(items)]


# ---------------- 1. plate import (location validation) ----------------
r = imp([plate_row('P2E-W1', 16, 6096, 'H-P2-W', 'NOWHERE/X')], True).json()
check('1 import', 'unknown location -> row error naming the valid codes', (False, [2], True),
      (r['ok'], [e['row'] for e in r['errors']], 'WH/Plate' in r['errors'][0]['message']))
r = imp(GOOD, False).json()
check('1 import', 'commit 4 plates', (True, 4), (r['ok'], r['created_count']))
plates = {p['source_plate_no']: p for p in get(f'{PP}/plates', params={'q': 'P2E-'}).json()['items']}
PW, PF1, PF2, PX = (plates[k]['id'] for k in ('P2E-W1', 'P2E-F1', 'P2E-F2', 'P2E-X1'))
check('1 import', 'default location WH/Plate', 'WH/Plate', plates['P2E-W1']['location'])

# ---------------- 2. confirm roles ----------------
r = get(f'{PP}/roles', params={'project_id': PID, 'zone_id': ZONE}).json()
a = r['assemblies'][0]
check('2 roles', 'suggestion: H-1 high, W-1 WEB, F-1 FLANGE, S-1 FIT', ('high', False, [('W-1', 'WEB'), ('F-1', 'FLANGE'), ('S-1', 'FIT')]),
      (a['confidence'], a['confirmed'], [(p['part_mark'], p['suggested_role']) for p in a['parts']]))
check('2 roles', 'nothing stored before confirmation', 0, r['counts']['confirmed'])
check('2 roles', 'kit before roles: BU kit NA', 'NA', kit('bu')['status'])
r = put(f'{PP}/roles', {'project_id': PID, 'zone_id': ZONE, 'accept_suggestions': True}, HV)
check('2 roles', 'viewer cannot confirm roles (403)', 403, r.status_code)
r = put(f'{PP}/roles', {'project_id': PID, 'zone_id': ZONE, 'accept_suggestions': True})
check('2 roles', 'planner accepts suggestions (3 rows created)', (200, 3), (r.status_code, r.json()['created']))
a = get(f'{PP}/roles', params={'project_id': PID, 'zone_id': ZONE}).json()['assemblies'][0]
check('2 roles', 'stored roles AUTO', [('W-1', 'WEB', 'AUTO'), ('F-1', 'FLANGE', 'AUTO'), ('S-1', 'FIT', 'AUTO')], [(p['part_mark'], p['role'], p['source']) for p in a['parts']])
check('2 roles', 'kits before cutting: BU 2 sets NOT_STARTED, FIT 2 sets NOT_STARTED', (('NOT_STARTED', 2, 0), ('NOT_STARTED', 2, 0)),
      ((kit('bu')['status'], kit('bu')['sets_total'], kit('bu')['sets_ready']), (kit('fit')['status'], kit('fit')['sets_total'], kit('fit')['sets_ready'])))

# ---------------- 3. cutting orders: web + flanges, then stiffeners from the web's remnant ----------------
r = post(f'{PP}/cutting-orders/generate', {'upload_id': UPLOAD}).json()
check('3 cut', 'generate 4 COs / 4 tags (one part per nesting)', (4, 4), (r['created'], r['tags_created']))
cos = {(c['nesting']['cuttingplan_number'], c['seq']): c['id'] for c in get(f'{PP}/cutting-orders', params={'upload_id': UPLOAD}).json()['items']}
CO_W, CO_F1, CO_F2, CO_S = cos[('PPE2EP2-N1', 1)], cos[('PPE2EP2-N2', 1)], cos[('PPE2EP2-N2', 2)], cos[('PPE2EP2-N3', 1)]
for co, pl in ((CO_W, PW), (CO_F1, PF1), (CO_F2, PF2)):
    r = post(f'{PP}/cutting-orders/{co}/reserve', {'plate_id': pl}); ok1 = r.status_code
    r = post(f'{PP}/cutting-orders/{co}/issue'); ok2 = r.status_code
    check('3 cut', f'CO {co} reserve + issue', (200, 200), (ok1, ok2))
r = post(f'{PP}/cutting-orders/{CO_W}/cut', {}).json()
REM = r['remnants'][0]['id']
check('3 cut', 'web CO cut -> remnant 1000x1524 16 mm with heat of the web plate', (1, 'REMNANT', 1000.0, 1524.0, 16.0, 'H-P2-W'),
      (len(r['remnants']), r['remnants'][0]['source_type'], float(r['remnants'][0]['length_mm']), float(r['remnants'][0]['width_mm']), float(r['remnants'][0]['thick_mm']), r['remnants'][0]['heat_no']))
for co in (CO_F1, CO_F2):
    check('3 cut', f'flange CO {co} cut', (200, 'CUT'), (lambda x: (x.status_code, x.json()['status']))(post(f'{PP}/cutting-orders/{co}/cut', {})))
r = post(f'{PP}/cutting-orders/{CO_S}/reserve', {'plate_id': REM}); s1 = r.status_code
s2 = post(f'{PP}/cutting-orders/{CO_S}/issue').status_code
s3 = post(f'{PP}/cutting-orders/{CO_S}/cut', {}).status_code
check('3 cut', 'stiffener CO reserves the web remnant, issue, cut', (200, 200, 200), (s1, s2, s3))
TAG = {}
for co, key in ((CO_W, 'W'), (CO_F1, 'F1'), (CO_F2, 'F2'), (CO_S, 'S')):
    TAG[key] = get(f'{PP}/cutting-orders/{co}').json()['tags'][0]['id']
check('3 cut', 'BU kit CUT before sorting (nothing sorted -> 0 ready)', ('CUT', 0, 0), kit_nums('bu'))

# ---------------- 4. sort (location_code) ----------------
r = post(f'{PP}/tags/{TAG["W"]}/sort', {'qty_sorted': 2, 'location_code': 'WH/Plate'})
check('4 sort', 'sort to a non-KIT location -> 400', 400, r.status_code)
r = post(f'{PP}/tags/{TAG["W"]}/sort', {'qty_sorted': 2, 'location_code': 'KIT/Area'}, HV)
check('4 sort', 'viewer cannot sort (403)', 403, r.status_code)
for key, q in (('W', 2), ('F1', 2), ('F2', 2), ('S', 5)):
    r = post(f'{PP}/tags/{TAG[key]}/sort', {'qty_sorted': q, 'location_code': 'KIT/Area'})
    check('4 sort', f'sort {key} {q} pieces at KIT/Area', (200, q, 'KIT/Area'), (r.status_code, r.json()['qty_sorted'], r.json()['kit_location']))
check('4 kits', 'BU kit READY, 2 sets ready', ('READY', 0, 2), kit_nums('bu'))
check('4 kits', 'FIT kit not ready: stiffeners sorted but no BU piece in stock', ('PARTIAL', 0, 0), kit_nums('fit'))
check('4 kits', 'FIT kit waits for BU pieces (bu_in_stock 0)', 0, kit('fit').get('bu_in_stock'))

# ---------------- 4b. QC 100% hold (S30-QC100): parts of a CO flagged QC 100% wait for qc100-done ----------------
# The capability override that sets qc_100 is covered by /test-cnc-capability; here the flag is set straight in the DB.
sql(f'update pp_cutting_order set qc_100=true, qc_100_done_at=null, qc_100_done_uid=null where id={CO_F1}')
k = kit('bu')
check('4b qc100', 'flange CO flagged QC 100%: BU kit CUT, 1 ready, 1 waiting QC', ('CUT', 1, 1), (k['status'], k['sets_ready'], k.get('sets_qc_hold')))
check('4b qc100', 'tag scan shows qc_hold', True, get(f'{PP}/tags/{TAG["F1"]}').json().get('qc_hold'))
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 2})
check('4b qc100', 'issue 2 sets -> 409 QC100_PENDING listing the held flange tag', (409, 'QC100_PENDING', [TAG['F1']]),
      (r.status_code, r.json().get('code'), [t['tag_id'] for t in r.json().get('tags', [])]))
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 1, 'lines': [{'tag_id': TAG['W']}, {'tag_id': TAG['F1']}]})
check('4b qc100', 'issue 1 set with the held tag scanned -> 409 QC100_PENDING', (409, 'QC100_PENDING'), (r.status_code, r.json().get('code')))
check('4b qc100', 'refused issues wrote nothing', ('0', '0'), (sql(f'select count(*) from pp_kit_issue where project_id={PID}'), sql(f'select coalesce(sum(qty_issued),0) from pp_part_tag where id in ({TAG["W"]},{TAG["F1"]},{TAG["F2"]})')))
check('4b qc100', 'planner without machine-capability:update cannot close QC 100% (403)', 403, post(f'{PP}/cutting-orders/{CO_F1}/qc100-done', None, HP).status_code)
r = post(f'{PP}/cutting-orders/{CO_F1}/qc100-done')
check('4b qc100', 'admin presses qc100-done -> 200', 200, r.status_code)
k = kit('bu')
check('4b qc100', 'after QC done: BU kit READY, 2 ready, 0 waiting QC (issue in step 6 passes)', ('READY', 2, 0), (k['status'], k['sets_ready'], k.get('sets_qc_hold')))
check('4b qc100', 'tag scan qc_hold cleared', False, get(f'{PP}/tags/{TAG["F1"]}').json().get('qc_hold'))

# ---------------- 5. kit gate: OFF = no change, then BLOCK ----------------
r = post(f"/wo/{WO['F']}/release", {})
check('5 gate', 'gate OFF (default): release OP-004 WO passes, response has no kit_gate', (201, 'RELEASED', False), (r.status_code, r.json()['status'], 'kit_gate' in r.json()))
check('5 gate', 'gate OFF writes no EDIT event', '0', sql(f"select count(*) from work_order_event where work_order_id={WO['F']} and event_type='EDIT'"))
r = put(f'{PP}/settings/{PID}', {'kit_gate_mode': 'BLOCK'}, HV); check('5 gate', 'viewer cannot set gate mode (403)', 403, r.status_code)
r = put(f'{PP}/settings/{PID}', {'kit_gate_mode': 'BLOCK'}, HP); check('5 gate', 'planner without delete cannot set gate mode (403)', 403, r.status_code)
r = put(f'{PP}/settings/{PID}', {'kit_gate_mode': 'BLOCK'}); check('5 gate', 'admin sets BLOCK', (200, 'BLOCK'), (r.status_code, r.json()['kit_gate_mode']))
r = get(f"{PP}/gate/wo/{WO['A']}").json()
check('5 gate', 'preview OP-000 WO: BLOCK stage BU, shortage need 1 issued 0', ('BLOCK', 'BU', [{'assembly_mark': 'H-1', 'need': 1, 'issued': 0, 'released': 0}], True),
      (r['result'], r['stage'], r['shortages'], r['can_override']))
r = post(f"/wo/{WO['A']}/release", {})
check('5 gate', 'release OP-000 before Kit-BU issue -> 409 KIT_GATE', (409, 'KIT_GATE', 'BU', [{'assembly_mark': 'H-1', 'need': 1, 'issued': 0, 'released': 0}], True),
      (r.status_code, r.json().get('code'), r.json().get('stage'), r.json().get('shortages'), r.json().get('can_override')))
check('5 gate', 'blocked WO stays NOT_STARTED', 'NOT_STARTED', sql(f"select status from work_order where id={WO['A']}"))
r = post(f"/wo/{WO['A']}/release", {}, HP)
check('5 gate', 'planner sees can_override false', (409, False), (r.status_code, r.json().get('can_override')))

# ---------------- 6. Kit-BU issue, release passes ----------------
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 3})
check('6 kit-bu', 'issue 3 sets of 2 -> 409', 409, r.status_code)
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 1}, HV); check('6 kit-bu', 'viewer cannot issue (403)', 403, r.status_code)
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 1})
i1 = r.json()
check('6 kit-bu', 'issue 1 set: status, location, lines (FIFO), 1 BU piece', (201, 'ISSUED', 'BU/Line', {'F-1': 2, 'W-1': 1}, 1),
      (r.status_code, i1['status'], i1['to_location'], {l['part_mark']: l['qty'] for l in i1['lines']}, len(i1['bu_pieces_created'])))
ISS1, BU1 = i1['id'], i1['bu_pieces_created'][0]['id']
check('6 kit-bu', 'kit BU: ISSUED_PARTIAL, issued 1 ready 1', ('ISSUED_PARTIAL', 1, 1), kit_nums('bu'))
check('6 kit-bu', 'tag counters: web 1 issued, one flange tag 2 issued', ('1', '2'), (sql(f"select qty_issued from pp_part_tag where id={TAG['W']}"), sql(f"select sum(qty_issued) from pp_part_tag where id in ({TAG['F1']},{TAG['F2']})")))
r = post(f"/wo/{WO['A']}/release", {})
check('6 kit-bu', 'release OP-000 WO A after the issue passes (gate PASS)', (201, 'RELEASED', 'PASS', 'BU'), (r.status_code, r.json()['status'], r.json().get('kit_gate', {}).get('result'), r.json().get('kit_gate', {}).get('stage')))
r = post(f'{PP}/kit-issues/{ISS1}/void', {'reason': 'try to void a released kit'})
check('6 kit-bu', 'void refused: would leave issued 0 below released 1 (409)', 409, r.status_code)
check('6 kit-bu', 'refused void changed nothing', ('ISSUED', 'IN_PROCESS'), (sql(f'select status from pp_kit_issue where id={ISS1}'), sql(f'select status from pp_bu_piece where id={BU1}')))
r = post(f'{PP}/kit-issues/{ISS1}/void', {'reason': 'viewer'}, HV); check('6 kit-bu', 'viewer cannot void (403)', 403, r.status_code)

# ---------------- 7. concurrency: two parallel issues for the last set ----------------
with ThreadPoolExecutor(2) as ex:
    futs = [ex.submit(lambda: post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 1})) for _ in range(2)]
    rs = [f.result() for f in futs]
check('7 concurrency', 'parallel issues of the last set: one 201, one 409', [201, 409], sorted(r.status_code for r in rs))
win = next(r for r in rs if r.status_code == 201).json()
ISS2, BU2 = win['id'], win['bu_pieces_created'][0]['id']
check('7 concurrency', 'exactly 2 ISSUED BU issues, 2 live pieces, no over-issue (web 2, flanges 4)', ('2', '2', '4', '2'),
      (sql(f"select count(*) from pp_kit_issue where project_id={PID} and stage='BU' and status='ISSUED'"),
       sql(f"select count(*) from pp_bu_piece where project_id={PID} and status='IN_PROCESS'"),
       sql(f"select sum(qty_issued) from pp_part_tag where id in ({TAG['F1']},{TAG['F2']})"), sql(f"select qty_issued from pp_part_tag where id={TAG['W']}")))
check('7 concurrency', 'kit BU ISSUED, 2 issued 0 ready', ('ISSUED', 2, 0), kit_nums('bu'))
check('7 concurrency', 'another BU issue now -> 409 (nothing ready)', 409, post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 1}).status_code)

# ---------------- 8. roles locked, void allowed when no WO relies on the set ----------------
r = put(f'{PP}/roles', {'project_id': PID, 'zone_id': ZONE, 'items': [{'assembly_mark': 'H-1', 'part_mark': 'F-1', 'role': 'FIT'}]})
check('8 void', 'role change after a BU issue -> 409', 409, r.status_code)
r = post(f'{PP}/kit-issues/{ISS2}/void', {'reason': 'wrong set, re-issue'})
check('8 void', 'void the 2nd issue (no WO holds it) -> 200 VOID', (200, 'VOID'), (r.status_code, r.json()['status']))
check('8 void', 'void restores: piece VOID, tags back, kit BU issued 1 ready 1', ('VOID', '1', '2', ('ISSUED_PARTIAL', 1, 1)),
      (sql(f'select status from pp_bu_piece where id={BU2}'), sql(f"select qty_issued from pp_part_tag where id={TAG['W']}"), sql(f"select sum(qty_issued) from pp_part_tag where id in ({TAG['F1']},{TAG['F2']})"), kit_nums('bu')))
r = post(f"/wo/{WO['B']}/release", {})
check('8 void', 'release OP-000 WO B now -> 409 (issued 1, released 1)', (409, [{'assembly_mark': 'H-1', 'need': 1, 'issued': 1, 'released': 1}]), (r.status_code, r.json().get('shortages')))
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 1})
ISS3, BU3 = r.json()['id'], r.json()['bu_pieces_created'][0]['id']
check('8 void', 're-issue the last set', (201, 'ISSUED'), (r.status_code, r.json()['status']))
r = post(f"/wo/{WO['B']}/release", {})
check('8 void', 'release WO B after the re-issue passes', (201, 'RELEASED'), (r.status_code, r.json()['status']))
check('8 void', 'void history rows written', True, int(sql(f"select count(*) from cutting_plan_change where entity='PP_KIT_ISSUE' and entity_id={ISS2} and new_value like 'VOID%'")) >= 1)

# ---------------- 9. BU done ----------------
r = post(f'{PP}/bu-pieces/{BU1}/done', {}, HV); check('9 bu', 'viewer cannot mark BU done (403)', 403, r.status_code)
r = post(f'{PP}/bu-pieces/{BU1}/done', {'location': 'FIT/WIP'})
check('9 bu', 'BU done at a non-BU_STOCK location -> 400', 400, r.status_code)
r = post(f'{PP}/bu-pieces/{BU1}/done', {})
check('9 bu', 'BU piece 1 done -> IN_STOCK at BU/Stock', (200, 'IN_STOCK', 'BU/Stock'), (r.status_code, r.json().get('status'), r.json().get('location')))
check('9 bu', 'second done on the same piece -> 409', 409, post(f'{PP}/bu-pieces/{BU1}/done', {}).status_code)
r = post(f'{PP}/kit-issues/{ISS1}/void', {'reason': 'piece already moved on'})
check('9 bu', 'void of a Kit-BU whose piece is IN_STOCK -> 409', 409, r.status_code)
check('9 bu', 'FIT kit with 1 BU piece in stock: ready 1', ('PARTIAL', 0, 1), kit_nums('fit'))
r = post(f'{PP}/bu-pieces/{BU3}/done', {}); check('9 bu', 'BU piece 3 done', (200, 'IN_STOCK'), (r.status_code, r.json().get('status')))
board = get(f'{PP}/buildup/board', params={'project_id': PID}); check('9 bu', 'build-up board 200', 200, board.status_code)
r = get(f'{PP}/bu-pieces/{BU1}').json()
check('9 bu', 'BU piece scan: heat of every plate in its Kit-BU', {('W-1', 'H-P2-W'), ('F-1', 'H-P2-F1')}, {(l['part_mark'], l['heat_no']) for l in r['kit_issue']['lines']})

# ---------------- 10. locations + transfers ----------------
r = post(f'{PP}/locations', {'code': 'E2E/WH-Rack2', 'name': 'E2E rack 2', 'kind': 'PLATE_WH'}, HV); check('10 transfer', 'viewer cannot create a location (403)', 403, r.status_code)
mk = lambda code, kind: post(f'{PP}/locations', {'code': code, 'name': code, 'kind': kind}).status_code
check('10 transfer', 'admin creates PLATE_WH / KIT / BU_STOCK locations', (201, 201, 201), (mk('E2E/WH-Rack2', 'PLATE_WH'), mk('E2E/KIT-Bay2', 'KIT'), mk('E2E/BU-Stock2', 'BU_STOCK')))
tr = lambda t, i, to, h=H, **kw: post(f'{PP}/stock/transfer', {'item_type': t, 'item_id': i, 'to_location': to, **kw}, h)
r = tr('PLATE', PX, 'E2E/WH-Rack2')
check('10 transfer', 'plate transfer WH/Plate -> E2E/WH-Rack2', (200, 'WH/Plate', 'E2E/WH-Rack2'), (r.status_code, r.json().get('from_location'), r.json().get('to_location')))
check('10 transfer', 'plate location changed', 'E2E/WH-Rack2', sql(f'select location from pp_plate where id={PX}'))
check('10 transfer', 'viewer cannot transfer (403)', 403, tr('PLATE', PX, 'WH/Plate', HV).status_code)
check('10 transfer', 'plate -> KIT location refused (400)', 400, tr('PLATE', PX, 'E2E/KIT-Bay2').status_code)
check('10 transfer', 'consumed plate cannot be transferred (409)', 409, tr('PLATE', PW, 'WH/Plate').status_code)
check('10 transfer', 'unknown location (400)', 400, tr('PLATE', PX, 'NOWHERE/X').status_code)
check('10 transfer', 'BU piece IN_STOCK -> BU_STOCK location', (200, 'BU/Stock', 'E2E/BU-Stock2'),
      (lambda x: (x.status_code, x.json().get('from_location'), x.json().get('to_location')))(tr('BU', BU1, 'E2E/BU-Stock2')))
check('10 transfer', 'BU piece -> KIT location refused (400)', 400, tr('BU', BU3, 'E2E/KIT-Bay2').status_code)
r = tr('TAG', TAG['S'], 'E2E/KIT-Bay2', qty=2)
check('10 transfer', 'partial tag transfer refused (400)', 400, r.status_code)
r = tr('TAG', TAG['S'], 'E2E/KIT-Bay2')
check('10 transfer', 'tag S-1 transfer moves the whole on-hand 5 pieces KIT/Area -> E2E/KIT-Bay2', (200, 5, 'KIT/Area', 'E2E/KIT-Bay2'),
      (r.status_code, r.json().get('qty'), r.json().get('from_location'), r.json().get('to_location')))
check('10 transfer', 'tag transfer back (location is changeable, same on-hand)', 200, tr('TAG', TAG['S'], 'KIT/Area').status_code)
check('10 transfer', 'fully issued tag cannot be transferred (409)', 409, tr('TAG', TAG['W'], 'E2E/KIT-Bay2').status_code)
bay2 = next(l['id'] for l in get(f'{PP}/locations').json() if l['code'] == 'E2E/KIT-Bay2')
r = requests.patch(f'{B}{PP}/locations/{bay2}', headers=H, json={'active': False})
check('10 transfer', 'deactivate E2E/KIT-Bay2', (200, False), (r.status_code, r.json().get('active')))
check('10 transfer', 'transfer to a deactivated location refused (400)', 400, tr('TAG', TAG['S'], 'E2E/KIT-Bay2').status_code)

# ---------------- 11. Kit-FIT issue + fit-up WO ----------------
r = post(f"/wo/{WO['G']}/release", {})
check('11 kit-fit', 'fit-up WO release before Kit-FIT issue -> 409 stage FIT', (409, 'KIT_GATE', 'FIT', [{'assembly_mark': 'H-1', 'need': 2, 'issued': 0, 'released': 0}]),
      (r.status_code, r.json().get('code'), r.json().get('stage'), r.json().get('shortages')))
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'FIT', 'sets': 3}); check('11 kit-fit', 'FIT issue of 3 sets (only 2 exist) -> 409', 409, r.status_code)
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'FIT', 'sets': 1, 'bu_piece_ids': [BU2]})
check('11 kit-fit', 'FIT issue with a VOID BU piece refused (400/409)', True, r.status_code in (400, 409))
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'FIT', 'sets': 1, 'bu_piece_ids': [BU1]})
f1 = r.json()
check('11 kit-fit', 'FIT issue 1 set with scanned BU piece 1: stiffeners 2 + piece, to FIT/WIP', (201, 'FIT', 'FIT/WIP', {'S-1': 2}, [BU1]),
      (r.status_code, f1['stage'], f1['to_location'], {l['part_mark']: l['qty'] for l in f1['lines']}, [p['id'] for p in f1['bu_pieces_issued']]))
check('11 kit-fit', 'BU piece 1 ISSUED at FIT/WIP', ('ISSUED', 'FIT/WIP'), (sql(f'select status from pp_bu_piece where id={BU1}'), sql(f'select location from pp_bu_piece where id={BU1}')))
r = post(f'{PP}/kit-issues/{f1["id"]}/void', {'reason': 'no fit-up WO yet, take it back'})
check('11 kit-fit', 'void FIT issue allowed while no WO is released', (200, 'VOID'), (r.status_code, r.json()['status']))
check('11 kit-fit', 'void puts the BU piece back IN_STOCK and the stiffeners back', ('IN_STOCK', '0'), (sql(f'select status from pp_bu_piece where id={BU1}'), sql(f"select qty_issued from pp_part_tag where id={TAG['S']}")))
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'FIT', 'sets': 2})
f2 = r.json()
check('11 kit-fit', 'FIT issue 2 sets, oldest BU pieces (auto)', (201, 2, sorted([BU1, BU3])), (r.status_code, f2['sets'], sorted(p['id'] for p in f2['bu_pieces_issued'])))
check('11 kit-fit', 'kit FIT ISSUED 2, tag S-1 4 issued 1 left on hand', ('ISSUED', 2, 0, '4'), (*kit_nums('fit')[:2], kit_nums('fit')[2], sql(f"select qty_issued from pp_part_tag where id={TAG['S']}")))
r = post(f"/wo/{WO['G']}/release", {})
check('11 kit-fit', 'fit-up WO (2 sets) release passes', (201, 'RELEASED', 'PASS', 'FIT'), (r.status_code, r.json()['status'], r.json().get('kit_gate', {}).get('result'), r.json().get('kit_gate', {}).get('stage')))
r = post(f'{PP}/kit-issues/{f2["id"]}/void', {'reason': 'fit-up WO is released'})
check('11 kit-fit', 'void FIT issue refused once the fit-up WO is released (409)', 409, r.status_code)
check('11 kit-fit', 'refused void: issue still ISSUED', 'ISSUED', sql(f'select status from pp_kit_issue where id={f2["id"]}'))

check('11 kit-fit', 'scrap an ISSUED BU piece -> 409', 409, post(f'{PP}/bu-pieces/{BU1}/scrap', {'reason': 'too late, already in a kit'}).status_code)
check('11 kit-fit', 'scrap without a reason -> 400', 400, post(f'{PP}/bu-pieces/{BU1}/scrap', {}).status_code)
check('11 kit-fit', 'scrap a VOID BU piece -> 409', 409, post(f'{PP}/bu-pieces/{BU2}/scrap', {'reason': 'already void'}).status_code)

# ---------------- 12. override, WARN ----------------
r = post(f"/wo/{WO['D']}/release", {})
check('12 override', 'WO D (3rd release on OP-000 vs 2 issued sets) -> 409', (409, [{'assembly_mark': 'H-1', 'need': 1, 'issued': 2, 'released': 2}]), (r.status_code, r.json().get('shortages')))
r = post(f"/wo/{WO['D']}/release", {'kit_override_reason': 'urgent: customer waiting for this beam'}, HP)
check('12 override', 'override with reason but without part-production:delete -> 403', 403, r.status_code)
r = post(f"/wo/{WO['D']}/release", {'kit_override_reason': 'short'})
check('12 override', 'override reason shorter than 10 chars -> 400', 400, r.status_code)
r = post(f"/wo/{WO['D']}/release", {'kit_override_reason': 'urgent: customer waiting for this beam'})
kg = r.json().get('kit_gate', {})
check('12 override', 'admin override with reason releases the WO (overridden, reason echoed)', (201, 'RELEASED', True, 'urgent: customer waiting for this beam'),
      (r.status_code, r.json()['status'], kg.get('overridden'), kg.get('override_reason')))
check('12 override', 'override logged in cutting_plan_change (PP_WO_GATE) and in the WO events', (True, True),
      (int(sql(f"select count(*) from cutting_plan_change where entity='PP_WO_GATE' and entity_id={WO['D']}")) == 1,
       any('urgent: customer waiting' in (e.get('notes') or '') for e in get(f"/wo/{WO['D']}/events").json())))
r = put(f'{PP}/settings/{PID}', {'kit_gate_mode': 'WARN'})
r = post(f"/wo/{WO['E']}/release", {})
check('12 warn', 'WARN: short WO releases with result WARN and a shortage', (201, 'RELEASED', 'WARN', 1), (r.status_code, r.json()['status'], r.json().get('kit_gate', {}).get('result'), len(r.json().get('kit_gate', {}).get('shortages', []))))
check('12 warn', 'WARN writes an EDIT event note on the WO', 1, int(sql(f"select count(*) from work_order_event where work_order_id={WO['E']} and event_type='EDIT'")))
check('12 warn', 'settings read back', 'WARN', get(f'{PP}/settings/{PID}', HV).json()['kit_gate_mode'])

# ---------------- 13. trace ----------------
t = get(f'{PP}/trace/heat', params={'heat_no': 'H-P2-W'}).json()
tp = {p['id']: p for p in t['plates']}
check('13 trace', 'heat H-P2-W: web plate + remnant (child, same heat), both CONSUMED', ([PW, REM], 'REMNANT', PW, ['CONSUMED', 'CONSUMED']),
      (sorted(tp), tp[REM]['source_type'], tp[REM]['parent_plate_id'], [tp[PW]['status'], tp[REM]['status']]))
check('13 trace', 'heat chain: COs web + stiffener, tags web + stiffener', ([CO_W, CO_S], sorted([TAG['W'], TAG['S']])), (sorted(c['id'] for c in t['cutting_orders']), sorted(x['id'] for x in t['tags'])))
issues = {i['id']: i for i in t['kit_issues']}
check('13 trace', 'heat chain: BU issues 1/2/3 + FIT issues, VOID kept with status', ({ISS1: 'ISSUED', ISS2: 'VOID', ISS3: 'ISSUED', f1['id']: 'VOID', f2['id']: 'ISSUED'}),
      {i: issues[i]['status'] for i in issues})
check('13 trace', 'heat chain: BU pieces of the three BU issues and the assembly H-1', (sorted([BU1, BU2, BU3]), ['H-1']),
      (sorted(b['id'] for b in t['bu_pieces']), [a['assembly_mark'] for a in t['assemblies']]))
t2 = get(f'{PP}/trace/heat', params={'heat_no': 'h-p2-w'}).json()
check('13 trace', 'heat match is case-insensitive', len(t['plates']), len(t2['plates']))
a = get(f'{PP}/trace/assembly/{ASM}').json()
ap_ = {p['id']: p for p in a['plates']}
check('13 trace', 'assembly H-1: all 4 plates up the remnant chain (web, remnant, 2 flange plates)', sorted([PW, REM, PF1, PF2]), sorted(ap_))
check('13 trace', 'assembly H-1: remnant points to the web plate; heats of the 3 mill plates', (PW, {'H-P2-W', 'H-P2-F1', 'H-P2-F2'}), (ap_[REM]['parent_plate_id'], {p['heat_no'] for p in a['plates'] if p['source_type'] == 'MILL_PLATE'}))
check('13 trace', 'assembly H-1: 4 COs (web, 2 flange, stiffener-from-remnant), 4 tags, 3 BU pieces', (sorted([CO_W, CO_F1, CO_F2, CO_S]), 4, 3),
      (sorted(c['id'] for c in a['cutting_orders']), len(a['tags']), len(a['bu_pieces'])))
check('13 trace', 'assembly H-1: 5 kit issues (BU 3 incl. void, FIT 2 incl. void)', (3, 2), (sum(1 for i in a['kit_issues'] if i['stage'] == 'BU'), sum(1 for i in a['kit_issues'] if i['stage'] == 'FIT')))
check('13 trace', 'unknown heat -> empty chain', 0, len(get(f'{PP}/trace/heat', params={'heat_no': 'NO-SUCH-HEAT'}).json()['plates']))
check('13 trace', 'no heat / lot -> 400', 400, get(f'{PP}/trace/heat').status_code)

# ---------------- 14. stock moves ledger ----------------
mv = moves('PLATE', PW)
check('14 moves', 'web plate: ISSUE to staging, CUT out of stock', [('ISSUE', 'WH/Plate', 'PP/Staging'), ('CUT', 'PP/Staging', None)], [m for m in mv if m[0] in ('ISSUE', 'CUT')])
mv = moves('PLATE', REM)
check('14 moves', 'remnant plate: created into WH/Plate, then ISSUE and CUT for the stiffener CO', ['REMNANT', 'ISSUE', 'CUT'], [m[0] for m in mv if m[0] in ('REMNANT', 'ISSUE', 'CUT')])
check('14 moves', 'spare plate: import placed it (TRANSFER none -> WH/Plate), then TRANSFER to E2E/WH-Rack2', [('TRANSFER', None, 'WH/Plate'), ('TRANSFER', 'WH/Plate', 'E2E/WH-Rack2')], moves('PLATE', PX))
mv = moves('TAG', TAG['W'])
check('14 moves', 'web tag: SORT, KIT_ISSUE (iss 1), KIT_ISSUE + KIT_VOID (iss 2), KIT_ISSUE (iss 3)', ['SORT', 'KIT_ISSUE', 'KIT_ISSUE', 'KIT_VOID', 'KIT_ISSUE'], [m[0] for m in mv])
mv = moves('TAG', TAG['S'])
check('14 moves', 'stiffener tag: SORT, 2x TRANSFER, FIT KIT_ISSUE, KIT_VOID, KIT_ISSUE', ['SORT', 'TRANSFER', 'TRANSFER', 'KIT_ISSUE', 'KIT_VOID', 'KIT_ISSUE'], [m[0] for m in mv])
mv = moves('BU', BU1)
check('14 moves', 'BU piece 1: KIT_ISSUE (BU/Line), BU_DONE, TRANSFER, KIT_ISSUE (FIT), KIT_VOID back, KIT_ISSUE (FIT)',
      [('KIT_ISSUE', None, 'BU/Line'), ('BU_DONE', 'BU/Line', 'BU/Stock'), ('TRANSFER', 'BU/Stock', 'E2E/BU-Stock2'), ('KIT_ISSUE', 'E2E/BU-Stock2', 'FIT/WIP'),
       ('KIT_VOID', 'FIT/WIP', 'BU/Stock'), ('KIT_ISSUE', 'BU/Stock', 'FIT/WIP')], mv)
check('14 moves', 'BU piece 2 (voided): KIT_ISSUE then KIT_VOID out of stock', [('KIT_ISSUE', None, 'BU/Line'), ('KIT_VOID', 'BU/Line', None)], moves('BU', BU2))
n_items = int(sql(f"select count(*) from pp_stock_move where plate_id in ({PW},{PF1},{PF2},{PX},{REM}) or tag_id in ({TAG['W']},{TAG['F1']},{TAG['F2']},{TAG['S']}) or bu_piece_id in ({BU1},{BU2},{BU3})"))
check('14 moves', 'ledger rows of this run are all attributed to a user', '0', sql(f"select count(*) from pp_stock_move where (plate_id in ({PW},{PX},{REM}) or tag_id in ({TAG['W']},{TAG['S']}) or bu_piece_id in ({BU1},{BU2},{BU3})) and move_uid is null"))
check('14 moves', 'ledger has entries for every step (>= 40 rows)', True, n_items >= 40)
r = get(f'{PP}/stock/moves', params={'location': 'FIT/WIP'}).json()
check('14 moves', 'location filter FIT/WIP returns moves in or out', True, r['total'] >= 4 and all('FIT/WIP' in (m['from_location'], m['to_location']) for m in r['items']))
s = get(f'{PP}/stock').json()
check('14 stock', 'stock on hand: spare plate at E2E/WH-Rack2, 1 stiffener piece, no BU piece in stock',
      (True, 1, 0), (any(p['id'] == PX and p['location'] == 'E2E/WH-Rack2' for p in s['plates']['items']), sum(t['on_hand'] for t in s['tags']['items'] if t['tag_id'] == TAG['S']), s['bu']['total'] if 'bu' in s else s.get('bu_pieces', {}).get('total', 0)))
check('14 stock', 'stock by kind: plates only', 200, get(f'{PP}/stock', params={'kind': 'PLATE'}).status_code)

# ---------------- 15. viewer reads, cannot write ----------------
reads = [f'{PP}/kits', f'{PP}/kit-issues', f'{PP}/bu-pieces', f'{PP}/buildup/board?project_id={PID}', f'{PP}/stock', f'{PP}/stock/moves', f'{PP}/locations',
         f'{PP}/trace/heat?heat_no=H-P2-W', f'{PP}/trace/assembly/{ASM}', f'{PP}/settings/{PID}', f"{PP}/gate/wo/{WO['A']}", f'{PP}/roles?project_id={PID}&zone_id={ZONE}']
check('15 viewer', 'viewer GET kits / issues / pieces / board / stock / moves / locations / trace / settings / gate / roles all 200', [200] * len(reads),
      [get(p, HV, params={'project_id': PID} if p.endswith('kits') or p.endswith('kit-issues') or p.endswith('bu-pieces') else None).status_code for p in reads])
writes = [('POST', f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 1}), ('PUT', f'{PP}/roles', {'project_id': PID, 'zone_id': ZONE}),
          ('POST', f'{PP}/kit-issues/{ISS3}/void', {'reason': 'viewer try'}), ('POST', f'{PP}/bu-pieces/{BU3}/done', {}), ('POST', f'{PP}/bu-pieces/{BU3}/scrap', {'reason': 'viewer try'}),
          ('POST', f'{PP}/stock/transfer', {'item_type': 'PLATE', 'item_id': PX, 'to_location': 'WH/Plate'}), ('PUT', f'{PP}/settings/{PID}', {'kit_gate_mode': 'OFF'}),
          ('POST', f'{PP}/locations', {'code': 'E2E/V', 'name': 'v', 'kind': 'KIT'}), ('POST', f'{PP}/tags/{TAG["S"]}/sort', {'qty_sorted': 5})]
check('15 viewer', 'viewer write attempts all 403', [403] * len(writes), [requests.request(m, B + p, headers=HV, json=b).status_code for m, p, b in writes])
check('15 viewer', 'viewer cannot release a WO (no orders:update) -> 403', 403, post(f"/wo/{WO['A']}/release", {}, HV).status_code)
check('15 viewer', 'no token -> 401', 401, requests.get(f'{B}{PP}/kits').status_code)
check('15 viewer', 'viewer writes changed nothing', ('ISSUED', 'ISSUED'), (sql(f'select status from pp_kit_issue where id={ISS3}'), sql(f'select status from pp_bu_piece where id={BU3}')))

failed = [x for x in results if not x['pass']]
json.dump({'results': results, 'ids': {'project': PID, 'upload': UPLOAD, 'assembly': ASM, 'wo': WO, 'co': [CO_W, CO_F1, CO_F2, CO_S], 'plates': [PW, PF1, PF2, PX, REM],
                                       'tags': TAG, 'bu_pieces': [BU1, BU2, BU3], 'kit_issues': [ISS1, ISS2, ISS3, f1['id'], f2['id']]}},
          open(args.out, 'w'), indent=1, default=str)
print(f"\n{len(results) - len(failed)}/{len(results)} checks passed -> {args.out}")
sys.exit(1 if failed else 0)
