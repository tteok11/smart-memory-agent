// 终检：点爆（避开输入区）+ 超长文本滚动 + 截图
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
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto('http://127.0.0.1:3000', { waitUntil: 'networkidle2' })
  await sleep(2000)

  // ---- 点爆：逐颗尝试，跳过被输入条挡住的 ----
  let popResult = null
  const spots = await page.evaluate(() => {
    return [...document.querySelectorAll('.bubble-slot > .soap-bubble')]
      .filter(e => e.dataset.phase === 'alive')
      .map(el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width } })
  })
  for (const s of spots) {
    await page.mouse.move(s.x, s.y)
    await page.mouse.down(); await sleep(60); await page.mouse.up()
    await sleep(100)
    const st = await page.evaluate(() => ({
      burst: document.querySelectorAll('.bubble-burst').length,
      popping: document.querySelectorAll('.soap-bubble.bubble-pop').length,
    }))
    if (st.burst > 0 || st.popping > 0) { popResult = { at: s, ...st }; break }
  }
  console.log('点爆 ->', JSON.stringify(popResult))

  // ---- 超长消息：用户气泡应到上限并滚动 ----
  const longText = '帮我列一个周末两天的小计划，周六上午想睡到自然醒然后去菜市场买菜，下午在家收拾房间顺便把冬天的衣服拿出来晒一晒，晚上想做一顿好吃的火锅。周日上午去公园跑步，中午和朋友们聚餐，下午看一部一直想看的电影，晚上早点休息准备下周的工作。对了还要记得给猫梳毛和剪指甲。'
  await page.type('.sea-input', longText)
  await page.click('.sea-send')
  await sleep(1500)
  const geoUser = await page.evaluate(() => {
    const b = document.querySelector('.user-chat-bubble')
    const inner = b.querySelector('.chat-bubble-inner')
    const sc = b.querySelector('.user-bubble-scroll')
    const D = b.getBoundingClientRect().width
    const w = inner.getBoundingClientRect().width, h = inner.getBoundingClientRect().height
    return {
      dia: Math.round(D), textW: Math.round(w), textH: Math.round(h),
      padCm: +((D / 2 - Math.hypot(w / 2, h / 2)) / 37.795).toFixed(2),
      scrollable: sc.scrollHeight > sc.clientHeight + 2,
      textInside: inner.getBoundingClientRect().right <= b.getBoundingClientRect().right &&
                  inner.getBoundingClientRect().bottom <= b.getBoundingClientRect().bottom,
    }
  })
  console.log('长消息用户气泡 ->', JSON.stringify(geoUser))
  await page.screenshot({ path: OUT + 'ui_final_user.png' })
  await sleep(10000)
  const geoReply = await page.evaluate(() => {
    const b = document.querySelector('.ocean-stage > .soap-bubble--chat:not(.user-chat-bubble)')
    const inner = b.querySelector('.chat-bubble-inner')
    const sc = b.querySelector('.cloud-text')
    const D = b.getBoundingClientRect().width
    const w = inner.getBoundingClientRect().width, h = inner.getBoundingClientRect().height
    return {
      dia: Math.round(D), textW: Math.round(w), textH: Math.round(h),
      padCm: +((D / 2 - Math.hypot(w / 2, h / 2)) / 37.795).toFixed(2),
      scrollable: sc ? sc.scrollHeight > sc.clientHeight + 2 : null,
    }
  })
  console.log('回复气泡 ->', JSON.stringify(geoReply))
  console.log('页面错误:', errors.slice(0, 4))
  await page.screenshot({ path: OUT + 'ui_final_reply.png' })
  await browser.close()
})()
