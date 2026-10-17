import { useState, useEffect } from 'react'

function KnowledgePanel() {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [newText, setNewText] = useState('')
  const [adding, setAdding] = useState(false)

  const fetchKnowledge = async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/knowledge')
      const data = await res.json()
      setItems(data)
    } catch (err) {
      console.error('获取知识库失败:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchKnowledge()
  }, [])

  const addKnowledge = async () => {
    if (!newText.trim()) return
    setAdding(true)
    try {
      await fetch('/api/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: newText }),
      })
      setNewText('')
      fetchKnowledge()
    } catch (err) {
      console.error('添加失败:', err)
    } finally {
      setAdding(false)
    }
  }

  const deleteKnowledge = async (id) => {
    if (!confirm('确定删除这条知识吗？')) return
    try {
      await fetch(`/api/knowledge/${id}`, { method: 'DELETE' })
      fetchKnowledge()
    } catch (err) {
      console.error('删除失败:', err)
    }
  }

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
          <h2 className="text-lg font-normal bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent">知识库</h2>
          <p className="text-sm text-slate-400 mt-1">
            共 {items.length} 条知识，对话时会自动检索相关内容
          </p>
        </div>
        <button
          onClick={fetchKnowledge}
          className="px-3 py-1.5 text-xs text-slate-500 hover:text-indigo-600 glass-card rounded-lg transition-colors"
        >
          刷新
        </button>
      </div>

      {/* 添加新知识 */}
      <div className="glass-card rounded-xl p-5 mb-6">
        <label className="text-xs font-normal text-slate-500 uppercase tracking-wider mb-2 block">添加新知识</label>
        <textarea
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
          placeholder="输入知识内容...（项目规范、技术文档、常用信息等）"
          rows={3}
          className="w-full border border-slate-200 rounded-lg px-3 py-2.5 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-400 mb-3"
        />
        <button
          onClick={addKnowledge}
          disabled={adding || !newText.trim()}
          className="px-4 py-2 bg-gradient-to-r from-emerald-500 to-teal-600 text-white rounded-lg text-sm font-normal hover:shadow-lg hover:shadow-emerald-200 disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none transition-all duration-200"
        >
          {adding ? '添加中...' : '添加到知识库'}
        </button>
      </div>

      {/* 知识列表 */}
      {items.length === 0 ? (
        <div className="text-center mt-10 animate-fade-in">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-slate-100 to-slate-200 flex items-center justify-center">
            <span className="text-2xl">&#128218;</span>
          </div>
          <p className="text-slate-500 mb-1">知识库为空</p>
          <p className="text-sm text-slate-400">添加一些知识让 Agent 更聪明</p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item, i) => (
            <div
              key={item.id}
              className="glass-card rounded-xl p-4 flex items-start justify-between gap-4 animate-fade-in transition-all duration-200 hover:shadow-md"
              style={{ animationDelay: `${Math.min(i, 14) * 40}ms` }}
            >
              <p className="text-sm text-slate-700 leading-relaxed flex-1">
                {item.text}
              </p>
              <button
                onClick={() => deleteKnowledge(item.id)}
                className="px-3 py-1 text-xs text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors shrink-0"
              >
                删除
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default KnowledgePanel
