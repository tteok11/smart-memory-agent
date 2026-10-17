// 流式输出节奏检查：文字是否跑在气泡外面
// 做法：发一条会引出长回复的问题，在流式期间每 40ms 采样一次，
// 比较「文本实际占用的矩形」与「气泡当前(动画中的)圆形可见区域」，
// 记录文本四角超出圆的最大距离（px，负数=完全在内）。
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
  await sleep(1800)

  await page.type('.sea-input', '用两百个字讲讲下雨天适合做什么，随便聊')
  await page.click('.sea-send')

  const samples = []
  for (let i = 0; i < 260; i++) {
    const s = await page.evaluate(() => {
      const txt = document.querySelector('.cloud-text')
      if (!txt) return null
      const bub = txt.closest('.soap-bubble--chat')
      const r = bub.getBoundingClientRect()
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2, rad = r.width / 2
      // 文本内容真实占据的矩形（忽略容器，取 Range 包围盒）
      const range = document.createRange()
      range.selectNodeContents(txt)
      const tr = range.getBoundingClientRect()
      // 四角到圆心的最大半径 - 半径 = 超出量
      const pts = [[tr.left, tr.top], [tr.right, tr.top], [tr.left, tr.bottom], [tr.right, tr.bottom]]
      let worst = -1e9
      for (const [x, y] of pts) worst = Math.max(worst, Math.hypot(x - cx, y - cy) - rad)
      return { dia: Math.round(r.width), textW: Math.round(tr.width), textH: Math.round(tr.height), over: Math.round(worst * 10) / 10, chars: txt.textContent.length }
    })
    if (s) samples.push(s)
    if (i === 40 || i === 70 || i === 110) {
      await page.screenshot({ path: `${OUT}stream_${i}.png`, clip: { x: 620, y: 40, width: 700, height: 640 } })
    }
    await sleep(40)
  }

  const growing = samples.filter(s => s.chars > 3)
  console.log('样本数:', samples.length, '有文本样本:', growing.length)
  if (growing.length) {
    const maxOver = Math.max(...growing.map(s => s.over))
    console.log('文本四角超出圆形可见区的最大值:', maxOver.toFixed(1), 'px')
    console.log('超出的样本数(>1px):', growing.filter(s => s.over > 1).length)
    console.log('尺寸轨迹(每10个取1):', growing.filter((_, i) => i % 10 === 0).map(s => `${s.dia}/${s.chars}字`).join(' '))
  }
  await browser.close()
})()
