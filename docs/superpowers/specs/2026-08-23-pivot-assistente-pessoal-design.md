# POUP — Pivot para assistente financeiro pessoal

Data: 2026-08-23

## Contexto

POUP nasceu como dashboard financeiro multi-tenant (SaaS) com plano Free/Pro,
autenticação por magic link (Supabase Auth + Resend) e categorização IA
gateada por assinatura. Uso real hoje é de uma pessoa só (Gigio). Pivot:
matar o modelo SaaS, redesenhar como assistente pessoal — dashboard +
insights automáticos + chat conversacional sobre os próprios dados,
mantendo upload manual de documentos (sem Open Finance).

Decisão explícita de não integrar Open Finance/Pluggy: custo recorrente e
complexidade de credenciamento não se justificam pra uso pessoal. Reabre
essa conversa só se o projeto virar produto pra terceiros.

## Reaproveitado sem mudança de fundo

- Next.js 14 App Router + TypeScript strict
- Supabase (Postgres, free tier) como banco
- Tailwind CSS (layout) + inline styles (cores do projeto) + Framer Motion
- Identidade visual roxa (`#8A05BE`, dark mode exclusivo)
- `lib/parsers/nubank.ts` — parser CSV Nubank (cartão + conta)
- `lib/categories.ts` — fonte única de categorias
- `lib/analytics.ts` — cálculos financeiros (`calcMonthlyStats`, `formatBRL`, etc.)
- `lib/storytelling.ts` — narrativa financeira
- Schema `statements`/`transactions` (valores em reais float, não centavos)
- Anthropic SDK, modelo `claude-haiku-4-5-20251001`

## Morto

- Conceito de plano Free/Pro (`profiles.plan`, gate em `/api/categorize`)
- Magic Link OTP + Resend (envio de e-mail)
- `app/(auth)/signup/` — sem cadastro público
- `supabase/email-otp-template.html`
- Dependência `resend` no `package.json`

## Novo

### Autenticação
- Supabase Auth email+senha nativo (`signInWithPassword`), free tier
- Conta única criada manualmente no painel Supabase (sem fluxo de signup)
- `middleware.ts` mantém proteção de rota, remove qualquer lógica de plano

### Chat conversacional
- `app/(app)/chat/page.tsx` + `ChatClient.tsx`
- `app/api/chat/route.ts` — endpoint com loop de tool-use (Claude decide
  quais ferramentas chamar, múltiplos rounds se necessário)
- Tools expostas ao modelo:
  - `get_transactions(filtros)` — período, categoria, texto de descrição
  - `get_stats(período)` — totais por categoria, comparação com período anterior
  - Implementação das tools sempre escopada por `user_id` no server —
    nunca confia em parâmetro vindo do cliente pra identificar o usuário
- Teto de iterações no loop (evita runaway de custo/latência)
- Histórico persistido em tabela nova `chat_messages` (Supabase),
  RLS por `user_id`

### Insights automáticos
- Calculado no load do dashboard, sem cron/serviço externo
- Extensão em `lib/analytics.ts`: detecção de anomalia por z-score da
  categoria contra a própria média histórica do usuário
- `components/dashboard/InsightsCard.tsx` — exibe anomalias detectadas

### Upload de PDF (fatura genérica)
- Extensão em `app/api/upload` — branch para PDF
- PDF enviado direto pro Claude via Messages API (suporte nativo a
  documento), prompt pede extração de transações em JSON no mesmo
  formato de saída do parser CSV
- Resultado validado contra `VALID_CATEGORIES` e inserido pelo mesmo
  pipeline de `statements`/`transactions` do CSV
- Limite de tamanho igual ao CSV (10MB)
- Erro de extração (JSON inválido / zero transações) não deve quebrar o
  fluxo de upload de CSV, que continua funcionando igual

## Fluxo de dados

```
Chat:   mensagem → POST /api/chat → Claude (+ tools escopadas por user)
        → resposta final → grava em chat_messages → retorna ao cliente

Upload PDF: PDF → Claude extrai JSON → valida categorias
        → insere statements/transactions (mesmo pipeline do CSV)

Insights: dashboard load → calcMonthlyStats + detecção de anomalia
        → InsightsCard
```

## Erros e limites

- Loop de tool-use: teto de iterações fixo (ex.: 5), timeout no cliente
  Anthropic (30s, já usado em `/api/categorize`)
- RLS do Supabase escopa todas as queries por `user_id` — mantém padrão
  existente (`getUser()` no server, nunca `getSession()` fora do middleware)
- PDF sem transação extraível retorna erro claro ao usuário, sem afetar
  outros uploads do lote

## Critérios de verificação

- Login email+senha funciona (sem magic link)
- Upload CSV Nubank continua categorizando igual ao comportamento atual
- Upload de PDF de fatura real extrai transações corretas
- Chat responde pergunta simples ("quanto gastei com mercado esse mês")
  batendo com os números do dashboard
- Insight aparece quando há gasto fora do padrão histórico da categoria
- `npx tsc --noEmit` limpo
