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

  const priorMessages: ChatMessage[] = Array.isArray(history)
    ? history
        .filter((m: any) =>
          m &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string'
        )
        .map((m: any) => ({ role: m.role, content: m.content.slice(0, 2000) }))
        .slice(-20)
    : []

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

    const { error: insertErr } = await supabase.from('chat_messages').insert([
      { user_id: user.id, role: 'user', content: message },
      { user_id: user.id, role: 'assistant', content: finalText },
    ])
    if (insertErr) {
      const isProd = process.env.NODE_ENV === 'production'
      console.error('Chat history persistence error:', isProd ? '[redacted]' : insertErr)
    }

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
