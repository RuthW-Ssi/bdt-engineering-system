// Part Production P1 UI smoke: loads each page in headless Chrome (DevTools protocol, Node 22 global WebSocket, no deps),
// logged in as admin, and reports API calls ≥ 400, console errors / page exceptions and a text probe per page.
// Prereq: backend on :3000, `pnpm dev` on :5173, chrome --headless=new --remote-debugging-port=9222, e2e script already run.
// Usage: node docs/test-scripts/part-production-p1/ui-smoke.mjs <co_id> <tag_id> <project_id>
const [coId, tagId, projectId] = process.argv.slice(2).map(Number)
const APP = 'http://localhost:5173'

const login = await (await fetch(`${APP}/api/v1/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ login: 'admin', password: 'BdtDev2026!' }),
})).json()

const target = await (await fetch('http://localhost:9222/json/new?about:blank', { method: 'PUT' })).json()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
const events = []
ws.addEventListener('message', m => {
  const msg = JSON.parse(m.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) } else events.push(msg)
})
const send = (method, params = {}) => new Promise(r => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })) })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const evalJs = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result?.result?.value

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('Log.enable')
await send('Page.navigate', { url: `${APP}/` }); await sleep(1500)
await evalJs(`localStorage.setItem('bdt_token', ${JSON.stringify(login.access_token)}); localStorage.setItem('bdt_user', ${JSON.stringify(JSON.stringify(login.user))}); true`)

const pages = [
  ['/part-production/plates', 'SC-E2E-001'],
  ['/part-production/cutting-orders', `CO-${String(coId).padStart(6, '0')}`],
  ['/part-production/cutting-orders?tab=shortage', 'short'],
  [`/part-production/cutting-orders/${coId}`, 'Remnants made'],
  [`/part-production/cutting-orders/${coId}/tags/print`, 'P-1'],
  ['/part-production/kits', 'Pick a project'],
  [`/part-production/tags/${tagId}`, 'Goes to kit'],
]
let failed = 0
for (const [path, probe] of pages) {
  events.length = 0
  await send('Page.navigate', { url: APP + path }); await sleep(3500)
  const text = (await evalJs('document.body.innerText')) ?? ''
  const bad = events.filter(e => e.method === 'Network.responseReceived' && e.params.response.url.includes('/api/') && e.params.response.status >= 400)
    .map(e => `${e.params.response.status} ${e.params.response.url.replace(APP, '')}`)
  const errs = events.filter(e => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
    .map(e => (e.params.exceptionDetails?.exception?.description ?? e.params.args?.map(a => a.value ?? a.description).join(' ') ?? '').slice(0, 200))
  const ok = text.includes(probe) && !bad.length && !errs.length
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${path}  probe="${probe}" found=${text.includes(probe)} api>=400=${JSON.stringify(bad)} errors=${JSON.stringify(errs)}`)
}
// Kit page with the project picked: select it and look for the COMPLETE assembly
events.length = 0
await send('Page.navigate', { url: APP + '/part-production/kits' }); await sleep(2500)
await evalJs(`(() => { const s = document.querySelector('select'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, '${projectId}'); s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`)
await sleep(2500)
const kitText = (await evalJs('document.body.innerText')) ?? ''
const kitOk = kitText.includes('B-200') && kitText.includes('B-100') && kitText.includes('XX-9')
if (!kitOk) failed++
console.log(`${kitOk ? 'PASS' : 'FAIL'}  /part-production/kits (project picked)  B-200/B-100/unmatched XX-9 shown=${kitOk}`)
ws.close()
console.log(failed ? `${failed} page(s) failed` : 'all pages loaded')
process.exit(failed ? 1 : 0)
