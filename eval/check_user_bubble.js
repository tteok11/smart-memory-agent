// 用户气泡可读性检查：短消息截图对比
const puppeteer = require('puppeteer-core')
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const OUT = 'C:/Users/HP/WorkBuddy/2026-10-15-14-13-39/smart-memory-agent/smart-memory-agent/eval/food_cuts/'

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: EDGE, headless: 'new',
    args: ['--no-sandbox', '--window-size=1440,900', '--force-device-scale-factor=1'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  await page.goto('http://127.0.0.1:3000', { waitUntil: 'networkidle2' })
  await sleep(2000)
  await page.type('.sea-input', '今天下大雨')
  await page.click('.sea-send')
  await sleep(1200)
  const b = await page.evaluate(() => {
    const el = document.querySelector('.user-chat-bubble')
    const r = el.getBoundingClientRect()
    return { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width) }
  })
  await page.screenshot({
    path: OUT + 'ui_user_white.png',
    clip: { x: Math.max(0, b.left - 40), y: Math.max(0, b.top - 40), width: b.w + 120, height: b.w + 120 },
  })
  console.log('user bubble:', JSON.stringify(b))
  await browser.close()
})()
