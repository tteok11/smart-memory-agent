// 气泡膜层检查：初始铺满、点击按破、划动连破、上层元素不受影响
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

  // 1) 命中检测：空白处应命中气泡膜 canvas
  const hit = await page.evaluate(() => {
    const el = document.elementFromPoint(430, 700)
    return el ? el.className.toString().slice(0, 40) : 'none'
  })
  console.log('空白处命中:', hit)

  // 2) 装饰气泡仍可点（拿第一颗气泡中心）
  const decorHit = await page.evaluate(() => {
    const s = document.querySelector('.bubble-slot .soap-bubble')
    if (!s) return 'no-bubble'
    const r = s.getBoundingClientRect()
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return el ? el.className.toString().slice(0, 40) : 'none'
  })
  console.log('装饰气泡命中:', decorHit)

  // 3) 初始截图
  await page.screenshot({ path: OUT + 'wrap_initial.png' })

  // 4) 点破几颗 + 划动连破一片
  await page.mouse.click(430, 700)
  await page.mouse.click(500, 640)
  await page.mouse.move(300, 750)
  await page.mouse.down()
  for (let x = 300; x <= 620; x += 18) await page.mouse.move(x, 750 - (x - 300) * 0.25, { steps: 1 })
  await page.mouse.up()
  await sleep(400)
  await page.screenshot({ path: OUT + 'wrap_popped.png' })

  // 5) 上层交互不受影响：输入框打字并发送
  await page.type('.sea-input', '你好呀')
  await page.click('.sea-send')
  await sleep(1500)
  const typed = await page.$eval('.sea-input', el => el.value)
  console.log('输入框仍可用, 发送后值:', JSON.stringify(typed))
  await page.screenshot({ path: OUT + 'wrap_chat.png' })

  await browser.close()
  console.log('done')
})()
