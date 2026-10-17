// 检查：1) 装饰气泡是否被上层元素挡住点击  2) 对话气泡的几何（距圆边 ≥1.5cm）
const puppeteer = require('puppeteer-core')

const EDGE = require('path').join('C:', 'Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe')

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: EDGE,
    headless: 'new',
    args: ['--no-sandbox', '--window-size=1440,900', '--force-device-scale-factor=1'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto('http://127.0.0.1:3000', { waitUntil: 'networkidle2' })
  await new Promise(r => setTimeout(r, 2500))

  const report = await page.evaluate(() => {
    const out = { blocked: [], bubbles: 0, chat: [] }
    const slots = [...document.querySelectorAll('.bubble-slot')]
    out.bubbles = slots.length
    for (const slot of slots) {
      const el = slot.querySelector('.soap-bubble')
      if (!el || el.dataset.phase !== 'alive') continue
      const r = el.getBoundingClientRect()
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2
      const top = document.elementFromPoint(cx, cy)
      if (!top || (top !== el && !el.contains(top))) {
        const cls = top ? (top.className && top.className.toString().slice(0, 60)) : 'null'
        out.blocked.push({ cx: Math.round(cx), cy: Math.round(cy), top: top ? top.tagName + '.' + cls : 'null' })
      }
    }
    // 对话气泡几何检查：内接文本框四角到圆边距离
    for (const b of document.querySelectorAll('.soap-bubble--chat')) {
      const inner = b.querySelector('.chat-bubble-inner')
      if (!inner) continue
      const D = b.getBoundingClientRect().width
      const w = inner.getBoundingClientRect().width
      const h = inner.getBoundingClientRect().height
      const pad = D / 2 - Math.hypot(w / 2, h / 2)
      out.chat.push({
        dia: Math.round(D), textW: Math.round(w), textH: Math.round(h),
        padPx: Math.round(pad), padCm: +(pad / 37.795).toFixed(2),
        overflow: inner.scrollHeight - inner.clientHeight,
      })
    }
    return out
  })

  console.log('装饰气泡数:', report.bubbles)
  console.log('被遮挡的气泡:', report.blocked.length)
  if (report.blocked.length) console.log(JSON.stringify(report.blocked.slice(0, 8), null, 1))
  console.log('对话气泡几何:', JSON.stringify(report.chat, null, 1))
  console.log('页面错误:', errors.slice(0, 5))
  await page.screenshot({ path: 'C:/Users/HP/WorkBuddy/2026-10-15-14-13-39/smart-memory-agent/smart-memory-agent/eval/food_cuts/ui_check_1.png' })
  await browser.close()
})()
