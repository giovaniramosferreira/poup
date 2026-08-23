'use client'

import { useState, useEffect, useRef } from 'react'
import { motion } from 'framer-motion'
import { Send, Sparkles } from 'lucide-react'
import { toast } from 'sonner'

interface Message { role: 'user' | 'assistant'; content: string }

const BG     = '#0d001a'
const SURF   = '#180030'
const PURPLE = '#8A05BE'
const PURPL  = '#d49dff'
const TEXT   = '#f0e6ff'
const MUTED  = '#9b7db8'
const BORDER = '1px solid rgba(138,5,190,0.25)'

export default function ChatClient() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput]       = useState('')
  const [sending, setSending]   = useState(false)
  const [loadingHistory, setLoadingHistory] = useState(true)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    fetch('/api/chat')
      .then(r => r.json())
      .then(d => setMessages((d.messages ?? []).map((m: any) => ({ role: m.role, content: m.content }))))
      .finally(() => setLoadingHistory(false))
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  async function handleSend(e: React.FormEvent) {
    e.preventDefault()
    const text = input.trim()
    if (!text || sending) return

    setInput('')
    const nextHistory = [...messages, { role: 'user' as const, content: text }]
    setMessages(nextHistory)
    setSending(true)

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, history: messages }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Erro ao enviar mensagem')

      setMessages(prev => [...prev, { role: 'assistant', content: data.reply }])
    } catch (err: any) {
      toast.error(err.message || 'Erro ao enviar mensagem')
      setMessages(prev => prev.slice(0, -1))
      setInput(text)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="max-w-3xl mx-auto flex flex-col" style={{ height: 'calc(100vh - 8rem)' }}>
      <div className="mb-4">
        <h1 className="text-2xl md:text-3xl font-bold" style={{ fontFamily: 'Sora', color: TEXT }}>
          Assistente
        </h1>
        <p className="text-sm mt-1" style={{ color: MUTED, fontFamily: 'DM Sans' }}>
          Pergunte sobre seus gastos, receitas e categorias.
        </p>
      </div>

      <div className="flex-1 overflow-y-auto rounded-2xl p-4 space-y-3" style={{ background: SURF, border: BORDER }}>
        {loadingHistory && (
          <p className="text-sm text-center py-8" style={{ color: MUTED, fontFamily: 'DM Sans' }}>Carregando conversa...</p>
        )}

        {!loadingHistory && messages.length === 0 && (
          <div className="flex flex-col items-center gap-3 py-14" style={{ color: MUTED, fontFamily: 'DM Sans', fontSize: 14 }}>
            <Sparkles size={28} style={{ opacity: 0.4 }} />
            <span>Pergunte algo como &quot;quanto gastei com mercado esse mês?&quot;</span>
          </div>
        )}

        {messages.map((m, i) => (
          <motion.div key={i}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex"
            style={{ justifyContent: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
            <div className="px-4 py-2.5 rounded-2xl max-w-[80%] text-sm whitespace-pre-wrap"
              style={{
                fontFamily: 'DM Sans',
                background: m.role === 'user' ? 'linear-gradient(135deg, #8A05BE, #a83eff)' : 'rgba(138,5,190,0.1)',
                color: m.role === 'user' ? '#fff' : TEXT,
                border: m.role === 'user' ? 'none' : BORDER,
              }}>
              {m.content}
            </div>
          </motion.div>
        ))}

        {sending && (
          <div className="flex" style={{ justifyContent: 'flex-start' }}>
            <div className="px-4 py-2.5 rounded-2xl text-sm" style={{ background: 'rgba(138,5,190,0.1)', border: BORDER, color: MUTED, fontFamily: 'DM Sans' }}>
              Pensando...
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      <form onSubmit={handleSend} className="flex gap-2 mt-4">
        <input
          type="text" value={input} onChange={e => setInput(e.target.value)}
          placeholder="Pergunte sobre seus gastos..."
          disabled={sending}
          className="flex-1 px-4 py-3 rounded-xl text-sm"
          style={{ background: BG, border: BORDER, color: TEXT, fontFamily: 'DM Sans', outline: 'none' }}
        />
        <button type="submit" disabled={sending || !input.trim()}
          className="flex items-center justify-center px-4 rounded-xl"
          style={{
            background: sending || !input.trim() ? 'rgba(138,5,190,0.4)' : 'linear-gradient(135deg, #8A05BE, #a83eff)',
            color: '#fff', cursor: sending || !input.trim() ? 'not-allowed' : 'pointer',
          }}>
          <Send size={18} />
        </button>
      </form>
    </div>
  )
}
