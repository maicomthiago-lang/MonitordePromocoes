# Monitor de Promoções 6.0 (Universal PWA + Vercel Serverless)

Rastreador universal de promoções e ofertas em Real (`BRL`) e Dólar (`USD`) para **qualquer categoria de produto** (Eletrônicos, Hardware, Casa e Eletro, Moda e Esporte, Saúde e Beleza, Livros, Software, Jogos e URL direta de qualquer loja), com histórico de preços, detecção de promoção real e alertas via Painel, E-mail (SMTP), Telegram e WhatsApp.

## Novidades da Refatoração (v6.0)
- **Pesquisa Universal (não limitada a jogos):**
  - **Extrator Universal de URL (`JSON-LD` / OpenGraph):** cole a URL de qualquer produto em qualquer loja (Amazon, Magalu, KaBuM!, Mercado Livre, Nike, etc.) para extrair preço real, desconto e imagem.
  - **Google Shopping API (`SERPAPI_API_KEY` ou `SEARCHAPI_KEY`):** busca preços reais em todo o varejo brasileiro em uma única consulta.
  - **Classificação Universal:** categorias amplas (`Geral`, `Casa e Eletro`, `Moda e Esporte`, `Saúde e Beleza`, `Livros`, `Eletrônicos`, `Hardware`, `Software`, `Jogos`) e tipos reais (`Produto Físico`, `Assinatura / Serviço`, `Chave (Key)`, `Ativação Direta`, `Conta`).
  - **Separação de `offers` e `quick_links`:** lojas sem API configurada não são mais descartadas silenciosamente — aparecem como links diretos de pesquisa.
- **Histórico de Preços e "Promoção Real":** grava snapshots de preço e sinaliza quando a oferta está no **Menor preço registrado**, **Abaixo da média** ou **Acima da média histórica**.
- **Segurança Hardened v6.0:**
  - Proteção SSRF com **resolução DNS** (`validateExternalFetchUrlWithDns`) contra DNS Rebinding.
  - Endpoint `/api/cron` **fail-closed** em produção (bloqueia se `CRON_SECRET` estiver ausente).
  - Autenticação opcional de API via `APP_API_TOKEN` para `/api/monitors` e `/api/scan`.
  - Rate limiting distribuído via **Upstash Redis** (com fallback em memória).

## Comandos
```bash
npm install
npm run typecheck   # Verificação TypeScript estrita
npm test            # Compila e executa toda a suíte de testes (node:test)
npm run dev         # Compila e inicia servidor local em http://127.0.0.1:8765
```

## Variáveis de Ambiente (Servidor / Vercel)
- **Busca Universal no Varejo (opcional, recomendado):** `SERPAPI_API_KEY` ou `SEARCHAPI_KEY` (Google Shopping BR), `ML_ACCESS_TOKEN` (Mercado Livre OAuth)
- **Segurança & Cron:** `CRON_SECRET` (obrigatório em produção), `APP_API_TOKEN` (opcional, protege `/api/monitors` e `/api/scan`), `ALLOWED_ORIGIN`
- **Persistência & Rate Limit Distribuído (Upstash Redis / Vercel KV):** `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (ou `KV_REST_API_URL`, `KV_REST_API_TOKEN`)
- **E-mail (SMTP):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`
- **Telegram:** `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
- **WhatsApp Cloud API:** `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_API_VERSION`
- **Feeds RSS fixos (JSON):** `RSS_FEEDS='[{"name":"Meu Feed","url":"https://exemplo.com/rss"}]'`
