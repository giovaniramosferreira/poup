# POUP — Pivot para assistente financeiro pessoal — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transformar o POUP de dashboard financeiro SaaS (Free/Pro) em assistente financeiro pessoal: mata o modelo de plano/assinatura, autenticação vira e-mail+senha simples, e adiciona chat conversacional + insights automáticos + upload de fatura em PDF, mantendo upload manual (CSV Nubank já existente) como único caminho de importação.

**Architecture:** Mantém Next.js 14 App Router + Supabase (Postgres, free tier) + Tailwind + Anthropic SDK (`claude-haiku-4-5-20251001`). O chat usa tool-use: o Claude decide quando chamar `get_transactions`/`get_stats`, implementadas server-side e sempre escopadas por `user_id`. Insights são calculados on-demand no load do dashboard (z-score contra histórico da categoria), sem cron. PDF de fatura é enviado direto para o Claude via Messages API (document block) para extração de transações, reusando o pipeline de categorização já existente.

**Tech Stack:** Next.js 14, TypeScript strict, Supabase (Postgres + Auth), Tailwind CSS, Framer Motion, `@anthropic-ai/sdk`, `@supabase/auth-helpers-nextjs`.

**Spec:** [docs/superpowers/specs/2026-08-23-pivot-assistente-pessoal-design.md](../specs/2026-08-23-pivot-assistente-pessoal-design.md)

## Global Constraints

- Valores monetários em reais (float), nunca centavos — `amount: 14.75` = R$ 14,75 (regra já existente do projeto).
- Categorias sempre importadas de `@/lib/categories` (`VALID_CATEGORIES`, `CATEGORY_NAMES`) — nunca declarar lista inline.
- Server components/route handlers usam sempre `getUser()` (nunca `getSession()` fora do `middleware.ts`).
- Modelo Anthropic: `claude-haiku-4-5-20251001` em toda chamada nova, timeout de 30s (60s só na extração de PDF, que processa mais tokens).
- `TypeScript strict` ativo, sem `any` fora do já existente; iteração de `Set`/`Map` via `Array.from()` (o projeto tem `downlevelIteration` desativado).
- **Adaptação de verificação:** o projeto não tem test runner (sem Jest/Vitest) — os passos de verificação usam `npx tsc --noEmit`, o SQL Editor do Supabase (para migrations) e checagem manual no browser (`npm run dev`), no lugar de testes automatizados. Isso segue a convenção já usada no projeto (README/CLAUDE.md atuais só citam `npx tsc --noEmit` como verificação).
- Trabalho roda local (`npm run dev`) — sem deploy até o usuário validar manualmente.

---

## Task 1: Migration — matar plano, criar `chat_messages`

**Files:**
- Create: `supabase/migrations/002_pivot_personal.sql`

**Interfaces:**
- Produces: tabela `public.chat_messages(id, user_id, role, content, created_at)` com RLS por `user_id`, usada pelas Tasks 9 e 10.
- Produces: `public.profiles` sem a coluna `plan` (Tasks 2 e 3 dependem disso para remover as referências no código).

- [ ] **Step 1: Escrever a migration**

```sql
-- 002_pivot_personal.sql
-- Mata o modelo Free/Pro (assistente agora é uso pessoal, sem gate de plano)
-- e cria a tabela de histórico do chat.

-- ======================================================
-- 1. Matar coluna `plan` de profiles
-- ======================================================
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_plan_check;
ALTER TABLE public.profiles DROP COLUMN IF EXISTS plan;

-- Trigger de criação de perfil não referencia mais `plan`
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger AS $$
BEGIN
  INSERT INTO public.profiles (id, name, phone)
  VALUES (
    new.id,
    COALESCE(new.raw_user_meta_data->>'name', ''),
    COALESCE(new.raw_user_meta_data->>'phone', NULL)
  )
  ON CONFLICT (id) DO UPDATE SET
    name  = EXCLUDED.name,
    phone = EXCLUDED.phone;
  RETURN new;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ======================================================
-- 2. chat_messages — histórico do assistente
-- ======================================================
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id         UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id    UUID REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content    TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
);

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Usuário gerencia próprias mensagens"
  ON public.chat_messages FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_chat_messages_user_created
  ON public.chat_messages(user_id, created_at);

SELECT 'Pivot migration aplicada com sucesso!' AS status;
```

- [ ] **Step 2: Aplicar no Supabase**

No painel do Supabase → **SQL Editor** → cole o conteúdo de `002_pivot_personal.sql` → Run.

- [ ] **Step 3: Verificar**

Rode no SQL Editor:

```sql
SELECT column_name FROM information_schema.columns WHERE table_name = 'profiles';
```

Expected: lista de colunas SEM `plan`.

```sql
SELECT * FROM public.chat_messages LIMIT 1;
```

Expected: query roda sem erro (tabela vazia, sem exceção de "relation does not exist").

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/002_pivot_personal.sql
git commit -m "feat: migration mata plano free/pro e cria chat_messages"
```

---

## Task 2: Matar gate de plano — backend

**Files:**
- Modify: `types/index.ts`
- Modify: `app/api/categorize/route.ts:69-77`
- Modify: `app/api/historia/route.ts:400-410`

**Interfaces:**
- Consumes: migration da Task 1 já aplicada (coluna `plan` não existe mais).
- Produces: `Profile` sem campo `plan`; `/api/categorize` e `/api/historia` sem gate de assinatura (só auth).

- [ ] **Step 1: Remover `Plan`/`plan` de `types/index.ts`**

Old:
```ts
export type Plan = 'free' | 'pro'

export interface Profile {
  id: string
  name: string
  phone: string | null
  plan: Plan
  created_at: string
}
```

New:
```ts
export interface Profile {
  id: string
  name: string
  phone: string | null
  created_at: string
}
```

- [ ] **Step 2: Remover gate em `app/api/categorize/route.ts`**

Old (linhas 69-77):
```ts
  const { data: profile } = await supabase
    .from('profiles')
    .select('plan')
    .eq('id', user.id)
    .single()

  if (profile?.plan !== 'pro') {
    return NextResponse.json({ error: 'Recurso disponível apenas no plano Pro' }, { status: 403 })
  }

  if (!process.env.ANTHROPIC_API_KEY) {
```

New:
```ts
  if (!process.env.ANTHROPIC_API_KEY) {
```

- [ ] **Step 3: Remover gate em `app/api/historia/route.ts`**

Old (linhas 402-410):
```ts
async function authGuard(supabase: ReturnType<typeof createRouteHandlerClient>) {
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { user: null, error: NextResponse.json({ error: 'Não autorizado' }, { status: 401 }) }

  const { data: profile } = await supabase.from('profiles').select('plan').eq('id', user.id).single()
  if (profile?.plan !== 'pro') return { user: null, error: NextResponse.json({ error: 'Disponível apenas no plano Pro' }, { status: 403 }) }

  return { user, error: null }
}
```

New:
```ts
async function authGuard(supabase: ReturnType<typeof createRouteHandlerClient>) {
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { user: null, error: NextResponse.json({ error: 'Não autorizado' }, { status: 401 }) }

  return { user, error: null }
}
```

- [ ] **Step 4: Verificar**

```bash
npx tsc --noEmit
```

Expected: sem erros nos três arquivos tocados (outros erros pré-existentes de arquivos que ainda referenciam `profile.plan` — Task 3 — são esperados até a Task 3 terminar).

- [ ] **Step 5: Commit**

```bash
git add types/index.ts app/api/categorize/route.ts app/api/historia/route.ts
git commit -m "feat: remove gate de plano Pro do backend (categorize, historia)"
```

---

## Task 3: Matar gate de plano — frontend

**Files:**
- Modify: `app/(app)/dashboard/page.tsx:29-34,164`
- Modify: `app/(app)/historia/page.tsx`
- Modify: `components/dashboard/ReclassifyModal.tsx:139-141,392-425`
- Modify: `components/historia/HistoriaClient.tsx` (remove `isPro`, remove `ProWall`)
- Modify: `components/layout/Sidebar.tsx`

**Interfaces:**
- Consumes: `Profile` sem `plan` (Task 2).
- Produces: `ReclassifyModal({ transactions, customCategories })` sem prop `isPro`; `HistoriaClient({ userName })` sem prop `isPro`; `Sidebar` sem badges/banner PRO.

- [ ] **Step 1: `app/(app)/dashboard/page.tsx`**

Old (linhas 29-34):
```ts
  const [{ data: profile }, { data: allStatements }] = await Promise.all([
    supabase.from('profiles').select('plan, custom_categories').eq('id', user.id).single(),
    supabase.from('statements').select('id, period_end').eq('user_id', user.id).order('period_end', { ascending: false }),
  ])

  const isPro = profile?.plan === 'pro'
  const customCategories: string[] = profile?.custom_categories ?? []
```

New:
```ts
  const [{ data: profile }, { data: allStatements }] = await Promise.all([
    supabase.from('profiles').select('custom_categories').eq('id', user.id).single(),
    supabase.from('statements').select('id, period_end').eq('user_id', user.id).order('period_end', { ascending: false }),
  ])

  const customCategories: string[] = profile?.custom_categories ?? []
```

Old (linha 164):
```tsx
          <ReclassifyModal transactions={txs} isPro={isPro} customCategories={customCategories} />
```

New:
```tsx
          <ReclassifyModal transactions={txs} customCategories={customCategories} />
```

- [ ] **Step 2: `app/(app)/historia/page.tsx`**

Old (arquivo inteiro):
```tsx
import { createServerClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import HistoriaClient from '@/components/historia/HistoriaClient'

export const dynamic = 'force-dynamic'

export default async function HistoriaPage() {
  const supabase = createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles')
    .select('plan, name')
    .eq('id', user.id)
    .single()

  return <HistoriaClient isPro={profile?.plan === 'pro'} userName={profile?.name ?? null} />
}
```

New:
```tsx
import { createServerClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import HistoriaClient from '@/components/historia/HistoriaClient'

export const dynamic = 'force-dynamic'

export default async function HistoriaPage() {
  const supabase = createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: profile } = await supabase
    .from('profiles')
    .select('name')
    .eq('id', user.id)
    .single()

  return <HistoriaClient userName={profile?.name ?? null} />
}
```

- [ ] **Step 3: `components/dashboard/ReclassifyModal.tsx`**

Old (linhas 139-141):
```tsx
interface Props { transactions: Transaction[]; isPro: boolean; customCategories: string[] }

export default function ReclassifyModal({ transactions, isPro, customCategories: initialCustomCats }: Props) {
```

New:
```tsx
interface Props { transactions: Transaction[]; customCategories: string[] }

export default function ReclassifyModal({ transactions, customCategories: initialCustomCats }: Props) {
```

Old (linhas 392-425 — bloco do botão "Classificar com IA"):
```tsx
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {isPro ? (
                    <motion.button
                      onClick={handleAIReclassify}
                      disabled={aiRunning}
                      whileHover={!aiRunning ? { scale: 1.03 } : {}}
                      whileTap={!aiRunning ? { scale: 0.97 } : {}}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '7px 14px', borderRadius: 10, fontSize: 12, fontWeight: 600,
                        background: aiRunning ? 'rgba(138,5,190,0.08)' : 'linear-gradient(135deg, rgba(138,5,190,0.25), rgba(168,62,255,0.2))',
                        border: '1px solid rgba(138,5,190,0.5)',
                        color: aiRunning ? '#6b4d80' : '#d49dff',
                        fontFamily: 'DM Sans', cursor: aiRunning ? 'not-allowed' : 'pointer',
                      }}>
                      <motion.div
                        animate={aiRunning ? { rotate: 360 } : { rotate: 0 }}
                        transition={{ duration: 1.2, repeat: aiRunning ? Infinity : 0, ease: 'linear' }}>
                        <Sparkles size={13} />
                      </motion.div>
                      {aiRunning ? 'Classificando...' : 'Classificar com IA'}
                    </motion.button>
                  ) : (
                    <div title="Disponível apenas no plano Pro" style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '7px 14px', borderRadius: 10, fontSize: 12, fontWeight: 600,
                      background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(138,5,190,0.2)',
                      color: '#4a3060', fontFamily: 'DM Sans', cursor: 'not-allowed',
                    }}>
                      <Crown size={13} style={{ color: '#f59e0b' }} />
                      Classificar com IA
                      <span style={{ fontSize: 10, background: 'rgba(245,158,11,0.15)', color: '#f59e0b', borderRadius: 4, padding: '1px 5px' }}>PRO</span>
                    </div>
                  )}
```

New:
```tsx
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <motion.button
                    onClick={handleAIReclassify}
                    disabled={aiRunning}
                    whileHover={!aiRunning ? { scale: 1.03 } : {}}
                    whileTap={!aiRunning ? { scale: 0.97 } : {}}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      padding: '7px 14px', borderRadius: 10, fontSize: 12, fontWeight: 600,
                      background: aiRunning ? 'rgba(138,5,190,0.08)' : 'linear-gradient(135deg, rgba(138,5,190,0.25), rgba(168,62,255,0.2))',
                      border: '1px solid rgba(138,5,190,0.5)',
                      color: aiRunning ? '#6b4d80' : '#d49dff',
                      fontFamily: 'DM Sans', cursor: aiRunning ? 'not-allowed' : 'pointer',
                    }}>
                    <motion.div
                      animate={aiRunning ? { rotate: 360 } : { rotate: 0 }}
                      transition={{ duration: 1.2, repeat: aiRunning ? Infinity : 0, ease: 'linear' }}>
                      <Sparkles size={13} />
                    </motion.div>
                    {aiRunning ? 'Classificando...' : 'Classificar com IA'}
                  </motion.button>
```

Remover `Crown` do import (linha 12, ficou sem uso neste arquivo):
Old:
```ts
import { X, Tags, Sparkles, Crown, Plus } from 'lucide-react'
```
New:
```ts
import { X, Tags, Sparkles, Plus } from 'lucide-react'
```

- [ ] **Step 4: `components/historia/HistoriaClient.tsx`**

Remover a função `ProWall` inteira (linhas 88-121, do comentário `// ─── Upsell wall` até o fechamento da função).

Old (linhas 137-153):
```tsx
interface Props { isPro: boolean; userName: string | null }

export default function HistoriaClient({ isPro, userName }: Props) {
  const [data, setData]           = useState<HistoriaData | null>(null)
  const [loading, setLoading]     = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError]         = useState<string | null>(null)
  const [activeChapter, setActiveChapter] = useState(0)

  useEffect(() => {
    if (!isPro) { setLoading(false); return }
    fetch('/api/historia')
      .then(r => r.json())
      .then(d => { if (d.error) setError(d.error); else setData(d) })
      .catch(() => setError('Erro ao carregar sua história. Tente novamente.'))
      .finally(() => setLoading(false))
  }, [isPro])
```

New:
```tsx
interface Props { userName: string | null }

export default function HistoriaClient({ userName }: Props) {
  const [data, setData]           = useState<HistoriaData | null>(null)
  const [loading, setLoading]     = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError]         = useState<string | null>(null)
  const [activeChapter, setActiveChapter] = useState(0)

  useEffect(() => {
    fetch('/api/historia')
      .then(r => r.json())
      .then(d => { if (d.error) setError(d.error); else setData(d) })
      .catch(() => setError('Erro ao carregar sua história. Tente novamente.'))
      .finally(() => setLoading(false))
  }, [])
```

Old (linhas 222-237):
```tsx
      {/* ── State handling ── */}
      {!isPro && <ProWall />}

      {isPro && loading && <LoadingSkeleton />}

      {isPro && !loading && error && (
        <div style={{ padding: '48px 0', textAlign: 'center', color: '#9b7db8', fontFamily: 'DM Sans' }}>
          <p style={{ marginBottom: 8, color: '#ef4444' }}>{error}</p>
          <button onClick={() => { setError(null); setLoading(true); fetch('/api/historia').then(r => r.json()).then(d => { if (d.error) setError(d.error); else setData(d) }).finally(() => setLoading(false)) }}
            style={{ fontSize: 13, color: '#d49dff', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>
            Tentar novamente
          </button>
        </div>
      )}

      {isPro && data && (
```

New:
```tsx
      {/* ── State handling ── */}
      {loading && <LoadingSkeleton />}

      {!loading && error && (
        <div style={{ padding: '48px 0', textAlign: 'center', color: '#9b7db8', fontFamily: 'DM Sans' }}>
          <p style={{ marginBottom: 8, color: '#ef4444' }}>{error}</p>
          <button onClick={() => { setError(null); setLoading(true); fetch('/api/historia').then(r => r.json()).then(d => { if (d.error) setError(d.error); else setData(d) }).finally(() => setLoading(false)) }}
            style={{ fontSize: 13, color: '#d49dff', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}>
            Tentar novamente
          </button>
        </div>
      )}

      {data && (
```

Remover `Crown` do import de `lucide-react` neste arquivo (linha 12), já que só era usado no `ProWall`:
Old:
```ts
import { X, Tags, Sparkles, Crown, Plus } from 'lucide-react'
```
New:
```ts
import { X, Tags, Sparkles, Plus } from 'lucide-react'
```

> Nota: confira se `X`, `Tags`, `Plus` continuam usados em outros pontos do arquivo antes de remover — só `Crown` foi exclusivo do `ProWall`.

- [ ] **Step 5: `components/layout/Sidebar.tsx`**

Old (linhas 9-19):
```tsx
import {
  LayoutDashboard, ListOrdered, Upload, BookOpen,
  LogOut, Menu, X, ChevronRight, Crown
} from 'lucide-react'

const NAV_ITEMS = [
  { href: '/dashboard',    label: 'Dashboard',   icon: LayoutDashboard, pro: false },
  { href: '/transactions', label: 'Transações',  icon: ListOrdered,     pro: false },
  { href: '/upload',       label: 'Importar',    icon: Upload,          pro: false },
  { href: '/historia',     label: 'Minha História', icon: BookOpen,     pro: true  },
]
```

New:
```tsx
import {
  LayoutDashboard, ListOrdered, Upload, BookOpen, MessageCircle,
  LogOut, Menu, X, ChevronRight
} from 'lucide-react'

const NAV_ITEMS = [
  { href: '/dashboard',    label: 'Dashboard',      icon: LayoutDashboard },
  { href: '/transactions', label: 'Transações',     icon: ListOrdered },
  { href: '/upload',       label: 'Importar',       icon: Upload },
  { href: '/chat',         label: 'Assistente',     icon: MessageCircle },
  { href: '/historia',     label: 'Minha História', icon: BookOpen },
]
```

Old (linhas 47-73):
```tsx
      <nav className="flex-1 px-3 py-4 space-y-1">
        {NAV_ITEMS.map(({ href, label, icon: Icon, pro }) => {
          const active    = pathname === href || pathname.startsWith(href + '/')
          const isPro     = profile?.plan === 'pro'
          const proLocked = pro && !isPro
          return (
            <Link key={href} href={href}
              onClick={() => setMobileOpen(false)}
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all"
              style={{
                fontFamily: 'DM Sans',
                background: active ? 'rgba(138,5,190,0.2)' : 'transparent',
                color: active ? '#d49dff' : proLocked ? '#4a3060' : '#9b7db8',
                border: active ? '1px solid rgba(138,5,190,0.3)' : '1px solid transparent',
              }}>
              <Icon size={18} />
              {label}
              {pro && (
                <span style={{ fontSize: 9, fontWeight: 700, background: isPro ? 'rgba(245,158,11,0.15)' : 'rgba(107,77,128,0.2)', color: isPro ? '#f59e0b' : '#4a3060', borderRadius: 4, padding: '1px 5px', marginLeft: 2 }}>
                  PRO
                </span>
              )}
              {active && <ChevronRight size={14} className="ml-auto" />}
            </Link>
          )
        })}
      </nav>

      {/* Upgrade banner (Free only) */}
      {profile?.plan === 'free' && (
        <div className="mx-3 mb-4 p-4 rounded-xl"
          style={{ background: 'linear-gradient(135deg, rgba(138,5,190,0.2), rgba(99,3,138,0.15))', border: '1px solid rgba(138,5,190,0.25)' }}>
          <div className="flex items-center gap-2 mb-2">
            <Crown size={14} style={{ color: '#f59e0b' }} />
            <span className="text-xs font-semibold" style={{ fontFamily: 'Sora', color: '#f0e6ff' }}>Upgrade para Pro</span>
          </div>
          <p className="text-xs mb-3" style={{ color: '#9b7db8', fontFamily: 'DM Sans' }}>
            Categorização por IA e análise de 12 meses.
          </p>
          <button disabled className="w-full py-1.5 rounded-lg text-xs font-semibold"
            style={{ background: 'rgba(245,158,11,0.2)', color: '#f59e0b', fontFamily: 'Sora', cursor: 'not-allowed' }}>
            Em breve
          </button>
        </div>
      )}
```

New:
```tsx
      <nav className="flex-1 px-3 py-4 space-y-1">
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(href + '/')
          return (
            <Link key={href} href={href}
              onClick={() => setMobileOpen(false)}
              className="flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all"
              style={{
                fontFamily: 'DM Sans',
                background: active ? 'rgba(138,5,190,0.2)' : 'transparent',
                color: active ? '#d49dff' : '#9b7db8',
                border: active ? '1px solid rgba(138,5,190,0.3)' : '1px solid transparent',
              }}>
              <Icon size={18} />
              {label}
              {active && <ChevronRight size={14} className="ml-auto" />}
            </Link>
          )
        })}
      </nav>
```

- [ ] **Step 6: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros.

- [ ] **Step 7: Commit**

```bash
git add app/\(app\)/dashboard/page.tsx app/\(app\)/historia/page.tsx components/dashboard/ReclassifyModal.tsx components/historia/HistoriaClient.tsx components/layout/Sidebar.tsx
git commit -m "feat: remove gate de plano Pro do frontend (dashboard, historia, sidebar)"
```

---

## Task 4: Autenticação — e-mail + senha, mata signup

**Files:**
- Modify: `app/(auth)/login/page.tsx` (rewrite completo)
- Delete: `app/(auth)/signup/page.tsx` e diretório `app/(auth)/signup/`
- Modify: `middleware.ts:40,60`

**Interfaces:**
- Produces: `/login` autentica via `supabase.auth.signInWithPassword({ email, password })`.

- [ ] **Step 1: Reescrever `app/(auth)/login/page.tsx`**

```tsx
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
```

- [ ] **Step 2: Apagar o diretório de signup**

```bash
git rm -r "app/(auth)/signup"
```

- [ ] **Step 3: Atualizar `middleware.ts`**

Old (linha 40):
```ts
  const isAuthRoute = pathname.startsWith('/login') || pathname.startsWith('/signup')
```

New:
```ts
  const isAuthRoute = pathname.startsWith('/login')
```

Old (linha 60):
```ts
  matcher: ['/dashboard/:path*', '/transactions/:path*', '/upload/:path*', '/historia/:path*', '/historia', '/login', '/signup'],
```

New:
```ts
  matcher: ['/dashboard/:path*', '/transactions/:path*', '/upload/:path*', '/historia/:path*', '/historia', '/chat/:path*', '/chat', '/login'],
```

> `/chat` entra aqui porque a Task 10 cria essa rota — o matcher já vem pronto pra proteger ela.

- [ ] **Step 4: Criar o usuário único no Supabase**

No painel do Supabase → **Authentication → Users → Add user** → cria seu e-mail + senha manualmente, com "Auto Confirm User" marcado (evita depender de envio de e-mail de confirmação).

- [ ] **Step 5: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros (nenhum arquivo deve mais referenciar `/signup` ou `signInWithOtp`/`verifyOtp`).

```bash
npm run dev
```

Abra `http://localhost:3000/login`, entre com o e-mail/senha criados no Step 4, confirme redirect para `/dashboard`.

- [ ] **Step 6: Commit**

```bash
git add "app/(auth)/login/page.tsx" middleware.ts
git commit -m "feat: autenticação email+senha, mata signup e magic link"
```

---

## Task 5: Remover Resend

**Files:**
- Modify: `package.json`
- Delete: `supabase/email-otp-template.html`

**Interfaces:**
- Consumes: nenhuma (Task 4 já removeu todo uso de OTP/magic link no código).

- [ ] **Step 1: Remover dependência**

Old (`package.json`, dependencies):
```json
    "resend": "^3.2.0",
```
Remover essa linha.

- [ ] **Step 2: Reinstalar**

```bash
npm install
```

- [ ] **Step 3: Apagar template de e-mail**

```bash
git rm supabase/email-otp-template.html
```

- [ ] **Step 4: Verificar**

```bash
grep -ri "resend" package.json package-lock.json app lib components || echo "OK: sem referência a resend"
```

Expected: só aparece (se aparecer) em `package-lock.json` como dependência transitiva de outra lib, não como dependência direta do projeto.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json
git commit -m "chore: remove dependência resend (magic link foi removido)"
```

---

## Task 6: Parser de PDF de fatura + endpoint de upload

**Files:**
- Create: `lib/parsers/pdf.ts`
- Modify: `app/api/upload/route.ts` (reescrita — vira endpoint PDF-only; CSV continua 100% client-side, sem mudança)

**Interfaces:**
- Produces: `parsePdfStatement(base64Pdf: string, apiKey: string): Promise<ParsedTransaction[]>` — mesmo tipo de saída do `parseNubankCSV`, consumido pela Task 7.
- Consumes: `ParsedTransaction` de `@/types`, `categorizeByRules` de `@/lib/parsers/nubank`.

> Nota: `app/api/upload/route.ts` hoje duplica (sem uso) a mesma lógica de CSV que já roda no browser em `UploadClient.tsx` — nada no frontend chama essa rota. Como estou reescrevendo esse arquivo para o fluxo de PDF (que precisa rodar no servidor por causa da `ANTHROPIC_API_KEY`), a duplicação de CSV é removida junto — é a mesma mudança, não um refactor à parte.

- [ ] **Step 1: Criar `lib/parsers/pdf.ts`**

```ts
import { ParsedTransaction } from '@/types'

interface ExtractedTx {
  date: string
  description: string
  amount: number
  type: 'credit' | 'debit'
}

const EXTRACT_PROMPT = `Você é um extrator de transações financeiras de faturas/extratos bancários em PDF.
Leia o documento anexado e extraia TODAS as transações (compras, pagamentos, recebimentos).

Para cada transação retorne:
- date: data no formato YYYY-MM-DD
- description: descrição da transação, como aparece no documento
- amount: valor absoluto (sempre positivo), número decimal
- type: "debit" para gasto/compra/pagamento de fatura, "credit" para recebimento/estorno

Ignore linhas que não são transações (cabeçalho, totais, saldo, juros informativos sem lançamento).

Retorne APENAS um JSON array, sem markdown, sem texto extra:
[{"date":"2026-03-15","description":"...","amount":123.45,"type":"debit"}]`

export async function parsePdfStatement(base64Pdf: string, apiKey: string): Promise<ParsedTransaction[]> {
  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic({ apiKey, timeout: 60_000 })

  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 8192,
    messages: [{
      role: 'user',
      content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64Pdf } },
        { type: 'text', text: EXTRACT_PROMPT },
      ],
    }],
  })

  const block = message.content[0]
  const text = block.type === 'text' ? block.text.trim() : '[]'
  const cleaned = text.replace(/```(?:json)?\s*/gi, '').trim()
  const match = cleaned.match(/\[[\s\S]*\]/)

  let extracted: ExtractedTx[]
  try {
    extracted = JSON.parse(match ? match[0] : cleaned)
  } catch {
    throw new Error('Não foi possível extrair transações do PDF.')
  }

  if (!Array.isArray(extracted) || extracted.length === 0) {
    throw new Error('Nenhuma transação encontrada no PDF.')
  }

  return extracted
    .filter(t => t.date && t.description && typeof t.amount === 'number' && (t.type === 'credit' || t.type === 'debit'))
    .map(t => ({
      date: t.date,
      description: t.description,
      amount: Math.abs(t.amount),
      type: t.type,
      raw_data: { format: 'pdf_extracted' },
    }))
}
```

- [ ] **Step 2: Reescrever `app/api/upload/route.ts`**

```ts
import { createRouteHandlerClient } from '@supabase/auth-helpers-nextjs'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { parsePdfStatement } from '@/lib/parsers/pdf'
import { categorizeByRules } from '@/lib/parsers/nubank'

const MAX_UPLOADS_PER_HOUR = 20
const MAX_FILE_SIZE        = 10 * 1024 * 1024  // 10 MB
const MAX_ROWS             = 5_000

export async function POST(req: Request) {
  const supabase = createRouteHandlerClient({ cookies })

  const { data: { user }, error: authErr } = await supabase.auth.getUser()
  if (authErr || !user) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'Serviço de IA não disponível' }, { status: 503 })
  }

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { count: recentUploads } = await supabase
    .from('statements')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .gte('uploaded_at', oneHourAgo)

  if ((recentUploads ?? 0) >= MAX_UPLOADS_PER_HOUR) {
    return NextResponse.json(
      { error: `Limite de ${MAX_UPLOADS_PER_HOUR} uploads por hora atingido. Tente novamente mais tarde.` },
      { status: 429 }
    )
  }

  try {
    const formData = await req.formData()
    const file = formData.get('file') as File

    if (!file) {
      return NextResponse.json({ error: 'Arquivo não enviado' }, { status: 400 })
    }

    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: 'Arquivo maior que 10 MB' }, { status: 400 })
    }

    if (!file.name.toLowerCase().endsWith('.pdf') || file.type !== 'application/pdf') {
      return NextResponse.json({ error: 'Arquivo deve ser um PDF válido' }, { status: 400 })
    }

    const buf = Buffer.from(await file.arrayBuffer())
    const base64 = buf.toString('base64')

    const parsed = await parsePdfStatement(base64, process.env.ANTHROPIC_API_KEY)

    if (parsed.length > MAX_ROWS) {
      return NextResponse.json(
        { error: `Fatura com muitas transações (máx. ${MAX_ROWS})` },
        { status: 400 }
      )
    }

    const categorized = parsed.map(t => ({ ...t, category: categorizeByRules(t.description) }))
    const dates = categorized.map(t => t.date).sort()

    const { data: stmt, error: stmtErr } = await supabase
      .from('statements')
      .insert({
        user_id:        user.id,
        filename:       file.name,
        period_start:   dates[0],
        period_end:     dates[dates.length - 1],
        total_income:   categorized.filter(t => t.type === 'credit').reduce((s, t) => s + t.amount, 0),
        total_expenses: categorized.filter(t => t.type === 'debit').reduce((s, t) => s + t.amount, 0),
      })
      .select()
      .single()

    if (stmtErr) throw stmtErr

    const batchSize = 100
    let inserted = 0
    for (let i = 0; i < categorized.length; i += batchSize) {
      const batch = categorized.slice(i, i + batchSize).map(t => ({
        user_id:      user.id,
        statement_id: stmt.id,
        date:         t.date,
        description:  t.description,
        amount:       t.amount,
        type:         t.type,
        category:     t.category,
        category_ai:  false,
        raw_data:     t.raw_data,
      }))

      const { error: txErr } = await supabase.from('transactions').insert(batch)
      if (txErr) throw txErr
      inserted += batch.length
    }

    return NextResponse.json({ success: true, count: inserted, statementId: stmt.id })
  } catch (err: any) {
    const isProd = process.env.NODE_ENV === 'production'
    console.error('Upload PDF error:', isProd ? '[redacted]' : err)
    return NextResponse.json(
      { error: isProd ? 'Erro ao processar PDF. Verifique o arquivo.' : (err.message || 'Erro interno') },
      { status: 500 }
    )
  }
}
```

- [ ] **Step 3: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros.

- [ ] **Step 4: Commit**

```bash
git add lib/parsers/pdf.ts app/api/upload/route.ts
git commit -m "feat: extração de transações de fatura em PDF via Claude"
```

---

## Task 7: Frontend de upload aceita PDF

**Files:**
- Modify: `components/dashboard/upload/UploadClient.tsx` → caminho real: `app/(app)/upload/UploadClient.tsx`

**Interfaces:**
- Consumes: `POST /api/upload` (Task 6) — `FormData` com campo `file`, resposta `{ success, count, statementId }` ou `{ error }`.

- [ ] **Step 1: Aceitar `.pdf` no dropzone e no input**

Old (linha 102-104):
```ts
    const csvFiles = files.filter(f => f.name.endsWith('.csv'))
    if (!csvFiles.length) { toast.error('Apenas arquivos .csv são suportados.'); return }
    if (csvFiles.length > MAX_FILES) { toast.error(`Máximo de ${MAX_FILES} arquivos.`); return }
```

New:
```ts
    const validFiles = files.filter(f => f.name.endsWith('.csv') || f.name.endsWith('.pdf'))
    if (!validFiles.length) { toast.error('Apenas arquivos .csv ou .pdf são suportados.'); return }
    if (validFiles.length > MAX_FILES) { toast.error(`Máximo de ${MAX_FILES} arquivos.`); return }
```

Substituir as demais ocorrências de `csvFiles` nesse escopo da função (linhas 106-118) por `validFiles` (rename simples — mesma lógica de tamanho/duplicata).

- [ ] **Step 2: Ramificar o processamento por extensão**

Old (linhas 147-206 — laço de processamento):
```ts
    for (let i = 0; i < toImport.length; i++) {
      const file   = toImport[i]
      const tmpId  = tmpRows[i].id

      const setProgress = (p: number) =>
        setRows(prev => prev.map(r => r.id === tmpId ? { ...r, progress: p } : r))

      try {
        setProgress(20)
        const parsed     = parseNubankCSV(await file.text())
        const categorized = parsed.map(t => ({ ...t, category: categorizeByRules(t.description) }))
        const dates      = categorized.map(t => t.date).sort()
        setProgress(40)

        const { data: stmt, error: stmtErr } = await supabase
          .from('statements')
          .insert({
            user_id:        user.id,
            filename:       file.name,
            period_start:   dates[0],
            period_end:     dates[dates.length - 1],
            total_income:   categorized.filter(t => t.type === 'credit').reduce((s, t) => s + t.amount, 0),
            total_expenses: categorized.filter(t => t.type === 'debit').reduce((s, t) => s + t.amount, 0),
          })
          .select()
          .single()

        if (stmtErr) throw stmtErr
        setProgress(60)

        for (let j = 0; j < categorized.length; j += 100) {
          const { error: txErr } = await supabase.from('transactions').insert(
            categorized.slice(j, j + 100).map(t => ({
              user_id: user.id, statement_id: stmt.id,
              date: t.date, description: t.description,
              amount: t.amount, type: t.type,
              category: t.category, category_ai: false, raw_data: t.raw_data,
            }))
          )
          if (txErr) throw txErr
          setProgress(60 + Math.round(((j + 100) / categorized.length) * 35))
        }

        // Replace tmp row with real row
        setRows(prev => prev.map(r => r.id === tmpId
          ? { id: stmt.id, filename: file.name, period: fmtPeriod(stmt.period_start, stmt.period_end), status: 'ready', existing: true }
          : r
        ))
        toast.success(`${file.name} importado com sucesso!`)
        router.refresh()

      } catch (err: any) {
        setRows(prev => prev.map(r => r.id === tmpId
          ? { ...r, status: 'error', errorMsg: err.message || 'Erro ao processar' }
          : r
        ))
        toast.error(`Erro em ${file.name}: ${err.message}`)
      }
    }
```

New:
```ts
    for (let i = 0; i < toImport.length; i++) {
      const file   = toImport[i]
      const tmpId  = tmpRows[i].id
      const isPdf  = file.name.endsWith('.pdf')

      const setProgress = (p: number) =>
        setRows(prev => prev.map(r => r.id === tmpId ? { ...r, progress: p } : r))

      try {
        if (isPdf) {
          setProgress(30)
          const formData = new FormData()
          formData.append('file', file)
          const res = await fetch('/api/upload', { method: 'POST', body: formData })
          const json = await res.json()
          if (!res.ok) throw new Error(json.error || 'Erro ao processar PDF')
          setProgress(90)

          const { data: stmt } = await supabase.from('statements').select('*').eq('id', json.statementId).single()

          setRows(prev => prev.map(r => r.id === tmpId
            ? { id: json.statementId, filename: file.name, period: stmt ? fmtPeriod(stmt.period_start, stmt.period_end) : '—', txCount: json.count, status: 'ready', existing: true }
            : r
          ))
          toast.success(`${file.name} importado com sucesso!`)
          router.refresh()
          continue
        }

        setProgress(20)
        const parsed     = parseNubankCSV(await file.text())
        const categorized = parsed.map(t => ({ ...t, category: categorizeByRules(t.description) }))
        const dates      = categorized.map(t => t.date).sort()
        setProgress(40)

        const { data: stmt, error: stmtErr } = await supabase
          .from('statements')
          .insert({
            user_id:        user.id,
            filename:       file.name,
            period_start:   dates[0],
            period_end:     dates[dates.length - 1],
            total_income:   categorized.filter(t => t.type === 'credit').reduce((s, t) => s + t.amount, 0),
            total_expenses: categorized.filter(t => t.type === 'debit').reduce((s, t) => s + t.amount, 0),
          })
          .select()
          .single()

        if (stmtErr) throw stmtErr
        setProgress(60)

        for (let j = 0; j < categorized.length; j += 100) {
          const { error: txErr } = await supabase.from('transactions').insert(
            categorized.slice(j, j + 100).map(t => ({
              user_id: user.id, statement_id: stmt.id,
              date: t.date, description: t.description,
              amount: t.amount, type: t.type,
              category: t.category, category_ai: false, raw_data: t.raw_data,
            }))
          )
          if (txErr) throw txErr
          setProgress(60 + Math.round(((j + 100) / categorized.length) * 35))
        }

        setRows(prev => prev.map(r => r.id === tmpId
          ? { id: stmt.id, filename: file.name, period: fmtPeriod(stmt.period_start, stmt.period_end), status: 'ready', existing: true }
          : r
        ))
        toast.success(`${file.name} importado com sucesso!`)
        router.refresh()

      } catch (err: any) {
        setRows(prev => prev.map(r => r.id === tmpId
          ? { ...r, status: 'error', errorMsg: err.message || 'Erro ao processar' }
          : r
        ))
        toast.error(`Erro em ${file.name}: ${err.message}`)
      }
    }
```

- [ ] **Step 3: Badge de tipo dinâmico (CSV/PDF)**

Old (linhas 372-378):
```tsx
                  {/* Type badge */}
                  <div>
                    <span className="text-xs font-bold px-1.5 py-0.5 rounded"
                      style={{ background: 'rgba(34,197,94,0.15)', color: '#4ade80', fontFamily: 'DM Sans' }}>
                      CSV
                    </span>
                  </div>
```

New:
```tsx
                  {/* Type badge */}
                  <div>
                    {row.filename.endsWith('.pdf') ? (
                      <span className="text-xs font-bold px-1.5 py-0.5 rounded"
                        style={{ background: 'rgba(239,68,68,0.15)', color: '#f87171', fontFamily: 'DM Sans' }}>
                        PDF
                      </span>
                    ) : (
                      <span className="text-xs font-bold px-1.5 py-0.5 rounded"
                        style={{ background: 'rgba(34,197,94,0.15)', color: '#4ade80', fontFamily: 'DM Sans' }}>
                        CSV
                      </span>
                    )}
                  </div>
```

- [ ] **Step 4: Atualizar textos e `accept` do input**

Old (linha 250):
```tsx
          Importe e gerencie seus extratos bancários em formato CSV do Nubank.
```
New:
```tsx
          Importe e gerencie seus extratos bancários — CSV do Nubank ou fatura em PDF.
```

Old (linhas 275-279):
```tsx
            <p className="text-xs mt-0.5" style={{ color: MUTED, fontFamily: 'DM Sans' }}>
              (Formato suportado: CSV do Nubank. Até {MAX_FILES} arquivos por lote.)
            </p>
          </div>
          <input type="file" accept=".csv" multiple className="hidden" onChange={handleInput} />
```
New:
```tsx
            <p className="text-xs mt-0.5" style={{ color: MUTED, fontFamily: 'DM Sans' }}>
              (CSV do Nubank ou PDF de fatura. Até {MAX_FILES} arquivos por lote.)
            </p>
          </div>
          <input type="file" accept=".csv,.pdf" multiple className="hidden" onChange={handleInput} />
```

- [ ] **Step 5: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros.

```bash
npm run dev
```

Manual: abra `/upload`, faça upload de um CSV Nubank real (continua funcionando igual) e de uma fatura em PDF real sua — confirme que as transações aparecem em `/transactions` com categorias plausíveis.

- [ ] **Step 6: Commit**

```bash
git add "app/(app)/upload/UploadClient.tsx"
git commit -m "feat: upload de fatura em PDF pelo front (além do CSV Nubank)"
```

---

## Task 8: Chat — tools de consulta aos dados

**Files:**
- Create: `lib/chat/tools.ts`

**Interfaces:**
- Produces: `CHAT_TOOLS` (schema Anthropic tool-use), `runGetTransactions(supabase, userId, input)`, `runGetStats(supabase, userId, input)` — consumidos pela Task 9.

- [ ] **Step 1: Criar `lib/chat/tools.ts`**

```ts
import type { SupabaseClient } from '@supabase/supabase-js'
import { VALID_CATEGORIES } from '@/lib/categories'

export const CHAT_TOOLS = [
  {
    name: 'get_transactions',
    description: 'Busca transações do usuário, com filtros opcionais de período, categoria e texto na descrição. Use para responder perguntas sobre gastos específicos ou listar transações.',
    input_schema: {
      type: 'object' as const,
      properties: {
        start_date: { type: 'string', description: 'Data inicial YYYY-MM-DD (inclusive), opcional' },
        end_date:   { type: 'string', description: 'Data final YYYY-MM-DD (inclusive), opcional' },
        category:   { type: 'string', description: 'Categoria exata para filtrar, opcional' },
        search:     { type: 'string', description: 'Texto para buscar na descrição (case-insensitive), opcional' },
        limit:      { type: 'number', description: 'Máximo de resultados, padrão 50, máximo 200' },
      },
    },
  },
  {
    name: 'get_stats',
    description: 'Retorna totais de receita, despesa e saldo por categoria para um período. Use para perguntas sobre totais/comparações de gastos.',
    input_schema: {
      type: 'object' as const,
      properties: {
        start_date: { type: 'string', description: 'Data inicial YYYY-MM-DD (inclusive)' },
        end_date:   { type: 'string', description: 'Data final YYYY-MM-DD (inclusive)' },
      },
      required: ['start_date', 'end_date'],
    },
  },
]

interface GetTransactionsInput {
  start_date?: string
  end_date?: string
  category?: string
  search?: string
  limit?: number
}

export async function runGetTransactions(
  supabase: SupabaseClient, userId: string, input: GetTransactionsInput
) {
  const limit = Math.min(input.limit ?? 50, 200)
  let query = supabase
    .from('transactions')
    .select('date, description, amount, type, category')
    .eq('user_id', userId)
    .order('date', { ascending: false })
    .limit(limit)

  if (input.start_date) query = query.gte('date', input.start_date)
  if (input.end_date)   query = query.lte('date', input.end_date)
  if (input.category && VALID_CATEGORIES.has(input.category)) query = query.eq('category', input.category)
  if (input.search) query = query.ilike('description', `%${input.search}%`)

  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

interface GetStatsInput { start_date: string; end_date: string }

export async function runGetStats(
  supabase: SupabaseClient, userId: string, input: GetStatsInput
) {
  const { data, error } = await supabase
    .from('transactions')
    .select('amount, type, category')
    .eq('user_id', userId)
    .gte('date', input.start_date)
    .lte('date', input.end_date)

  if (error) throw error

  const byCategory: Record<string, { total: number; count: number }> = {}
  let totalIncome = 0
  let totalExpenses = 0

  for (const t of data ?? []) {
    if (t.type === 'credit') {
      totalIncome += t.amount
    } else {
      totalExpenses += t.amount
      if (!byCategory[t.category]) byCategory[t.category] = { total: 0, count: 0 }
      byCategory[t.category].total += t.amount
      byCategory[t.category].count += 1
    }
  }

  return {
    totalIncome,
    totalExpenses,
    balance: totalIncome - totalExpenses,
    byCategory,
  }
}
```

- [ ] **Step 2: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros.

- [ ] **Step 3: Commit**

```bash
git add lib/chat/tools.ts
git commit -m "feat: tools de consulta a transações/stats para o chat"
```

---

## Task 9: Chat — endpoint com loop de tool-use

**Files:**
- Create: `app/api/chat/route.ts`

**Interfaces:**
- Consumes: `CHAT_TOOLS`, `runGetTransactions`, `runGetStats` (Task 8); tabela `chat_messages` (Task 1).
- Produces: `POST /api/chat` (`{ message: string, history?: {role,content}[] }` → `{ reply: string }`), `GET /api/chat` (→ `{ messages: {role,content,created_at}[] }`) — consumidos pela Task 10.

- [ ] **Step 1: Criar `app/api/chat/route.ts`**

```ts
import { createRouteHandlerClient } from '@supabase/auth-helpers-nextjs'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { CHAT_TOOLS, runGetTransactions, runGetStats } from '@/lib/chat/tools'

const MAX_TOOL_ROUNDS = 5
const SYSTEM_PROMPT = 'Você é o assistente financeiro pessoal do usuário. Responda em português do Brasil, de forma direta e útil, usando as ferramentas disponíveis para consultar dados reais antes de responder. Valores monetários em R$ formatados como 1.234,56. Nunca invente números — se não conseguir buscar o dado, diga isso.'

interface ChatMessage { role: 'user' | 'assistant'; content: string }

export async function POST(req: Request) {
  const supabase = createRouteHandlerClient({ cookies })
  const { data: { user }, error: authErr } = await supabase.auth.getUser()
  if (authErr || !user) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'Serviço de IA não disponível' }, { status: 503 })
  }

  const { message, history } = await req.json()
  if (!message || typeof message !== 'string' || message.length > 2000) {
    return NextResponse.json({ error: 'Mensagem inválida' }, { status: 400 })
  }

  const priorMessages: ChatMessage[] = Array.isArray(history) ? history.slice(-20) : []

  const Anthropic = (await import('@anthropic-ai/sdk')).default
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 30_000 })

  const messages: any[] = [
    ...priorMessages.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: message },
  ]

  let finalText = ''

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await client.messages.create({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        system: SYSTEM_PROMPT,
        tools: CHAT_TOOLS,
        messages,
      })

      const toolUseBlocks = response.content.filter((b: any) => b.type === 'tool_use')

      if (toolUseBlocks.length === 0) {
        finalText = response.content
          .filter((b: any) => b.type === 'text')
          .map((b: any) => b.text)
          .join('\n')
        break
      }

      messages.push({ role: 'assistant', content: response.content })

      const toolResults = await Promise.all(toolUseBlocks.map(async (block: any) => {
        try {
          let result: unknown
          if (block.name === 'get_transactions') result = await runGetTransactions(supabase, user.id, block.input)
          else if (block.name === 'get_stats')     result = await runGetStats(supabase, user.id, block.input)
          else result = { error: 'Ferramenta desconhecida' }

          return { type: 'tool_result' as const, tool_use_id: block.id, content: JSON.stringify(result) }
        } catch (err: any) {
          return { type: 'tool_result' as const, tool_use_id: block.id, content: JSON.stringify({ error: err.message }), is_error: true }
        }
      }))

      messages.push({ role: 'user', content: toolResults })
    }

    if (!finalText) finalText = 'Não consegui concluir a resposta. Tente reformular a pergunta.'

    await supabase.from('chat_messages').insert([
      { user_id: user.id, role: 'user', content: message },
      { user_id: user.id, role: 'assistant', content: finalText },
    ])

    return NextResponse.json({ reply: finalText })
  } catch (err: any) {
    const isProd = process.env.NODE_ENV === 'production'
    console.error('Chat error:', isProd ? '[redacted]' : err)
    return NextResponse.json(
      { error: isProd ? 'Erro ao processar mensagem. Tente novamente.' : (err.message || 'Erro interno') },
      { status: 500 }
    )
  }
}

export async function GET() {
  const supabase = createRouteHandlerClient({ cookies })
  const { data: { user }, error: authErr } = await supabase.auth.getUser()
  if (authErr || !user) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 })
  }

  const { data, error } = await supabase
    .from('chat_messages')
    .select('role, content, created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: true })
    .limit(200)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ messages: data ?? [] })
}
```

- [ ] **Step 2: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros.

- [ ] **Step 3: Commit**

```bash
git add app/api/chat/route.ts
git commit -m "feat: endpoint de chat com tool-use (get_transactions, get_stats)"
```

---

## Task 10: Chat — UI

**Files:**
- Create: `app/(app)/chat/page.tsx`
- Create: `components/chat/ChatClient.tsx`

**Interfaces:**
- Consumes: `GET /api/chat`, `POST /api/chat` (Task 9).

- [ ] **Step 1: Criar `app/(app)/chat/page.tsx`**

```tsx
import { createServerClient } from '@/lib/supabase/server'
import { redirect } from 'next/navigation'
import ChatClient from '@/components/chat/ChatClient'

export const dynamic = 'force-dynamic'

export default async function ChatPage() {
  const supabase = createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  return <ChatClient />
}
```

- [ ] **Step 2: Criar `components/chat/ChatClient.tsx`**

```tsx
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
```

- [ ] **Step 3: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros.

```bash
npm run dev
```

Manual: abra `/chat`, envie "quanto gastei esse mês?" — confirme que a resposta bate com os números do `/dashboard`. Recarregue a página e confirme que o histórico persiste (veio da `chat_messages`).

- [ ] **Step 4: Commit**

```bash
git add "app/(app)/chat/page.tsx" components/chat/ChatClient.tsx
git commit -m "feat: UI de chat conversacional com o assistente"
```

---

## Task 11: Insights automáticos no dashboard

**Files:**
- Modify: `lib/analytics.ts` (adiciona `detectAnomalies`)
- Create: `components/dashboard/InsightsCard.tsx`
- Modify: `app/(app)/dashboard/page.tsx`

**Interfaces:**
- Produces: `detectAnomalies(transactions: Transaction[], currentMonth: string): Anomaly[]` — `Anomaly = { category: string; current: number; mean: number; zScore: number }`.

- [ ] **Step 1: Adicionar `detectAnomalies` em `lib/analytics.ts`**

Adicionar ao final do arquivo (depois de `percentChange`):

```ts
export interface Anomaly {
  category: string
  current: number
  mean: number
  zScore: number
}

/**
 * Detecta categorias com gasto fora do padrão histórico do usuário
 * (z-score > 1.5 contra a média dos meses anteriores, exige >= 3 meses de histórico).
 */
export function detectAnomalies(transactions: Transaction[], currentMonth: string): Anomaly[] {
  const debits = transactions.filter(t => t.type === 'debit')

  const monthTotals: Record<string, Record<string, number>> = {}
  for (const t of debits) {
    const month = t.date.slice(0, 7)
    if (!monthTotals[month]) monthTotals[month] = {}
    monthTotals[month][t.category] = (monthTotals[month][t.category] ?? 0) + t.amount
  }

  const historyMonths = Object.keys(monthTotals).filter(m => m !== currentMonth)
  if (historyMonths.length < 3) return []

  const categories = new Set<string>()
  for (const m of historyMonths) for (const c of Object.keys(monthTotals[m])) categories.add(c)

  const anomalies: Anomaly[] = []

  for (const category of Array.from(categories)) {
    const values = historyMonths.map(m => monthTotals[m][category] ?? 0)
    const mean = values.reduce((s, v) => s + v, 0) / values.length
    const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length
    const stdDev = Math.sqrt(variance)
    const current = monthTotals[currentMonth]?.[category] ?? 0

    if (stdDev === 0) continue
    const zScore = (current - mean) / stdDev
    if (zScore > 1.5) anomalies.push({ category, current, mean, zScore })
  }

  return anomalies.sort((a, b) => b.zScore - a.zScore)
}
```

- [ ] **Step 2: Criar `components/dashboard/InsightsCard.tsx`**

```tsx
'use client'

import { motion } from 'framer-motion'
import { AlertTriangle } from 'lucide-react'
import { Anomaly, formatBRL, CATEGORY_COLORS } from '@/lib/analytics'

export default function InsightsCard({ anomalies }: { anomalies: Anomaly[] }) {
  if (anomalies.length === 0) return null

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.4, duration: 0.6 }}
      className="p-6 rounded-2xl"
      style={{ background: 'rgba(245,158,11,0.06)', border: '1px solid rgba(245,158,11,0.25)' }}>

      <div className="flex items-center gap-3 mb-4">
        <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: 'rgba(245,158,11,0.15)' }}>
          <AlertTriangle size={16} style={{ color: '#f59e0b' }} />
        </div>
        <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: '#f59e0b', fontFamily: 'DM Sans' }}>
          Fora do padrão este mês
        </div>
      </div>

      <div className="space-y-2">
        {anomalies.slice(0, 5).map(a => (
          <div key={a.category} className="flex items-center justify-between text-sm" style={{ fontFamily: 'DM Sans' }}>
            <div className="flex items-center gap-2">
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: CATEGORY_COLORS[a.category] || '#6b7280' }} />
              <span style={{ color: '#f0e6ff' }}>{a.category}</span>
            </div>
            <span style={{ color: '#9b7db8' }}>
              {formatBRL(a.current)} <span style={{ opacity: 0.6 }}>(média {formatBRL(a.mean)})</span>
            </span>
          </div>
        ))}
      </div>
    </motion.div>
  )
}
```

- [ ] **Step 3: Buscar histórico e renderizar no dashboard**

Adicionar em `app/(app)/dashboard/page.tsx`, logo após o bloco que calcula `stats`/`prevStats`/`story` (após `const story = generateStory(...)`):

```ts
  // ── Insights: últimos 7 meses (mês atual + 6 anteriores) para detectar anomalia ──
  const rangeStartDate = new Date(year, month - 1 - 6, 1)
  const rangeStart = `${rangeStartDate.getFullYear()}-${String(rangeStartDate.getMonth() + 1).padStart(2, '0')}-01`
  const rangeEnd = `${selectedMonth}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`

  const { data: historyTxs } = await supabase
    .from('transactions')
    .select('date, category, amount, type')
    .eq('user_id', user.id)
    .gte('date', rangeStart)
    .lte('date', rangeEnd)

  const anomalies = detectAnomalies((historyTxs ?? []) as Transaction[], selectedMonth)
```

Adicionar aos imports do topo do arquivo:
```ts
import { calcMonthlyStats, getMonthLabel, MONTH_NAMES, detectAnomalies } from '@/lib/analytics'
import InsightsCard from '@/components/dashboard/InsightsCard'
```

Old (bloco JSX final):
```tsx
      <div className="space-y-6">
        <StatsCards stats={stats} />
        {story && <StoryCard story={story} monthLabel={monthLabel} />}
        <SpendingLineChart transactions={txs} />
```

New:
```tsx
      <div className="space-y-6">
        <StatsCards stats={stats} />
        {story && <StoryCard story={story} monthLabel={monthLabel} />}
        <InsightsCard anomalies={anomalies} />
        <SpendingLineChart transactions={txs} />
```

- [ ] **Step 4: Verificar**

```bash
npx tsc --noEmit
```

Expected: zero erros.

```bash
npm run dev
```

Manual: no `/dashboard`, com pelo menos 4 meses de dados importados, confirme que categorias com gasto muito acima da média aparecem no card de insights; sem anomalia, o card não aparece (retorna `null`).

- [ ] **Step 5: Commit**

```bash
git add lib/analytics.ts components/dashboard/InsightsCard.tsx "app/(app)/dashboard/page.tsx"
git commit -m "feat: insights automáticos de gasto fora do padrão no dashboard"
```

---

## Task 12: Documentação e checagem final

**Files:**
- Modify: `CLAUDE.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: todas as tasks anteriores já aplicadas.

- [ ] **Step 1: Atualizar `CLAUDE.md`**

- Remover a seção inteira "Plano Pro" e qualquer menção a `plan`/`Free`/`Pro` na tabela de schema do banco (linha `plan text ('free' | 'pro')` em `profiles`).
- Atualizar a árvore de pastas: adicionar `app/(app)/chat/`, `app/api/chat/`, `components/chat/ChatClient.tsx`, `lib/chat/tools.ts`, `lib/parsers/pdf.ts`, `components/dashboard/InsightsCard.tsx`.
- Atualizar seção "Autenticação": trocar "Magic Link OTP — sem senhas" por "E-mail + senha (Supabase Auth nativo) — conta única criada manualmente no painel".
- Adicionar linha na tabela de "Armadilhas conhecidas": `| Esquecer teto de iterações no loop de tool-use do chat | Sempre limitar (MAX_TOOL_ROUNDS) |`.

- [ ] **Step 2: Atualizar `README.md`**

- Remover a seção "Plano Pro — IA (futuro)".
- Remover passo "Configurar Resend" do setup.
- Atualizar "Configurar autenticação (Supabase)": trocar instruções de magic link por "crie seu usuário em Authentication → Users → Add user, com Auto Confirm marcado".
- Adicionar no bloco de "Estrutura das pastas": `api/chat/ → chat com tool-use`, `api/upload/ → extração de fatura em PDF via IA`.
- Atualizar título/descrição no topo: de "Dashboard financeiro inteligente com importação de extratos Nubank" para algo como "Assistente financeiro pessoal — dashboard, chat e insights sobre seus próprios extratos (CSV Nubank ou PDF)".

- [ ] **Step 3: Checagem final completa**

```bash
npx tsc --noEmit
```

Expected: zero erros em todo o projeto.

```bash
grep -rn "plan\b" app components lib types --include="*.ts" --include="*.tsx" | grep -vi "planning\|explan" || echo "OK: sem referência residual a plan/Pro"
```

Expected: nenhuma ocorrência de `profile.plan`, `isPro`, `'pro'`/`'free'` como plano.

```bash
npm run dev
```

Manual, fluxo completo: login (email+senha) → upload CSV → upload PDF → dashboard mostra stats + insight (se houver anomalia) → `/chat` responde pergunta batendo com o dashboard → `/historia` carrega sem pedir Pro → `/transactions` lista tudo.

- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md README.md
git commit -m "docs: atualiza CLAUDE.md e README para o assistente pessoal"
```
