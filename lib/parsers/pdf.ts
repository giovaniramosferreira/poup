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

  if (!Array.isArray(extracted)) {
    throw new Error('Nenhuma transação encontrada no PDF.')
  }

  const valid = extracted
    .filter(t => t.date && t.description && typeof t.amount === 'number' && (t.type === 'credit' || t.type === 'debit'))
    .map(t => ({
      date: t.date,
      description: t.description,
      amount: Math.abs(t.amount),
      type: t.type,
      raw_data: { format: 'pdf_extracted' },
    }))

  if (valid.length === 0) {
    throw new Error('Nenhuma transação encontrada no PDF.')
  }

  return valid
}
