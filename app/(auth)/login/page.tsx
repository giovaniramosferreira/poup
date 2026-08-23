'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import Link from 'next/link'
import { supabase } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { Mail, Lock, ArrowRight } from 'lucide-react'
import { useRouter } from 'next/navigation'

export default function LoginPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)

  const inputStyle = {
    background: '#0d001a',
    border: '1px solid rgba(138,5,190,0.3)',
    color: '#f0e6ff',
    fontFamily: 'DM Sans',
    outline: 'none',
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    if (!email || !password) return
    setLoading(true)
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) {
      toast.error('E-mail ou senha inválidos.')
      setLoading(false)
      return
    }
    router.push('/dashboard')
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 auth-bg">
      <div className="fixed top-1/4 left-1/4 w-96 h-96 rounded-full pointer-events-none"
        style={{ background: 'radial-gradient(circle, rgba(138,5,190,0.2) 0%, transparent 70%)', filter: 'blur(60px)' }} />
      <div className="fixed bottom-1/4 right-1/4 w-64 h-64 rounded-full pointer-events-none"
        style={{ background: 'radial-gradient(circle, rgba(99,3,138,0.15) 0%, transparent 70%)', filter: 'blur(40px)' }} />

      <motion.div
        initial={{ opacity: 0, y: 32 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="w-full max-w-md relative z-10">

        <div className="flex justify-center mb-8">
          <Link href="/" className="flex items-center gap-2">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center"
              style={{ background: 'linear-gradient(135deg, #8A05BE, #a83eff)' }}>
              <span style={{ fontSize: 16, fontWeight: 800, fontFamily: 'Sora', color: '#fff' }}>P</span>
            </div>
            <span style={{ fontSize: 24, fontWeight: 700, fontFamily: 'Sora', color: '#f0e6ff' }}>POUP</span>
          </Link>
        </div>

        <div className="p-8 rounded-2xl"
          style={{ background: '#150025', border: '1px solid rgba(138,5,190,0.25)', boxShadow: '0 24px 64px rgba(0,0,0,0.5)' }}>

          <h1 className="text-2xl font-bold mb-2 text-center" style={{ fontFamily: 'Sora', color: '#f0e6ff' }}>
            Bem-vindo de volta 👋
          </h1>
          <p className="text-sm text-center mb-8" style={{ color: '#9b7db8', fontFamily: 'DM Sans' }}>
            Entre com seu e-mail e senha.
          </p>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm font-medium mb-2" style={{ fontFamily: 'DM Sans', color: '#d49dff' }}>
                E-mail
              </label>
              <div className="relative">
                <Mail size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: '#9b7db8' }} />
                <input
                  type="email" value={email} onChange={e => setEmail(e.target.value)}
                  placeholder="seu@email.com" required
                  className="w-full pl-10 pr-4 py-3 rounded-xl text-sm"
                  style={inputStyle}
                  onFocus={e => (e.currentTarget.style.borderColor = '#8A05BE')}
                  onBlur={e  => (e.currentTarget.style.borderColor = 'rgba(138,5,190,0.3)')}
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium mb-2" style={{ fontFamily: 'DM Sans', color: '#d49dff' }}>
                Senha
              </label>
              <div className="relative">
                <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: '#9b7db8' }} />
                <input
                  type="password" value={password} onChange={e => setPassword(e.target.value)}
                  placeholder="••••••••" required
                  className="w-full pl-10 pr-4 py-3 rounded-xl text-sm"
                  style={inputStyle}
                  onFocus={e => (e.currentTarget.style.borderColor = '#8A05BE')}
                  onBlur={e  => (e.currentTarget.style.borderColor = 'rgba(138,5,190,0.3)')}
                />
              </div>
            </div>

            <button type="submit" disabled={loading || !email || !password}
              className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl font-semibold text-sm transition-all"
              style={{
                background: loading ? 'rgba(138,5,190,0.4)' : 'linear-gradient(135deg, #8A05BE, #a83eff)',
                color: '#fff', fontFamily: 'Sora',
                boxShadow: '0 4px 20px rgba(138,5,190,0.3)',
                cursor: loading ? 'not-allowed' : 'pointer',
              }}>
              {loading
                ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                : <> Entrar <ArrowRight size={16} /> </>}
            </button>
          </form>
        </div>
      </motion.div>
    </div>
  )
}
