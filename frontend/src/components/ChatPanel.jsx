import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import JellySea from './JellySea'
import BubbleField from './BubbleField'
import bridge from './bubbleBridge'
import catBounds from './catBounds'

// 美食 = 养料：不管什么情绪，呼噜呼噜都当饭吃（电子宠物的能量来源）
// 完整清单在 /assets/food/manifest.json（165+ 张抠好的贴纸），加载失败时回退到内置 5 个
const FOODS_FALLBACK = [
  '/assets/food/food_6.png', // 纸杯蛋糕
  '/assets/food/food_4.png', // 草莓蛋糕
  '/assets/food/food_5.png', // 松饼
  '/assets/food/food_7.png', // 面包果蔬篮
  '/assets/food/food_3.png', // 冰淇淋碗
]

const ENERGY_START = 50   // 每次进入程序：能量 50%
const ENERGY_PER_CHAT = 10 // 每聊天一次：+10%，满 100% 封顶

const rand = (arr) => arr[Math.floor(Math.random() * arr.length)]

// 识别到任何情绪都投喂美食
function makeFoodPicker() {
  const pool = { list: FOODS_FALLBACK }
  fetch('/assets/food/manifest.json')
    .then(r => r.json())
    .then(files => {
      if (Array.isArray(files) && files.length) {
        pool.list = files.map(f => `/assets/food/${f}`)
      }
    })
    .catch(() => { /* 清单拿不到就用内置 5 个 */ })
  return () => rand(pool.list)
}
const foodFor = makeFoodPicker()

// 逐块解析后端推来的 SSE。fetch 每次给到的片段不保证是完整事件，
// 所以拿缓冲区攒着，按空行切分出完整帧再处理。
async function consumeSSE(res, onEvent) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buf = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    const blocks = buf.split('\n\n')
    buf = blocks.pop() // 最后一段可能不完整，留到下一轮
    for (const block of blocks) {
      let event = 'message'
      let dataLine = ''
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLine += line.slice(5).trim()
      }
      if (!dataLine) continue
      let payload = {}
      try { payload = JSON.parse(dataLine) } catch { continue }
      onEvent(event, payload)
    }
  }
}

// ================= 气泡几何 =================
// 文本与气泡边缘的最小距离：0.8cm（96dpi 下 ≈ 30.2px）
const EDGE_PAD = 30.24
// 气泡直径的绝对上限
const MAX_DIA = 560
// 文本排版宽度上限
const USER_MAX_TEXT_W = () => Math.min(300, window.innerWidth * 0.34)
const REPLY_MAX_TEXT_W = () => Math.min(340, window.innerWidth * 0.4)

const FONT_STACK = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Microsoft YaHei', sans-serif"
// 用户消息字号比回复小一号：用户气泡本来就小，同字号在视觉上会显大
const FONT_USER = `400 14px/1.7 ${FONT_STACK}`
const FONT_REPLY = `400 15px/1.75 ${FONT_STACK}`

// 离屏测量文本的自然宽高（和真实渲染同样的字体参数）
let _measurer = null
function measureText(text, fontCss, maxW) {
  if (!_measurer) {
    _measurer = document.createElement('div')
    _measurer.style.cssText =
      'position:absolute;left:-99999px;top:0;visibility:hidden;pointer-events:none;'
    document.body.appendChild(_measurer)
  }
  const el = _measurer
  el.style.font = fontCss
  // 第一遍：不换行，量最长一行的自然宽度
  el.style.width = 'auto'
  el.style.whiteSpace = 'pre'
  el.style.wordBreak = 'normal'
  el.textContent = text || ' '
  const line = Math.ceil(el.getBoundingClientRect().width)
  const w = Math.min(Math.max(line, 48), maxW)
  // 第二遍：按这个宽度换行，量总高度
  el.style.whiteSpace = 'pre-wrap'
  el.style.wordBreak = 'break-word'
  el.style.width = `${w}px`
  const h = Math.max(Math.ceil(el.getBoundingClientRect().height), 24)
  return { w, h }
}

// 由文本宽高推出圆形气泡的直径与内接文本框：
// 保证文本框四个角到圆边的距离恒 ≥ EDGE_PAD（文本框半对角线 + pad ≤ 半径）
function fitBubbleGeometry(w0, h0, pad, capPx, minDia = 150) {
  const need = Math.hypot(w0 / 2, h0 / 2)         // 文本框半对角线
  const dia = Math.min(Math.max(2 * (need + pad), minDia), capPx)
  const halfDiag = Math.max(30, dia / 2 - pad)    // 留给文本框的半对角线预算
  // 只有直径被封顶（预算不够）时才压窄宽度，再由对角线约束给出最大高度（超出就滚动）
  const w = need > halfDiag ? Math.min(w0, Math.max(60, 1.9 * halfDiag)) : w0
  const hMax = 2 * Math.sqrt(Math.max(0, halfDiag * halfDiag - (w / 2) ** 2))
  const h = Math.min(h0, hMax)
  return { dia: Math.round(dia), w: Math.round(w), h: Math.round(Math.max(h, 24)) }
}

/**
 * OverlayScrollbar —— 自绘的侧边滚动条（Edge 的 Fluent 覆盖滚动条会忽略
 * ::-webkit-scrollbar 自定义样式，所以自己画：轨道 + 圆头滑块，随滚动实时移动）
 */
function OverlayScrollbar({ targetRef }) {
  const [bar, setBar] = useState(null)
  useEffect(() => {
    const el = targetRef.current
    if (!el) return
    let raf = 0
    const update = () => {
      const { scrollHeight, clientHeight, scrollTop } = el
      if (scrollHeight <= clientHeight + 1) { setBar(null); return }
      const thumbH = Math.max(26, Math.round(clientHeight * (clientHeight / scrollHeight)))
      const maxOff = clientHeight - thumbH
      const y = Math.round((scrollTop / (scrollHeight - clientHeight)) * maxOff)
      setBar({ h: thumbH, y })
    }
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update) }
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = new ResizeObserver(onScroll); ro.observe(el)
    // 流式输出会不断改内容，内容高度变化也要重算滑块
    const mo = new MutationObserver(onScroll); mo.observe(el, { childList: true, subtree: true, characterData: true })
    update()
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect(); mo.disconnect(); cancelAnimationFrame(raf)
    }
  }, [targetRef])
  if (!bar) return null
  return (
    <span className="bubble-scrollbar" aria-hidden="true">
      <i style={{ height: `${bar.h}px`, transform: `translateY(${bar.y}px)` }} />
    </span>
  )
}

/**
 * ChatBubble —— 对话用的肥皂泡（比装饰气泡更深、更实）
 * - 直径随文本内容自动伸缩：文本框四角到气泡边缘恒 ≥ 0.8cm
 * - 到达最大直径后文本转为圆内滚动
 * - draggable=true 时可拖走，拖动沿途会撞开装饰气泡，松手 0.2 秒后用 2 秒缓动飘回原位
 */
function ChatBubble({ text, font, maxTextW, capDia, extraH = 0, style, className = '', draggable = false, scrollTargetRef, children }) {
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragInfo = useRef(null)
  const snapTimer = useRef(null)

  const onPointerDown = (e) => {
    if (!draggable || e.button !== 0) return
    dragInfo.current = {
      sx: e.clientX - offset.x, sy: e.clientY - offset.y,
      lastX: e.clientX, lastY: e.clientY, lastT: performance.now(),
    }
    setDragging(true)
    clearTimeout(snapTimer.current)
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onPointerMove = (e) => {
    const d = dragInfo.current
    if (!d) return
    const nx = e.clientX - d.sx, ny = e.clientY - d.sy
    setOffset({ x: nx, y: ny })
    // 把路上的装饰气泡撞开：报出自己此刻的视口位置、半径和速度
    const now = performance.now()
    const dt = Math.max(1, now - d.lastT) / 1000
    const vx = (e.clientX - d.lastX) / dt
    const vy = (e.clientY - d.lastY) / dt
    d.lastX = e.clientX; d.lastY = e.clientY; d.lastT = now
    bridge.applyPush?.(e.clientX, e.clientY, parseFloat(e.currentTarget.style.width) / 2, vx, vy)
  }
  const onPointerUp = () => {
    if (!dragInfo.current) return
    dragInfo.current = null
    setDragging(false)
    // 松手 0.2 秒后开始慢慢飘回原位
    clearTimeout(snapTimer.current)
    snapTimer.current = setTimeout(() => setOffset({ x: 0, y: 0 }), 200)
  }
  useEffect(() => () => clearTimeout(snapTimer.current), [])

  const geo = useMemo(
    () => {
      const { w, h } = measureText(text, font, maxTextW())
      return fitBubbleGeometry(w, h + extraH, EDGE_PAD, capDia())
    },
    [text, font, maxTextW, capDia, extraH],
  )

  // 生长/收缩用不同的节奏：
  // 流式输出时文字是一个字一个字冒出来的，如果气泡还用 0.45s 缓动去追，
  // 目标直径每来一个字就被改写一次，永远追不上 —— 看起来就是「文字跑在气泡外面」。
  // 所以变大时用很短的缓动（紧跟文字），缩小时才慢慢收（换新消息时不突兀）。
  const prevDia = useRef(geo.dia)
  const growing = geo.dia > prevDia.current
  useEffect(() => { prevDia.current = geo.dia }, [geo.dia])

  return (
    <div
      className={`soap-bubble soap-bubble--chat ${className} ${draggable ? 'is-draggable' : ''}`}
      style={{
        width: `${geo.dia}px`,
        height: `${geo.dia}px`,
        transform: `translate(${offset.x}px, ${offset.y}px)`,
        // 拖动时跟手；松手 0.2 秒后用 2s 的缓动慢慢飘回去；尺寸变化按方向给节奏
        transition: dragging
          ? 'none'
          : `transform 2s cubic-bezier(0.3, 0.75, 0.35, 1), `
            + `width ${growing ? '0.09s' : '0.5s'} cubic-bezier(0.25, 0.8, 0.3, 1), `
            + `height ${growing ? '0.09s' : '0.5s'} cubic-bezier(0.25, 0.8, 0.3, 1)`,
        ...style,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {/* 内接文本框：绝对居中，宽高由几何公式给出，保证距圆边 ≥ 0.8cm */}
      <div className="chat-bubble-inner" style={{ width: `${geo.w}px`, height: `${geo.h}px` }}>
        {children}
        {scrollTargetRef && <OverlayScrollbar targetRef={scrollTargetRef} />}
      </div>
    </div>
  )
}

function ChatPanel({ messages, setMessages }) {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [energy, setEnergy] = useState(ENERGY_START)
  const [lastUser, setLastUser] = useState('')            // 用户最近一句话（左侧小气泡）
  const [lastReply, setLastReply] = useState(null)        // 猫最近回复（右侧气泡）
  const [feedSignal, setFeedSignal] = useState(null)
  const [memoryToast, setMemoryToast] = useState(null)

  // 猫左缘的屏幕坐标（每 300ms 同步一次；猫随视差缓慢漂移，气泡上限跟着微调）
  const [catLeft, setCatLeft] = useState(Infinity)
  useEffect(() => {
    const id = setInterval(() => {
      setCatLeft(prev => (Math.abs(catBounds.left - prev) > 4 ? catBounds.left : prev))
    }, 300)
    return () => clearInterval(id)
  }, [])

  // 直径上限按「不被猫盖住」倒推：
  // 用户气泡锚在 left 4% / top 34%。猫会随鼠标视差左右漂移，不能写死比例 ——
  // JellySea 把猫的左右缘实时投影成屏幕坐标写进 catBounds，这里读取：
  // 上限 = 猫左缘 − 气泡锚点(4% 舞台宽) − 16px 余量；猫的位置还没量到时退回固定比例。
  const userCapDia = useCallback(() => {
    const stageW = catBounds.w
    let cap
    if (stageW && isFinite(catBounds.left)) {
      cap = catBounds.left - stageW * 0.04 - 16
    } else {
      cap = Math.min(MAX_DIA, window.innerWidth * 0.23)
    }
    return Math.max(170, Math.round(Math.min(MAX_DIA, cap, window.innerHeight * 0.54)))
  }, [catLeft])
  // 回复气泡锚在 left 54% / top 11%：向右留到屏幕边，向下留到底部
  const replyCapDia = useCallback(() => Math.max(200, Math.round(Math.min(
    MAX_DIA, window.innerWidth * 0.44, window.innerHeight * 0.8))), [])

  // 用户长消息的气泡：内容超出高度上限时内部可滚动（侧边细圆条滚动条）
  const userBubbleRef = useRef(null)
  const replyContentRef = useRef(null)

  // 换了一条新消息：回到顶部，让人从头读
  useEffect(() => {
    const el = userBubbleRef.current
    if (!el) return
    el.scrollTop = 0
  }, [lastUser])

  const sendMessage = async () => {
    if (!input.trim() || loading) return
    const text = input.trim()
    setInput('')
    setLoading(true)
    setLastUser(text)
    setLastReply({ content: '', memory: null }) // 先清空，准备逐字显示

    let streamed = ''
    let memoryUpdate = null
    let emotion = 'neutral'

    try {
      const history = messages.map(m => ({ role: m.role, content: m.content }))
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, history }),
      })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)

      await consumeSSE(res, (event, payload) => {
        if (event === 'delta') {
          streamed += payload.text || ''
          setLastReply({ content: streamed, memory: null }) // 一个字一个字冒出来
        } else if (event === 'memory') {
          memoryUpdate = payload.memory_update
        } else if (event === 'emotion') {
          emotion = payload.emotion
        } else if (event === 'error') {
          streamed += (streamed ? '\n' : '') + payload.message
          setLastReply({ content: streamed, memory: null })
        }
      })

      if (!streamed) streamed = '[没有收到回复]'
      setLastReply({ content: streamed, memory: memoryUpdate })
      setMessages(prev => [
        ...prev,
        { role: 'user', content: text },
        { role: 'assistant', content: streamed, memoryUpdate },
      ])

      // 情绪识别结果 -> 喂食 / 涨能量：识别不出情绪时不吃东西、也不加能量
      const emotionDetected = emotion === 'positive' || emotion === 'negative' || emotion === 'angry'
      if (emotionDetected) {
        const url = foodFor()
        if (url) setFeedSignal({ seq: Date.now(), url })
        // 聊天即喂养：每次识别到情绪 +10%，满格封顶
        setEnergy(e => Math.min(100, e + ENERGY_PER_CHAT))
      }

      if (memoryUpdate && memoryUpdate !== '无新记忆') {
        setMemoryToast(memoryUpdate)
        setTimeout(() => setMemoryToast(null), 5000)
      }
    } catch (err) {
      // 5xx 多半是后端没起来（前端 dev 代理连不上 localhost:8000 就会回 500）
      const hint = /\b5\d\d\b/.test(err.message)
        ? '（后端服务没起来？先运行 python server.py，或双击启动.bat）'
        : ''
      setLastReply({ content: `[请求失败] ${err.message}${hint}`, memory: null })
    } finally {
      setLoading(false)
    }
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const userText = lastUser || ''
  const replyText = lastReply?.content || ''
  const hasMemory = !!(lastReply?.memory && lastReply.memory !== '无新记忆')

  return (
    <div className="ocean-stage">
      {/* 薄荷色背景 */}
      <div className="absolute inset-0 mint-sky" />
      {/* 漂浮肥皂泡：可拖动、碰撞、可戳破 */}
      <BubbleField count={15} />
      {/* 白猫（已无海，只剩猫和它的食物） */}
      <JellySea feedSignal={feedSignal} />

      {/* 能量条（圆角胶囊滑杆风，百分比在上，居中悬于猫头顶正上方；满格变梦幻蓝紫） */}
      <div className="absolute z-20 energy-panel ui-pass" style={{ left: '38.7%', top: '4.5%', transform: 'translateX(-50%)' }}>
        <span className="energy-num">{energy}%</span>
        <div className={`energy-bar${energy >= 100 ? ' is-full' : ''}`}>
          <div className="energy-fill" style={{ width: `${energy}%` }}>
            <span className="energy-knob" />
          </div>
          <i className="energy-dot" style={{ left: '12%' }} />
          <i className="energy-dot" style={{ left: '31%' }} />
          <i className="energy-dot" style={{ left: '50%' }} />
          <i className="energy-dot" style={{ left: '69%' }} />
          <i className="energy-dot" style={{ left: '88%' }} />
          {energy >= 100 && <span className="energy-sparkles" />}
        </div>
      </div>

      {/* 记忆 toast */}
      {memoryToast && (
        <div className="absolute top-5 right-4 z-20 memory-toast ui-pass">
          🧠 {memoryToast}
        </div>
      )}

      {/* 用户最近一句话：左侧小气泡（可拖走，0.2 秒后飘回；过长时圆内滚动） */}
      {lastUser && (
        <ChatBubble
          draggable
          text={userText}
          font={FONT_USER}
          maxTextW={USER_MAX_TEXT_W}
          capDia={userCapDia}
          className="user-chat-bubble"
          scrollTargetRef={userBubbleRef}
          style={{ position: 'absolute', left: '4%', top: '34%', zIndex: 2 }}
        >
          <div
            ref={userBubbleRef}
            className="user-bubble-scroll"
            style={{ maxHeight: '100%' }}
          >
            {lastUser}
          </div>
        </ChatBubble>
      )}

      {/* 猫名牌：贴在猫脚下方 */}
      <div className="absolute z-20 cat-name-tag ui-pass" style={{ left: '38.7%', top: '72%', transform: 'translateX(-50%)' }}>
        <span className="cat-name-paw">🐾</span> 呼噜呼噜
      </div>

      {/* 思维泡尾巴：固定尺寸、固定位置（猫右眼 -> 气泡 的引导），不随气泡变化 */}
      <span className="cloud-tail cloud-tail-1 ui-pass" />
      <span className="cloud-tail cloud-tail-2 ui-pass" />

      {/* 猫回复：肥皂泡（可拖动、会撞开装饰气泡、0.2 秒后慢慢飘回；长文本圆内滚动） */}
      <ChatBubble
        draggable
        text={replyText || (loading ? '…' : '跟呼噜呼噜说说话吧～')}
        font={FONT_REPLY}
        maxTextW={REPLY_MAX_TEXT_W}
        capDia={replyCapDia}
        extraH={hasMemory ? 44 : 0}
        scrollTargetRef={replyContentRef}
        style={{ position: 'absolute', left: '54%', top: '11%', zIndex: 2 }}
      >
        <div ref={replyContentRef} className="cloud-text" style={{ maxHeight: '100%' }}>
          {lastReply?.content ? (
            <>
              {lastReply.content.replace(/\*\*/g, '').replace(/^#+\s/gm, '')}
              {loading && <span className="stream-caret" />}
            </>
          ) : loading ? (
            <span className="inline-flex gap-1 justify-center py-2">
              <i className="typing-dot" /><i className="typing-dot" /><i className="typing-dot" />
            </span>
          ) : (
            '跟呼噜呼噜说说话吧～'
          )}
          {hasMemory && <p className="float-bubble-memory">🧠 {lastReply.memory}</p>}
        </div>
      </ChatBubble>

      {/* 输入区 + 小贴士（整条只是排版容器，空白处不挡气泡的点击/拖拽） */}
      <div className="absolute inset-x-0 bottom-5 z-20 px-6 ui-pass-through">
        <div className="max-w-2xl mx-auto sea-input-wrap">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="有什么事要说给呼噜呼噜听呀？（Enter 发送）"
            rows={1}
            className="sea-input"
          />
          <button
            onClick={sendMessage}
            disabled={loading || !input.trim()}
            className="sea-send"
            aria-label="发送"
          >
            {loading ? '…' : '➤'}
          </button>
        </div>
        <p className="bubble-tip">tip：气泡可以拖着走，撞到一起会轻轻弹开，戳一戳也有回应——给发呆的间隙添点小乐趣</p>
      </div>
    </div>
  )
}

export default ChatPanel
