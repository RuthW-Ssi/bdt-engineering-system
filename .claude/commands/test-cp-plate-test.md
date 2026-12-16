# /test-cp-plate-test

Run the CP-Plate-Test end-to-end check (NC1 parse, BOM quantities, nesting) on two real zones and write a filled
test report. Read only: the plate endpoints store nothing, and the BOM is only read.

Quantities (CPP-ST-002, CPP-D-22 a): the page takes each plate mark's quantity from the picked zone's BOM in the app
(`GET cutting-plan-test/plate/bom`, latest revision); a zone with no BOM falls back to the NC1 quantities. Set B runs
the BOM path, Set A the no-BOM fallback (its zone has no BOM in the local DB, and its NC1 quantities equal its Part
List's, so its numbers did not move).

**Customer data rule (CPP-D-12):** the real NC1 files are never copied into the repo, and their paths, project names,
project / zone ids and mark names are never written here. They come from env vars, set by the person running the
skill. The real locations are in the CPP story notes (CPP-ST-002 / ST-004 / ST-005 test cases, outside this repo).

## What this skill does

1. Checks the env vars, the files and the backend
2. Logs in, uploads the NC1 files of Set A and Set B to the parse endpoint, reads Set B's zone BOM
3. Merges the quantities like the page, nests every grade + thickness group with fixed values, checks every number
4. Copies the report template and fills it in
5. Prints a pass / fail summary

---

## Step 1 — Verify environment

| Env var | What it points to |
|---|---|
| `CPP_API` | API base, default `http://localhost:3000/api/v1` (the CP-Plate-Test worktree runs on `:3010`) |
| `CPP_SET_A_NC_DIR` | folder with the 17 NC1 plate files of Set A (every `*.nc1` in it is sent); no BOM is read for Set A |
| `CPP_SET_B_NC_DIR` | the whole-project NC1 folder of Set B |
| `CPP_SET_B_PREFIX` | mark prefix of Set B's zone: picks its 166 files from that folder |
| `CPP_SET_B_PROJECT_ID` | id of Set B's project in the local DB (Projects page, or `GET /projects`) |
| `CPP_SET_B_ZONE_ID` | id of Set B's zone in that project (`GET /projects/<id>/zones`); its BOM must be in the local DB |
| `CPP_OUT` | work folder for the replies, default `/tmp/cpp_plate_test` |

```bash
: "${CPP_API:=http://localhost:3000/api/v1}" "${CPP_OUT:=/tmp/cpp_plate_test}"
for v in CPP_SET_A_NC_DIR CPP_SET_B_NC_DIR CPP_SET_B_PREFIX CPP_SET_B_PROJECT_ID CPP_SET_B_ZONE_ID; do
  [ -n "${(P)v}" ] || echo "MISSING env var $v"
done
ls "$CPP_SET_A_NC_DIR"/*.nc1 | wc -l                      # expect 17
ls "$CPP_SET_B_NC_DIR"/"$CPP_SET_B_PREFIX"*.nc1 | wc -l    # expect 166
curl -s -o /dev/null -w "health %{http_code}\n" "$CPP_API/healthz"   # expect 200
```

(zsh: `${(P)v}` reads the variable named in `v`; in bash use `${!v}`.) A missing var or a count that is not 17 / 166:
stop and ask the user for the paths. Health not 200: ask the user to start the backend (`pnpm start:dev` in
`backend/`, or `/tmp/qa-cpp/start-backend.sh` for the worktree on `:3010`).

---

## Step 2 — Log in

```bash
mkdir -p "$CPP_OUT"
curl -s "$CPP_API/auth/login" -X POST -H "Content-Type: application/json" \
  -d "{\"login\":\"admin\",\"password\":\"$BDT_ADMIN_PASSWORD\"}" \
  | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])" > "$CPP_OUT/token"
wc -c "$CPP_OUT/token"   # a JWT, about 180 bytes
```

---

## Step 3 — Upload the NC1 files of both sets, read Set B's zone BOM

```bash
up() { # $1 set name, $2 NC1 folder, $3 mark prefix ('' = all)
  local args=(); for f in "$2"/"$3"*.nc1; do args+=(-F "files=@$f"); done
  curl -s "$CPP_API/cutting-plan-test/plate/parse" -H "Authorization: Bearer $(cat $CPP_OUT/token)" "${args[@]}" > "$CPP_OUT/$1-parse.json"
  python3 -I -c "import json,sys; p=json.load(open(sys.argv[1])); print(sys.argv[2], 'files', p.get('files'), 'parts', len(p.get('parts', [])), 'left out', len(p.get('warnings', [])), p.get('message') or '')" "$CPP_OUT/$1-parse.json" "$1"
}
up a "$CPP_SET_A_NC_DIR" ""
up b "$CPP_SET_B_NC_DIR" "$CPP_SET_B_PREFIX"
curl -s "$CPP_API/cutting-plan-test/plate/bom?project_id=$CPP_SET_B_PROJECT_ID&zone_id=$CPP_SET_B_ZONE_ID" \
  -H "Authorization: Bearer $(cat $CPP_OUT/token)" > "$CPP_OUT/b-bom.json"
python3 -I -c "import json,sys; b=json.load(open(sys.argv[1])); print('b BOM revisions', b.get('revisions'), 'plate marks', len(b.get('rows', [])), 'pcs', sum(r['qty'] for r in b.get('rows', [])), 'shapes', b.get('shapes'), b.get('message') or '')" "$CPP_OUT/b-bom.json"
```

Expected: `a files 17 parts 17 left out 0`, `b files 166 parts 166 left out 0` and
`b BOM revisions [{'subZone': None, 'revision': <n>}] plate marks 166 pcs 3232 shapes {'rows': 217, 'pieces': 2192}`
(the revision number is whatever the local DB holds; it is printed, not checked). A 404 means the ids do not point
at a zone of that project: check the two env vars.

---

## Step 4 — Nest every group and assert the expected values

Writes the script to the work folder (never into the repo) and runs it. Each nest reply is saved as
`$CPP_OUT/<set>-nest-<grade>-<thickness>.json`; the checks go to `$CPP_OUT/assert-results.json`.

```bash
cat > "$CPP_OUT/assert.py" << 'PY'
import json, os, sys, urllib.request

# CP-Plate-Test end-to-end check. Reads the parse + BOM replies saved by Step 3, merges the quantities the way the page
# does (BOM qty wins, marks match ignoring case and spaces; no BOM = NC1 qty), nests every grade + thickness group with
# fixed values, saves every reply, and checks them against the expected values. Read only: the API stores nothing.
API = os.environ.get('CPP_API', 'http://localhost:3000/api/v1')
OUT = os.environ.get('CPP_OUT', '/tmp/cpp_plate_test')
TOK = open(f'{OUT}/token').read().strip()
key = lambda m: ''.join(m.split()).upper()

# fixed values, so the run does not depend on the local kerf table: kerf 2.5 everywhere, spacing = legacy part gap - kerf,
# edge margin = legacy edge gap 15 - kerf (the page's suggestions when every kerf row is 2.5)
KERF = 2.5
MARGIN = 15 - KERF
GAP = [(5, 10, 10), (12, 14, 12), (20, 20, 10), (16, 1e9, 15)]  # plate-setup.ts SUGGESTED_GAPS, first match wins
PILOT = {'HY370|5': [[1524, 6000], [1480, 6000], [1480, 5900]], 'HY370|8': [[1480, 9000], [1524, 9000], [1524, 6000]],
         'HY370|12': [[1524, 6000], [1219, 13500], [1219, 6000]], '*|16': [[1480, 6000], [1480, 9530], [1460, 9530]]}
EXTRA = [1524, 6000]  # added to a group with no pilot size (6, 10, 20 mm), as in the QA runs

def gap(t): return next(g for lo, hi, g in GAP if lo <= t <= hi)

def nest_set(name):
    parse = json.load(open(f'{OUT}/{name}-parse.json'))
    bom = json.load(open(f'{OUT}/{name}-bom.json')) if os.path.exists(f'{OUT}/{name}-bom.json') else None  # Set A: none
    bomq = {key(r['mark']): r['qty'] for r in (bom['rows'] if bom else [])}
    parts = [dict(p, qty=bomq.get(key(p['mark']), p['qty'])) for p in parse['parts']]
    groups = {}
    for p in parts: groups.setdefault((p['grade'], p['thicknessMm']), []).append(p)
    out = {}
    for (grade, t) in sorted(groups, key=lambda g: (g[0] is None, g[0] or '', g[1])):
        stock = PILOT.get(f'{(grade or "").upper()}|{t}') or PILOT.get(f'*|{t}') or [EXTRA]
        body = {'grade': grade, 'thicknessMm': t, 'spacingMm': round(gap(t) - KERF, 2), 'marginMm': MARGIN, 'kerfMm': KERF,
                'stock': [{'widthMm': w, 'lengthMm': l} for w, l in stock],
                'parts': [{'mark': p['mark'], 'qty': p['qty'], 'netAreaM2': p['netAreaM2'], 'outer': p['geometry']['outer']} for p in groups[(grade, t)]]}
        req = urllib.request.Request(f'{API}/cutting-plan-test/plate/nest', data=json.dumps(body).encode(),
                                     headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {TOK}'})
        r = json.load(urllib.request.urlopen(req, timeout=180))
        json.dump(r, open(f'{OUT}/{name}-nest-{grade}-{t}.json', 'w'))
        out[f'{grade}|{t}'] = (sum(p['qty'] for p in groups[(grade, t)]), r)
    return parse, bom, parts, out

results = []
def check(label, actual, expected, tol=None):
    ok = abs(actual - expected) <= tol if tol is not None else actual == expected
    results.append(('PASS' if ok else 'FAIL', label, expected, actual))

def invariants(name, out, rec):  # rec: group -> (plates, plate area m2) recorded values
    for k, (pcs, r) in out.items():
        # CPP-D-96 a: a group may be cut short by the work budget only if its plates and plate area are not worse than recorded
        t = r['totals']
        okcut = (not r['cutShort']) or (k in rec and t['plates'] <= rec[k][0] and t['plateAreaM2'] <= rec[k][1] + 0.001)
        check(f'{name} {k} cutShort only if not worse than recorded', okcut, True)
        check(f'{name} {k} too big', len(r['tooBig']), 0)
        check(f'{name} {k} not placed', len(r.get('unplaced', [])), 0)
        check(f'{name} {k} pieces placed = group pieces', r['totals']['pieces'], pcs)
        check(f'{name} {k} every plate % <= 100', all(p['nestingPct'] <= 100 for p in r['plates']), True)

def totals(out):
    T = {'plates': 0, 'pieces': 0, 'area': 0.0, 'net': 0.0}
    for _, r in out.values():
        T['plates'] += r['totals']['plates']; T['pieces'] += r['totals']['pieces']
        T['area'] += r['totals']['plateAreaM2']; T['net'] += r['totals']['netAreaM2']
    T['pct'] = T['net'] / T['area'] * 100
    return T

# ---- Set A: 17 NC1 files of one zone, no BOM: the NC1 quantities (see Expected values reference) ----
parse, bom, parts, out = nest_set('a')
check('A files read', parse['files'], 17)
check('A marks', len(parts), 17)
check('A left out', len(parse['warnings']), 0)
# CPP-ST-035 (CPP-D-62 a): at the suggested 20 mm no part of this set is squared up (the script sends the parse outline)
check('A no part turns at 20 mm', max([0] + [(p.get('square') or {}).get('narrowingMm', 0) for p in parse['parts']]) < 20, True)
check('A no BOM read', bom, None)
check('A pieces (NC1 qty)', sum(p['qty'] for p in parts), 75)
check('A groups', {k: v[0] for k, v in out.items()}, {'HY370|5': 38, 'HY370|8': 8, 'HY370|12': 24, 'SM520|16': 5})
A = {  # group: (plates, [(width, length, repeat)], net m2, % used)
    'HY370|5': (1, [(1480, 5900, 1)], 0.5753, 6.59),
    'HY370|8': (1, [(1524, 6000, 1)], 0.2974, 3.25),
    'HY370|12': (1, [(1219, 6000, 1)], 0.6925, 9.47),
    'SM520|16': (1, [(1480, 6000, 1)], 0.3226, 3.63),
}
for k, (plates, sizes, net, pct) in A.items():
    r = out[k][1]
    check(f'A {k} plates', r['totals']['plates'], plates)
    check(f'A {k} sizes', [(p['widthMm'], p['lengthMm'], p['repeat']) for p in r['plates']], sizes)
    check(f'A {k} net m2', r['totals']['netAreaM2'], net, 0.0001)
    check(f'A {k} % used', r['totals']['nestingPct'], pct, 0.005)
invariants('A', out, {k: (v[0], {'HY370|5': 5.9 * 1.48, 'HY370|8': 9.144, 'HY370|12': 7.3140, 'SM520|16': 8.88}[k]) for k, v in A.items()})
T = totals(out)
check('A total plates', T['plates'], 4)
check('A total pieces', T['pieces'], 75)
check('A total plate area m2', T['area'], 34.07, 0.005)
check('A total net m2', T['net'], 1.8878, 0.0001)
check('A total % used', T['pct'], 5.54, 0.005)

# ---- Set B: one 166-file zone of a bigger project (files picked by mark prefix) + that zone's BOM in the app ----
parse, bom, parts, out = nest_set('b')
check('B files read', parse['files'], 166)
check('B marks', len(parts), 166)
check('B left out', len(parse['warnings']), 0)
# CPP-ST-035 (CPP-D-62 a): at the suggested 20 mm no part of this set is squared up (the script sends the parse outline)
check('B no part turns at 20 mm', max([0] + [(p.get('square') or {}).get('narrowingMm', 0) for p in parse['parts']]) < 20, True)
check('B BOM has a revision', len(bom['revisions']) >= 1, True)
check('B BOM plate marks', len(bom['rows']), 166)
check('B BOM shape marks / pcs', (bom['shapes']['rows'], bom['shapes']['pieces']), (217, 2192))
check('B every NC1 mark is in the BOM', sorted(key(p['mark']) for p in parse['parts']) == sorted(key(r['mark']) for r in bom['rows']), True)
check('B pieces (BOM qty)', sum(p['qty'] for p in parts), 3232)
B = {  # group: (pieces, plates, plate area m2, net m2, % used)
    'HY370|5': (812, 2, 17.464, 6.72392, 38.5),
    'HY370|6': (512, 1, 9.144, 2.289472, 25.04),
    'HY370|8': (576, 1, 13.32, 7.37376, 55.36),  # CPP-ST-048 / 049 (CPP-D-95 a, CPP-D-96 a)
    'HY370|10': (544, 3, 27.432, 17.327462, 63.17),  # CPP-ST-038 slots (CPP-D-63 a)
    'HY370|12': (776, 5, 53.0325, 39.349242, 74.20),  # CPP-D-104 a (was 8 plates / 58.512 m2 / 67.25 %)
    'HY370|20': (12, 1, 9.144, 4.489632, 49.1),
}
check('B groups', {k: v[0] for k, v in out.items()}, {k: v[0] for k, v in B.items()})
for k, (pcs, plates, area, net, pct) in B.items():
    if k not in out: continue
    t = out[k][1]['totals']
    check(f'B {k} plates', t['plates'], plates)
    check(f'B {k} plate area m2', t['plateAreaM2'], area, 0.001)
    check(f'B {k} net m2', t['netAreaM2'], net, 0.0001)
    check(f'B {k} % used', t['nestingPct'], pct, 0.005)
invariants('B', out, {k: (v[1], v[2]) for k, v in B.items()})
# the plate QA opened in the 2D view (ST-005 TC-08): HY370 10 mm, plate 2
p2 = next((p for p in out.get('HY370|10', (0, {'plates': []}))[1]['plates'] if p['no'] == 2), None)
check('B HY370|10 plate 2 size', p2 and (p2['widthMm'], p2['lengthMm']), (1524, 6000))
check('B HY370|10 plate 2 pcs per plate', p2 and p2['pieces'], 143)
check('B HY370|10 plate 2 % used (1 dp)', p2 and round(p2['nestingPct'], 1), 63.1)
check('B HY370|10 plate 2 parts m2 (2 dp)', p2 and round(p2['netAreaM2'], 2), 5.77)

passed = sum(1 for r in results if r[0] == 'PASS')
failed = len(results) - passed
json.dump([list(r) for r in results], open(f'{OUT}/assert-results.json', 'w'), default=str)
print(f'RESULT: {passed} passed, {failed} failed out of {len(results)}')
for s, label, exp, act in results:
    if s == 'FAIL': print(f'FAIL | {label} | expected={exp} | actual={act}')
sys.exit(1 if failed else 0)
PY
CPP_API="$CPP_API" CPP_OUT="$CPP_OUT" python3 -I "$CPP_OUT/assert.py"; echo "exit $?"
```

Expected: `RESULT: 116 passed, 0 failed out of 116`, exit 0.

---

## Step 5 — Generate the test report

```bash
TODAY=$(date +%Y-%m-%d)
cp docs/test-scripts/cp-plate-test/cp-plate-test-test-report-template.md \
   docs/test-scripts/cp-plate-test/cp-plate-test-test-report-${TODAY}.md
```

Fill in the copy: metadata (date, branch, commit, API), the result of each check group from
`$CPP_OUT/assert-results.json`, every FAIL line in the bug log, and the summary counts. Write set names as "Set A" /
"Set B" only: no project, customer or mark names in the report (CPP-D-12). Then show the summary to the user.

---

## Expected values reference (source of truth)

Values: kerf 2.5 mm for every thickness, spacing = legacy part gap − kerf (5-10 mm: 7.5, 12-14 mm: 9.5, 20 mm: 7.5,
16 mm+: 12.5), edge margin 15 − 2.5 = 12.5 mm. Stock = the pilot sizes of `plate-setup.ts`; a thickness with no pilot
size (6, 10, 20 mm) gets 1,524 × 6,000 only.

```
SET A (17 NC1 files, no BOM: NC1 quantities; QA ST-002 TC-19, ST-004 TC-24 / smoke 2026-12-01)
  Parse: 17 files, 17 marks, 0 left out. 75 pcs (the NC1 quantities equal the zone's Part List, checked 2026-12-01).
  Group       pcs  plates  sizes (w x l x repeat)   net m2   % used
  HY370 5      38   1      1,480 x 5,900 x 1        0.5753   6.59
  HY370 8       8   1      1,524 x 6,000 x 1        0.2974   3.25
  HY370 12     24   1      1,219 x 6,000 x 1        0.6925   9.47
  SM520 16      5   1      1,480 x 6,000 x 1        0.3226   3.63
  Total        75   4      plate 34.07 m2           1.8878   5.54  (yield loss 94.46)

SET B (166 NC1 files of one zone + the zone's BOM in the app; recorded 2026-12-01 from its Part List, same numbers from
  the BOM 2026-12-02)
  Parse: 166 files, 166 marks, 0 left out. BOM: 166 plate marks, 217 shape marks, 2,192 pcs ignored. 3,232 pcs.
  Group       pcs  plates  plate m2   net m2      % used
  HY370 5     812   2      17.464     6.72392     38.50
  HY370 6     512   1       9.144     2.289472    25.04
  HY370 8     576   1      13.32      7.37376     55.36
  HY370 10    544   3      27.432    17.327462    63.17
  HY370 12    776   5      53.0325   39.349242    74.20
  HY370 20     12   1       9.144     4.489632    49.10
  HY370 10 mm, plate 2 (QA ST-005 TC-08, independent): 1,524 x 6,000, 143 pcs per plate, 63.1 % used, parts 5.77 m2
  2026-12-02: HY370 10 mm net m2, % used and plate 2 % used / parts m2 changed because slotted holes are now read as
  slots (CPP-ST-038, CPP-D-63 a): 2 marks with slots in this group. Was 17.370934 m2 / 63.32 % / 63.2 % / 5.78 m2.
  Recorded by Dev (in-process nest of the saved parse + BOM), to be re-computed by QA. Plates and plate areas unchanged.
  Changed 2026-12-08 by pair nesting and the 135-layout phase 1 search (CPP-ST-048, CPP-ST-049), accepted by Tao
  (CPP-D-95 a, CPP-D-96 a): Set B HY370 8 mm was 2 plates / 18.288 m2 / 40.32 %, now 1 plate / 13.32 m2 / 55.36 %.
  Changed 2026-12-09 (CPP-D-104 a, accepted by Tao): Set B HY370 12 mm was 8 plates / 58.512 m2 / 67.25 %, now 5 plates /
  53.0325 m2 / 74.20 %. Net m2 unchanged (39.349242), all 776 pcs placed. Nester change from CPP-D-101 b.

BOTH SETS: no part narrows by 20 mm or more, so none is squared up at the suggested value (CPP-ST-035, CPP-D-62 a).
BOTH SETS, every group: cutShort only if plates and plate area are not worse than the recorded values (CPP-D-96 a),
  nothing too big, nothing left off, pieces placed = group pieces, every plate % <= 100.
Two runs give byte-identical nest replies (deterministic).
```

Do not change a number here without re-running on the real files and saying why (a nester change that moves plates
is a behaviour change: say so in the PR).

---

## Re-run notes

- Nothing is stored, so re-runs need no clean-up. `$CPP_OUT` is overwritten each run.
- A token lasts a limited time: on a 401, re-run Step 2.
- A different kerf table on the machine does not matter: the script sends fixed values, not the page's suggestions.
- If the pilot stock sizes or the legacy gaps in `plate-setup.ts` change, update `PILOT` / `GAP` in the script and
  re-record Set B (Set A's numbers are QA's hand-checked values and should not move).
- Set B nests about 3,000 pieces; the whole run takes a few seconds on an idle machine. A group reply with
  `cutShort: true` means the work budget ran out: it passes only if that group's plates and plate area are not worse
  than the recorded values (CPP-D-96 a); otherwise it is a FAIL.
- Determinism check: `shasum $CPP_OUT/*-nest-*.json | shasum` before and after a second Step 4 run must match.
