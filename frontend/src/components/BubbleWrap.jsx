import { useEffect, useRef } from 'react'

/**
 * 快递防震气泡膜：铺满舞台的一层透明气泡，点击/划过可以「按破」，模拟现实捏气泡膜的解压感。
 * - 透明材质：偏白，薄荷背景能透出来（参考用户提供的透明气泡膜实拍图）
 * - 排列：六角错排；气泡之间留 0.3cm 间距；半径比占位气泡小 0.5cm
 * - 图层只高于背景（z 0），装饰泡/猫/对话气泡/输入区全在它之上
 * - 已破的气泡留下瘪掉的褶皱痕迹，过一阵子会慢慢重新鼓起来
 * - 按破时有轻微的「啵」声（WebAudio 合成，无外部资源）
 */

const CM = 37.795                                 // 96dpi 下 1cm 的 CSS 像素数
const BASE_DIA = 213                              // 基准：模型对话占位气泡的直径
const GAP = 0.3 * CM                              // 气泡之间的间距 0.3cm
const R = BASE_DIA / 2 - 0.5 * CM                 // 半径比占位气泡小 0.5cm
const PITCH = Math.round(2 * R + GAP)             // 相邻气泡中心距 = 直径 + 间距
const ROW_H = Math.round(PITCH * 0.866)           // 六角错排的行距（对角间距与横向一致）
const RESPAWN_MIN = 26000
const RESPAWN_MAX = 52000
const REFILL_DUR = 700                            // 整版重铺（从中部向外鼓起来）的时长
const REFILL_DELAY = 650                          // 最后一颗捏完到开始重铺的停顿

function makeSprite(draw) {
  const s = document.createElement('canvas')
  const size = (2 * R + 14) * 2      // 2x 采样保证清晰
  s.width = s.height = size
  draw(s.getContext('2d'), size / 2, size / 2)
  return s
}

export default function BubbleWrap() {
  const ref = useRef(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas.getContext('2d')
    let cols = 0
    let rows = 0
    let reachable = 0        // 画布内实际点得到的气泡数（错排补的屏外格不算）
    let popped = new Map()   // index -> 破掉的时刻
    let anims = []           // 正在播放的按破动画 {x, y, t0}
    let refill = null        // 整版重铺动画 {t0, order}
    let raf = 0
    let pressed = false
    let lastX = -1e9
    let lastY = -1e9
    let audio = null

    // 完好的气泡：透明水膜质感，往白色调、只带一丝青
    const aliveSprite = makeSprite((c, cx, cy) => {
      const r = R
      let g = c.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.08, cx, cy, r)
      g.addColorStop(0, 'rgba(255,255,255,0.80)')
      g.addColorStop(0.32, 'rgba(255,255,255,0.22)')
      g.addColorStop(0.72, 'rgba(240,251,248,0.12)')
      g.addColorStop(1, 'rgba(255,255,255,0.48)')
      c.fillStyle = g
      c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.fill()
      // 左上高光点
      c.fillStyle = 'rgba(255,255,255,0.95)'
      c.beginPath(); c.ellipse(cx - r * 0.3, cy - r * 0.38, r * 0.28, r * 0.18, -0.6, 0, Math.PI * 2); c.fill()
      // 膜的边界
      c.strokeStyle = 'rgba(255,255,255,0.60)'
      c.lineWidth = 2.4
      c.beginPath(); c.arc(cx, cy, r - 0.5, 0, Math.PI * 2); c.stroke()
    })

    // 破掉的气泡：瘪掉的褶皱圆片
    const flatSprite = makeSprite((c, cx, cy) => {
      const r = R
      c.fillStyle = 'rgba(176,204,198,0.20)'
      c.beginPath(); c.arc(cx, cy, r * 0.96, 0, Math.PI * 2); c.fill()
      c.strokeStyle = 'rgba(255,255,255,0.45)'
      c.lineWidth = 1.8
      // 几道褶皱弧
      for (let k = 0; k < 4; k++) {
        const a0 = (k / 4) * Math.PI * 2 + 0.4
        c.beginPath()
        c.arc(cx, cy, r * (0.4 + 0.14 * (k % 2)), a0, a0 + 1.5)
        c.stroke()
      }
      c.strokeStyle = 'rgba(198,224,217,0.50)'
      c.beginPath(); c.arc(cx, cy, r * 0.96, 0, Math.PI * 2); c.stroke()
    })

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      cols = Math.ceil(w / PITCH) + 1      // 错排行会向右多出半格
      rows = Math.ceil(h / ROW_H) + 1
      // 统计画布内实际存在（点得到）的气泡数，供「全部捏扁 → 重铺」判断
      reachable = 0
      for (let i = 0; i < cols * rows; i++) {
        const c = cellCenter(i)
        if (c.x >= 0 && c.x <= w && c.y >= 0 && c.y <= h) reachable++
      }
      draw()
    }

    // 六角错排：奇数行向右偏移半个间距
    const cellCenter = (i) => {
      const col = i % cols
      const row = (i / cols) | 0
      return {
        x: col * PITCH + PITCH / 2 + (row % 2) * (PITCH / 2),
        y: row * ROW_H + ROW_H / 2,
      }
    }

    const draw = () => {
      ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight)
      const size = 2 * R + 14
      const now = performance.now()
      const total = cols * rows
      // 整版被捏扁后的重铺：从中部向外一浪鼓起来
      let rank = null
      if (refill) {
        const k = (now - refill.t0) / REFILL_DUR
        if (k >= 1) refill = null
        else {
          rank = new Map()
          refill.order.forEach((idx, n) => rank.set(idx, n))
        }
      }
      for (let i = 0; i < total; i++) {
        let alive = !popped.has(i)
        let scale = 1
        if (rank) {
          const revealAt = (rank.get(i) / total) * REFILL_DUR
          const age = now - refill.t0 - revealAt
          alive = age >= 0
          if (alive) scale = age < 220 ? 0.8 + 0.2 * (age / 220) : 1
        }
        const { x, y } = cellCenter(i)
        const s = size * scale
        ctx.drawImage(alive ? aliveSprite : flatSprite, x - s / 2, y - s / 2, s, s)
      }
      // 按破动画：一圈亮环快速扩散 + 高光塌陷
      anims = anims.filter(a => now - a.t0 < 190)
      for (const a of anims) {
        const k = (now - a.t0) / 190
        ctx.strokeStyle = `rgba(255,255,255,${0.55 * (1 - k)})`
        ctx.lineWidth = 3
        ctx.beginPath(); ctx.arc(a.x, a.y, R * (0.7 + 0.9 * k), 0, Math.PI * 2); ctx.stroke()
        ctx.strokeStyle = `rgba(224,246,240,${0.4 * (1 - k)})`
        ctx.beginPath(); ctx.arc(a.x, a.y, R * (0.4 + 1.3 * k), 0, Math.PI * 2); ctx.stroke()
      }
    }

    const tick = () => {
      draw()
      if (anims.length || refill) { raf = requestAnimationFrame(tick); return }
      raf = 0
    }
    const requestDraw = () => { if (!raf) raf = requestAnimationFrame(tick) }

    // 全部捏扁 → 稍等片刻后整版重新鼓起来（从中部向外扩散）
    const startRefill = () => {
      const total = cols * rows
      const cx = canvas.clientWidth / 2
      const cy = canvas.clientHeight / 2
      const order = Array.from({ length: total }, (_, i) => i)
        .sort((a, b) => {
          const ca = cellCenter(a)
          const cb = cellCenter(b)
          return Math.hypot(ca.x - cx, ca.y - cy) - Math.hypot(cb.x - cx, cb.y - cy)
        })
      popped.clear()
      refill = { t0: performance.now(), order }
      requestDraw()
    }

    // 重新鼓起：把破了很久的气泡悄悄复原
    const respawnTimer = setInterval(() => {
      if (!popped.size || refill) return
      const now = performance.now()
      let changed = false
      for (const [i, t] of popped) {
        if (now - t > RESPAWN_MIN + Math.random() * (RESPAWN_MAX - RESPAWN_MIN)) {
          popped.delete(i)
          changed = true
        }
      }
      if (changed) requestDraw()
    }, 4000)

    // 「啵」一声：正弦下滑 + 极短的音头，音量很轻；大泡泡声调更低沉
    const playPop = () => {
      try {
        if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)()
        if (audio.state === 'suspended') audio.resume()
        const t = audio.currentTime
        const osc = audio.createOscillator()
        const gain = audio.createGain()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(190 + Math.random() * 130, t)
        osc.frequency.exponentialRampToValueAtTime(55, t + 0.09)
        gain.gain.setValueAtTime(0.12, t)
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.1)
        osc.connect(gain).connect(audio.destination)
        osc.start(t); osc.stop(t + 0.11)
      } catch { /* 没有音频环境就静默 */ }
    }

    // 命中检测：错排网格，在候选邻居里找距点击点最近的气泡圆心（且在半径内）
    const cellAt = (x, y) => {
      const row0 = Math.floor((y - ROW_H / 2) / ROW_H)
      let best = -1
      let bestD = Infinity
      for (let row = row0 - 1; row <= row0 + 1; row++) {
        if (row < 0 || row >= rows) continue
        const col0 = Math.floor((x - PITCH / 2 - (row % 2) * (PITCH / 2)) / PITCH)
        for (let col = col0 - 1; col <= col0 + 1; col++) {
          if (col < 0 || col >= cols) continue
          const i = row * cols + col
          const c = cellCenter(i)
          const d = Math.hypot(x - c.x, y - c.y)
          if (d < bestD) { bestD = d; best = i }
        }
      }
      return bestD <= R ? best : -1
    }

    let refillTimer = 0
    const popAt = (x, y) => {
      if (refill) return
      const i = cellAt(x, y)
      if (i < 0 || popped.has(i)) return
      popped.set(i, performance.now())
      const { x: cx, y: cy } = cellCenter(i)
      anims.push({ x: cx, y: cy, t0: performance.now() })
      playPop()
      requestDraw()
      // 一整版都被捏扁了：停顿一下再整版重铺，可以一直捏下去
      if (reachable && popped.size >= reachable) {
        clearTimeout(refillTimer)
        refillTimer = setTimeout(startRefill, REFILL_DELAY)
      }
    }

    const onPointerDown = (e) => {
      pressed = true
      lastX = e.clientX; lastY = e.clientY
      canvas.setPointerCapture?.(e.pointerId)
      const r = canvas.getBoundingClientRect()
      popAt(e.clientX - r.left, e.clientY - r.top)
    }
    const onPointerMove = (e) => {
      if (!pressed) return
      // 按住拖动 = 手指划过一排，沿路径按破
      const r = canvas.getBoundingClientRect()
      const x = e.clientX - r.left
      const y = e.clientY - r.top
      const d = Math.hypot(x - lastX, y - lastY)
      if (d < Math.max(28, PITCH * 0.35)) return
      const steps = Math.min(Math.ceil(d / (PITCH * 0.6)), 12)
      for (let k = 1; k <= steps; k++) {
        popAt(lastX + ((x - lastX) * k) / steps, lastY + ((y - lastY) * k) / steps)
      }
      lastX = x; lastY = y
    }
    const onPointerUp = () => { pressed = false }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerUp)
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)
    resize()

    return () => {
      clearInterval(respawnTimer)
      clearTimeout(refillTimer)
      ro.disconnect()
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerUp)
      if (raf) cancelAnimationFrame(raf)
      if (audio) audio.close().catch(() => {})
    }
  }, [])

  return (
    <canvas
      ref={ref}
      className="bubble-wrap"
      style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%', zIndex: 0, cursor: 'pointer', touchAction: 'none' }}
    />
  )
}
