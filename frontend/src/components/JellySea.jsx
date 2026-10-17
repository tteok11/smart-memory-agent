import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import catBounds from './catBounds'

/**
 * BubbleWorld —— 薄荷色背景上的白猫舞台
 * - 果冻海已移除：背景由 CSS 薄荷色渐变承担，这里只剩猫和它嘴边的小世界
 * - 小猫轻缓地上下漂浮，吃下投喂的食物后冒泡泡
 *
 * props:
 *   feedSignal: { seq, url } 变化时投喂一次食物（url 为食物贴图路径）
 */
export default function JellySea({ feedSignal }) {
  const mountRef = useRef(null)
  const apiRef = useRef(null)

  // ---------- 首次挂载：搭建场景 ----------
  useEffect(() => {
    const mount = mountRef.current
    if (!mount) return

    let renderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    } catch (e) {
      console.error('WebGL 不可用', e)
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(mount.clientWidth, mount.clientHeight)
    mount.appendChild(renderer.domElement)
    renderer.domElement.style.touchAction = 'none'
    renderer.domElement.style.pointerEvents = 'none' // 3D 层不再拦截指针：点击/拖拽都归气泡层

    const scene = new THREE.Scene()

    const camera = new THREE.PerspectiveCamera(
      42, mount.clientWidth / mount.clientHeight, 0.1, 160
    )
    camera.position.set(0, 11.4, 13.2)
    camera.lookAt(0, 3.0, 0)

    // ---------- 小猫（面向相机的 Sprite，轻缓漂浮） ----------
    const loader = new THREE.TextureLoader()
    const loadTex = (url) => {
      const t = loader.load(url)
      t.colorSpace = THREE.SRGBColorSpace
      return t
    }
    const texIdle = loadTex('/assets/cat_idle.png')    // 平静微笑（默认表情）
    const texChew1 = loadTex('/assets/cat_chew_1.png') // >< 眼张嘴（咀嚼 A）
    const texChew2 = loadTex('/assets/cat_chew_2.png') // 闭眼 w 嘴（咀嚼 B）
    const cat = new THREE.Sprite(new THREE.SpriteMaterial({ map: texIdle, transparent: true }))
    // 背景亮度 ~220/255，猫贴图平均只有 ~187：给材质一个 >1 的颜色乘数把猫提亮，
    // 让它和薄荷背景一样通透（略偏暖，保住奶油色的毛发感）
    cat.material.color.setRGB(1.32, 1.29, 1.26)
    const CAT_SCALE = 10.3     // 与原果冻海版一致，保证名牌/能量条/气泡位置不动
    const CAT_BASE = 5.3
    const MOUTH_OFFSET = -2.07 // 嘴巴相对猫 sprite 中心的纵向偏移
    cat.scale.set(CAT_SCALE, CAT_SCALE, 1)
    cat.position.set(-3.6, CAT_BASE, 0) // 布局：猫咪偏左
    cat.renderOrder = 1
    scene.add(cat)
    let chewStart = -1

    // ---------- 咀嚼表情轮换：吃东西时 A/B 两张表情反复切换模拟咀嚼 ----------
    let chewExprTimer = null
    let chewStopTimer = null
    let chewFlip = false
    const stopChewExpr = () => {
      if (chewExprTimer) { clearInterval(chewExprTimer); chewExprTimer = null }
      if (chewStopTimer) { clearTimeout(chewStopTimer); chewStopTimer = null }
      if (cat.material.map !== texIdle) {
        cat.material.map = texIdle
        cat.material.needsUpdate = true
      }
    }
    const startChewExpr = (duration = 2400) => {
      stopChewExpr()
      chewExprTimer = setInterval(() => {
        chewFlip = !chewFlip
        cat.material.map = chewFlip ? texChew2 : texChew1
        cat.material.needsUpdate = true
      }, 360)
      chewStopTimer = setTimeout(stopChewExpr, duration)
    }

    // ---------- 泡泡池（白色透明小泡：中心近乎全透、边缘一圈白、带一颗高光） ----------
    // 注意：只画圆内，圆外保持透明。以前把渐变 fillRect 铺满整张方画布，
    // 四个角残留白色，Sprite 上就是一个方框。
    const bubbleCanvas = document.createElement('canvas')
    bubbleCanvas.width = bubbleCanvas.height = 128
    const bctx = bubbleCanvas.getContext('2d')
    const C = 64, R = 61
    bctx.clearRect(0, 0, 128, 128)
    const grad = bctx.createRadialGradient(C, C, 6, C, C, R)
    grad.addColorStop(0, 'rgba(255,255,255,0.04)')
    grad.addColorStop(0.62, 'rgba(255,255,255,0.16)')
    grad.addColorStop(0.88, 'rgba(255,255,255,0.72)')
    grad.addColorStop(0.97, 'rgba(255,255,255,0.55)')
    grad.addColorStop(1, 'rgba(255,255,255,0)')     // 边缘柔和收掉，无硬边
    bctx.beginPath()
    bctx.arc(C, C, R, 0, Math.PI * 2)
    bctx.closePath()
    bctx.fillStyle = grad
    bctx.fill()
    // 高光：限制在圆内，避免越过圆形轮廓
    bctx.save()
    bctx.clip()
    bctx.fillStyle = 'rgba(255,255,255,0.95)'
    bctx.beginPath()
    bctx.ellipse(44, 40, 15, 9, -0.55, 0, Math.PI * 2)
    bctx.fill()
    bctx.restore()
    const bubbleTex = new THREE.CanvasTexture(bubbleCanvas)
    bubbleTex.generateMipmaps = false
    bubbleTex.minFilter = THREE.LinearFilter
    bubbleTex.magFilter = THREE.LinearFilter
    const bubbleMat = new THREE.MeshBasicMaterial({
      map: bubbleTex, transparent: true, opacity: 0.9, depthWrite: false,
    })
    const bubbles = []
    const spawnBubbles = (x, y, z, n = 6) => {
      for (let i = 0; i < n; i++) {
        // 用 Sprite：永远正对相机，贴图的高光/白边不会被球面扭曲
        const m = new THREE.Sprite(bubbleMat.clone())
        m.renderOrder = 4
        m.position.set(x + (Math.random() - 0.5) * 1.4, y + Math.random() * 0.4, z + (Math.random() - 0.5) * 1.4)
        const s = 0.5 + Math.random() * 1.1
        m.scale.set(s, s, s)
        scene.add(m)
        bubbles.push({
          mesh: m, vy: 0.7 + Math.random() * 0.8,
          phase: Math.random() * Math.PI * 2, born: perfT(),
        })
      }
    }

    // ---------- 投喂的食物 ----------
    const foods = []
    const feed = (url) => {
      const tex = loader.load(url)
      tex.colorSpace = THREE.SRGBColorSpace
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false })
      const sp = new THREE.Sprite(mat)
      sp.renderOrder = 5 // 食物永远盖在猫的上一层
      sp.scale.set(1.5, 1.5, 1)
      sp.position.set(-3.6 + (Math.random() - 0.5) * 1.6, 9.5 + Math.random(), (Math.random() - 0.5) * 1.2)
      scene.add(sp)
      foods.push({ sprite: sp, vy: -3.2, t0: perfT() })
    }
    apiRef.current = { feed }

    const mouse = { x: 0, y: 0 }
    const onMouseMove = (e) => {
      mouse.x = (e.clientX / window.innerWidth) * 2 - 1
      mouse.y = (e.clientY / window.innerHeight) * 2 - 1
    }
    window.addEventListener('pointermove', onMouseMove)

    const clock = new THREE.Clock()
    const t0 = clock.getElapsedTime()
    function perfT() { return clock.getElapsedTime() - t0 }

    let rafId
    let lastBoundsT = -1
    const animate = () => {
      rafId = requestAnimationFrame(animate)
      const t = perfT()

      // 小猫轻缓漂浮 + 咀嚼压扁
      cat.position.y = CAT_BASE + Math.sin(t * 0.9) * 0.18
      if (chewStart > 0) {
        const ct = t - chewStart
        if (ct < 1.4) {
          const sq = 1 - 0.16 * Math.abs(Math.sin(ct * 11)) * (1 - ct / 1.4)
          cat.scale.set(CAT_SCALE * (1 + (1 - sq) * 0.5), CAT_SCALE * sq, 1)
        } else {
          cat.scale.set(CAT_SCALE, CAT_SCALE, 1)
          chewStart = -1
        }
      }

      // 食物下落：落到嘴巴高度就被吃掉
      const mouthY = cat.position.y + MOUTH_OFFSET
      for (let i = foods.length - 1; i >= 0; i--) {
        const f = foods[i]
        f.sprite.position.y += f.vy * 0.016
        if (f.sprite.position.y <= mouthY + 0.4) {
          // 到嘴边 -> 开吃（冒泡泡）
          spawnBubbles(f.sprite.position.x, mouthY + 0.6, f.sprite.position.z, 7)
          scene.remove(f.sprite)
          f.sprite.material.map.dispose()
          f.sprite.material.dispose()
          foods.splice(i, 1)
          chewStart = t
          startChewExpr(2400)
        }
      }

      // 泡泡上升
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i]
        const age = t - b.born
        b.mesh.position.y += b.vy * 0.016
        b.mesh.position.x += Math.sin(t * 2.2 + b.phase) * 0.004
        const s = b.mesh.scale.x * (1 + 0.0016)
        b.mesh.scale.set(s, s, s)
        b.mesh.material.opacity = Math.max(0, 0.9 - age * 0.22)
        if (age > 3.6 || b.mesh.position.y > 6) {
          scene.remove(b.mesh)
          b.mesh.material.dispose()
          bubbles.splice(i, 1)
        }
      }

      // 相机视差（幅度很小，不破坏布局对位）
      camera.position.x += (mouse.x * 1.1 - camera.position.x) * 0.02
      camera.position.y += (11.4 - mouse.y * 0.6 - camera.position.y) * 0.02
      camera.lookAt(0, 3.0, 0)

      // 把猫的左右缘投影到屏幕坐标（节流 ~200ms），供气泡层限定最大直径，
      // 保证用户气泡不会被猫盖住。
      // 注意 sprite 贴图四周有透明留白：可见猫只占 sprite 宽度的 24.8% ~ 75.2%
      if (t - lastBoundsT > 0.2) {
        lastBoundsT = t
        const w = mount.clientWidth, h = mount.clientHeight
        const vL = new THREE.Vector3(cat.position.x - 0.252 * CAT_SCALE, cat.position.y, 0).project(camera)
        const vR = new THREE.Vector3(cat.position.x + 0.252 * CAT_SCALE, cat.position.y, 0).project(camera)
        catBounds.left = (vL.x * 0.5 + 0.5) * w
        catBounds.right = (vR.x * 0.5 + 0.5) * w
        catBounds.w = w
      }

      renderer.render(scene, camera)
    }
    animate()

    // ---------- 自适应 ----------
    const onResize = () => {
      const w = mount.clientWidth, h = mount.clientHeight
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    }
    const ro = new ResizeObserver(onResize)
    ro.observe(mount)

    // ---------- 清理 ----------
    return () => {
      cancelAnimationFrame(rafId)
      ro.disconnect()
      stopChewExpr()
      window.removeEventListener('pointermove', onMouseMove)
      bubbleTex.dispose()
      bubbleMat.dispose()
      cat.material.map.dispose()
      cat.material.dispose()
      renderer.dispose()
      mount.removeChild(renderer.domElement)
    }
  }, [])

  // ---------- 投喂信号 ----------
  useEffect(() => {
    if (feedSignal && apiRef.current) apiRef.current.feed(feedSignal.url)
  }, [feedSignal])

  return <div ref={mountRef} className="absolute inset-0 cat-stage" />
}
