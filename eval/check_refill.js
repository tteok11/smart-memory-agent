// 整版捏扁 → 自动重铺 检查
const puppeteer = require('puppeteer-core')
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const OUT = 'C:/Users/HP/WorkBuddy/2026-10-15-14-13-39/smart-memory-agent/smart-memory-agent/eval/food_cuts/'

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: EDGE, headless: 'new',
    args: ['--no-sandbox', '--window-size=1440,900', '--force-device-scale-factor=1', '--autoplay-policy=no-user-gesture-required'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  page.on('pageerror', e => console.log('PAGEERROR:', String(e).slice(0, 200)))
  await page.goto('http://127.0.0.1:3000', { waitUntil: 'networkidle2' })
  await sleep(2000)

  // 铺满整块画布的合成点击，把每一颗都捏扁
  const clicks = await page.evaluate(() => {
    const c = document.querySelector('.bubble-wrap')
    const r = c.getBoundingClientRect()
    let n = 0
    for (let y = r.top + 10; y < r.bottom; y += 32) {
      for (let x = r.left + 10; x < r.right; x += 32) {
        c.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, bubbles: true, pointerId: 1, button: 0 }))
        n++
      }
    }
    return n
  })
  console.log('合成点击次数:', clicks)

  await sleep(250)
  await page.screenshot({ path: OUT + 'refill_1flat.png' })
  await sleep(750)   // 0.65s 停顿 + 开始向外的第一浪
  await page.screenshot({ path: OUT + 'refill_2mid.png' })
  await sleep(1200)
  await page.screenshot({ path: OUT + 'refill_3done.png' })
  console.log('done')
  await browser.close()
})()
