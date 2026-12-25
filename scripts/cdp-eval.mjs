// Evaluate an expression in the running app's renderer via Chrome DevTools
// Protocol. Launch the app with --remote-debugging-port=<port> first.
// Usage: node scripts/cdp-eval.mjs "<expression>" [port]
//        node scripts/cdp-eval.mjs --file <exprFile> [port]   (avoids shell quoting)
import * as fs from 'node:fs'

let expr
let port = '9222'
if (process.argv[2] === '--file') {
  expr = fs.readFileSync(process.argv[3], 'utf8').trim()
  port = process.argv[4] ?? port
} else {
  expr = process.argv[2]
  port = process.argv[3] ?? port
}
if (!expr) {
  console.error('usage: node scripts/cdp-eval.mjs "<expression>" [port] | --file <exprFile> [port]')
  process.exit(2)
}

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const target = list.find((t) => t.type === 'page')
if (!target) {
  console.error('no page target; targets:', JSON.stringify(list.map((t) => [t.type, t.url])))
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
const timer = setTimeout(() => {
  console.error('CDP timeout')
  process.exit(1)
}, 10000)

ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } }))
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id !== 1) return
  clearTimeout(timer)
  if (msg.error) {
    console.error('CDP error:', JSON.stringify(msg.error))
    process.exit(1)
  }
  const r = msg.result?.result
  const v = r?.value
  console.log(typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v))
  ws.close()
  process.exit(0)
}
ws.onerror = (e) => {
  clearTimeout(timer)
  console.error('ws error:', e.message ?? String(e))
  process.exit(1)
}
