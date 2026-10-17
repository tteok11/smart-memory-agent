import { useState, useEffect } from 'react'

function MemoryPanel() {
  const [memories, setMemories] = useState([])
  const [loading, setLoading] = useState(true)
  const [editingId, setEditingId] = useState(null)
  const [editText, setEditText] = useState('')
  const [editKeywords, setEditKeywords] = useState('')

  const fetchMemories = async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/memories')
      const data = await res.json()
      setMemories(data)
    } catch (err) {
      console.error('获取记忆失败:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchMemories()
  }, [])

  const startEdit = (m) => {
    setEditingId(m.id)
    setEditText(m.text)
    setEditKeywords((m.trigger_keywords || []).join(', '))
  }

  const saveEdit = async (m) => {
    try {
      await fetch(`/api/memories/${m.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: editText,
          trigger_keywords: m.type === 'conditional'
            ? editKeywords.split(',').map(k => k.trim()).filter(Boolean)
            : null,
        }),
      })
      setEditingId(null)
      fetchMemories()
    } catch (err) {
      console.error('更新失败:', err)
    }
  }

  const deleteMemory = async (id) => {
    if (!confirm('确定删除这条记忆吗？')) return
    try {
      await fetch(`/api/memories/${id}`, { method: 'DELETE' })
      fetchMemories()
    } catch (err) {
      console.error('删除失败:', err)
    }
  }

  const globalMemories = memories.filter(m => m.type === 'global')
  const conditionalMemories = memories.filter(m => m.type === 'conditional')

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="typing-dot"></div>
        <div className="typing-dot"></div>
        <div className="typing-dot"></div>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto px-6 py-6 max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-lg font-bold bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent">记忆管理</h2>
          <p className="text-sm text-slate-400 mt-1">
            共 {memories.length} 条记忆（{globalMemories.length} 通用 / {conditionalMemories.length} 场景）
          </p>
        </div>
        <button
          onClick={fetchMemories}
          className="px-3 py-1.5 text-xs text-slate-500 hover:text-indigo-600 glass-card rounded-lg transition-colors"
        >
          刷新
        </button>
      </div>

      {memories.length === 0 && (
        <div className="text-center mt-16 animate-fade-in">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-slate-100 to-slate-200 flex items-center justify-center">
            <span className="text-2xl">&#129683;</span>
          </div>
          <p className="text-slate-500 mb-1">还没有记忆</p>
          <p className="text-sm text-slate-400">和 Agent 对话后，重要信息会自动提取为记忆</p>
        </div>
      )}

      {/* 通用记忆 */}
      {globalMemories.length > 0 && (
        <section className="mb-8 animate-fade-in">
          <div className="flex items-center gap-2 mb-3">
            <div className="w-2 h-2 rounded-full bg-indigo-500"></div>
            <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">通用记忆</h3>
          </div>
          <div className="space-y-3">
            {globalMemories.map(m => renderCard(m))}
          </div>
        </section>
      )}

      {/* 场景记忆 */}
      {conditionalMemories.length > 0 && (
        <section className="animate-fade-in">
          <div className="flex items-center gap-2 mb-3">
            <div className="w-2 h-2 rounded-full bg-amber-500"></div>
            <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">场景记忆</h3>
          </div>
          <div className="space-y-3">
            {conditionalMemories.map(m => renderCard(m))}
          </div>
        </section>
      )}
    </div>
  )

  function renderCard(m) {
    const isEditing = editingId === m.id
    return (
      <div key={m.id} className="glass-card rounded-xl p-4 transition-all duration-200 hover:shadow-md">
        {isEditing ? (
          <div className="space-y-3">
            <textarea
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-400"
              rows={3}
            />
            {m.type === 'conditional' && (
              <input
                value={editKeywords}
                onChange={(e) => setEditKeywords(e.target.value)}
                placeholder="触发关键词，用逗号分隔"
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            )}
            <div className="flex gap-2">
              <button
                onClick={() => saveEdit(m)}
                className="px-3 py-1.5 bg-gradient-to-r from-indigo-600 to-purple-600 text-white rounded-lg text-xs font-medium hover:shadow-md transition-all"
              >
                保存
              </button>
              <button
                onClick={() => setEditingId(null)}
                className="px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg text-xs font-medium hover:bg-slate-200 transition-colors"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-sm text-slate-700 leading-relaxed">{m.text}</p>
            {m.trigger_keywords && m.trigger_keywords.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {m.trigger_keywords.map((kw, i) => (
                  <span key={i} className="px-2 py-0.5 bg-amber-50 text-amber-600 border border-amber-200 rounded-full text-xs">
                    {kw}
                  </span>
                ))}
              </div>
            )}
            <div className="mt-3 flex gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                onClick={() => startEdit(m)}
                className="px-3 py-1 text-xs text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors"
              >
                编辑
              </button>
              <button
                onClick={() => deleteMemory(m.id)}
                className="px-3 py-1 text-xs text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
              >
                删除
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }
}

export default MemoryPanel
