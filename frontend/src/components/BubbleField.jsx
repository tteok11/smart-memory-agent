import { useEffect, useRef } from 'react'
import bridge from './bubbleBridge'

/**
 * BubbleField —— 薄荷背景上的漂浮肥皂泡
 * - 大大小小的气泡缓慢漂移，彼此碰撞时互相推开
 * - 按住可以拖动一颗气泡，甩出去会带着惯性飞走，撞到别的气泡会把它们推开
 * - 轻点一颗气泡 -> 砰地爆破，几秒后在别处重新冒出来
 * - 本组件只负责"装饰气泡"；对话用的用户气泡/回复气泡是独立元素，
 *   它们颜色更深、不可爆破，通过 className 复用同一套肥皂泡质感。
 */

const MIN_R = 16      // 最小半径
const MAX_R = 110     // 最大半径
const POP_RESPAWN_MIN = 2200 // 爆破后重生等待（ms）
const POP_RESPAWN_MAX = 4200

// ---- 台球式手感参数 ----
// 摩擦偏轻：撞开后会滑得比较远、慢慢收住，而不是一碰就「粘」在原地（此前 320 太沉）
const FRICTION = 150       // 恒定摩擦减速度 px/s²
const DRAG = 0.5           // 线性阻尼（速度越快掉得越多，像在介质里）
const RESTITUTION = 0.86   // 碰撞恢复系数：撞完留一点势能，不是完全弹开
const WALL_BOUNCE = 0.45   // 撞墙损失更多
const MAX_SPEED = 900      // 速度上限，避免穿透
const STOP_SPEED = 2.5     // 低于这个速度直接判定停下，不会永远蠕动

// 生成一颗气泡的物理数据
function makeBubble(w, h, r) {
  const wander = 1.2 + Math.random() * 2.6   // 环境漂移：极慢，只负责「活着」
  const dir = Math.random() * Math.PI * 2
  return {
    x: r + Math.random() * (w - r * 2),
    y: r + Math.random() * (h - r * 2),
    vx: 0, vy: 0,                             // 撞击产生的速度（受摩擦）
    wx: Math.cos(dir) * wander,               // 永远不被摩擦吃掉的环境漂移
    wy: Math.sin(dir) * wander,
    mass: Math.max(0.12, (r / 42) ** 2),      // 质量 ∝ 体积：大气泡沉稳，小气泡轻飘
    phase: Math.random() * Math.PI * 2,
  }
}

function BubbleField({ count = 15 }) {
  const wrapRef = useRef(null)
  const elRefs = useRef([])      // 每颗气泡的 DOM（负责质感与爆破缩放动画）
  const slotRefs = useRef([])    // 每颗气泡的定位层（只做 translate，不被动画覆盖）
  const physRef = useRef([])     // 物理数据
  const stageRef = useRef({ w: 0, h: 0 })
  // 阶段：alive | popping | gone。用 data-phase 记在 DOM 上，避免高频 setState
  const dragRef = useRef(null)   // { i, startX, startY, lastX, lastY, lastT, moved, startedAt }

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return

    const stage = stageRef.current
    stage.w = wrap.clientWidth
    stage.h = wrap.clientHeight

    // ---------- 初始化气泡：多数偏小，少数中大 ----------
    physRef.current = []
    const sizes = []
    for (let i = 0; i < count; i++) {
      const roll = Math.random()
      let r
      if (roll < 0.55) r = MIN_R + Math.random() * 26          // 小
      else if (roll < 0.88) r = 42 + Math.random() * 34        // 中
      else r = 78 + Math.random() * (MAX_R - 78)               // 大
      sizes.push(r)
    }
    sizes.sort((a, b) => a - b)
    for (let i = 0; i < count; i++) {
      physRef.current.push(makeBubble(stage.w, stage.h, sizes[i]))
      const el = elRefs.current[i]
      if (el) {
        el.dataset.phase = 'alive'
        el.style.width = `${sizes[i] * 2}px`
        el.style.height = `${sizes[i] * 2}px`
      }
    }

    let rafId
    let lastT = performance.now()

    const tick = (now) => {
      rafId = requestAnimationFrame(tick)
      const dt = Math.min(0.05, (now - lastT) / 1000)
      lastT = now
      const list = physRef.current

      // ---- 位移：环境漂移 + 撞击速度；撞击速度按摩擦衰减 ----
      for (let i = 0; i < list.length; i++) {
        const b = list[i]
        const el = elRefs.current[i]
        if (!el || el.dataset.phase !== 'alive') continue
        const r = el.offsetWidth / 2 || MIN_R

        b.x += (b.wx + b.vx) * dt
        b.y += (b.wy + b.vy) * dt

        // 摩擦：恒定减速度（√ 看得见的滑行）+ 轻微线性阻尼
        // 这样被撞飞的气泡会先快、再明显变慢、最后停住，像台球在台呢上滑
        const sp = Math.hypot(b.vx, b.vy)
        if (sp > 0) {
          let ns = sp * Math.exp(-DRAG * dt) - FRICTION * dt
          if (ns < STOP_SPEED) ns = 0
          const k = ns / sp
          b.vx *= k
          b.vy *= k
        }

        if (b.x < r) { b.x = r; b.vx = Math.abs(b.vx) * WALL_BOUNCE; b.wx = Math.abs(b.wx) }
        if (b.x > stage.w - r) { b.x = stage.w - r; b.vx = -Math.abs(b.vx) * WALL_BOUNCE; b.wx = -Math.abs(b.wx) }
        if (b.y < r) { b.y = r; b.vy = Math.abs(b.vy) * WALL_BOUNCE; b.wy = Math.abs(b.wy) }
        if (b.y > stage.h - r) { b.y = stage.h - r; b.vy = -Math.abs(b.vy) * WALL_BOUNCE; b.wy = -Math.abs(b.wy) }
      }

      // ---- 圆形碰撞：按质量分配冲量（台球模型）----
      // 轻的撞上重的：小的飞出去、大的几乎不动；速度按法向相对速度决定
      for (let i = 0; i < list.length; i++) {
        const bi = list[i]
        const ei = elRefs.current[i]
        if (!ei || ei.dataset.phase !== 'alive') continue
        const ri = ei.offsetWidth / 2 || MIN_R
        for (let j = i + 1; j < list.length; j++) {
          const bj = list[j]
          const ej = elRefs.current[j]
          if (!ej || ej.dataset.phase !== 'alive') continue
          const rj = ej.offsetWidth / 2 || MIN_R
          const dx = bj.x - bi.x, dy = bj.y - bi.y
          const dist = Math.hypot(dx, dy) || 0.01
          const min = ri + rj
          if (dist >= min) continue
          const nx = dx / dist, ny = dy / dist
          const iDrag = dragRef.current?.i === i
          const jDrag = dragRef.current?.i === j
          const mi = bi.mass, mj = bj.mass
          const total = mi + mj

          // 位置分离：按质量反比，重的一侧让得少
          const pen = min - dist
          if (!iDrag) { bi.x -= nx * pen * (mj / total); bi.y -= ny * pen * (mj / total) }
          if (!jDrag) { bj.x += nx * pen * (mi / total); bj.y += ny * pen * (mi / total) }

          const rel = (bi.vx - bj.vx) * nx + (bi.vy - bj.vy) * ny
          if (rel <= 0) continue

          if (iDrag || jDrag) {
            // 被手拖着的那个是「无限质量」，另一颗整颗被撞飞
            const gain = Math.min(1.35, 0.55 + 0.9 * (mi / total + 0.3))
            if (iDrag) { bj.vx += nx * rel * gain; bj.vy += ny * rel * gain }
            else { bi.vx -= nx * rel * gain; bi.vy -= ny * rel * gain }
            continue
          }

          // 标准冲量：J = (1+e)·v_rel / (1/mi + 1/mj)
          const J = ((1 + RESTITUTION) * rel) / (1 / mi + 1 / mj)
          bi.vx -= (nx * J) / mi; bi.vy -= (ny * J) / mi
          bj.vx += (nx * J) / mj; bj.vy += (ny * J) / mj
        }
      }

      // ---- 限速，避免数值爆炸穿透 ----
      for (let i = 0; i < list.length; i++) {
        const b = list[i]
        const sp = Math.hypot(b.vx, b.vy)
        if (sp > MAX_SPEED) {
          const k = MAX_SPEED / sp
          b.vx *= k
          b.vy *= k
        }
      }

      // ---- 写回 DOM（平移写在定位层上，缩放动画在内层，互不干扰）----
      for (let i = 0; i < list.length; i++) {
        const b = list[i]
        const el = elRefs.current[i]
        const slot = slotRefs.current[i]
        if (!el || !slot || el.dataset.phase === 'gone') continue
        const r = el.offsetWidth / 2 || MIN_R
        slot.style.transform = `translate3d(${b.x - r}px, ${b.y - r}px, 0)`
      }
    }
    rafId = requestAnimationFrame(tick)

    // ---------- 重生落点：找画面里最空的地方 ----------
    // 随机撒一批候选点，离其他气泡越远分越高，重生总是去补「空缺」，
    // 让整体分布保持均衡
    const findSpawnSpot = (r, selfIdx) => {
      const margin = r + 10
      const maxX = Math.max(1, stage.w - margin * 2)
      const maxY = Math.max(1, stage.h - margin * 2)
      let best = null
      for (let k = 0; k < 160; k++) {
        const x = margin + Math.random() * maxX
        const y = margin + Math.random() * maxY
        let nearest = Infinity
        let crowding = 0
        for (let i = 0; i < physRef.current.length; i++) {
          if (i === selfIdx) continue
          const el = elRefs.current[i]
          if (!el || el.dataset.phase !== 'alive') continue
          const b = physRef.current[i]
          const rr = el.offsetWidth / 2 || MIN_R
          const clearance = Math.hypot(x - b.x, y - b.y) - r - rr
          nearest = Math.min(nearest, clearance)
          crowding += 1 / (1 + Math.max(0, clearance))
        }
        // 主要看最近间隙，轻微惩罚扎堆
        const score = nearest * 1.6 - crowding * 0.6
        if (!best || score > best.score) best = { x, y, score }
      }
      return best || { x: margin, y: margin }
    }

    // ---------- 指针交互：拖动 / 点击爆破 ----------
    const hitTest = (px, py) => {
      // 从上层（后渲染）往回找，点到的应该是视觉上最上面那颗
      for (let i = physRef.current.length - 1; i >= 0; i--) {
        const el = elRefs.current[i]
        if (!el || el.dataset.phase !== 'alive') continue
        const b = physRef.current[i]
        const r = el.offsetWidth / 2 || MIN_R
        if (Math.hypot(px - b.x, py - b.y) <= r + 4) return i
      }
      return -1
    }

    const onPointerDown = (e) => {
      if (e.button !== 0) return
      const rect = wrap.getBoundingClientRect()
      const px = e.clientX - rect.left, py = e.clientY - rect.top
      const i = hitTest(px, py)
      if (i < 0) return
      const el = elRefs.current[i]
      if (!el) return
      dragRef.current = {
        i, px, py, moved: 0, startedAt: performance.now(),
        lastPX: px, lastPY: py, lastT: performance.now(),
      }
      el.setPointerCapture?.(e.pointerId)
      el.style.cursor = 'grabbing'
    }

    const onPointerMove = (e) => {
      const d = dragRef.current
      if (!d) return
      const rect = wrap.getBoundingClientRect()
      const px = e.clientX - rect.left, py = e.clientY - rect.top
      const b = physRef.current[d.i]
      const el = elRefs.current[d.i]
      if (!b || !el) return
      const r = el.offsetWidth / 2 || MIN_R
      d.moved += Math.hypot(px - d.lastPX, py - d.lastPY)
      const now = performance.now()
      const dt = Math.max(1, now - d.lastT) / 1000
      b.vx = (px - d.lastPX) / dt
      b.vy = (py - d.lastPY) / dt
      d.lastPX = px; d.lastPY = py; d.lastT = now
      b.x = Math.min(Math.max(px, r), stage.w - r)
      b.y = Math.min(Math.max(py, r), stage.h - r)
    }

    const onPointerUp = (e) => {
      const d = dragRef.current
      if (!d) return
      dragRef.current = null
      const el = elRefs.current[d.i]
      if (el) el.style.cursor = 'grab'
      const quick = performance.now() - d.startedAt < 450
      if (quick && d.moved < 8) {
        pop(d.i)
      } else {
        // 甩出去的惯性保留多一点，滑行更远、更轻快（摩擦已在 tick 里连续衰减）
        const b = physRef.current[d.i]
        if (b) { b.vx *= 0.72; b.vy *= 0.72 }
      }
    }

    // 爆破：冲击波光环 + 白色闪光 + 四散的水滴碎片
    const spawnBurst = (x, y, r) => {
      const burst = document.createElement('div')
      burst.className = 'bubble-burst'
      burst.style.left = `${x}px`
      burst.style.top = `${y}px`

      const flash = document.createElement('div')
      flash.className = 'burst-flash'
      flash.style.width = `${r * 2.6}px`
      flash.style.height = `${r * 2.6}px`
      burst.appendChild(flash)

      const ring = document.createElement('div')
      ring.className = 'burst-ring'
      ring.style.width = `${r * 2}px`
      ring.style.height = `${r * 2}px`
      ring.style.setProperty('--grow', `${1.9 + Math.random() * 0.5}`)
      burst.appendChild(ring)

      // 碎片数量随气泡大小走：越大炸得越散
      const n = Math.round(9 + r / 9)
      for (let k = 0; k < n; k++) {
        const ang = (k / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.6
        const dist = r * (0.85 + Math.random() * 1.15)
        const size = Math.max(3, r * (0.09 + Math.random() * 0.17))
        const shard = document.createElement('div')
        shard.className = 'burst-shard'
        shard.style.width = `${size}px`
        shard.style.height = `${size}px`
        shard.style.setProperty('--dx', `${Math.cos(ang) * dist}px`)
        shard.style.setProperty('--dy', `${Math.sin(ang) * dist}px`)
        shard.style.animationDuration = `${0.42 + Math.random() * 0.26}s`
        shard.style.animationDelay = `${Math.random() * 0.03}s`
        burst.appendChild(shard)
      }

      wrap.appendChild(burst)
      setTimeout(() => burst.remove(), 900)
    }

    const pop = (i) => {
      const el = elRefs.current[i]
      if (!el || el.dataset.phase !== 'alive') return
      el.dataset.phase = 'popping'
      el.classList.add('bubble-pop')
      const b = physRef.current[i]
      if (b) { b.vx = 0; b.vy = 0 }
      // 在气泡原位炸开
      const r = el.offsetWidth / 2 || MIN_R
      spawnBurst(b ? b.x : 0, b ? b.y : 0, r)
      const wait = POP_RESPAWN_MIN + Math.random() * (POP_RESPAWN_MAX - POP_RESPAWN_MIN)
      setTimeout(() => {
        // 兜底：清掉场上可能残留的爆破节点（后台标签页 setTimeout 漂移时会滞留）
        wrap.querySelectorAll('.bubble-burst').forEach(n => n.remove())
        const r = el.offsetWidth / 2 || MIN_R
        const spot = findSpawnSpot(r, i)
        const nb = makeBubble(stage.w, stage.h, r)
        nb.x = spot.x
        nb.y = spot.y
        physRef.current[i] = nb
        // 先落位再显示，避免闪回旧位置
        const slot = slotRefs.current[i]
        if (slot) slot.style.transform = `translate3d(${nb.x - r}px, ${nb.y - r}px, 0)`
        // 同一帧内完成「撤掉爆破动画 -> 回流 -> 挂上重生动画」。
        // 旧实现中间隔了 60ms，那几帧气泡会以不透明度 1 闪回原位 —— 就是看到的「很淡的残影」
        el.classList.remove('bubble-pop')
        void el.offsetWidth
        el.dataset.phase = 'alive'
        el.classList.add('bubble-spawn')
        const clear = () => { el.classList.remove('bubble-spawn'); el.removeEventListener('animationend', clear) }
        el.addEventListener('animationend', clear)
      }, wait)
    }

    wrap.addEventListener('pointerdown', onPointerDown)
    wrap.addEventListener('pointermove', onPointerMove)
    wrap.addEventListener('pointerup', onPointerUp)
    wrap.addEventListener('pointercancel', onPointerUp)

    const onResize = () => {
      const oldW = stage.w, oldH = stage.h
      stage.w = wrap.clientWidth
      stage.h = wrap.clientHeight
      // 对话页从隐藏 tab 切回来时舞台尺寸从 0 变正常：重新分布气泡
      if (stage.w > 50 && (oldW <= 50 || oldH <= 50)) {
        physRef.current.forEach((b, i) => {
          const el = elRefs.current[i]
          const r = el ? el.offsetWidth / 2 || MIN_R : MIN_R
          Object.assign(b, makeBubble(stage.w, stage.h, r))
        })
      }
    }
    const ro = new ResizeObserver(onResize)
    ro.observe(wrap)

    // ---------- 物理桥：对话气泡（大气泡）拖动时把路上的装饰气泡撞开 ----------
    bridge.applyPush = (clientX, clientY, radius, cvx, cvy) => {
      const rect = wrap.getBoundingClientRect()
      const px = clientX - rect.left
      const py = clientY - rect.top
      for (let i = 0; i < physRef.current.length; i++) {
        const el = elRefs.current[i]
        const b = physRef.current[i]
        if (!el || el.dataset.phase !== 'alive') continue
        const r = el.offsetWidth / 2 || MIN_R
        const dx = b.x - px, dy = b.y - py
        const dist = Math.hypot(dx, dy) || 0.01
        const min = radius + r
        if (dist >= min) continue
        const nx = dx / dist, ny = dy / dist
        // 位置：整颗推到不相交（大气泡不动，装饰气泡全让路）
        b.x = px + nx * min
        b.y = py + ny * min
        // 速度：继承大气泡速度的撞击分量
        const rel = cvx * nx + cvy * ny
        if (rel > 0) {
          // 按质量分配：小气泡被带飞得多，大气泡只是被推动
          const gain = Math.min(1.3, 0.55 + 26 / (r + 22))
          b.vx += nx * rel * gain
          b.vy += ny * rel * gain
        }
      }
    }

    return () => {
      bridge.applyPush = null
      cancelAnimationFrame(rafId)
      ro.disconnect()
      wrap.querySelectorAll('.bubble-burst').forEach(n => n.remove())
      wrap.removeEventListener('pointerdown', onPointerDown)
      wrap.removeEventListener('pointermove', onPointerMove)
      wrap.removeEventListener('pointerup', onPointerUp)
      wrap.removeEventListener('pointercancel', onPointerUp)
    }
  }, [count])

  return (
    <div ref={wrapRef} className="bubble-field">
      {Array.from({ length: count }).map((_, i) => (
        // 外层 slot：只负责物理位置（translate），不会被爆破/重生动画的 scale 覆盖
        <div key={i} ref={(el) => { slotRefs.current[i] = el }} className="bubble-slot">
          <div
            ref={(el) => { elRefs.current[i] = el }}
            className="soap-bubble"
            style={{ cursor: 'grab' }}
          />
        </div>
      ))}
    </div>
  )
}

export default BubbleField
