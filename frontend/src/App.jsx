import { useState } from 'react'
import ChatPanel from './components/ChatPanel'
import MemoryPanel from './components/MemoryPanel'
import KnowledgePanel from './components/KnowledgePanel'

function App() {
  const [activeTab, setActiveTab] = useState('chat')
  const [chatMessages, setChatMessages] = useState([])

  const tabs = [
    { key: 'chat', label: '对话', icon: '💬' },
    { key: 'memory', label: '记忆管理', icon: '🧠' },
    { key: 'knowledge', label: '知识库', icon: '📚' },
  ]

  return (
    <div className="h-screen flex flex-col">
      {/* 顶部导航 - 渐变 */}
      <header className="relative bg-white/80 backdrop-blur-md border-b border-white/40 px-6 py-4 flex items-center justify-between z-10">
        <div className="absolute inset-0 bg-gradient-to-r from-indigo-500/5 via-purple-500/5 to-pink-500/5" />
        <h1 className="relative text-xl font-normal bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent">
          ✦ 呼噜呼噜 · 情感陪伴智能体
        </h1>
        <nav className="relative flex gap-1 bg-slate-100/80 rounded-xl p-1">
          {tabs.map(tab => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-4 py-2 rounded-lg text-sm font-normal transition-all duration-200 ${
                activeTab === tab.key
                  ? 'bg-white text-indigo-700 shadow-sm'
                  : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              {tab.icon} {tab.label}
            </button>
          ))}
        </nav>
      </header>

      {/* 主内容区 - 用 display 切换避免丢失状态 */}
      <main className="flex-1 overflow-hidden relative">
        <div className={`relative z-10 ${activeTab === 'chat' ? 'h-full' : 'hidden'}`}>
          <ChatPanel messages={chatMessages} setMessages={setChatMessages} />
        </div>
        <div className={`relative z-10 ${activeTab === 'memory' ? 'h-full' : 'hidden'}`}>
          <MemoryPanel />
        </div>
        <div className={`relative z-10 ${activeTab === 'knowledge' ? 'h-full' : 'hidden'}`}>
          <KnowledgePanel />
        </div>
      </main>
    </div>
  )
}

export default App
