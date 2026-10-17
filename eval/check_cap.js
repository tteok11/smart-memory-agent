// 验证：用户气泡封顶不让开猫；视差移动后上限自适应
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

  const longText = '帮我列一个周末两天的小计划，周六上午想睡到自然醒然后去菜市场买菜，下午在家收拾房间顺便把冬天的衣服拿出来晒一晒，晚上想做一顿好吃的火锅，周日上午去公园跑步，中午和朋友们聚餐，下午看一部一直想看的电影，晚上早点休息准备下周的工作，对了还要记得给猫梳毛和剪指甲，你觉得这个安排怎么样，有没有什么要补充的呀？'
  await page.type('.sea-input', longText)
  await page.click('.sea-send')
  await sleep(1500)

  const report = async tag => {
    const r = await page.evaluate(() => {
      const b = document.querySelector('.user-chat-bubble')
      if (!b) return null
      const rect = b.getBoundingClientRect()
      const inner = b.querySelector('.chat-bubble-inner')
      const sc = b.querySelector('.user-bubble-scroll')
      return {
        dia: Math.round(rect.width),
        right: Math.round(rect.right),
        padCm: +((rect.width / 2 - Math.hypot(inner.getBoundingClientRect().width / 2, inner.getBoundingClientRect().height / 2)) / 37.795).toFixed(2),
        scrollable: sc.scrollHeight > sc.clientHeight + 2,
      }
    })
    console.log(tag, JSON.stringify(r))
    return r
  }

  // 鼠标停在左侧 -> 猫被视差推向右边
  await page.mouse.move(100, 450)
  await sleep(2000)
  const a = await report('鼠标左侧:')
  await page.screenshot({ path: OUT + 'ui_cap_left.png' })

  // 鼠标移到右侧 -> 猫被推向左边（最挤的情况）
  await page.mouse.move(1380, 450)
  await sleep(2500)
  const b = await report('鼠标右侧:')
  await page.screenshot({ path: OUT + 'ui_cap_right.png' })

  console.log('页面错误:', errors.slice(0, 4))
  await browser.close()
})()
