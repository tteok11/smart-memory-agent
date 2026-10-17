import { useEffect, useRef, useState } from 'react'
import JellySea from './JellySea'

// 正面情绪 -> 这些食物是"养料"（电子宠物的能量来源）
const POSITIVE_FOODS = [
  '/assets/food/food_6.png', // 纸杯蛋糕
  '/assets/food/food_4.png', // 草莓蛋糕
  '/assets/food/food_5.png', // 松饼
  '/assets/food/food_7.png', // 面包果蔬篮
  '/assets/food/food_3.png', // 冰淇淋碗
]
const GARBAGE = '/assets/garbage_bags.png' // 负面情绪 -> 垃圾袋
const CHILI = '/assets/chili.png'          // 愤怒 -> 辣椒

const ENERGY_START = 50   // 每次进入程序：能量 50%
const ENERGY_PER_CHAT = 10 // 每聊天一次：+10%，满 100% 封顶

const rand = (arr) => arr[Math.floor(Math.random() * arr.length)]

function foodFor(emotion) {
  if (emotion === 'positive') return rand(POSITIVE_FOODS)
  if (emotion === 'angry') return CHILI
  if (emotion === 'negative') return GARBAGE
  return null // neutral：只冒泡泡
}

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

function ChatPanel({ messages, setMessages }) {
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [energy, setEnergy] = useState(ENERGY_START)
  const [lastUser, setLastUser] = useState('')            // 用户最近一句话（左侧小气泡）
  const [lastReply, setLastReply] = useState(null)        // 猫最近回复（右侧云朵气泡）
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
        const url = foodFor(emotion)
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
        ? '（后端服务没起来？先运行 python server.py，或双击 start-backend.bat）'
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

  // 代码绘制的陶瓷质感思维泡：宽度随文字长短分档，高度由内容自动撑开（文字不会溢出）
  const CLOUD_TIERS = [
    { width: 330, fontSize: 15 },
    { width: 405, fontSize: 15 },
    { width: 475, fontSize: 16 },
    { width: 535, fontSize: 16 },
  ]
  const replyText = lastReply?.content || ''
  const n = replyText.length
  const tier = !n ? CLOUD_TIERS[1]
    : n <= 14 ? CLOUD_TIERS[0]
      : n <= 45 ? CLOUD_TIERS[1]
        : n <= 100 ? CLOUD_TIERS[2]
          : CLOUD_TIERS[3]
  const cloudStyle = {
    left: '54%',
    top: '11%',
    width: `${tier.width}px`,
    fontSize: `${tier.fontSize}px`,
    maxHeight: '66vh',
    padding: `${Math.round(tier.width * 0.14)}px ${Math.round(tier.width * 0.18)}px ${Math.round(tier.width * 0.2)}px ${Math.round(tier.width * 0.18)}px`,
  }
  // 文字区高度上限用像素（百分比在不定高容器里无法解析，会导致溢出）
  const textMaxH = Math.max(120, Math.round(window.innerHeight * 0.66 - tier.width * 0.34))

  return (
    <div className="ocean-stage">
      {/* 天空渐变（Three.js canvas 是透明的，这个垫底） */}
      <div className="absolute inset-0 ocean-sky" />
      {/* 果冻海 3D 场景 */}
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

      {/* 用户最近一句话：左侧小气泡（过长时内部滚动，不再向下顶出可视区） */}
      {lastUser && (
        <div className="absolute z-20 user-side-bubble" style={{ left: '4%', top: '34%' }}>
          <div
            ref={userBubbleRef}
            className="user-bubble-scroll"
            onScroll={syncBubbleTip}
          >
            {lastUser}
          </div>
          {userBubbleTip && <span className="user-bubble-fade" aria-hidden="true" />}
        </div>
      )}

      {/* 猫名牌：贴在猫脚下方的水面上 */}
      <div className="absolute z-20 cat-name-tag" style={{ left: '38.7%', top: '72%', transform: 'translateX(-50%)' }}>
        <span className="cat-name-paw">🐾</span> 呼噜呼噜
      </div>

      {/* 思维泡尾巴：固定尺寸、固定位置（猫右眼 -> 气泡 的引导），不随气泡变化 */}
      <span className="cloud-tail cloud-tail-1" />
      <span className="cloud-tail cloud-tail-2" />

      {/* 猫回复：陶瓷质感思维泡（代码绘制，大小随文字长短变化） */}
      <div className="cloud-bubble" style={cloudStyle}>
        <div className="cloud-text" style={{ maxHeight: `${textMaxH}px` }}>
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

      {/* 输入区 */}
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
      </div>
    </div>
  )
}

export default ChatPanel
