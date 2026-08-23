# POUP 💜

Assistente financeiro pessoal — dashboard, chat e insights sobre seus próprios extratos (CSV Nubank ou PDF).

## Stack
- **Next.js 14** (App Router) + TypeScript
- **Supabase** (Auth + Banco de dados)
- **Tailwind CSS** + Framer Motion
- **Recharts** (gráficos)
- **Anthropic SDK** (Claude para chat e análise de PDF)

---

## Setup em 5 passos

### 1. Clonar e instalar
```bash
git clone <repo>
cd poup
npm install
```

### 2. Variáveis de ambiente
```bash
cp .env.local.example .env.local
```
Preencha as variáveis no `.env.local`.

### 3. Banco de dados (Supabase)
No painel do Supabase → **SQL Editor** → execute os arquivos, nesta ordem:
```
supabase/migrations/001_initial.sql
supabase/migrations/002_pivot_personal.sql
```

### 4. Configurar autenticação (Supabase)
1. No painel do Supabase → **Authentication → Users → Add user**:
   - Email: seu email de teste
   - Password: crie uma senha
   - Marque **Auto Confirm** para ativar a conta imediatamente
2. Configure **URL Configuration**:
   - Site URL: `https://poup.com.br` (ou seu domínio)
   - Redirect URLs: `https://poup.com.br/auth/callback`
   - Para desenvolvimento local, adicione: `http://localhost:3000/auth/callback`

---

## Rodar localmente
```bash
npm run dev
# Acesse: http://localhost:3000
```

## Deploy (Vercel)
```bash
vercel deploy
```
Configure as variáveis de ambiente no painel da Vercel.

---

## Estrutura das pastas
```
app/
  (app)/                → Dashboard, Transações, Upload, Chat (páginas autenticadas)
    dashboard/          → Dashboard com gráficos e estatísticas
    transactions/       → Histórico de transações
    upload/             → Upload de extratos (CSV ou PDF)
    chat/               → Chat com Claude para fazer perguntas sobre os dados
  (auth)/               → Login e Signup (páginas públicas)
  api/
    upload/             → Extração de fatura em PDF via IA
    chat/               → Chat com tool-use para análise de dados
  auth/callback/        → Handler de autenticação

components/
  dashboard/
    StatsCards.tsx
    InsightsCard.tsx    → Insights automáticos
    ...
  chat/
    ChatClient.tsx      → Cliente de chat com tool-use

lib/
  parsers/
    nubank.ts           → Parser CSV do Nubank
    pdf.ts              → Extração de PDF via IA
  chat/
    tools.ts            → Definições de tools para o chat
  analytics.ts          → Cálculos financeiros
  supabase/             → Clients (browser/server)
```

---

## Exportar extrato do Nubank
- **Cartão:** App Nubank → Fatura → Exportar → CSV
- **Conta:** App Nubank → Extrato → Exportar → CSV

Ambos os formatos são detectados automaticamente.
