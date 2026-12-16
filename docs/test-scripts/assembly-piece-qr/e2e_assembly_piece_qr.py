#!/usr/bin/env python3
"""Assembly Piece QR end-to-end over HTTP (LOCAL backend + LOCAL DB only). Plan section 5 items 1-9.

Prereq: docs/test-scripts/part-production-p2/seed-e2e-p2.sql loaded (project PPE2EP2), backend running. Usage:
  python3 -I e2e_assembly_piece_qr.py [--base http://localhost:3100/api/v1] [--out /tmp/pp-e2e-asmqr-results.json]
Logs in ONCE as admin (login is throttled ~5/min). Exit code 1 if any check fails.
"""
import argparse, io, json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse, parse_qs
import requests
from openpyxl import Workbook

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3100/api/v1')
ap.add_argument('--out', default='/tmp/pp-e2e-asmqr-results.json')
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


r = requests.post(f'{B}/auth/login', json={'login': 'admin', 'password': 'BdtDev2026!'})
r.raise_for_status()
H = {'Authorization': 'Bearer ' + r.json()['access_token']}
get = lambda p, **kw: requests.get(B + p, headers=H, **kw)
post = lambda p, body=None: requests.post(B + p, headers=H, json=body)
PP = '/part-production'
AP = PP + '/assembly-pieces'

PID = int(sql("select id from project where project_code='PPE2EP2'"))
UPLOAD = int(sql("select id from cutting_plan_upload where file_id='PPE2EP2-PLATE-1'"))
ZONE = int(sql(f"select id from project_zone where project_id={PID} and code='Z1'"))
ASM = int(sql(f"select a.id from bom_assembly a join bom_dispatch d on d.id=a.dispatch_id where d.project_id={PID} and a.assembly_mark='H-1'"))
# Section-only assembly (no plate parts -> Kit-FIT NA), 3 pieces; the P2 seed has only H-1.
sql(f"insert into bom_assembly (dispatch_id, assembly_mark, name, qty, create_uid, write_uid) "
    f"select dispatch_id, 'SEC-1', 'Section only', 3, create_uid, write_uid from bom_assembly where id={ASM}")
SEC = int(sql(f"select id from bom_assembly where assembly_mark='SEC-1' and dispatch_id=(select dispatch_id from bom_assembly where id={ASM})"))


def xlsx(rows):
    wb = Workbook(); ws = wb.active; ws.title = 'Plates'
    ws.append(['source_plate_no', 'source_type', 'grade', 'thick_mm', 'width_mm', 'length_mm', 'weight_kg', 'heat_no', 'coil_no',
               'production_lot', 'mill_cert_no', 'supplier', 'grn_ref', 'location', 'remark'])
    for r in rows: ws.append(r)
    buf = io.BytesIO(); wb.save(buf); return buf.getvalue()


def plate_row(no, thick, length, heat):
    return [no, 'MILL_PLATE', 'SS400', thick, 1524, length, None, heat, None, None, 'MC-' + no, 'SSI', 'GRN-' + no, None, None]


def kit(stage):
    a = next(x for x in get(f'{PP}/kits', params={'project_id': PID}).json()['assemblies'] if x['id'] == ASM)
    return a['kits'][stage]


# ---------------- 0. setup: import, roles, cut, sort, Kit-BU 2 sets, BU done ----------------
r = requests.post(f'{B}{PP}/plates/import', headers=H, data={'dry_run': 'false'}, files={'file': (
    'pp-e2e-p2-asmqr.xlsx', xlsx([plate_row('P2E-W1', 16, 6096, 'H-P2-W'), plate_row('P2E-F1', 20, 6096, 'H-P2-F1'), plate_row('P2E-F2', 20, 6096, 'H-P2-F2')]),
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}).json()
check('0 setup', 'import 3 plates', (True, 3), (r['ok'], r['created_count']))
plates = {p['source_plate_no']: p['id'] for p in get(f'{PP}/plates', params={'q': 'P2E-'}).json()['items']}
check('0 setup', 'accept role suggestions', 200, requests.put(f'{B}{PP}/roles', headers=H, json={'project_id': PID, 'zone_id': ZONE, 'accept_suggestions': True}).status_code)
post(f'{PP}/cutting-orders/generate', {'upload_id': UPLOAD})
cos = {(c['nesting']['cuttingplan_number'], c['seq']): c['id'] for c in get(f'{PP}/cutting-orders', params={'upload_id': UPLOAD}).json()['items']}
CO_W, CO_F1, CO_F2, CO_S = cos[('PPE2EP2-N1', 1)], cos[('PPE2EP2-N2', 1)], cos[('PPE2EP2-N2', 2)], cos[('PPE2EP2-N3', 1)]
for co, pl in ((CO_W, plates['P2E-W1']), (CO_F1, plates['P2E-F1']), (CO_F2, plates['P2E-F2'])):
    post(f'{PP}/cutting-orders/{co}/reserve', {'plate_id': pl}); post(f'{PP}/cutting-orders/{co}/issue')
REM = post(f'{PP}/cutting-orders/{CO_W}/cut', {}).json()['remnants'][0]['id']
post(f'{PP}/cutting-orders/{CO_F1}/cut', {}); post(f'{PP}/cutting-orders/{CO_F2}/cut', {})
post(f'{PP}/cutting-orders/{CO_S}/reserve', {'plate_id': REM}); post(f'{PP}/cutting-orders/{CO_S}/issue'); post(f'{PP}/cutting-orders/{CO_S}/cut', {})
for co, q in ((CO_W, 2), (CO_F1, 2), (CO_F2, 2), (CO_S, 5)):
    tag = get(f'{PP}/cutting-orders/{co}').json()['tags'][0]['id']
    post(f'{PP}/tags/{tag}/sort', {'qty_sorted': q, 'location_code': 'KIT/Area'})
check('0 setup', 'BU kit READY with 2 sets', ('READY', 2), (kit('bu')['status'], kit('bu')['sets_ready']))
r = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'BU', 'sets': 2}).json()
BU = [p['id'] for p in r['bu_pieces_created']]
for b in BU: post(f'{PP}/bu-pieces/{b}/done', {})
check('0 setup', 'Kit-BU 2 sets -> 2 BU pieces IN_STOCK; FIT kit READY 2', (2, ('READY', 2)), (len(BU), (kit('fit')['status'], kit('fit')['sets_ready'])))
check('0 setup', 'Kit-BU issue creates no assembly piece', '0', sql(f'select count(*) from pp_assembly_piece where project_id={PID}'))

# ---------------- 1. Kit-FIT x2 -> /001 /002, distinct BU pieces ----------------
f1 = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'FIT', 'sets': 1}).json()
f2 = post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'FIT', 'sets': 1}).json()
p1, p2 = f1['assembly_pieces'][0], f2['assembly_pieces'][0]
check('1 fit x2', 'two Kit-FIT issues -> codes H-1/001 and H-1/002, serials 1, 2', (['H-1/001', 'H-1/002'], [1, 2]), ([p1['code'], p2['code']], [p1['serial_no'], p2['serial_no']]))
check('1 fit x2', 'pieces linked to distinct BU pieces (the two from Kit-BU)', (2, sorted(BU)), (len({p1['bu_piece_id'], p2['bu_piece_id']}), sorted([p1['bu_piece_id'], p2['bu_piece_id']])))
check('1 fit x2', 'list by assembly: 2 ACTIVE, qty_total 2, remaining 0, over_qty 0', (2, 2, 0, 0),
      (lambda l: (len(l['pieces']), l['qty_total'], l['remaining'], l['over_qty']))(get(AP, params={'project_id': PID, 'assembly_id': ASM, 'status': 'ACTIVE'}).json()))
check('1 fit x2', 'history PP_ASM_PIECE null->ACTIVE for both', '2', sql(f"select count(*) from cutting_plan_change where entity='PP_ASM_PIECE' and entity_id in ({p1['id']},{p2['id']}) and new_value='ACTIVE'"))

# ---------------- 2. kit-issue detail piece_labels ----------------
d = get(f"{PP}/kit-issues/{f1['id']}").json()
lab = d['piece_labels'][0]
q = parse_qs(urlparse(lab['url']).query)
check('2 labels', 'kit-issue detail: 1 piece_label, qr is a PNG data URL', (1, True), (len(d['piece_labels']), lab['qr'].startswith('data:image/png;base64,')))
check('2 labels', 'label url carries p, m, s', ({'p': ['PPE2EP2'], 'm': ['H-1'], 's': ['1']}, '/part-production/assembly-pieces/scan'), (q, urlparse(lab['url']).path))
check('2 labels', 'label code / zone / qty_total / piece_id', ('H-1/001', 'Z1', 2, p1['id']), (lab['code'], lab['zone'], lab['qty_total'], lab['piece_id']))
lb = get(f'{AP}/labels', params={'kit_issue_id': f1['id']}).json()['labels']
check('2 labels', 'labels?kit_issue_id agrees; two selectors -> 400', ([p1['id']], 400), ([x['piece_id'] for x in lb], get(f'{AP}/labels', params={'kit_issue_id': f1['id'], 'assembly_id': ASM}).status_code))
check('2 labels', 'printed -> print_count 1', (200, 1), (post(f'{AP}/printed', {'ids': [p1['id']]}).status_code, get(f"{AP}/{p1['id']}").json()['piece']['print_count']))

# ---------------- 3. resolve ----------------
r = get(f'{AP}/resolve', params={'project_code': 'ppe2ep2', 'mark': ' h-1 ', 'serial': 1})
check('3 resolve', 'resolve (project case-insensitive, mark trimmed/upper-cased) returns the same piece as :id', (200, p1['id'], 'H-1/001'),
      (r.status_code, r.json()['piece']['id'], r.json()['piece']['code']))
check('3 resolve', 'resolve equals detail by id', get(f"{AP}/{p1['id']}").json()['piece']['id'], r.json()['piece']['id'])
check('3 resolve', 'unknown serial 404, unknown project 404', (404, 404),
      (get(f'{AP}/resolve', params={'project_code': 'PPE2EP2', 'mark': 'H-1', 'serial': 9}).status_code, get(f'{AP}/resolve', params={'project_code': 'NOPE', 'mark': 'H-1', 'serial': 1}).status_code))

# ---------------- 4. detail heats ----------------
dt = get(f"{AP}/{p1['id']}").json()
fit_heats = {(l['part_mark'], l['heat_no']) for l in dt['kit_issue']['lines']}
bu_heats = {(l['part_mark'], l['heat_no']) for l in dt['bu_piece']['kit_issue']['lines']}
check('4 detail', 'Kit-FIT lines: stiffener S-1 heat (remnant of the web plate) H-P2-W', {('S-1', 'H-P2-W')}, fit_heats)
check('4 detail', 'BU chain (Kit-BU lines): W-1 H-P2-W + F-1 flange heats', ({('W-1', 'H-P2-W')}, True), (
    {x for x in bu_heats if x[0] == 'W-1'}, {x for x in bu_heats if x[0] == 'F-1'} <= {('F-1', 'H-P2-F1'), ('F-1', 'H-P2-F2')} and any(x[0] == 'F-1' for x in bu_heats)))
check('4 detail', 'detail: bu_piece id + ISSUED by Kit-FIT, kit_issue code, trace_precision PIECE, bom active, project', (p1['bu_piece_id'], 'ISSUED', f1['code'], 'PIECE', True, 'PPE2EP2'),
      (dt['bu_piece']['id'], dt['bu_piece']['status'], dt['kit_issue']['code'], dt['trace_precision'], dt['bom_active'], dt['project']['project_code']))

# ---------------- 5. trace/assembly-piece subset of trace/assembly ----------------
tp = get(f"{PP}/trace/assembly-piece/{p1['id']}").json()
ta = get(f'{PP}/trace/assembly/{ASM}').json()
pp_plates, a_plates = {x['id'] for x in tp['plates']}, {x['id'] for x in ta['plates']}
check('5 trace', 'piece plates are a non-empty subset of assembly plates', (True, True), (len(pp_plates) > 0, pp_plates <= a_plates))
check('5 trace', 'piece scope: Kit-FIT issue + Kit-BU issue only, its BU piece only, trace_precision PIECE', ({f1['id'], int(sql(f"select kit_issue_id from pp_bu_piece where id={p1['bu_piece_id']}"))}, [p1['bu_piece_id']], 'PIECE'),
      ({i['id'] for i in tp['kit_issues']}, [b['id'] for b in tp['bu_pieces']], tp['trace_precision']))
check('5 trace', 'assembly graph lists both pieces; unknown piece -> 404', ({p1['id'], p2['id']}, 404), ({x['id'] for x in ta['assembly_pieces']}, get(f'{PP}/trace/assembly-piece/99999999').status_code))

# ---------------- 6 + 9a. void FIT -> pieces VOID, BU back; re-issue in parallel -> /003 /004 ----------------
v = post(f"{PP}/kit-issues/{f1['id']}/void", {'reason': 'void piece 1 for re-issue'}).json()
check('6 void', 'void Kit-FIT 1: voided_pieces lists /001; piece VOID; BU piece back IN_STOCK', ([('H-1/001', 0)], 'VOID', 'IN_STOCK'),
      ([(x['code'], x['print_count'] - 1) for x in v['voided_pieces']], sql(f"select status from pp_assembly_piece where id={p1['id']}"), sql(f"select status from pp_bu_piece where id={p1['bu_piece_id']}")))
v = post(f"{PP}/kit-issues/{f2['id']}/void", {'reason': 'void piece 2 for re-issue'}).json()
check('6 void', 'void Kit-FIT 2 too: both pieces VOID, both BU pieces IN_STOCK', (['VOID', 'VOID'], ['IN_STOCK', 'IN_STOCK']),
      (sql(f'select status from pp_assembly_piece where id in ({p1["id"]},{p2["id"]}) order by id').split('\n'), sql(f'select status from pp_bu_piece where id in ({BU[0]},{BU[1]}) order by id').split('\n')))
check('6 void', 'VOID labels are not printed (ACTIVE only)', [], get(f'{AP}/labels', params={'ids': f'{p1["id"]},{p2["id"]}'}).json()['labels'])
with ThreadPoolExecutor(2) as ex:
    rs = [f.result() for f in [ex.submit(lambda: post(f'{PP}/kits/issue', {'assembly_id': ASM, 'stage': 'FIT', 'sets': 1})) for _ in range(2)]]
KIT_PIECE = rs[0].json()['assembly_pieces'][0]['id']
codes = sorted(x.json()['assembly_pieces'][0]['code'] for x in rs if x.status_code == 201)
check('6 void', 're-issue continues after the voided serials: /003 /004 (never reused)', (['201', '201'], ['H-1/003', 'H-1/004']), (sorted(str(x.status_code) for x in rs), codes))
check('9 concurrency', 'two parallel Kit-FIT issues: no duplicate (project, mark, serial); serials 1-4 each once', ('4', '4', 1, 4),
      (sql(f"select count(*) from pp_assembly_piece where project_id={PID}"), sql(f"select count(distinct serial_no) from pp_assembly_piece where project_id={PID}"),
       int(sql(f"select max(c) from (select count(*) c from pp_assembly_piece where project_id={PID} group by mark_key, serial_no) x")), int(sql(f"select max(serial_no) from pp_assembly_piece where project_id={PID}"))))
check('9 concurrency', 'one ACTIVE piece per BU piece (partial unique index) after re-issue', ('2', '2'),
      (sql(f"select count(distinct bu_piece_id) from pp_assembly_piece where project_id={PID} and status='ACTIVE'"), sql(f"select count(*) from pp_assembly_piece where project_id={PID} and status='ACTIVE'")))

# ---------------- 7. manual generate ----------------
r = post(f'{AP}/generate', {'assembly_id': ASM})
check('7 manual', 'generate for a kitted assembly (Kit-FIT ISSUED) -> 409', 409, r.status_code)
check('7 manual', 'generate count 0 -> 400', 400, post(f'{AP}/generate', {'assembly_id': SEC, 'count': 0}).status_code)
check('7 manual', 'section-only assembly Kit-FIT is NA (not in kits list: no plate parts) -> generate over remaining (count 4 of 3) -> 409', 409, post(f'{AP}/generate', {'assembly_id': SEC, 'count': 4}).status_code)
# 9b: 4 parallel count=1 against remaining 3 -> three 201 + one 409
with ThreadPoolExecutor(4) as ex:
    rs = [f.result() for f in [ex.submit(lambda: post(f'{AP}/generate', {'assembly_id': SEC, 'count': 1})) for _ in range(4)]]
check('9 concurrency', 'four parallel manual generates (count 1) vs remaining 3: [201,201,201,409]', [201, 201, 201, 409], sorted(x.status_code for x in rs))
sec = get(AP, params={'project_id': PID, 'assembly_id': SEC}).json()
check('9 concurrency', 'manual serials 1,2,3 each once, codes SEC-1/00n, all manual (kit_issue_id null)', ([1, 2, 3], ['SEC-1/001', 'SEC-1/002', 'SEC-1/003'], [None] * 3),
      (sorted(x['serial_no'] for x in sec['pieces']), sorted(x['code'] for x in sec['pieces']), [x['kit_issue_id'] for x in sec['pieces']]))
check('7 manual', 'section-only list summary: qty_total 3, active 3, remaining 0', (3, 3, 0), (sec['qty_total'], sec['active'], sec['remaining']))
check('7 manual', 'generate again -> 409 (nothing remaining)', 409, post(f'{AP}/generate', {'assembly_id': SEC}).status_code)
m1 = next(x for x in sec['pieces'] if x['serial_no'] == 1)
r = post(f"{AP}/{m1['id']}/void", {'reason': 'misprinted label'})
check('7 manual', 'manual void -> 200 VOID; second void -> 409', (200, 'VOID', 409), (r.status_code, r.json().get('status'), post(f"{AP}/{m1['id']}/void", {'reason': 'misprinted label'}).status_code))
check('7 manual', 'void without a 5-char reason -> 400', 400, post(f"{AP}/{[x for x in sec['pieces'] if x['serial_no'] == 2][0]['id']}/void", {'reason': 'x'}).status_code)
check('7 manual', 'kit-linked piece cannot be voided manually -> 409', 409, post(f"{AP}/{KIT_PIECE}/void", {'reason': 'try manual void'}).status_code)
r = post(f'{AP}/generate', {'assembly_id': SEC})
check('7 manual', 'after a void: generate continues at /004 (serial never reused), 1 piece', (201, ['SEC-1/004']), (r.status_code, [x['code'] for x in r.json()['assembly_pieces']]))
check('7 manual', 'manual piece detail: no kit issue / BU piece, manual true, PIECE precision', (None, None, True), (lambda d: (d['kit_issue'], d['bu_piece'], d['piece']['manual']))(get(f"{AP}/{m1['id']}").json()))
check('7 manual', 'manual pieces never appear in the heat / assembly graphs', ([], False),
      ([x for x in get(f'{PP}/trace/heat', params={'heat_no': 'H-P2-W'}).json()['assembly_pieces'] if x['assembly_mark'] == 'SEC-1'],
       any(x['assembly_mark'] == 'SEC-1' for x in get(f'{PP}/trace/assembly/{ASM}').json()['assembly_pieces'])))

# ---------------- 8. trace/heat assembly_pieces ----------------
t = get(f'{PP}/trace/heat', params={'heat_no': 'H-P2-W'}).json()
tp_ = {x['code']: x for x in t['assembly_pieces']}
check('8 heat', 'trace/heat H-P2-W includes assembly_pieces: /001 /002 VOID (kept), /003 /004 ACTIVE', ({'H-1/001': 'VOID', 'H-1/002': 'VOID', 'H-1/003': 'ACTIVE', 'H-1/004': 'ACTIVE'}),
      {c: x['status'] for c, x in tp_.items()})
check('8 heat', 'piece row fields: kit_issue_id, bu_piece_id, zone_id, assembly_mark', (True, 'H-1', ZONE), (all(x['kit_issue_id'] and x['bu_piece_id'] for x in tp_.values()), tp_['H-1/003']['assembly_mark'], tp_['H-1/003']['zone_id']))

failed = [x for x in results if not x['pass']]
json.dump({'results': results}, open(args.out, 'w'), indent=1, default=str)
print(f"\n{len(results) - len(failed)}/{len(results)} checks passed -> {args.out}")
sys.exit(1 if failed else 0)
