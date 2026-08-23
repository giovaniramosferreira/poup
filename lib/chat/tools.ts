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
