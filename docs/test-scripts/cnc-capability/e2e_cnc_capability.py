#!/usr/bin/env python3
"""CNC capability check (S30-CAP) end-to-end over HTTP (LOCAL backend + LOCAL DB only).

Prereq: seed-e2e-cap.sql loaded, backend running (FILE_STORAGE_DRIVER=local, API_PUBLIC_URL = the backend URL). Usage:
  python3 -I e2e_cnc_capability.py [--base http://localhost:3100/api/v1] [--out /tmp/cap-e2e-results.json]
Prints one line per check and writes the results JSON (used to fill the report). Exit code 1 if any check fails.

Flow: machine config -> criteria / form -> Cutting Orders -> issue gate (MACHINE_REQUIRED, CAPABILITY_BLOCK) -> photo upload ->
tests (input errors, server-side verdict, client result ignored) -> weekly / monthly -> consumable change -> QC confirm /
mismatch -> issue OK -> void -> override (403 / 409 / 200 + qc_100) -> qc100-done -> release clears -> WARN mode -> OFF mode ->
tech mismatch / unconfigured -> identical values -> overdue weekly (BLOCK / PLAN downgrade / QC pending) -> permissions.
Audit round (S30-CAP-AUD): a weekly / monthly waiting for QC never lifts a BLOCK (adds QC_PENDING only); QC MISMATCH can only
downgrade; nobody QCs their own test (QC_SAME_PERSON); one photo per test (PHOTO_REUSED) and the photo must not be empty;
capability_plan on CO detail / reserve, capability_by_technology on the CO list; a FAIL needs a re-test before a void.
"""
import argparse, json, subprocess, sys, time, uuid
from datetime import datetime, timedelta, timezone
import requests

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3100/api/v1')
ap.add_argument('--out', default='/tmp/cap-e2e-results.json')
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


HP = login('cap_planner')   # part-production view/update + machine-capability view/create (no update, no delete)
HQ = login('cap_qc')        # machine-capability view/update (QC re-measure, config), no delete
HL = login('cap_lead')      # part-production view/create/update + machine-capability view/create/update/delete (void, override)
HV = login('cap_viewer')    # view only
get = lambda p, h=HP, **kw: requests.get(B + p, headers=h, **kw)
post = lambda p, body=None, h=HP, **kw: requests.post(B + p, headers=h, json=body, **kw)
put = lambda p, body=None, h=HL: requests.put(B + p, headers=h, json=body)
MC = '/machine-capability'
PP = '/part-production'
code = lambda r: (r.json() or {}).get('code') if r.headers.get('content-type', '').startswith('application/json') else None
codes = lambda reasons: sorted(x['code'] for x in reasons)
TODAY = datetime.now(timezone(timedelta(hours=7))).date()

M = {c: int(i) for c, i in (r.split('|') for r in sql("select replace(code,'CAPE-',''), id from equipment_resource where code like 'CAPE-%'").split('\n'))}
UP = int(sql("select id from cutting_plan_upload where file_id='PPCAPE2E-PLATE-1'"))
PL = {k: int(v) for k, v in (r.split('|') for r in sql("select replace(source_plate_no,'CAPE-',''), id from pp_plate where source_plate_no like 'CAPE-%'").split('\n'))}
UID = {u: int(i) for u, i in (r.split('|') for r in sql("select login, id from res_users where login like 'cap\\_%'").split('\n'))}


def co_row(co):
    r = sql(f"select status, coalesce(machine_id::text,''), qc_100, coalesce(capability_override_reason,''), coalesce(capability_override_uid::text,''), qc_100_done_at is not null from pp_cutting_order where id={co}").split('|')
    return {'status': r[0], 'machine': int(r[1]) if r[1] else None, 'qc_100': r[2] == 't', 'reason': r[3], 'uid': int(r[4]) if r[4] else None, 'qc_done': r[5] == 't'}


def changes(co):
    return sql(f"select field from cutting_plan_change where entity='PP_CO' and entity_id={co} order by id").split('\n')


def photo(h=HP):
    r = post(f'{MC}/photos/presigned-upload', {'content_type': 'image/jpeg'}, h)
    j = r.json()
    up = requests.post(j['url'].replace('http://localhost:3000', B.split('/api/v1')[0]), headers=h, files={'file': ('p.jpg', b'\xff\xd8\xff\xe0e2e', 'image/jpeg')})
    assert up.status_code in (200, 201), (up.status_code, up.text)
    return j['key']


def meas(rows):
    """rows: (metric, sample_no, measured[, nominal])"""
    return [{'metric': r[0], 'sample_no': r[1], 'measured': r[2], **({'nominal': r[3]} if len(r) > 3 else {})} for r in rows]


def new_test(machine, level, tech, thick, rows, trig='SHIFT_START', h=HP, extra=None, key=None):
    body = {'machine_id': machine, 'level': level, 'technology': tech, 'thick_mm': thick, 'trigger': trig,
            'photo_key': key or photo(h), 'measurements': meas(rows), **(extra or {})}
    return post(f'{MC}/tests', body, h)


def chk(machine, tech='PLASMA', ctx='RELEASE', **kw):
    return get(f'{MC}/check', params={'machine_id': machine, 'technology': tech, 'context': ctx, **kw}).json()


def rs(r):
    return {x['metric'] + '#' + str(x['sample_no']): x['verdict'] for x in r['measurements'] if x['source'] == 'OPERATOR'}


# reading sets (thickness 16 mm: SIZE_DEV pass 1.0 / limited 2.0, SQUARENESS pass 1.12 / limited 1.76, KERF is recorded only)
Q_FAIL = [('KERF_MM', 1, 1.9), ('SIZE_DEV_MM', 1, 103.0, 100), ('SIZE_DEV_MM', 2, 100.2, 100), ('SQUARENESS_MM', 1, 0.5)]
Q_PASS1 = [('KERF_MM', 1, 1.9), ('SIZE_DEV_MM', 1, 100.3, 100), ('SIZE_DEV_MM', 2, 99.8, 100), ('SQUARENESS_MM', 1, 0.5)]
Q_PASS2 = [('KERF_MM', 1, 2.0), ('SIZE_DEV_MM', 1, 100.2, 100), ('SIZE_DEV_MM', 2, 99.9, 100), ('SQUARENESS_MM', 1, 0.4)]
W_FAIL = [('ERR_PER_M_MM', 1, 1.5), ('AXIS_SQUARENESS_MM', 1, 0.1), ('REPEAT_MM', 1, 0.1), ('STRAIGHTNESS_MM', 1, 0.1)]
W_PASS = [('ERR_PER_M_MM', 1, 0.2), ('AXIS_SQUARENESS_MM', 1, 0.1), ('REPEAT_MM', 1, 0.1), ('STRAIGHTNESS_MM', 1, 0.1)]
MO_PASS = ([('SIZE_DEV_MM', i + 1, v, 100) for i, v in enumerate([100.2, 99.9, 100.1, 100.3])]
           + [('SQUARENESS_MM', i + 1, v) for i, v in enumerate([0.5, 0.4, 0.6, 0.5])] + [('SURFACE_OK', i + 1, 1) for i in range(4)])

# ---------------- 1. machine config ----------------
r = get(f'{MC}/machines/{M["PL1"]}/config', HV)
check('1 config', 'viewer reads an unconfigured machine: configured false, mode OFF', (200, False, 'OFF'), (r.status_code, r.json()['configured'], r.json()['config']['mode']))
check('1 config', 'planner (no update) cannot set config -> 403', 403, put(f'{MC}/machines/{M["PL1"]}/config', {'mode': 'ENFORCE', 'technologies': ['PLASMA']}, HP).status_code)
check('1 config', 'unknown mode -> 400', 400, put(f'{MC}/machines/{M["PL1"]}/config', {'mode': 'FOO', 'technologies': ['PLASMA']}).status_code)
r = put(f'{MC}/machines/{M["PL1"]}/config', {'mode': 'ENFORCE', 'technologies': []})
check('1 config', 'ENFORCE without a technology -> 400 NO_TECHNOLOGY', (400, 'NO_TECHNOLOGY'), (r.status_code, code(r)))
check('1 config', 'unknown machine -> 404', 404, put(f'{MC}/machines/999999/config', {'mode': 'OFF', 'technologies': []}).status_code)
for name, mode in (('PL1', 'ENFORCE'), ('PL2', 'OFF'), ('PL3', 'WARN'), ('PL5', 'ENFORCE')):
    r = put(f'{MC}/machines/{M[name]}/config', {'mode': mode, 'technologies': ['PLASMA']}, HQ)
    check('1 config', f'cap_qc (update) sets {name} {mode} PLASMA', (200, True, mode, ['PLASMA']), (r.status_code, r.json()['configured'], r.json()['config']['mode'], r.json()['config']['technologies']))
b = get(f'{MC}/board', HV).json()
check('1 config', 'board lists the machines with their mode', {'PL1': 'ENFORCE', 'PL2': 'OFF', 'PL3': 'WARN', 'PL4': 'OFF', 'PL5': 'ENFORCE'},
      {i['code'].replace('CAPE-', ''): i['mode'] for i in b['items'] if i['code'].startswith('CAPE-')})
check('1 config', 'PL4 stays unconfigured', False, [i for i in b['items'] if i['code'] == 'CAPE-PL4'][0]['configured'])

# ---------------- 2. criteria and form ----------------
c = get(f'{MC}/criteria', HV, params={'level': 'QUICK', 'technology': 'PLASMA'}).json()['items']
check('2 form', 'active QUICK PLASMA criteria: KERF, SIZE_DEV, SQUARENESS', ['KERF_MM', 'SIZE_DEV_MM', 'SQUARENESS_MM'], [x['metric'] for x in c])
r = get(f'{MC}/form', params={'machine_id': M['PL1'], 'level': 'QUICK', 'technology': 'PLASMA', 'thick_mm': 16})
f = r.json()
sq = [x for x in f['criteria'] if x['metric'] == 'SQUARENESS_MM'][0]
check('2 form', 'form at 16 mm: SQUARENESS limits 1.12 / 1.76, SIZE needs a nominal, KERF not judged, photo required, no verdict field',
      (200, 1.12, 1.76, True, False, True, False), (r.status_code, sq['pass_limit'], sq['limited_limit'], [x for x in f['criteria'] if x['metric'] == 'SIZE_DEV_MM'][0]['needs_nominal'],
       [x for x in f['criteria'] if x['metric'] == 'KERF_MM'][0]['judged'], f['photo_required'], 'result' in f or 'verdict' in f))
r = get(f'{MC}/form', params={'machine_id': M['PL1'], 'level': 'QUICK', 'technology': 'GAS', 'thick_mm': 16})
check('2 form', 'form for a technology the machine is not set up for -> 400 MACHINE_TECH_MISMATCH', (400, 'MACHINE_TECH_MISMATCH'), (r.status_code, code(r)))
crit = {'level': 'QUICK', 'technology': 'PLASMA', 'metric': 'KERF_MM', 'unit': 'mm', 'eval': 'RANGE', 'min_readings': 1, 'basis': 'ASSUMPTION'}
check('2 form', 'planner (no update) cannot create a criterion -> 403', 403, post(f'{MC}/criteria', crit, HP).status_code)
r = post(f'{MC}/criteria', crit, HL)
check('2 form', 'a second active KERF criterion for the same band -> 409 CRITERION_EXISTS', (409, 'CRITERION_EXISTS'), (r.status_code, code(r)))

# ---------------- 3. Cutting Orders ----------------
r = post(f'{PP}/cutting-orders/generate', {'upload_id': UP}, HL)
check('3 co', 'generate: 5 Cutting Orders (4 plasma + 1 gas), 9 tags', (200, 5, 9), (r.status_code, r.json()['created'], r.json()['tags_created']))
rows = sql("select co.id from pp_cutting_order co join cutting_plan_nesting n on n.id=co.nesting_id where n.upload_id=" + str(UP) + " order by n.cuttingplan_number, co.seq").split('\n')
CO = [int(x) for x in rows]
CO1, CO2, CO3, CO4, CO5 = CO
d = get(f'{PP}/cutting-orders/{CO1}').json()
check('3 co', 'DRAFT CO detail carries capability_plan (PLAN): PLASMA, 4 machines, 2 ready (PL2 OFF, PL5 only WEEKLY_DUE), no BLOCK severity, no can_override',
      ('PLAN', 'PLASMA', 4, 2, False, False), (d['capability_plan']['context'], d['capability_plan']['technology'], d['capability_plan']['total'], d['capability_plan']['ready'],
       any(x['severity'] == 'BLOCK' for i in d['capability_plan']['items'] for x in i['reasons']), 'can_override' in d['capability_plan']))
reserved = {}
for co, pl in zip(CO, ['P1', 'P2', 'P3', 'P4', 'G1']):
    r = post(f'{PP}/cutting-orders/{co}/reserve', {'plate_id': PL[pl]}, HL)
    reserved[co] = r.json()
    check('3 co', f'reserve CO {co} with plate {pl}', (200, 'RESERVED'), (r.status_code, r.json()['status']))
ready = {i['code']: i['ready'] for i in reserved[CO1]['capability_plan']['items']}
check('3 co', 'reserve response carries capability_plan with per-machine ready flags (PL1 / PL3 not ready, PL2 / PL5 ready)',
      {'CAPE-PL1': False, 'CAPE-PL2': True, 'CAPE-PL3': False, 'CAPE-PL5': True}, ready)
gas = get(f'{PP}/cutting-orders/{CO5}').json()['capability_plan']
check('3 co', 'gas CO capability_plan: GAS, no machine configured -> 0 / 0', ('GAS', 0, 0), (gas['technology'], gas['ready'], gas['total']))
lst = get(f'{PP}/cutting-orders', params={'upload_id': UP}).json()
check('3 co', 'CO list: capability_by_technology PLASMA 2/4 ready, GAS 0/0; rows carry capability_technology',
      ({'ready': 2, 'total': 4}, {'ready': 0, 'total': 0}, ['GAS', 'PLASMA', 'PLASMA', 'PLASMA', 'PLASMA']),
      (lst['capability_by_technology'].get('PLASMA'), lst['capability_by_technology'].get('GAS'), sorted(i['capability_technology'] for i in lst['items'])))
r = get(f'{PP}/cutting-orders/{CO1}/machines').json()
check('3 co', 'machines of CO1 (plasma): machine_required, can_override false for the planner, PL1 BLOCK, PL2 OFF -> OK, PL3 WARN, PL5 WARN, PL4 not listed',
      (True, False, 'PLASMA', {'CAPE-PL1': 'BLOCK', 'CAPE-PL2': 'OK', 'CAPE-PL3': 'WARN', 'CAPE-PL5': 'WARN'}),
      (r['machine_required'], r['can_override'], r['technology'], {i['code']: i['verdict'] for i in r['items']}))
check('3 co', 'machines of CO1 as lead: can_override true', True, get(f'{PP}/cutting-orders/{CO1}/machines', HL).json()['can_override'])
r = get(f'{PP}/cutting-orders/{CO5}/machines').json()
check('3 co', 'machines of the gas CO: no machine required, no machine configured for GAS', (False, 'GAS', []), (r['machine_required'], r['technology'], r['items']))

# ---------------- 4. issue gate before any test ----------------
r = post(f'{PP}/cutting-orders/{CO1}/issue', {})
check('4 gate', 'issue without machine while an ENFORCE machine does PLASMA -> 400 MACHINE_REQUIRED', (400, 'MACHINE_REQUIRED'), (r.status_code, code(r)))
r = post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL4']})
check('4 gate', 'issue with an unconfigured machine -> 400 MACHINE_NOT_CONFIGURED', (400, 'MACHINE_NOT_CONFIGURED'), (r.status_code, code(r)))
r = post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL1']})
j = r.json()
check('4 gate', 'issue with PL1, no test on record -> 409 CAPABILITY_BLOCK, can_override false, reasons quick / weekly / monthly',
      (409, 'CAPABILITY_BLOCK', False, ['MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER']), (r.status_code, j.get('code'), j.get('can_override'), codes(j['reasons'])))
check('4 gate', 'blocked issue changed nothing: CO still RESERVED, no machine', ('RESERVED', None, False), (co_row(CO1)['status'], co_row(CO1)['machine'], co_row(CO1)['qc_100']))
check('4 gate', 'viewer cannot issue (no part-production update) -> 403', 403, post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL1']}, HV).status_code)

# ---------------- 5. photo upload + test input errors ----------------
check('5 photo', 'viewer cannot ask for an upload URL -> 403', 403, post(f'{MC}/photos/presigned-upload', {'content_type': 'image/jpeg'}, HV).status_code)
check('5 photo', 'content type text/html refused -> 400', 400, post(f'{MC}/photos/presigned-upload', {'content_type': 'text/html'}).status_code)
r = post(f'{MC}/photos/presigned-upload', {'content_type': 'image/png'})
j = r.json()
check('5 photo', 'presigned upload: key under capability/<yyyy>/<mm>/<uuid>.png, POST method', (200, True, 'POST', True),
      (r.status_code, j['key'].startswith('capability/') and j['key'].endswith('.png'), j['method'], len(j['key'].split('/')) == 4))
up = requests.post(j['url'].replace('http://localhost:3000', B.split('/api/v1')[0]), headers=HP, files={'file': ('p.png', b'\x89PNGe2e', 'image/png')})
check('5 photo', 'local-driver upload of the photo works', True, up.status_code in (200, 201))
KEY = j['key']
r = post(f'{MC}/photos/presigned-upload', {'content_type': 'image/jpeg'})
ek = r.json()
up = requests.post(ek['url'].replace('http://localhost:3000', B.split('/api/v1')[0]), headers=HP, files={'file': ('e.jpg', b'', 'image/jpeg')})
if up.status_code in (200, 201):
    r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1, key=ek['key'])
    check('5 photo', 'an empty (0-byte) photo -> 400 PHOTO_EMPTY', (400, 'PHOTO_EMPTY'), (r.status_code, code(r)))
else:
    check('5 photo', 'an empty (0-byte) photo is refused (at upload or at submit)', True, up.status_code >= 400)
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1, key='capability/2026/12/' + str(uuid.uuid4()) + '.jpg')
check('5 input', 'photo key never uploaded -> 400 PHOTO_NOT_FOUND', (400, 'PHOTO_NOT_FOUND'), (r.status_code, code(r)))
for k, name in (('other/abc/def123.jpg', 'a key outside capability/'), ('capability/../secret/file1.jpg', 'a key with ..')):
    r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1, key=k)
    check('5 input', f'{name} -> 400 BAD_PHOTO_KEY', (400, 'BAD_PHOTO_KEY'), (r.status_code, code(r)))
check('5 input', 'viewer cannot record a test -> 403', 403, new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1, h=HV, key=KEY).status_code)
r = new_test(M['PL4'], 'QUICK', 'PLASMA', 16, Q_PASS1, key=KEY)
check('5 input', 'test on an unconfigured machine -> 400 MACHINE_NOT_CONFIGURED', (400, 'MACHINE_NOT_CONFIGURED'), (r.status_code, code(r)))
r = new_test(M['PL1'], 'QUICK', 'GAS', 16, Q_PASS1, key=KEY)
check('5 input', 'test for a technology the machine does not do -> 400 MACHINE_TECH_MISMATCH', (400, 'MACHINE_TECH_MISMATCH'), (r.status_code, code(r)))
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, [x for x in Q_PASS1 if x[0] != 'SQUARENESS_MM'], key=KEY)
check('5 input', 'missing SQUARENESS reading -> 400 MISSING_READINGS', (400, 'MISSING_READINGS'), (r.status_code, code(r)))
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, [x for x in Q_PASS1 if x[:2] != ('SIZE_DEV_MM', 2)], key=KEY)
check('5 input', 'only 1 of 2 SIZE_DEV readings -> 400 MISSING_READINGS', (400, 'MISSING_READINGS'), (r.status_code, code(r)))
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1 + [('NOPE_MM', 1, 1.0)], key=KEY)
check('5 input', 'unknown metric -> 400 UNKNOWN_METRIC', (400, 'UNKNOWN_METRIC'), (r.status_code, code(r)))
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1 + [('SQUARENESS_MM', 1, 0.5)], key=KEY)
check('5 input', 'same metric + sample twice -> 400 DUPLICATE_READING', (400, 'DUPLICATE_READING'), (r.status_code, code(r)))
check('5 input', 'thickness 600 mm -> 400', 400, new_test(M['PL1'], 'QUICK', 'PLASMA', 600, Q_PASS1, key=KEY).status_code)
check('5 input', 'level DAILY -> 400', 400, new_test(M['PL1'], 'DAILY', 'PLASMA', 16, Q_PASS1, key=KEY).status_code)
bad = meas(Q_PASS1); bad[1]['measured'] = 'abc'
check('5 input', 'measured "abc" -> 400', 400, post(f'{MC}/tests', {'machine_id': M['PL1'], 'level': 'QUICK', 'technology': 'PLASMA', 'thick_mm': 16, 'trigger': 'SHIFT_START', 'photo_key': KEY, 'measurements': bad}).status_code)
check('5 input', 'every refused test left nothing behind', '0', sql(f"select count(*) from mcap_test where machine_id={M['PL1']}"))

# ---------------- 6. failing QUICK (server verdict; client "result" ignored) ----------------
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_FAIL, extra={'result': 'PASS', 'verdict': 'PASS', 'qc_status': 'CONFIRMED', 'suspect': None})
T_FAIL = r.json()['id']
j = r.json()
check('6 fail', 'client sends result PASS but the readings fail -> server stores FAIL, QC PENDING (first quick of the week), not suspect',
      (201, 'FAIL', 'FAIL', 'PENDING', None), (r.status_code, j['result'], j['effective_result'], j['qc_status'], j['suspect']))
check('6 fail', 'per-reading verdicts: SIZE#1 FAIL (|103-100|=3 > 2), SIZE#2 PASS, SQUARENESS PASS, KERF INFO',
      {'KERF_MM#1': 'INFO', 'SIZE_DEV_MM#1': 'FAIL', 'SIZE_DEV_MM#2': 'PASS', 'SQUARENESS_MM#1': 'PASS'}, rs(j))
check('6 fail', 'client-sent per-reading verdict not stored either (measured 3.0 stays FAIL); test code TP-xxxxxx, QR label url', (True, True, True),
      (j['code'] == 'TP-%06d' % T_FAIL, j['label']['url'].endswith(f'/machine-capability/tests/{T_FAIL}'), j['label']['qr'].startswith('data:image/png')))
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1, key=j['photo_key'])
check('6 fail', 'the same photo on a second test -> 409 PHOTO_REUSED', (409, 'PHOTO_REUSED'), (r.status_code, code(r)))
d = chk(M['PL1'])
check('6 fail', 'PL1 decision: BLOCK with failed quick + latest FAIL + weekly/monthly never',
      ('BLOCK', ['LATEST_FAIL', 'MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER'], 'FAIL', False), (d['verdict'], codes(d['reasons']), d['status'], d['quick']['valid']))
r = post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL1']})
check('6 fail', 'issue still 409 CAPABILITY_BLOCK', (409, 'CAPABILITY_BLOCK'), (r.status_code, r.json().get('code')))

# ---------------- 7. passing QUICK ----------------
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS1)
T_P1 = r.json()['id']
j = r.json()
check('7 quick', 'passing quick: PASS, QC NONE (not the first of the week), no suspect', (201, 'PASS', 'NONE', None), (r.status_code, j['result'], j['qc_status'], j['suspect']))
d = chk(M['PL1'])
check('7 quick', 'PL1: quick valid until today, but weekly / monthly never tested -> still BLOCK', ('BLOCK', ['MONTHLY_NEVER', 'WEEKLY_NEVER'], True, str(TODAY)),
      (d['verdict'], codes(d['reasons']), d['quick']['valid'], d['quick']['valid_until']))
check('7 quick', 'issue with only a quick check -> 409', 409, post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL1']}).status_code)

# ---------------- 8. weekly + monthly ----------------
r = new_test(M['PL1'], 'WEEKLY', 'PLASMA', 16, W_FAIL, 'SCHEDULED')
j = r.json(); T_WF = j['id']
check('8 weekly', 'weekly with error 1.5 mm/m -> FAIL, reliable length 1.0/1.5*1000 = 666.7 mm, QC PENDING', (201, 'FAIL', 666.7, 'PENDING'), (r.status_code, j['result'], j['max_reliable_len_mm'], j['qc_status']))
d = chk(M['PL1'])
check('8 weekly', 'failed weekly is a LATEST_FAIL for WEEKLY', True, any(x['code'] == 'LATEST_FAIL' and x['level'] == 'WEEKLY' for x in d['reasons']))
r = new_test(M['PL1'], 'WEEKLY', 'PLASMA', 16, W_PASS, 'SCHEDULED')
j = r.json(); T_W = j['id']
check('8 weekly', 'weekly with error 0.2 mm/m -> PASS, reliable length 5000.0 mm, QC PENDING', (201, 'PASS', 5000.0, 'PENDING'), (r.status_code, j['result'], j['max_reliable_len_mm'], j['qc_status']))
d = chk(M['PL1'])
check('8 weekly', 'newer passing weekly clears LATEST_FAIL; waiting for QC it does not count: WEEKLY_NEVER stays BLOCK + QC_PENDING WARN, monthly never (BLOCK)',
      ('BLOCK', [('MONTHLY_NEVER', 'BLOCK'), ('QC_PENDING', 'WARN'), ('WEEKLY_NEVER', 'BLOCK')]), (d['verdict'], sorted((x['code'], x['severity']) for x in d['reasons'])))
r = new_test(M['PL1'], 'MONTHLY', 'PLASMA', 16, MO_PASS[:-1], 'SCHEDULED')
check('8 monthly', 'monthly with 11 of 12 readings -> 400 MISSING_READINGS', (400, 'MISSING_READINGS'), (r.status_code, code(r)))
r = new_test(M['PL1'], 'MONTHLY', 'PLASMA', 16, MO_PASS, 'SCHEDULED')
j = r.json(); T_M = j['id']
check('8 monthly', 'monthly PASS, QC PENDING, 12 readings', (201, 'PASS', 'PENDING', 12), (r.status_code, j['result'], j['qc_status'], len([m for m in j['measurements'] if m['source'] == 'OPERATOR'])))
d = chk(M['PL1'])
check('8 monthly', 'weekly + monthly recorded but waiting for QC -> still BLOCK (WEEKLY_NEVER, MONTHLY_NEVER) + two QC_PENDING',
      ('BLOCK', ['MONTHLY_NEVER', 'QC_PENDING', 'QC_PENDING', 'WEEKLY_NEVER']), (d['verdict'], codes(d['reasons'])))
check('8 monthly', 'issue while weekly / monthly only wait for QC -> 409 CAPABILITY_BLOCK', 409, post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL1']}).status_code)

# ---------------- 9. consumable changed invalidates today's quick ----------------
check('9 consumable', 'viewer cannot report a consumable change -> 403', 403, post(f'{MC}/machines/{M["PL1"]}/consumable-changed', {}, HV).status_code)
r = post(f'{MC}/machines/{M["PL1"]}/consumable-changed', {'note': 'new electrode + nozzle'})
check('9 consumable', 'consumable-changed -> 200 with a maintenance log row', (200, True), (r.status_code, bool(r.json().get('maintenance_log_id'))))
check('9 consumable', 'maintenance_log row written; machine last_maintenance_at set', ('1', 't'),
      (sql(f"select count(*) from maintenance_log where machine_id={M['PL1']} and description like 'Consumable changed%'"), sql(f"select last_maintenance_at is not null from equipment_resource where id={M['PL1']}")))
d = chk(M['PL1'])
check('9 consumable', "today's quick no longer counts -> BLOCK NO_QUICK_TODAY (message names the consumable change)", ('BLOCK', True, False),
      (d['verdict'], any(x['code'] == 'NO_QUICK_TODAY' and 'consumable' in x['message'] for x in d['reasons']), d['quick']['valid']))
check('9 consumable', 'issue 409 again', 409, post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL1']}).status_code)
time.sleep(0.3)
r = new_test(M['PL1'], 'QUICK', 'PLASMA', 16, Q_PASS2, 'CONSUMABLE')
T_P2 = r.json()['id']
check('9 consumable', 'new quick after the change: PASS', (201, 'PASS'), (r.status_code, r.json()['result']))
d = chk(M['PL1'])
check('9 consumable', 'quick valid again; PL1 still BLOCK until QC re-measures weekly / monthly', ('BLOCK', True, ['MONTHLY_NEVER', 'QC_PENDING', 'QC_PENDING', 'WEEKLY_NEVER']), (d['verdict'], d['quick']['valid'], codes(d['reasons'])))

# ---------------- 10. QC re-measure ----------------
qc_w = [('ERR_PER_M_MM', 1, 0.3), ('AXIS_SQUARENESS_MM', 1, 0.1), ('REPEAT_MM', 1, 0.2), ('STRAIGHTNESS_MM', 1, 0.1)]
check('10 qc', 'planner (no update) cannot QC -> 403', 403, post(f'{MC}/tests/{T_W}/qc', {'measurements': meas(qc_w)}, HP).status_code)
r = new_test(M['PL2'], 'QUICK', 'PLASMA', 16, Q_PASS1, h=HL)
T_LEAD = r.json()['id']
r = post(f'{MC}/tests/{T_LEAD}/qc', {'measurements': meas(Q_PASS1)}, HL)
check('10 qc', 'lead re-measures a test the lead recorded -> 403 QC_SAME_PERSON, nothing stored', (403, 'QC_SAME_PERSON', '0'),
      (r.status_code, code(r), sql(f"select count(*) from mcap_measurement where test_id={T_LEAD} and source='QC'")))
r = post(f'{MC}/tests/{T_LEAD}/qc', {'measurements': meas(Q_PASS1)}, HQ)
check('10 qc', 'cap_qc may re-measure any QUICK, also one not picked for QC -> 200 CONFIRMED', (200, 'CONFIRMED'), (r.status_code, r.json()['qc_status']))
r = post(f'{MC}/tests/{T_W}/qc', {'measurements': meas(qc_w[:3])}, HQ)
check('10 qc', 'QC leaves out a reading -> 400 QC_READINGS_MISMATCH', (400, 'QC_READINGS_MISMATCH'), (r.status_code, code(r)))
r = post(f'{MC}/tests/{T_W}/qc', {'measurements': meas(qc_w + [('ERR_PER_M_MM', 2, 0.1)])}, HQ)
check('10 qc', 'QC adds a reading the operator never took -> 400 QC_READINGS_MISMATCH', (400, 'QC_READINGS_MISMATCH'), (r.status_code, code(r)))
r = post(f'{MC}/tests/{T_W}/qc', {'measurements': meas(qc_w)}, HQ)
j = r.json()
check('10 qc', 'weekly QC within 0.3 mm -> CONFIRMED, QC result PASS, 4 deltas', (200, 'CONFIRMED', 'PASS', 4, True), (r.status_code, j['qc_status'], j['qc_result'], len(j['deltas']), all(abs(x['delta']) <= 0.3 for x in j['deltas'])))
check('10 qc', 'second QC of the same test -> 409', 409, post(f'{MC}/tests/{T_W}/qc', {'measurements': meas(qc_w)}, HQ).status_code)
qc_m = [(m, s, v + 0.1) for (m, s, v, *_n) in MO_PASS if m != 'SURFACE_OK'] + [(m, s, v) for (m, s, v, *_n) in MO_PASS if m == 'SURFACE_OK']
r = post(f'{MC}/tests/{T_M}/qc', {'measurements': meas(qc_m)}, HQ)
check('10 qc', 'monthly QC within 0.3 mm (nominal taken from the operator) -> CONFIRMED', (200, 'CONFIRMED'), (r.status_code, r.json()['qc_status']))
d = chk(M['PL1'])
check('10 qc', 'PL1 decision OK: no reasons, quick today, weekly due +7 d, monthly due +30 d, reliable length 5000',
      ('OK', [], True, str(TODAY + timedelta(days=7)), str(TODAY + timedelta(days=30)), 5000.0),
      (d['verdict'], d['reasons'], d['quick']['valid'], d['weekly']['due_date'], d['monthly']['due_date'], d['max_reliable_len_mm']))

# ---------------- 11. issue OK ----------------
r = post(f'{PP}/cutting-orders/{CO1}/issue', {'machine_id': M['PL1']})
j = r.json()
check('11 issue', 'issue CO1 with PL1 -> 200 ISSUED, capability OK, not overridden', (200, 'ISSUED', 'OK', 'ENFORCE', False, []),
      (r.status_code, j['status'], j['capability']['verdict'], j['capability']['mode'], j['capability']['overridden'], j['capability']['reasons']))
row = co_row(CO1)
check('11 issue', 'DB: machine PL1 stored, no 100% QC, no override', (M['PL1'], False, '', None), (row['machine'], row['qc_100'], row['reason'], row['uid']))
check('11 issue', 'history has the machine_id change', True, 'machine_id' in changes(CO1))
r = post(f'{PP}/cutting-orders/{CO1}/qc100-done', {}, HQ)
check('11 issue', 'qc100-done on an order without 100% QC -> 409', 409, r.status_code)

# ---------------- 12. QC mismatch on the failing quick ----------------
qc_f = [('KERF_MM', 1, 1.9), ('SIZE_DEV_MM', 1, 100.2, 100), ('SIZE_DEV_MM', 2, 100.2, 100), ('SQUARENESS_MM', 1, 0.5)]
r = post(f'{MC}/tests/{T_FAIL}/qc', {'measurements': meas(qc_f)}, HQ)
j = r.json()
check('12 qc mismatch', 'QC re-measures the failing quick: SIZE#1 103.0 -> 100.2 (delta -2.8) -> MISMATCH, qc_result PASS but QC can only downgrade: effective stays FAIL',
      (200, 'MISMATCH', 'PASS', 'FAIL', 'FAIL', -2.8), (r.status_code, j['qc_status'], j['qc_result'], j['result'], j['effective_result'],
       [x['delta'] for x in j['deltas'] if x['metric'] == 'SIZE_DEV_MM' and x['sample_no'] == 1][0]))
p = get(f'{MC}/machines/{M["PL1"]}/profile', HV).json()
t = p['technologies'][0]
band = t['bands'][0]
check('12 profile', 'profile PL1 PLASMA: status PASS, quick valid today, reliable length 5000, error 0.2 mm/m, band 12-20 with 2 quick tests (the failed one stays out), kerf mean 1.95',
      ('PASS', True, 5000.0, 0.2, '12–20', 2, 1.95), (t['status'], t['quick']['valid'], t['max_reliable_len_mm'], t['error_per_m_mm'], band['band'], band['tests'], band['kerf_mm']['mean']))
bd = [i for i in get(f'{MC}/board', HV).json()['items'] if i['code'] == 'CAPE-PL1'][0]
check('12 profile', 'board: PL1 PLASMA verdict OK', 'OK', bd['techs'][0]['verdict'])

# ---------------- 13. void test + override on CO2 ----------------
check('13 void', 'cap_qc (no delete) cannot void -> 403', 403, post(f'{MC}/tests/{T_P2}/void', {'reason': 'wrong machine'}, HQ).status_code)
check('13 void', 'reason shorter than 5 characters -> 400', 400, post(f'{MC}/tests/{T_P2}/void', {'reason': 'x'}, HL).status_code)
r = post(f'{MC}/tests/{T_P2}/void', {'reason': 'readings typed on the wrong machine'}, HL)
check('13 void', 'lead voids the post-consumable quick -> 200 voided', (200, True), (r.status_code, r.json()['voided']))
check('13 void', 'void again -> 409', 409, post(f'{MC}/tests/{T_P2}/void', {'reason': 'twice again'}, HL).status_code)
check('13 void', 'voiding an unknown test -> 404', 404, post(f'{MC}/tests/999999/void', {'reason': 'does not exist'}, HL).status_code)
check('13 void', 'QC on a void test -> 409', 409, post(f'{MC}/tests/{T_P2}/qc', {'measurements': meas(Q_PASS2)}, HQ).status_code)
d = chk(M['PL1'])
check('13 void', 'voided test drops out: the older quick (before the consumable change) does not count -> BLOCK NO_QUICK_TODAY', ('BLOCK', ['NO_QUICK_TODAY']), (d['verdict'], codes(d['reasons'])))
check('13 override', 'issue CO2 with no machine -> 400 MACHINE_REQUIRED', 400, post(f'{PP}/cutting-orders/{CO2}/issue', {}).status_code)
r = post(f'{PP}/cutting-orders/{CO2}/issue', {'machine_id': M['PL1']})
check('13 override', 'planner without reason -> 409 CAPABILITY_BLOCK, can_override false', (409, 'CAPABILITY_BLOCK', False), (r.status_code, r.json().get('code'), r.json().get('can_override')))
check('13 override', 'reason of 9 characters -> 400', 400, post(f'{PP}/cutting-orders/{CO2}/issue', {'machine_id': M['PL1'], 'capability_override_reason': 'too short'}).status_code)
r = post(f'{PP}/cutting-orders/{CO2}/issue', {'machine_id': M['PL1'], 'capability_override_reason': 'urgent job, shift lead agrees'})
check('13 override', 'planner (no machine-capability delete) with a valid reason -> 403', 403, r.status_code)
check('13 override', 'refused override changed nothing', ('RESERVED', None, False), (co_row(CO2)['status'], co_row(CO2)['machine'], co_row(CO2)['qc_100']))
r = post(f'{PP}/cutting-orders/{CO2}/issue', {'machine_id': M['PL1']}, HL)
check('13 override', 'lead without reason -> 409 with can_override true', (409, True), (r.status_code, r.json().get('can_override')))
r = post(f'{PP}/cutting-orders/{CO2}/issue', {'machine_id': M['PL1'], 'capability_override_reason': '  urgent job, shift lead agrees  '}, HL)
j = r.json()
check('13 override', 'lead + reason -> 200 ISSUED, capability BLOCK overridden', (200, 'ISSUED', 'BLOCK', True), (r.status_code, j['status'], j['capability']['verdict'], j['capability']['overridden']))
row = co_row(CO2)
check('13 override', 'DB: machine PL1, qc_100 true (not done), reason trimmed, override uid = lead', (M['PL1'], True, False, 'urgent job, shift lead agrees', UID['cap_lead']),
      (row['machine'], row['qc_100'], row['qc_done'], row['reason'], row['uid']))
ch = changes(CO2)
check('13 override', 'history: capability_override + qc_100 + machine_id rows', (True, True, True), ('capability_override' in ch, 'qc_100' in ch, 'machine_id' in ch))
check('13 override', 'planner (no machine-capability update) cannot close the 100% QC -> 403', 403, post(f'{PP}/cutting-orders/{CO2}/qc100-done', {}, HP).status_code)
r = post(f'{PP}/cutting-orders/{CO2}/qc100-done', {}, HQ)
check('13 override', 'cap_qc closes the 100% QC -> 200, done flag set', (200, True), (r.status_code, co_row(CO2)['qc_done']))
check('13 override', 'closing it twice -> 409', 409, post(f'{PP}/cutting-orders/{CO2}/qc100-done', {}, HQ).status_code)
r = post(f'{PP}/cutting-orders/{CO2}/release', {}, HL)
row = co_row(CO2)
check('13 release', 'release of the overridden CO clears machine, override and 100% QC; plate back to AVAILABLE',
      (200, 'DRAFT', None, False, '', None, 'AVAILABLE'), (r.status_code, row['status'], row['machine'], row['qc_100'], row['reason'], row['uid'], sql(f"select status from pp_plate where id={PL['P2']}")))
r = post(f'{PP}/cutting-orders/{CO1}/release', {}, HL)
check('13 release', 'release of the clean CO1 clears the machine too', (200, 'DRAFT', None), (r.status_code, co_row(CO1)['status'], co_row(CO1)['machine']))

# ---------------- 14. mode WARN (PL3), PLAN context ----------------
d = chk(M['PL1'], ctx='PLAN')
check('14 plan', 'PLAN context never blocks: PL1 verdict WARN, the reason is downgraded', ('WARN', [('NO_QUICK_TODAY', 'WARN', True)]), (d['verdict'], [(x['code'], x['severity'], x.get('downgraded')) for x in d['reasons']]))
d = get(f'{MC}/check', params={'machine_id': M['PL1'], 'technology': 'PLASMA'}).json()
check('14 plan', 'check without context defaults to PLAN', ('PLAN', 'WARN'), (d['context'], d['verdict']))
r = post(f'{PP}/cutting-orders/{CO3}/issue', {'machine_id': M['PL3']})
j = r.json()
check('14 warn', 'PL3 mode WARN, no test today: issue passes, verdict WARN, every BLOCK shown as downgraded WARN', (200, 'ISSUED', 'WARN', 'WARN', False, ['MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER'], True),
      (r.status_code, j['status'], j['capability']['verdict'], j['capability']['mode'], j['capability']['overridden'], codes(j['capability']['reasons']),
       all(x['severity'] == 'WARN' and x['downgraded'] for x in j['capability']['reasons'])))
row = co_row(CO3)
check('14 warn', 'DB: machine PL3, no 100% QC (a WARN is not an override)', (M['PL3'], False, ''), (row['machine'], row['qc_100'], row['reason']))

# ---------------- 15. mode OFF (PL2) + LIMITED boundaries ----------------
d = chk(M['PL2'])
check('15 off', 'PL2 mode OFF: skipped, OK, no reasons', ('OK', True, []), (d['verdict'], d['skipped'], d['reasons']))
r = post(f'{PP}/cutting-orders/{CO4}/issue', {'machine_id': M['PL2']})
j = r.json()
check('15 off', 'issue with the OFF machine -> 200, verdict OK, mode OFF, no reasons', (200, 'ISSUED', 'OK', 'OFF', []), (r.status_code, j['status'], j['capability']['verdict'], j['capability']['mode'], j['capability']['reasons']))
check('15 off', 'DB: machine PL2 recorded', M['PL2'], co_row(CO4)['machine'])
r = new_test(M['PL2'], 'QUICK', 'PLASMA', 16, [('KERF_MM', 1, 2.0), ('SIZE_DEV_MM', 1, 101.0, 100), ('SIZE_DEV_MM', 2, 98.5, 100), ('SQUARENESS_MM', 1, 1.12)])
j = r.json()
check('15 limited', 'limits are inclusive: |dev| = 1.0 PASS, 1.5 LIMITED, squareness 1.12 (= limit) PASS -> result LIMITED', (201, 'LIMITED', {'KERF_MM#1': 'INFO', 'SIZE_DEV_MM#1': 'PASS', 'SIZE_DEV_MM#2': 'LIMITED', 'SQUARENESS_MM#1': 'PASS'}),
      (r.status_code, j['result'], rs(j)))

r = new_test(M['PL2'], 'QUICK', 'PLASMA', 16, Q_FAIL)
T_F2 = r.json()['id']
r = post(f'{MC}/tests/{T_F2}/void', {'reason': 'try to hide the failed check'}, HL)
check('15 void fail', 'void of the newest QUICK FAIL with no re-test -> 409 VOID_FAIL_NEEDS_RETEST, test stays live', (409, 'VOID_FAIL_NEEDS_RETEST', 'f'),
      (r.status_code, code(r), sql(f"select void_at is not null from mcap_test where id={T_F2}")))
new_test(M['PL2'], 'QUICK', 'PLASMA', 16, Q_PASS2)
r = post(f'{MC}/tests/{T_F2}/void', {'reason': 'typed on the wrong machine'}, HL)
check('15 void fail', 'after a newer quick on the same machine the FAIL can be voided -> 200', (200, True), (r.status_code, r.json()['voided']))

# ---------------- 16. gas CO: no enforce machine for GAS ----------------
r = post(f'{PP}/cutting-orders/{CO5}/issue', {'machine_id': M['PL1']})
check('16 gas', 'gas CO with a plasma machine -> 400 MACHINE_TECH_MISMATCH', (400, 'MACHINE_TECH_MISMATCH'), (r.status_code, code(r)))
r = post(f'{PP}/cutting-orders/{CO5}/issue', {'machine_id': M['PL4']})
check('16 gas', 'gas CO with an unconfigured machine -> 400 MACHINE_NOT_CONFIGURED', (400, 'MACHINE_NOT_CONFIGURED'), (r.status_code, code(r)))
r = post(f'{PP}/cutting-orders/{CO5}/issue', {})
j = r.json()
check('16 gas', 'gas CO without a machine: no ENFORCE machine for GAS -> issued as in P1, no capability block', (200, 'ISSUED', None), (r.status_code, j['status'], j['capability']))
check('16 gas', 'DB: no machine stored', None, co_row(CO5)['machine'])

# ---------------- 17. identical values (PL3: 3 earlier days with the same readings) ----------------
r = new_test(M['PL3'], 'QUICK', 'PLASMA', 16, [('KERF_MM', 1, 2.0), ('SIZE_DEV_MM', 1, 100.5, 100), ('SIZE_DEV_MM', 2, 99.7, 100), ('SQUARENESS_MM', 1, 0.6)])
check('17 suspect', 'quick with one value different from the last 3 days -> not suspect', (201, None), (r.status_code, r.json()['suspect']))
r = new_test(M['PL3'], 'QUICK', 'PLASMA', 16, [('KERF_MM', 1, 2.0), ('SIZE_DEV_MM', 1, 100.4, 100), ('SIZE_DEV_MM', 2, 99.7, 100), ('SQUARENESS_MM', 1, 0.6)])
check('17 suspect', 'quick identical to each of the last 3 days -> suspect IDENTICAL_VALUES (still PASS)', (201, 'IDENTICAL_VALUES', 'PASS'), (r.status_code, r.json()['suspect'], r.json()['result']))
d = chk(M['PL3'])
check('17 suspect', 'PL3 decision carries a SUSPECT warning on the quick level', True, any(x['code'] == 'SUSPECT' and x['severity'] == 'WARN' and x['level'] == 'QUICK' for x in d['reasons']))

# ---------------- 18. overdue weekly (PL5: weekly 9 days ago, monthly 5 days ago, quick today) ----------------
d = chk(M['PL5'])
check('18 overdue', 'PL5 weekly 2 days overdue (inside the 2-day grace) -> WARN WEEKLY_DUE', ('WARN', ['WEEKLY_DUE'], 'WARN', 2, str(TODAY - timedelta(days=2)), 'OK'),
      (d['verdict'], codes(d['reasons']), d['weekly']['state'], d['weekly']['overdue_days'], d['weekly']['due_date'], d['monthly']['state']))
sql(f"update mcap_test set shift_date = shift_date - 1, tested_at = tested_at - interval '1 day' where machine_id={M['PL5']} and level='WEEKLY'")
d = chk(M['PL5'])
check('18 overdue', 'weekly 3 days overdue (past the grace) -> BLOCK WEEKLY_OVERDUE', ('BLOCK', ['WEEKLY_OVERDUE'], 3), (d['verdict'], codes(d['reasons']), d['weekly']['overdue_days']))
d = chk(M['PL5'], ctx='PLAN')
check('18 overdue', 'same machine in PLAN context -> WARN (downgraded)', ('WARN', True), (d['verdict'], d['reasons'][0].get('downgraded')))
r = new_test(M['PL5'], 'WEEKLY', 'PLASMA', 16, W_PASS, 'SCHEDULED')
T_W5 = r.json()['id']
d = chk(M['PL5'])
check('18 overdue', 'new weekly recorded, waiting for QC -> still BLOCK WEEKLY_OVERDUE + QC_PENDING WARN', ('BLOCK', [('QC_PENDING', 'WARN'), ('WEEKLY_OVERDUE', 'BLOCK')]),
      (d['verdict'], sorted((x['code'], x['severity']) for x in d['reasons'])))
post(f'{MC}/tests/{T_W5}/qc', {'measurements': meas(qc_w)}, HQ)
d = chk(M['PL5'])
check('18 overdue', 'weekly QC-confirmed -> OK', ('OK', []), (d['verdict'], d['reasons']))

# ---------------- 19. test list + final void ----------------
for t in (T_FAIL, T_P1):
    post(f'{MC}/tests/{t}/void', {'reason': 'e2e cleanup void'}, HL)
l = get(f'{MC}/tests', HV, params={'machine_id': M['PL1']}).json()
la = get(f'{MC}/tests', HV, params={'machine_id': M['PL1'], 'include_void': 'true'}).json()
check('19 list', 'PL1 tests: 3 live (weekly fail, weekly pass, monthly), 6 with the void ones', (3, 6), (l['total'], la['total']))
check('19 list', 'filter level=MONTHLY -> 1', 1, get(f'{MC}/tests', HV, params={'machine_id': M['PL1'], 'level': 'MONTHLY'}).json()['total'])
g = get(f'{MC}/tests/{T_P2}', HV).json()
check('19 list', 'detail of a void test: voided true, reason kept', (True, 'readings typed on the wrong machine'), (g['voided'], g['void_reason']))
check('19 list', 'unknown test -> 404', 404, get(f'{MC}/tests/999999', HV).status_code)

# ---------------- 20. viewer reads, cannot write ----------------
reads = [f'{MC}/board', f'{MC}/machines/{M["PL1"]}/config', f'{MC}/machines/{M["PL1"]}/profile', f'{MC}/criteria', f'{MC}/tests', f'{MC}/tests/{T_W}',
         f'{MC}/check?machine_id={M["PL1"]}&technology=PLASMA', f'{MC}/form?machine_id={M["PL1"]}&level=QUICK&technology=PLASMA&thick_mm=16', f'{PP}/cutting-orders/{CO1}/machines']
check('20 viewer', 'viewer GETs all 200', [200] * len(reads), [get(p, HV).status_code for p in reads])
writes = [('PUT', f'{MC}/machines/{M["PL1"]}/config', {'mode': 'OFF', 'technologies': []}), ('POST', f'{MC}/machines/{M["PL1"]}/consumable-changed', {}),
          ('POST', f'{MC}/criteria', crit), ('POST', f'{MC}/photos/presigned-upload', {'content_type': 'image/jpeg'}), ('POST', f'{MC}/tests/{T_W}/qc', {'measurements': meas(qc_w)}),
          ('POST', f'{MC}/tests/{T_W}/void', {'reason': 'viewer try'}), ('POST', f'{PP}/cutting-orders/{CO1}/qc100-done', {})]
check('20 viewer', 'viewer writes all 403', [403] * len(writes), [requests.request(m, B + p, headers=HV, json=b).status_code for m, p, b in writes])
check('20 viewer', 'no token -> 401', 401, requests.get(f'{B}{MC}/board').status_code)
check('20 viewer', 'viewer writes changed nothing (PL1 config still ENFORCE)', 'ENFORCE', sql(f"select mode from mcap_machine where machine_id={M['PL1']}"))

# teardown: no machine stays ENFORCE / WARN, so the P1 / P2 e2e (plasma COs issued without a machine) keep working on this database
sql("update mcap_machine set mode='OFF' where machine_id in (select id from equipment_resource where code like 'CAPE-%')")
check('21 teardown', 'every CAPE machine set back to OFF (no ENFORCE machine left for P1 / P2)', '0', sql("select count(*) from mcap_machine where mode <> 'OFF'"))

failed = [x for x in results if not x['pass']]
json.dump({'results': results, 'ids': {'machines': M, 'co': CO, 'tests_pl1': {'fail': T_FAIL, 'pass1': T_P1, 'weekly_fail': T_WF, 'weekly': T_W, 'monthly': T_M, 'pass2': T_P2}}},
          open(args.out, 'w'), indent=1, default=str)
print(f"\n{len(results) - len(failed)}/{len(results)} checks passed -> {args.out}")
sys.exit(1 if failed else 0)
