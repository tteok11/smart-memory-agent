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

// 生成一颗气泡的物理数据
function makeBubble(w, h, r) {
  const speed = 2.5 + Math.random() * 7   // 漂得慢一点，看着有分量
  const dir = Math.random() * Math.PI * 2
  return {
    x: r + Math.random() * (w - r * 2),
    y: r + Math.random() * (h - r * 2),
    vx: Math.cos(dir) * speed,
    vy: Math.sin(dir) * speed,
    phase: Math.random() * Math.PI * 2,
    bobAmp: 3 + Math.random() * 5,   // 每颗气泡有自己的呼吸浮动幅度
  }
}

function BubbleField({ count = 15 }) {
  const wrapRef = useRef(null)
  const elRefs = useRef([])      // 每颗气泡的 DOM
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
      const t = now / 1000
      const list = physRef.current

      // ---- 漂移 + 边界反弹 ----
      for (let i = 0; i < list.length; i++) {
        const b = list[i]
        const el = elRefs.current[i]
        if (!el || el.dataset.phase !== 'alive') continue
        const r = el.offsetWidth / 2 || MIN_R

        // 轻微的呼吸浮动叠加在速度上，让静止时也是活的
        b.x += (b.vx + Math.sin(t * 0.7 + b.phase) * b.bobAmp) * dt
        b.y += (b.vy + Math.cos(t * 0.55 + b.phase * 1.3) * b.bobAmp * 0.7) * dt

        // 水的阻尼：速度按指数衰减，被撞出去的气泡会滑行一段再慢慢停下，
        // 感觉是「有质量的东西在介质里运动」而不是永动机
        const damp = Math.exp(-1.4 * dt)
        b.vx *= damp
        b.vy *= damp

        if (b.x < r) { b.x = r; b.vx = Math.abs(b.vx) }
        if (b.x > stage.w - r) { b.x = stage.w - r; b.vx = -Math.abs(b.vx) }
        if (b.y < r) { b.y = r; b.vy = Math.abs(b.vy) }
        if (b.y > stage.h - r) { b.y = stage.h - r; b.vy = -Math.abs(b.vy) }
      }

      // ---- 圆形碰撞：位置对半推开，法向速度做衰减交换 ----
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
          const overlap = (min - dist) / 2
          // 拖拽中的气泡更"重"：自己不动，把对方全推走
          const iDrag = dragRef.current?.i === i
          const jDrag = dragRef.current?.i === j
          const pushI = jDrag ? 0 : iDrag ? 0 : overlap
          const pushJ = iDrag ? 0 : jDrag ? 0 : overlap
          bi.x -= nx * pushI; bi.y -= ny * pushI
          bj.x += nx * pushJ; bj.y += ny * pushJ
          if (iDrag || jDrag) {
            // 拖拽气泡把速度传给对方（撞飞感）
            const rel = (bi.vx - bj.vx) * nx + (bi.vy - bj.vy) * ny
            if (rel > 0) {
              bj.vx += nx * rel * 1.4; bj.vy += ny * rel * 1.4
            }
            continue
          }
          const rel = (bi.vx - bj.vx) * nx + (bi.vy - bj.vy) * ny
          if (rel > 0) {
            bi.vx -= nx * rel * 0.8; bi.vy -= ny * rel * 0.8
            bj.vx += nx * rel * 0.8; bj.vy += ny * rel * 0.8
          }
        }
      }

      // ---- 写回 DOM ----
      for (let i = 0; i < list.length; i++) {
        const b = list[i]
        const el = elRefs.current[i]
        if (!el || el.dataset.phase === 'gone') continue
        const r = el.offsetWidth / 2 || MIN_R
        el.style.transform = `translate(${b.x - r}px, ${b.y - r}px)`
      }
    }
    rafId = requestAnimationFrame(tick)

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
        // 甩出去的惯性做较多衰减：大气泡有分量，不会一甩就飞出屏幕
        const b = physRef.current[d.i]
        if (b) { b.vx *= 0.35; b.vy *= 0.35 }
      }
    }

    const pop = (i) => {
      const el = elRefs.current[i]
      if (!el || el.dataset.phase !== 'alive') return
      el.dataset.phase = 'popping'
      el.classList.add('bubble-pop')
      const b = physRef.current[i]
      if (b) { b.vx = 0; b.vy = 0 }
      const wait = POP_RESPAWN_MIN + Math.random() * (POP_RESPAWN_MAX - POP_RESPAWN_MIN)
      setTimeout(() => {
        el.classList.remove('bubble-pop')
        el.dataset.phase = 'gone'
        // 稍后在随机位置以弹出动画重生
        setTimeout(() => {
          const nb = makeBubble(stage.w, stage.h, el.offsetWidth / 2 || MIN_R)
          physRef.current[i] = nb
          el.dataset.phase = 'alive'
          el.classList.add('bubble-spawn')
          const clear = () => { el.classList.remove('bubble-spawn'); el.removeEventListener('animationend', clear) }
          el.addEventListener('animationend', clear)
        }, 60)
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
          b.vx += nx * rel * 0.9
          b.vy += ny * rel * 0.9
        }
      }
    }

    return () => {
      bridge.applyPush = null
      cancelAnimationFrame(rafId)
      ro.disconnect()
      wrap.removeEventListener('pointerdown', onPointerDown)
      wrap.removeEventListener('pointermove', onPointerMove)
      wrap.removeEventListener('pointerup', onPointerUp)
      wrap.removeEventListener('pointercancel', onPointerUp)
    }
  }, [count])

  return (
    <div ref={wrapRef} className="bubble-field">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          ref={(el) => { elRefs.current[i] = el }}
          className="soap-bubble"
          style={{ cursor: 'grab' }}
        />
      ))}
    </div>
  )
}

export default BubbleField
