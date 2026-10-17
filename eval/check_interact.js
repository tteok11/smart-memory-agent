// 真实交互：点爆一颗装饰气泡 -> 发一条长消息 -> 检查两侧气泡几何并截图
const puppeteer = require('puppeteer-core')
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const browser = await puppeteer.launch({
    executablePath: EDGE, headless: 'new',
    args: ['--no-sandbox', '--window-size=1440,900', '--force-device-scale-factor=1'],
  })
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900 })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto('http://127.0.0.1:3000', { waitUntil: 'networkidle2' })
  await sleep(2000)

  // ---- 1) 点一颗气泡，看是否爆破 ----
  const target = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.bubble-slot > .soap-bubble')]
      .filter(e => e.dataset.phase === 'alive')
    const el = els[3]
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width }
  })
  await page.mouse.move(target.x, target.y)
  await page.mouse.down()
  await sleep(80)
  await page.mouse.up()
  await sleep(120)
  const popped = await page.evaluate(({ x, y }) => {
    const top = document.elementFromPoint(x, y)
    const burst = document.querySelectorAll('.bubble-burst').length
    const popping = document.querySelectorAll('.soap-bubble.bubble-pop').length
    return { burst, popping, top: top ? top.className.toString().slice(0, 40) : 'null' }
  }, target)
  console.log('点爆测试 ->', JSON.stringify(popped))

  // ---- 2) 拖动一颗气泡，看松手后是否有速度（位移继续） ----
  const dragInfo = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.bubble-slot > .soap-bubble')]
      .filter(e => e.dataset.phase === 'alive')[0]
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await page.mouse.move(dragInfo.x, dragInfo.y)
  await page.mouse.down()
  for (let i = 0; i < 8; i++) {
    await page.mouse.move(dragInfo.x + 14 * i, dragInfo.y - 6 * i)
    await sleep(16)
  }
  await page.mouse.up()
  await sleep(600)

  // ---- 3) 发一条长消息，检查用户气泡 ----
  const longText = '今天加班到很晚，回家路上突然下起雨，鞋全湿了，不过想到家里的猫在等我，好像也没那么糟。你说我要不要养第二只猫呢？'
  await page.type('.sea-input', longText)
  await page.click('.sea-send')
  await sleep(1200)

  const geo1 = await page.evaluate(() => {
    const out = []
    for (const b of document.querySelectorAll('.soap-bubble--chat')) {
      const inner = b.querySelector('.chat-bubble-inner')
      if (!inner) continue
      const D = b.getBoundingClientRect().width
      const w = inner.getBoundingClientRect().width
      const h = inner.getBoundingClientRect().height
      const pad = D / 2 - Math.hypot(w / 2, h / 2)
      const scroll = inner.firstElementChild
      out.push({
        cls: b.className.split(' ').slice(-1)[0],
        dia: Math.round(D), textW: Math.round(w), textH: Math.round(h),
        padCm: +(pad / 37.795).toFixed(2),
        scrollable: scroll ? scroll.scrollHeight > scroll.clientHeight + 2 : null,
        overflowX: scroll ? scroll.scrollWidth - scroll.clientWidth : null,
        fontSize: scroll ? getComputedStyle(scroll).fontSize : null,
      })
    }
    return out
  })
  console.log('发送中几何 ->', JSON.stringify(geo1, null, 1))
  await page.screenshot({ path: 'C:/Users/HP/WorkBuddy/2026-10-15-14-13-39/smart-memory-agent/smart-memory-agent/eval/food_cuts/ui_check_send.png' })

  await sleep(9000)
  const geo2 = await page.evaluate(() => {
    const out = []
    for (const b of document.querySelectorAll('.soap-bubble--chat')) {
      const inner = b.querySelector('.chat-bubble-inner')
      const D = b.getBoundingClientRect().width
      const w = inner.getBoundingClientRect().width
      const h = inner.getBoundingClientRect().height
      out.push({
        dia: Math.round(D), textW: Math.round(w), textH: Math.round(h),
        padCm: +((D / 2 - Math.hypot(w / 2, h / 2)) / 37.795).toFixed(2),
        rect: (r => [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)])(b.getBoundingClientRect()),
      })
    }
    return out
  })
  console.log('回复后几何 ->', JSON.stringify(geo2, null, 1))
  console.log('页面错误:', errors.slice(0, 4))
  await page.screenshot({ path: 'C:/Users/HP/WorkBuddy/2026-10-15-14-13-39/smart-memory-agent/smart-memory-agent/eval/food_cuts/ui_check_reply.png' })
  await browser.close()
})()
