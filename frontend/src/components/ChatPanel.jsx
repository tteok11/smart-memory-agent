import { useEffect, useRef, useState } from 'react'
import JellySea from './JellySea'
import BubbleField from './BubbleField'
import bridge from './bubbleBridge'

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

/**
 * ChatBubble —— 对话用的肥皂泡（比装饰气泡更深、更实）
 * - 圆形气泡：直径随文字长度分档，长文本在圆内滚动
 * - draggable=true 时可以拖走，拖动沿途会撞开装饰气泡，松手 0.2 秒后用 2 秒缓动飘回原位
 */
function ChatBubble({ diameter, style, className = '', draggable = false, onScrollTip, children }) {
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragInfo = useRef(null)
  const snapTimer = useRef(null)
  const elRef = useRef(null)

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
    bridge.applyPush?.(e.clientX, e.clientY, diameter / 2, vx, vy)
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

  return (
    <div
      ref={elRef}
      className={`soap-bubble soap-bubble--chat ${className} ${draggable ? 'is-draggable' : ''}`}
      style={{
        width: `min(${diameter}px, 72vh, 46vw)`,
        height: `min(${diameter}px, 72vh, 46vw)`,
        transform: `translate(${offset.x}px, ${offset.y}px)`,
        // 拖动时跟手；松手 0.2 秒后用 2s 的缓动慢慢飘回去
        transition: dragging ? 'none' : 'transform 2s cubic-bezier(0.3, 0.75, 0.35, 1)',
        ...style,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {children}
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

  // 用户长消息的气泡：内容超出高度上限时内部可滚动，并显示「下面还有」的渐隐提示
  const userBubbleRef = useRef(null)
  const [userBubbleTip, setUserBubbleTip] = useState(false)

  const syncBubbleTip = () => {
    const el = userBubbleRef.current
    if (!el) return
    const moreBelow = el.scrollHeight - el.clientHeight - el.scrollTop > 4
    setUserBubbleTip(moreBelow)
  }

  // 换了一条新消息：回到顶部，让人从头读，并重新判断是否有溢出
  useEffect(() => {
    const el = userBubbleRef.current
    if (!el) return
    el.scrollTop = 0
    syncBubbleTip()
    window.addEventListener('resize', syncBubbleTip)
    return () => window.removeEventListener('resize', syncBubbleTip)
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

  // 气泡直径随文字长度分档（圆形气泡，长文本圆内滚动）
  const userText = lastUser || ''
  const userDia = !userText ? 0
    : userText.length <= 10 ? 150
      : userText.length <= 30 ? 215
        : userText.length <= 70 ? 285
          : 350

  const replyText = lastReply?.content || ''
  const n = replyText.length
  const replyDia = !n ? 300
    : n <= 14 ? 280
      : n <= 45 ? 360
        : n <= 100 ? 440
          : 520
  // 圆内文字区的可用高度：圆的内接区域 ≈ 直径的 0.62
  const replyTextMaxH = Math.round(Math.min(replyDia, window.innerHeight * 0.72, window.innerWidth * 0.46) * 0.62)

  return (
    <div className="ocean-stage">
      {/* 薄荷色背景 */}
      <div className="absolute inset-0 mint-sky" />
      {/* 漂浮肥皂泡：可拖动、碰撞、可戳破 */}
      <BubbleField count={15} />
      {/* 白猫（已无海，只剩猫和它的食物） */}
      <JellySea feedSignal={feedSignal} />

      {/* 能量条（圆角胶囊滑杆风，百分比在上，居中悬于猫头顶正上方；满格变梦幻蓝紫） */}
      <div className="absolute z-20 energy-panel" style={{ left: '38.7%', top: '4.5%', transform: 'translateX(-50%)' }}>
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
        <div className="absolute top-5 right-4 z-20 memory-toast">
          🧠 {memoryToast}
        </div>
      )}

      {/* 用户最近一句话：左侧小气泡（可拖走，0.2 秒后飘回；过长时圆内滚动） */}
      {lastUser && (
        <ChatBubble
          draggable
          diameter={userDia}
          className="user-chat-bubble"
          style={{ position: 'absolute', left: '4%', top: '34%', zIndex: 2 }}
        >
          <div className="chat-bubble-inner">
            <div
              ref={userBubbleRef}
              className="user-bubble-scroll"
              onScroll={syncBubbleTip}
            >
              {lastUser}
            </div>
            {userBubbleTip && <span className="user-bubble-fade" aria-hidden="true" />}
          </div>
        </ChatBubble>
      )}

      {/* 猫名牌：贴在猫脚下方 */}
      <div className="absolute z-20 cat-name-tag" style={{ left: '38.7%', top: '72%', transform: 'translateX(-50%)' }}>
        <span className="cat-name-paw">🐾</span> 呼噜呼噜
      </div>

      {/* 思维泡尾巴：固定尺寸、固定位置（猫右眼 -> 气泡 的引导），不随气泡变化 */}
      <span className="cloud-tail cloud-tail-1" />
      <span className="cloud-tail cloud-tail-2" />

      {/* 猫回复：肥皂泡（可拖动、会撞开装饰气泡、0.2 秒后慢慢飘回；长文本圆内滚动） */}
      <ChatBubble
        draggable
        diameter={replyDia}
        style={{ position: 'absolute', left: '54%', top: '11%', zIndex: 2 }}
      >
        <div className="chat-bubble-inner">
          <div className="cloud-text" style={{ maxHeight: `${replyTextMaxH}px` }}>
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
            {lastReply?.memory && lastReply.memory !== '无新记忆' && (
              <p className="float-bubble-memory">🧠 {lastReply.memory}</p>
            )}
          </div>
        </div>
      </ChatBubble>

      {/* 输入区 + 小贴士 */}
      <div className="absolute inset-x-0 bottom-5 z-20 px-6">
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
        <p className="bubble-tip">tip：戳一戳漂浮的气泡，给发呆的间隙添点小乐趣</p>
      </div>
    </div>
  )
}

export default ChatPanel
