#!/usr/bin/env python3
"""Capacity Planning (S31-CP) end-to-end over HTTP (LOCAL backend + LOCAL DB only).

Prereq: approved CAP-* rates (`pnpm seed:capacity-rates --approve`), seed-e2e-capacity.sql loaded, backend running. Usage:
  python3 -I e2e_capacity_planning.py --sales-file <Sale plan 2027 - REV1.xlsx> [--base http://localhost:3100/api/v1]
         [--psql 'psql postgresql://... -Atc'] [--out /tmp/cpl-e2e-results.json]
Uses its own plant code TST, so the BIF master plan is untouched. Exit code 1 if any check fails.

Flow: params -> S1 with prefill (capacity 1 shift) -> import dry-run -> import -> Hirose BU-only -> demand / load / totals (§7.2)
-> auto-suggest dry-run + apply (S1) -> copy S2, 2 shifts + fit-up DIRECT 130 -> auto-suggest -> compare -> approve S1 ->
writes on APPROVED 409 -> approve S2 (S1 SUPERSEDED) -> rate change does not move APPROVED -> S3 copy: preset, manual line,
delete -> permissions (401 / 403 / no money fields) -> bad files -> history.
"""
import argparse, json, subprocess, sys
import requests

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3100/api/v1')
ap.add_argument('--sales-file', required=True)
ap.add_argument('--out', default='/tmp/cpl-e2e-results.json')
ap.add_argument('--psql', default='psql postgresql://bdt:bdt@localhost:5432/bdt_cap -Atc')
args = ap.parse_args()
B = args.base
results = []


def check(step, name, expected, actual, tol=None):
    ok = (actual is not None and abs(actual - expected) <= tol) if tol is not None else expected == actual
    results.append({'step': step, 'check': name, 'expected': expected, 'actual': actual, 'tol': tol, 'pass': ok})
    print(f"{'PASS' if ok else 'FAIL'}  [{step}] {name}: expected={expected!r}{' ±' + str(tol) if tol is not None else ''} actual={actual!r}")
    return ok


def sql(q):
    return subprocess.run(args.psql.split() + [q], capture_output=True, text=True, check=True).stdout.strip()


def login(user):
    r = requests.post(f'{B}/auth/login', json={'login': user, 'password': 'BdtDev2026!'})
    r.raise_for_status()
    return {'Authorization': 'Bearer ' + r.json()['access_token']}


HP, HL, HV, HN = login('cpl_planner'), login('cpl_lead'), login('cpl_viewer'), login('cpl_none')
get = lambda p, h=HP, **kw: requests.get(B + p, headers=h, **kw)
post = lambda p, body=None, h=HP, **kw: requests.post(B + p, headers=h, json=body, **kw)
put = lambda p, body=None, h=HP: requests.put(B + p, headers=h, json=body)
C = '/capacity'
XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
SALES = open(args.sales_file, 'rb').read()
upload = lambda sid, dry, h=HP, data=SALES, name='sale-plan-2027-rev1.xlsx': requests.post(
    f'{B}{C}/scenarios/{sid}/demand/import', params={'dry_run': 'true' if dry else 'false'}, headers=h, files={'file': (name, data, XLSX)})
STAGES = {s['code']: s['id'] for s in get(f'{C}/stages').json()}
CODES = ['PLATE_CUT', 'PIPE_CUT', 'BUILD_UP', 'FIT_WELD']


def stage_tot(totals, code):
    return next(s for s in totals['stages'] if s['code'] == code)


try:
    # 1. params
    p = get(f'{C}/params?as_of=2026-12-20').json()
    check('1 params', 'CAP-* rates in effect', 34, len(p['rates']))
    check('1 params', 'missing = paint shares + AirTruss/AirBuild THB/t', [('STAGE_SHARE', 'PAINT'), ('THB_PER_TON', 'ALL'), ('THB_PER_TON', 'ALL')],
          [(m['rate_type'], m['process']) for m in p['missing']])

    # 2. S1 with prefill
    r = post(f'{C}/scenarios', {'plant': 'TST', 'year': 2027, 'name': 'S1: 1 กะ', 'rate_as_of': '2026-12-20', 'prefill_capacity': True})
    check('2 create', 'POST scenario 201', 201, r.status_code)
    S1 = r.json()
    check('2 create', 'S1 version / status / period', [1, 'DRAFT', '2026-12', '2027-12'], [S1['version'], S1['status'], S1['period_from'], S1['period_to']])
    cap = get(f"{C}/scenarios/{S1['id']}/capacity").json()
    ton = {x['stage_code']: x for x in cap['rows']}
    for code, m, y in [('PLATE_CUT', 219.23, 2630.78), ('PIPE_CUT', 103.55, 1242.65), ('BUILD_UP', 110.96, 1331.56), ('FIT_WELD', 108.33, 1300.0)]:
        check('2 capacity', f'{code} t/month', m, ton[code]['ton_month'], 0.01)
        check('2 capacity', f'{code} t/year', y, ton[code]['ton_year'], 0.05)
    check('2 capacity', 'paint has no capacity row', ['PAINT'], cap['stages_without_capacity'])
    check('2 capacity', 'fit-up DIRECT with source', ['DIRECT', 'ACTUAL', 'CAP-CAP-FIT v1'], [ton['FIT_WELD']['method'], ton['FIT_WELD']['basis'], ton['FIT_WELD']['source_ref']])
    check('2 capacity', 'hours per month 1 shift', 197.08, ton['PLATE_CUT']['hours_per_shift'] * ton['PLATE_CUT']['work_days'], 0.005)

    # 3. dry-run import
    r = upload(S1['id'], True)
    d = r.json()
    check('3 dry-run', 'status 200', 200, r.status_code)
    check('3 dry-run', 'lines / FIRM / TARGET', [17, 13, 4], [len(d['lines']), sum(l['firmness'] == 'FIRM' for l in d['lines']), sum(l['firmness'] == 'TARGET' for l in d['lines'])])
    check('3 dry-run', 'no row errors', [], d['errors'])
    check('3 dry-run', 'total tons', 14099.81, d['total_tons'], 0.05)
    check('3 dry-run', 'file THB/t AirPEB (money, planner has costs:view)', 76554, round(d['file_thb_per_ton']['AirPEB']))
    check('3 dry-run', 'nothing written', 0, len(get(f"{C}/scenarios/{S1['id']}/demand").json()['lines']))

    # 4. import
    r = upload(S1['id'], False)
    check('4 import', 'status 200 + 17 imported', [200, 17], [r.status_code, r.json().get('imported')])
    sc = get(f"{C}/scenarios/{S1['id']}").json()
    check('4 import', 'source file + sheet + sha256', ['sale-plan-2027-rev1.xlsx', 'รายได้ 2027', 64], [sc['source_file'], sc['source_sheet'], len(sc['source_checksum'] or '')])

    # 5. demand + Hirose → BU-only
    dem = get(f"{C}/scenarios/{S1['id']}/demand").json()
    L = {l['line_no']: l for l in dem['lines']}
    check('5 demand', 'line 1 / 2 tons (FILE_RATIO)', [1190.0, 161.0, 'FILE_RATIO'], [L[1]['tons_plan'], L[2]['tons_plan'], L[1]['tons_basis']])
    check('5 demand', 'THB/t lines 14–17', [805.27, 1073.69, 2612.53, 982.31], [round(L[n]['tons_plan'], 2) for n in (14, 15, 16, 17)])
    check('5 demand', 'THB/t source', 'CAP-THBT-PEB v1', L[17]['tons_source'])
    check('5 demand', 'tail month incomplete', True, dem['tail_month_incomplete'])
    hirose = next(l for l in dem['lines'] if 'Hirose' in l['name'])
    r = put(f"{C}/demand/{hirose['id']}", {'stage_profile': 'BU-only'})
    check('5 demand', 'set Hirose BU-only 200', 200, r.status_code)
    L = {l['line_no']: l for l in get(f"{C}/scenarios/{S1['id']}/demand").json()['lines']}
    check('5 demand', 'Hirose BU-only 5,000 t, fit-up 0', ['BU-only', 5000.0, 0], [L[6]['stage_profile'], L[6]['tons_plan'], L[6]['load']['FIT_WELD']])

    # 6. load + totals
    sc = get(f"{C}/scenarios/{S1['id']}").json()
    check('6 totals', 'total tons', 14099.81, sc['totals']['total_tons'], 0.05)
    check('6 totals', 'FIRM tons', 8626.0, sc['totals']['firm_tons'], 0.05)
    for code, v in zip(CODES, [12015.85, 308.0, 10195.88, 9099.81]):
        check('6 load', f'{code} year load', v, stage_tot(sc['totals'], code)['load'], 0.05)
    check('6 load', 'overloaded months before auto-suggest', [12, 0, 12, 12], [stage_tot(sc['totals'], c)['overloaded_months'] for c in CODES])
    check('6 approve-check', 'S1 can be approved (no blocking flags)', True, sc['approve_check']['can_approve'])
    ld = get(f"{C}/scenarios/{S1['id']}/load").json()
    fit = next(s for s in ld['stages'] if s['code'] == 'FIT_WELD')
    exp = [734.0, 876.7, 985.2, 683.9, 659.3, 794.2, 956.2, 613.2, 467.1, 817.6, 817.6, 694.7]
    check('6 load', 'FIT_WELD monthly load Dec–Nov (max |Δ|)', 0, max(abs(fit['months'][m]['load'] - e) for m, e in zip(ld['months'], exp)), 0.1)
    pl = next(s for s in ld['stages'] if s['code'] == 'PLATE_CUT')
    check('6 load', 'PLATE_CUT Feb 2027', 1215.8, pl['months']['2027-02']['load'], 0.1)
    check('6 load', 'department=ASSEMBLY → fit-up only', ['FIT_WELD'], [s['code'] for s in get(f"{C}/scenarios/{S1['id']}/load?department=ASSEMBLY").json()['stages']])

    # 7. auto-suggest S1
    r = post(f"{C}/scenarios/{S1['id']}/auto-suggest?dry_run=true", {})
    dr = r.json()
    check('7 auto dry', 'status 200, rows > 0', [200, True], [r.status_code, dr['row_count'] > 0])
    check('7 auto dry', 'nothing written', 0, sum(c['origin'] is not None for l in get(f"{C}/scenarios/{S1['id']}/decisions").json()['lines'] for c in l['cells']))
    r = post(f"{C}/scenarios/{S1['id']}/auto-suggest", {})
    check('7 auto', 'apply 200', 200, r.status_code)
    sc = get(f"{C}/scenarios/{S1['id']}").json()
    for code, i, o in [('PLATE_CUT', 2630.8, 9385.1), ('PIPE_CUT', 308.0, 0.0), ('BUILD_UP', 1331.6, 8864.3), ('FIT_WELD', 1300.0, 7799.8)]:
        check('7 auto', f'S1 {code} in-house', i, stage_tot(sc['totals'], code)['inhouse'], 0.1)
        check('7 auto', f'S1 {code} outsourced', o, stage_tot(sc['totals'], code)['outsourced'], 0.1)
    check('7 auto', 'overloaded months after', [0, 0, 0, 0], [stage_tot(sc['totals'], c)['overloaded_months'] for c in CODES])
    dec = {l['line_no']: l for l in get(f"{C}/scenarios/{S1['id']}/decisions").json()['lines']}
    fitc = lambda n: next(c for c in dec[n]['cells'] if c['code'] == 'FIT_WELD')
    check('7 auto', 'fit-up in-house Formosa / WH 40x100 / SRT', [170.0, 63.0, 151.1], [round(fitc(n)['inhouse'], 1) for n in (13, 4, 2)])
    check('7 auto', 'cells are AUTO', 'AUTO', fitc(13)['origin'])
    check('7 auto', 'Σ in + out = load per stage', True, all(abs(stage_tot(sc['totals'], c)['inhouse'] + stage_tot(sc['totals'], c)['outsourced'] - stage_tot(sc['totals'], c)['load']) < 0.01 for c in CODES))

    # 8. copy → S2, 2 shifts + fit-up DIRECT 130
    r = post(f"{C}/scenarios/{S1['id']}/copy", {'name': 'S2: 2 กะ + fit-up 130'})
    S2 = r.json()
    check('8 copy', 'S2 201, version 2, DRAFT, copied_from', [201, 2, 'DRAFT', S1['id']], [r.status_code, S2['version'], S2['status'], S2['copied_from_id']])
    check('8 copy', 'deep copy: same totals', 1300.0, stage_tot(S2['totals'], 'FIT_WELD')['inhouse'], 0.1)
    rows = [dict({k: v for k, v in x.items() if k in ('stage_id', 'period', 'method', 'rate_kg_h', 'machines', 'hours_per_shift', 'work_days', 'utilization', 'basis', 'source_ref')}, shifts=2)
            for x in get(f"{C}/scenarios/{S2['id']}/capacity").json()['rows'] if x['method'] == 'RATE']
    rows.append({'stage_id': STAGES['FIT_WELD'], 'method': 'DIRECT', 'direct_ton': 130, 'basis': 'ASSUMPTION', 'source_ref': 'e2e S2: fit-up 2 shifts = +20% (v0.1)'})
    r = put(f"{C}/scenarios/{S2['id']}/capacity", {'rows': [{'stage_id': STAGES['FIT_WELD'], 'method': 'DIRECT', 'direct_ton': 130, 'basis': 'ASSUMPTION'}]})
    check('8 capacity', 'row without source_ref → 400', 400, r.status_code)
    r = put(f"{C}/scenarios/{S2['id']}/capacity", {'rows': rows})
    check('8 capacity', 'PUT 2 shifts 200', 200, r.status_code)
    r = post(f"{C}/scenarios/{S2['id']}/auto-suggest", {})
    sc2 = get(f"{C}/scenarios/{S2['id']}").json()
    for code, i, o in [('PLATE_CUT', 5261.6, 6754.3), ('PIPE_CUT', 308.0, 0.0), ('BUILD_UP', 2663.1, 7532.8), ('FIT_WELD', 1560.0, 7539.8)]:
        check('8 auto', f'S2 {code} in-house', i, stage_tot(sc2['totals'], code)['inhouse'], 0.1)
        check('8 auto', f'S2 {code} outsourced', o, stage_tot(sc2['totals'], code)['outsourced'], 0.1)

    # 9. compare
    cmp = get(f"{C}/compare?a={S1['id']}&b={S2['id']}").json()
    fd = next(s for s in cmp['diff']['stages'] if s['code'] == 'FIT_WELD')
    check('9 compare', 'fit-up in-house +260', 260.0, fd['inhouse'], 0.1)
    check('9 compare', 'fit-up outsourced −260', -260.0, fd['outsourced'], 0.1)
    check('9 compare', '17 lines with labels A/B', 17, len(cmp['lines']))

    # 10. approve S1, read-only, approve S2 → S1 SUPERSEDED
    check('10 approve', 'planner (no delete) approve → 403', 403, post(f"{C}/scenarios/{S1['id']}/approve", h=HP).status_code)
    r = post(f"{C}/scenarios/{S1['id']}/approve", h=HL)
    check('10 approve', 'lead approve S1 200 APPROVED', [200, 'APPROVED'], [r.status_code, r.json().get('status')])
    line1 = next(l for l in get(f"{C}/scenarios/{S1['id']}/demand").json()['lines'] if l['line_no'] == 1)
    writes = [
        put(f"{C}/scenarios/{S1['id']}", {'name': 'x'}), put(f"{C}/demand/{line1['id']}", {'note': 'x'}),
        post(f"{C}/scenarios/{S1['id']}/demand", {'name': 'x', 'product_type': 'AirPEB'}),
        put(f"{C}/scenarios/{S1['id']}/decisions", {'rows': [{'line_id': line1['id'], 'stage_id': STAGES['FIT_WELD'], 'inhouse_pct': 0}]}),
        put(f"{C}/scenarios/{S1['id']}/capacity", {'rows': [{'stage_id': STAGES['FIT_WELD'], 'remove': True}]}),
        post(f"{C}/scenarios/{S1['id']}/auto-suggest", {}), upload(S1['id'], False), upload(S1['id'], True),
        requests.delete(f"{B}{C}/demand/{line1['id']}", headers=HL), requests.delete(f"{B}{C}/scenarios/{S1['id']}", headers=HL),
        post(f"{C}/scenarios/{S1['id']}/approve", h=HL),
    ]
    check('10 read-only', 'every write on APPROVED → 409', [409] * len(writes), [w.status_code for w in writes])
    r = post(f"{C}/scenarios/{S2['id']}/approve", h=HL)
    check('10 approve', 'approve S2 200', 200, r.status_code)
    st = {s['id']: s['status'] for s in get(f'{C}/scenarios?plant=TST&year=2027').json()}
    check('10 approve', 'S1 SUPERSEDED, S2 APPROVED', ['SUPERSEDED', 'APPROVED'], [st[S1['id']], st[S2['id']]])
    check('10 approve', 'DB: one APPROVED for TST 2027', '1', sql("select count(*) from cap_scenario where plant='TST' and year=2027 and status='APPROVED'"))

    # 11. a rate change does not move the APPROVED plan (snapshot rates); a fresh copy does move
    sql("update cost_rate set value = 50000 where rate_code = 'CAP-THBT-PEB' and version = 1")
    try:
        frozen = get(f"{C}/scenarios/{S2['id']}").json()
        check('11 snapshot', 'APPROVED S2 total unchanged after rate change', 14099.81, frozen['totals']['total_tons'], 0.05)
        S3 = post(f"{C}/scenarios/{S2['id']}/copy", {'name': 'S3 scratch'}).json()
        check('11 snapshot', 'DRAFT copy uses live rates (total moves)', True, S3['totals']['total_tons'] > 14099.81 + 100)
    finally:
        sql("update cost_rate set value = 76554 where rate_code = 'CAP-THBT-PEB' and version = 1")

    # 12. S3: preset, manual line, delete
    d3 = {l['line_no']: l for l in get(f"{C}/scenarios/{S3['id']}/decisions").json()['lines']}
    r = put(f"{C}/scenarios/{S3['id']}/decisions", {'presets': [{'line_id': d3[1]['line_id'], 'preset': 'KIT_OUT', 'vendor_id': None}]})
    check('12 preset', 'KIT_OUT preset 200 → label KIT_OUT', [200, 'KIT_OUT'], [r.status_code, next(l for l in r.json()['lines'] if l['line_no'] == 1)['label']])
    r = put(f"{C}/scenarios/{S3['id']}/decisions", {'rows': [{'line_id': 999999, 'stage_id': STAGES['FIT_WELD'], 'inhouse_pct': 0}]})
    check('12 ownership', 'decision on a foreign line → 404', 404, r.status_code)
    other_line = next(l for l in get(f"{C}/scenarios/{S1['id']}/demand").json()['lines'])
    r = put(f"{C}/scenarios/{S3['id']}/decisions", {'rows': [{'line_id': other_line['id'], 'stage_id': STAGES['FIT_WELD'], 'inhouse_pct': 0}]})
    check('12 ownership', 'decision on a line of S1 via S3 → 404', 404, r.status_code)
    r = post(f"{C}/scenarios/{S3['id']}/demand", {'name': 'manual', 'product_type': 'AirPEB', 'tons_plan': 50, 'monthly_revenue': {'2027-06': 3}})
    check('12 manual line', 'manual tons without note → 400', 400, r.status_code)
    r = post(f"{C}/scenarios/{S3['id']}/demand", {'name': 'manual', 'product_type': 'AirPEB', 'tons_plan': 50, 'note': 'e2e', 'monthly_revenue': {'2027-06': 3}})
    check('12 manual line', 'manual line 201, line_no 18', [201, 18], [r.status_code, r.json().get('line_no')])
    ml = next(l for l in get(f"{C}/scenarios/{S3['id']}/demand").json()['lines'] if l['line_no'] == 18)
    check('12 manual line', 'MANUAL basis, 50 t in May (offset 1)', ['MANUAL', 50.0], [ml['tons_basis'], ml['prod'].get('2027-05')])
    r = upload(S3['id'], False)
    check('12 re-import', 'MANUAL line kept, preset re-attached', [18, 'KIT_OUT'],
          [len(r.json()['lines']), next(l for l in get(f"{C}/scenarios/{S3['id']}/decisions").json()['lines'] if l['line_no'] == 1)['label']])
    check('12 delete', 'lead deletes DRAFT S3', 200, requests.delete(f"{B}{C}/scenarios/{S3['id']}", headers=HL).status_code)

    # 13. permissions + money fields
    check('13 perm', 'no token → 401', 401, requests.get(f'{B}{C}/scenarios').status_code)
    check('13 perm', 'user without grant → 403', 403, get(f'{C}/scenarios', HN).status_code)
    check('13 perm', 'viewer POST scenario → 403', 403, post(f'{C}/scenarios', {'plant': 'TST', 'year': 2027, 'name': 'x'}, HV).status_code)
    vd = get(f"{C}/scenarios/{S2['id']}/demand", HV).json()['lines'][0]
    check('13 money', 'viewer (no costs:view): no MB / GP / revenue / THB/t', [False, False, False, False],
          ['gp_pct' in vd, 'value_mb_plan' in vd, 'monthly_revenue' in vd, 'thb_per_ton' in vd])
    check('13 money', 'viewer still sees tons', 1190.0, vd['tons_plan'])
    pd = get(f"{C}/scenarios/{S2['id']}/demand").json()['lines'][0]
    check('13 money', 'planner (costs:view) sees GP', 0.08, pd.get('gp_pct'))
    pv = get(f'{C}/params?as_of=2026-12-20', HV).json()
    check('13 money', 'viewer params: THB/t value hidden', None, next(x for x in pv['rates'] if x['rate_code'] == 'CAP-THBT-PEB')['value'])
    cv = get(f"{C}/compare?a={S1['id']}&b={S2['id']}", HV).text
    check('13 money', 'viewer compare/history carry no money keys', False, any(k in cv for k in ('gp_pct', 'value_mb', 'thb_per_ton', 'monthly_revenue')))

    # 14. bad files
    sid = post(f'{C}/scenarios', {'plant': 'TST', 'year': 2027, 'name': 'S4 bad files'}).json()['id']
    check('14 file', '.txt → 400', 400, upload(sid, True, data=b'hello', name='a.txt').status_code)
    check('14 file', 'garbage .xlsx commit → 400', 400, upload(sid, False, data=b'not a workbook', name='a.xlsx').status_code)
    r = requests.post(f'{B}{C}/scenarios/{sid}/demand/import', headers=HP, files={'file': ('s.xlsx', SALES, XLSX)}, data={'sheet': 'no such sheet'})
    check('14 file', 'unknown sheet commit → 400 with row list', [400, 1], [r.status_code, len(r.json().get('errors', []))])
    check('14 file', 'no file → 400', 400, requests.post(f'{B}{C}/scenarios/{sid}/demand/import', headers=HP).status_code)

    # 15. history
    h = get(f"{C}/scenarios/{S2['id']}/history").json()
    ents = sorted({x['entity'] for x in h})
    check('15 history', 'S2 history has scenario, line?, capacity, decision rows', True, {'CAP_SCN', 'CAP_CAP', 'CAP_DEC'} <= set(ents))
    h1 = get(f"{C}/scenarios/{S1['id']}/history").json()
    check('15 history', 'S1 history: line edit (Hirose profile) + import + status', True,
          any(x['entity'] == 'CAP_LINE' and x['field'].endswith('.stage_profile') for x in h1) and any(x['field'].endswith('.demand_import') for x in h1))
finally:
    json.dump({'results': results}, open(args.out, 'w'), ensure_ascii=False, indent=1)

passed = sum(r['pass'] for r in results)
print(f'{passed}/{len(results)} checks passed')
sys.exit(0 if passed == len(results) else 1)
