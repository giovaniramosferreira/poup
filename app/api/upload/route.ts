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
