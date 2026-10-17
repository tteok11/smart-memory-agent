import { useEffect, useRef } from 'react'
import * as THREE from 'three'

/**
 * JellySea —— 果冻海 3D 背景
 * - 半透明"果冻"水体（顶点波浪 + 点击涟漪）
 * - Blender 风格网格地面（纵深感）
 * - 小猫漂浮在海面，吃下投喂的食物后冒泡泡
 *
 * props:
 *   feedSignal: { seq, url } 变化时投喂一次食物（url 为食物贴图路径）
 */
export default function JellySea({ feedSignal }) {
  const mountRef = useRef(null)
  const apiRef = useRef(null)

  // ---------- 首次挂载：搭建 3D 场景 ----------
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

    const scene = new THREE.Scene()
    scene.fog = new THREE.Fog(0xdfeef7, 22, 52)

    const camera = new THREE.PerspectiveCamera(
      42, mount.clientWidth / mount.clientHeight, 0.1, 160
    )
    camera.position.set(0, 11.4, 13.2)
    camera.lookAt(0, 3.0, 0)

    // ---------- 灯光 ----------
    scene.add(new THREE.HemisphereLight(0xffffff, 0xbcd4e0, 1.05))
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.35)
    sun.position.set(6, 12, 5)
    scene.add(sun)

    // ---------- 果冻水体 ----------
    const SEG = 110, SIZE = 36
    const waterGeo = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG)
    waterGeo.rotateX(-Math.PI / 2) // 旋转烘焙进几何体，y 即高度
    const waterMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      opacity: 0.55,
      roughness: 0.06,
      metalness: 0.0,
      clearcoat: 1,
      clearcoatRoughness: 0.12,
      side: THREE.DoubleSide,
    })
    const water = new THREE.Mesh(waterGeo, waterMat)
    scene.add(water)
    const pos = waterGeo.attributes.position
    const baseXZ = new Float32Array(pos.count * 2)
    for (let i = 0; i < pos.count; i++) {
      baseXZ[i * 2] = pos.getX(i)
      baseXZ[i * 2 + 1] = pos.getZ(i)
    }

    // ---------- 果冻海配色（参考果冻实物：清透淡蓝，波峰更亮） ----------
    const C_TOP = new THREE.Color('#d8ecfa')
    const C_MID = new THREE.Color('#9cc9e9')
    const C_DEEP = new THREE.Color('#6699c2')
    const waterColors = new Float32Array(pos.count * 3)
    waterGeo.setAttribute('color', new THREE.BufferAttribute(waterColors, 3))
    const tmpC = new THREE.Color()

    // ---------- 网格地面（建模软件风）+ 海底 ----------
    const grid = new THREE.GridHelper(90, 72, 0x7fa8c4, 0xa9c6da)
    grid.position.y = -0.95
    grid.material.transparent = true
    grid.material.opacity = 0.22
    scene.add(grid)

    const seabed = new THREE.Mesh(
      new THREE.PlaneGeometry(90, 90),
      new THREE.MeshBasicMaterial({ color: 0x6ba3c9, transparent: true, opacity: 0.3 })
    )
    seabed.rotation.x = -Math.PI / 2
    seabed.position.y = -0.96
    scene.add(seabed)

    // ---------- 波浪函数（世界坐标 -> 高度） ----------
    const ripples = []
    const waveH = (x, z, t) => {
      let h =
        0.10 * Math.sin(x * 0.7 + t * 1.1) +
        0.08 * Math.sin(z * 0.9 - t * 0.8) +
        0.05 * Math.sin((x + z) * 1.2 + t * 1.6)
      for (let k = 0; k < ripples.length; k++) {
        const r = ripples[k]
        const age = t - r.t0
        if (age > 3) continue
        const d = Math.sqrt((x - r.x) ** 2 + (z - r.z) ** 2)
        h +=
          0.32 * Math.sin(14 * d - age * 10) *
          Math.exp(-d * 0.55) * Math.exp(-age * 1.8) *
          Math.min(1, age * 8)
      }
      return h
    }

    // ---------- 小猫（面向相机的 Sprite，随波漂浮） ----------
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
    const CAT_SCALE = 10.3     // 画布 1024 中猫咪高 744 -> 屏幕上约 1.5 倍
    const CAT_BASE = 5.3       // 让猫脚正好落在海面上
    const MOUTH_OFFSET = -2.07 // 嘴巴相对猫 sprite 中心的纵向偏移（猫图实测：嘴在画布 y=718）
    cat.scale.set(CAT_SCALE, CAT_SCALE, 1)
    cat.position.set(-3.6, CAT_BASE, 0) // 布局：猫咪偏左
    cat.renderOrder = 1
    scene.add(cat)
    let chewStart = -1 // 咀嚼动画开始时间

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
      }, 360) // 切换放慢，咀嚼感更自然
      chewStopTimer = setTimeout(stopChewExpr, duration)
    }

    // ---------- 泡泡池 ----------
    const bubbleGeo = new THREE.SphereGeometry(0.16, 10, 10)
    // 模板材质：每颗泡泡 clone 一份独立实例（透明度各自衰减互不影响）
    const bubbleMat = new THREE.MeshPhysicalMaterial({
      color: 0xcdeeff, transparent: true, opacity: 0.45,
      roughness: 0.05, metalness: 0.15, clearcoat: 1,
    })
    const bubbles = []
    const spawnBubbles = (x, y, z, n = 6) => {
      for (let i = 0; i < n; i++) {
        const m = new THREE.Mesh(bubbleGeo, bubbleMat.clone())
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

    // ---------- 指针交互：点击海面出涟漪 + 视差 ----------
    const raycaster = new THREE.Raycaster()
    const seaPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
    const ndc = new THREE.Vector2()
    const hit = new THREE.Vector3()
    const onMouseDown = (e) => {
      const rect = renderer.domElement.getBoundingClientRect()
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(ndc, camera)
      if (raycaster.ray.intersectPlane(seaPlane, hit)) {
        ripples.push({ x: hit.x, z: hit.z, t0: perfT() })
        if (ripples.length > 14) ripples.shift()
      }
    }
    renderer.domElement.addEventListener('pointerdown', onMouseDown)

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
    const animate = () => {
      rafId = requestAnimationFrame(animate)
      const t = perfT()

      // 水面顶点
      for (let i = 0; i < pos.count; i++) {
        pos.setY(i, waveH(baseXZ[i * 2], baseXZ[i * 2 + 1], t))
      }
      pos.needsUpdate = true
      waterGeo.computeVertexNormals()

      // 顶点色：波峰亮冰蓝 -> 中部钢蓝 -> 波谷深水蓝（视频同款渐变）
      for (let i = 0; i < pos.count; i++) {
        const h = pos.getY(i)
        if (h >= 0) tmpC.lerpColors(C_MID, C_TOP, Math.min(1, h / 0.23))
        else tmpC.lerpColors(C_MID, C_DEEP, Math.min(1, -h / 0.23))
        waterColors[i * 3] = tmpC.r
        waterColors[i * 3 + 1] = tmpC.g
        waterColors[i * 3 + 2] = tmpC.b
      }
      waterGeo.attributes.color.needsUpdate = true

      // 小猫随波漂浮 + 咀嚼压扁
      const catY = waveH(0, 0, t)
      cat.position.y = catY + CAT_BASE + Math.sin(t * 1.4) * 0.06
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
          // 到嘴边 -> 开吃（冒泡泡，不再触发海面涟漪）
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
        b.mesh.material.opacity = Math.max(0, 0.45 - age * 0.12)
        if (age > 3.6 || b.mesh.position.y > 6) {
          scene.remove(b.mesh)
          b.mesh.material.dispose()
          bubbles.splice(i, 1)
        }
      }

      // 相机视差
      camera.position.x += (mouse.x * 1.1 - camera.position.x) * 0.02
      camera.position.y += (11.4 - mouse.y * 0.6 - camera.position.y) * 0.02
      camera.lookAt(0, 3.0, 0)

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
      renderer.domElement.removeEventListener('pointerdown', onMouseDown)
      window.removeEventListener('pointermove', onMouseMove)
      waterGeo.dispose()
      waterMat.dispose()
      grid.geometry.dispose()
      grid.material.dispose()
      seabed.geometry.dispose()
      seabed.material.dispose()
      bubbleGeo.dispose()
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

  return <div ref={mountRef} className="absolute inset-0 cursor-pointer" />
}
