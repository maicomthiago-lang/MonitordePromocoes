import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { detectDeliveryType } from '../lib/classifier.js';
import { evaluatePriceInsight } from '../lib/history.js';
import { formatNotificationMessage } from '../lib/notifications.js';
import { extractOfferFromHtml } from '../lib/providers/url-extractor.js';
import {
  detectQueryCategory,
  matchesSearchTerm,
  normalizeForSearch,
  scoreOfferRelevance
} from '../lib/relevance.js';
import { filterActiveStoreCoupons, filterCouponsForProduct, normalizeOfferPricing, parseRssXmlOffers, qualifies, searchSources } from '../lib/search.js';
import {
  buildAlertDedupKey,
  checkRateLimit,
  cleanHttpUrl,
  getCorsOrigin,
  isAuthorizedApiRequest,
  isAuthorizedCron,
  isValidEmail,
  parsePriceString,
  validateExternalFetchUrl,
  validateExternalFetchUrlWithDns
} from '../lib/security.js';
import type { MonitorItem, Offer } from '../lib/types.js';
import { scanRequestSchema, searchRequestSchema } from '../lib/validation.js';

// --- 1. Testes de Relevância e Pesquisa Livre ("windows 11") ---
test('Relevância: rejeita falsos positivos como "Absolute Skat for Windows 11" ao buscar "windows 11"', () => {
  assert.equal(matchesSearchTerm('Absolute Skat for Windows 11', 'windows 11'), false);
  assert.equal(matchesSearchTerm('Absolute Solitaire for Windows 11', 'windows 11'), false);
  assert.equal(matchesSearchTerm('App Compatível com Windows 11', 'windows 11'), false);
  assert.equal(matchesSearchTerm('Windowsill', 'windows 11'), false);
  assert.equal(matchesSearchTerm('11-11 Memories Retold', 'windows 11'), false);
  assert.equal(matchesSearchTerm('Microsoft Windows 10 Pro', 'windows 11'), false);

  assert.equal(matchesSearchTerm('Windows 11 Pro Chave Digital ESD', 'windows 11'), true);
  assert.equal(matchesSearchTerm('Microsoft Windows 11 Home 64 Bits', 'windows 11'), true);
  assert.equal(matchesSearchTerm('Windows11 Pro Retail Original', 'windows 11'), true);
});

test('Relevância: ordena produto focado acima de menções secundárias e mantém jogos corretos', () => {
  const directScore = scoreOfferRelevance('Windows 11 Pro Chave Original', 'windows 11');
  const laptopScore = scoreOfferRelevance(
    'Notebook Dell Inspiron 15 Intel Core i5 16GB SSD 512GB Windows 11 Home',
    'windows 11'
  );
  assert.ok(directScore > laptopScore, `Esperava ${directScore} > ${laptopScore}`);

  assert.equal(matchesSearchTerm('Hades', 'Hades'), true);
  assert.equal(matchesSearchTerm('Hades II', 'Hades'), true);
  assert.equal(matchesSearchTerm('Cyberpunk 2077: Ultimate Edition', 'Cyberpunk 2077'), true);
  assert.equal(matchesSearchTerm('Cyberpunk Dreams', 'Cyberpunk 2077'), false);
  assert.equal(normalizeForSearch('Promoção RTX4070'), 'promocao rtx 4070');
});

test('Detecção automática de categoria para pesquisa livre universal', () => {
  assert.equal(detectQueryCategory('windows 11'), 'Software');
  assert.equal(detectQueryCategory('Microsoft Office 365'), 'Software');
  assert.equal(detectQueryCategory('RTX 4070 Super'), 'Hardware');
  assert.equal(detectQueryCategory('SSD NVMe 1TB'), 'Hardware');
  assert.equal(detectQueryCategory('iPhone 15 Pro'), 'Eletrônicos');
  assert.equal(detectQueryCategory('Air Fryer Mondial 4L'), 'Casa e Eletro');
  assert.equal(detectQueryCategory('Tênis Nike Pegasus 41'), 'Moda e Esporte');
  assert.equal(detectQueryCategory('Perfume 212 VIP'), 'Saúde e Beleza');
  assert.equal(detectQueryCategory('Livro Clean Code'), 'Livros');
  assert.equal(detectQueryCategory('Elden Ring'), 'Jogos');
  assert.equal(detectQueryCategory('Cadeira de Praia Dobrável'), 'Geral');
});

// --- 2. Testes de Segurança ---
test('Segurança SSRF: bloqueia hosts privados, localhost, metadata e URLs inválidas', () => {
  const blocked = [
    'http://localhost/feed.xml',
    'http://127.0.0.1:8080/rss',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/internal',
    'http://192.168.1.1/admin',
    'http://172.16.0.5/feed',
    'http://[::1]/feed',
    'http://metadata.google.internal/computeMetadata/v1/',
    'https://user:pass@example.com/rss',
    'https://example.com:8443/rss',
    'file:///etc/passwd',
    'javascript:alert(1)'
  ];

  for (const url of blocked) {
    assert.equal(validateExternalFetchUrl(url), null, `Deveria bloquear: ${url}`);
  }

  assert.equal(validateExternalFetchUrl('https://feeds.example.com/deals.xml'), 'https://feeds.example.com/deals.xml');
  assert.equal(cleanHttpUrl('javascript:alert(1)'), '');
  assert.equal(cleanHttpUrl('https://store.steampowered.com/app/1145360/'), 'https://store.steampowered.com/app/1145360/');
});

test('Segurança: validação de CRON_SECRET, e-mail, CORS e rate limit', () => {
  const prevSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'super-secret-token-123';
  try {
    assert.equal(isAuthorizedCron(undefined), false);
    assert.equal(isAuthorizedCron('Bearer errado'), false);
    assert.equal(isAuthorizedCron('Bearer super-secret-token-123'), true);
  } finally {
    if (prevSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevSecret;
  }

  assert.equal(isValidEmail('usuario@exemplo.com.br'), true);
  assert.equal(isValidEmail('invalido@'), false);
  assert.equal(isValidEmail('sem-arroba.com'), false);

  assert.equal(getCorsOrigin('http://127.0.0.1:8765', '127.0.0.1:8765'), 'http://127.0.0.1:8765');
  assert.equal(getCorsOrigin('https://evil.example', 'monitordepromocoes.vercel.app'), '');

  const key = `test-rate-${Date.now()}`;
  assert.equal(checkRateLimit(key, 2, 10_000).allowed, true);
  assert.equal(checkRateLimit(key, 2, 10_000).allowed, true);
  assert.equal(checkRateLimit(key, 2, 10_000).allowed, false);
});

// --- 3. Parsing de Preços e XML RSS/Atom ---
test('Parser de preços suporta formatos BRL e USD corretamente', () => {
  assert.equal(parsePriceString('1.299,90', false), 1299.9);
  assert.equal(parsePriceString('59,90', false), 59.9);
  assert.equal(parsePriceString('19.99', true), 19.99);
  assert.equal(parsePriceString('1,299.99', true), 1299.99);
  assert.equal(parsePriceString('19.99', false), 19.99);
});

test('Parser RSS/Atom com fast-xml-parser extrai preços BRL e USD e aplica filtro de relevância', () => {
  const sampleRss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title>Ofertas Teste</title>
        <item>
          <title>Windows 11 Pro Licença Digital ESD</title>
          <link>https://loja.exemplo.com/win11-pro</link>
          <description>Promoção por R$ 89,90 ativação original</description>
        </item>
        <item>
          <title>Windows 11 Pro Global Key</title>
          <link>https://keys.exemplo.com/win11-usd</link>
          <description>Oferta especial US$ 19.99</description>
        </item>
        <item>
          <title>Absolute Skat for Windows 11</title>
          <link>https://store.exemplo.com/skat</link>
          <description>Jogo de cartas R$ 41,99</description>
        </item>
      </channel>
    </rss>`;

  const offers = parseRssXmlOffers(sampleRss, 'windows 11', 'Feed Teste');
  assert.equal(offers.length, 2);
  assert.equal(offers[0]?.currency, 'BRL');
  assert.equal(offers[0]?.price, 89.9);
  assert.equal(offers[0]?.original_price, 89.9);
  assert.equal(offers[0]?.discount, 0);
  assert.equal(offers[0]?.delivery_type, 'Chave (Key)');
  assert.equal(offers[1]?.currency, 'USD');
  assert.equal(offers[1]?.price, 19.99);

  const promoRss = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0"><channel>
      <item>
        <title>Windows 11 Pro Original</title>
        <link>https://loja.exemplo.com/win11-promo</link>
        <description>De R$ 200,00 por R$ 100,00</description>
      </item>
      <item>
        <title>Windows 11 Home Key -50% OFF</title>
        <link>https://keys.exemplo.com/win11-home</link>
        <description>Oferta por US$ 20.00</description>
      </item>
    </channel></rss>`;

  const promoOffers = parseRssXmlOffers(promoRss, 'windows 11', 'Feed Promo');
  assert.equal(promoOffers.length, 2);
  assert.equal(promoOffers[0]?.original_price, 200);
  assert.equal(promoOffers[0]?.price, 100);
  assert.equal(promoOffers[0]?.discount, 50);
  assert.equal(promoOffers[1]?.original_price, 40);
  assert.equal(promoOffers[1]?.price, 20);
  assert.equal(promoOffers[1]?.discount, 50);
});

test('Preservação de valor original, valor encontrado e desconto aplicado em ofertas e notificações', () => {
  const normalized = normalizeOfferPricing(
    {
      name: 'Cyberpunk 2077',
      store: 'GOG',
      kind: 'Loja oficial',
      delivery_type: 'Ativação Direta (Conta)',
      currency: 'USD',
      original_price: 59.99,
      price: 29.99,
      discount: 0,
      url: 'https://www.gog.com/en/game/cyberpunk_2077'
    },
    5.5
  );

  assert.equal(normalized.original_price, 59.99);
  assert.equal(normalized.price, 29.99);
  assert.equal(normalized.discount, 50);
  assert.equal(normalized.original_price_brl_estimated, 329.95);
  assert.equal(normalized.price_brl_estimated, 164.95);

  const msg = formatNotificationMessage(normalized);
  assert.ok(msg.includes('Valor original: US$ 59.99 (~R$ 329.95)'));
  assert.ok(msg.includes('Valor encontrado: US$ 29.99 (~R$ 164.95)'));
  assert.ok(msg.includes('Desconto aplicado: 50%'));
});

// --- 4. Classificação Chave vs Ativação Direta vs Conta ---
test('Classificador distingue Chave (Key), Ativação Direta (Conta) e Conta', () => {
  assert.equal(detectDeliveryType('Windows 11 Pro Licença Digital ESD', 'Amazon'), 'Chave (Key)');
  assert.equal(detectDeliveryType('Elden Ring', 'Steam'), 'Ativação Direta (Conta)');
  assert.equal(detectDeliveryType('Cyberpunk 2077', 'GOG'), 'Ativação Direta (Conta)');
  assert.equal(detectDeliveryType('Hades', 'Nuuvem'), 'Chave (Key)');
  assert.equal(detectDeliveryType('Elden Ring Conta Compartilhada Steam', 'Google Shopping'), 'Conta');
  assert.equal(detectDeliveryType('No Man Sky Offline Mode', 'Steam'), 'Ativação Direta (Conta)');
  assert.equal(detectDeliveryType('Air Fryer Mondial 4L', 'Amazon'), 'Produto Físico');
  assert.equal(detectDeliveryType('Microsoft 365 Family Assinatura Anual', 'Amazon'), 'Assinatura / Serviço');
});

// --- 5. Qualificação de Alertas, Deduplicação e Validação Zod ---
test('qualifies() suporta BRL, USD e ALL com conversão cambial + dedup determinística', () => {
  const baseItem: MonitorItem = {
    id: 'item-1',
    name: 'Windows 11',
    category: 'Software',
    currency_filter: 'ALL',
    target_price: 100,
    min_discount: 50,
    sources: ['Google Shopping'],
    channels: ['Painel', 'E-mail'],
    destinations: { 'E-mail': 'teste@exemplo.com' },
    frequency: 'A cada hora',
    active: true,
    created_at: new Date().toISOString()
  };

  const usdOffer: Offer = {
    name: 'Windows 11 Pro Key',
    store: 'AllKeyShop',
    kind: 'Revendedor',
    delivery_type: 'Chave (Key)',
    currency: 'USD',
    original_price: 30,
    price: 15,
    discount: 10,
    url: 'https://keys.exemplo.com/win11'
  };

  // USD 15 * 5.5 = R$ 82,50 <= R$ 100 -> qualifica!
  assert.equal(qualifies(baseItem, usdOffer, 5.5), true);
  // USD 15 * 7.0 = R$ 105 > R$ 100 e desconto 10% < 50% -> não qualifica
  assert.equal(qualifies(baseItem, usdOffer, 7.0), false);

  const key1 = buildAlertDedupKey('item-1', usdOffer);
  const key2 = buildAlertDedupKey('item-1', { ...usdOffer, url: 'https://keys.exemplo.com/win11?ref=123' });
  assert.equal(key1, key2);

  assert.equal(searchRequestSchema.safeParse({ term: '', sources: ['Steam'] }).success, false);
  assert.equal(searchRequestSchema.safeParse({ term: 'windows 11', sources: ['Google Shopping'] }).success, true);
  assert.equal(searchRequestSchema.safeParse({ term: 'windows 11', sources: [] }).success, true);
  assert.equal(searchRequestSchema.safeParse({ term: 'windows 11' }).success, true);
  assert.equal(scanRequestSchema.safeParse({ items: Array(21).fill(baseItem) }).success, false);
});

test('Cupons: mantém somente códigos ativos, da mesma loja e com links HTTP seguros', () => {
  const coupons = filterActiveStoreCoupons([
    {
      code: 'AMAZON10', title: '10% na primeira compra', store_name: 'Amazon',
      expires_at: '2026-11-27T03:00:00.000Z', url: 'https://cupomdescontos.com/ir/amazon',
      source_url: 'https://cupomdescontos.com/cupom/amazon'
    },
    {
      code: 'VENCIDO', title: 'Cupom expirado', store_name: 'Amazon',
      expires_at: '2026-11-24T03:00:00.000Z', url: 'https://cupomdescontos.com/ir/amazon',
      source_url: 'https://cupomdescontos.com/cupom/amazon'
    },
    {
      code: 'OUTRA-LOJA', title: 'Outro cupom', store_name: 'Magalu',
      url: 'https://cupomdescontos.com/ir/magalu', source_url: 'https://cupomdescontos.com/cupom/magalu'
    },
    {
      code: 'URL-INVÁLIDA', title: 'Link inseguro', store_name: 'Amazon',
      url: 'javascript:alert(1)', source_url: 'https://cupomdescontos.com/cupom/amazon'
    }
  ], 'Amazon', Date.parse('2026-11-25T12:00:00.000Z'));

  assert.equal(coupons.length, 1);
  assert.equal(coupons[0]?.code, 'AMAZON10');
  assert.equal(coupons[0]?.status, 'Vigente na fonte; checkout não testado');

  const productCoupons = filterCouponsForProduct([
    ...coupons,
    { ...coupons[0]!, code: 'JOGOS10', title: '10% de desconto em jogos' },
    { ...coupons[0]!, code: 'TV10', title: '10% em televisores selecionados' },
    { ...coupons[0]!, code: 'SEMJOGOS', title: '10% em todos os produtos, exceto jogos' }
  ], 'Hades', 'Jogos');
  assert.deepEqual(productCoupons.map((coupon) => coupon.code), ['AMAZON10', 'JOGOS10']);
});

// --- 6. Pesquisa Livre ("windows 11") em modo Auto não retorna lojas de jogos ---
test('searchSources em modo Auto para "windows 11" detecta Software e remove lojas exclusivas de jogos', async () => {
  const res = await searchSources(
    'windows 11',
    [],
    [],
    'ALL',
    'Auto'
  );

  assert.equal(res.detected_category, 'Software');
  assert.equal(res.offers.some((o) => ['Steam', 'GOG', 'Epic Games', 'Nuuvem'].includes(o.store)), false);
  assert.equal(res.offers.every((offer) => offer.price > 0), true);
  assert.equal(res.offers.every((offer) => matchesSearchTerm(offer.name, 'windows 11')), true);
  assert.equal(res.offers.every((offer) => cleanHttpUrl(offer.url) !== ''), true);
});

// --- 7. Teste HTTP End-to-End no dev-server.mjs ---
test('Servidor HTTP local: rotas estáticas, PWA assets, API e proteção Path Traversal', async () => {
  const devServerUrl = pathToFileURL(path.resolve(process.cwd(), 'dev-server.mjs')).href;
  const { createAppServer } = (await import(devServerUrl)) as {
    createAppServer: () => http.Server;
  };
  const server = createAppServer();

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // Healthcheck + headers de segurança
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    const healthJson = (await healthRes.json()) as { ok: boolean; version: string };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.version, '6.0.0');

    // Assets PWA existem (corrige falha de instalação do Service Worker)
    for (const asset of ['/', '/styles.css', '/app.js', '/manifest.json', '/sw.js', '/icon.svg']) {
      const r = await fetch(`${baseUrl}${asset}`);
      assert.equal(r.status, 200, `Asset ${asset} deveria retornar 200`);
    }

    // Proteção contra Path Traversal
    const rawTraversalStatus = await new Promise<number>((resolve, reject) => {
      const req = http.get(
        { hostname: '127.0.0.1', port: address.port, path: '/%2e%2e/package.json' },
        (res) => {
          res.resume();
          resolve(res.statusCode || 0);
        }
      );
      req.on('error', reject);
    });
    assert.equal(rawTraversalStatus, 403);

    // Validação Zod em /api/search
    const badSearch = await fetch(`${baseUrl}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ term: '', sources: [] })
    });
    assert.equal(badSearch.status, 400);

    // Pesquisa livre "windows 11" via HTTP
    const winSearch = await fetch(`${baseUrl}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        term: 'windows 11',
        sources: ['Steam', 'GOG', 'Google Shopping', 'Amazon'],
        currency: 'ALL',
        category: 'Auto'
      })
    });
    assert.equal(winSearch.status, 200);
    const winData = (await winSearch.json()) as { detected_category: string; offers: Offer[] };
    assert.equal(winData.detected_category, 'Software');
    assert.equal(
      winData.offers.some((o) => o.name.toLowerCase().includes('absolute skat')),
      false
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


// --- 8. Testes v6.0: Extrator Universal de URL, Histórico de Preços e Segurança Hardened ---
test('Extrator Universal de URL: extrai produto físico via JSON-LD Schema.org e OpenGraph', () => {
  const htmlJsonLd = `<!doctype html><html><head>
    <title>Air Fryer Mondial 4L</title>
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Product",
        "name": "Fritadeira Elétrica Air Fryer Mondial 4L",
        "image": "https://m.media-amazon.com/images/airfryer.jpg",
        "offers": {
          "@type": "Offer",
          "priceCurrency": "BRL",
          "price": "289.90",
          "highPrice": "399.90",
          "seller": { "@type": "Organization", "name": "Amazon Brasil" }
        }
      }
    </script>
  </head><body></body></html>`;

  const offer = extractOfferFromHtml(htmlJsonLd, 'https://www.amazon.com.br/dp/B09TEST123');
  assert.ok(offer);
  assert.equal(offer.store, 'Amazon');
  assert.equal(offer.currency, 'BRL');
  assert.equal(offer.price, 289.9);
  assert.equal(offer.original_price, 399.9);
  assert.equal(offer.discount, 28);
  assert.equal(offer.delivery_type, 'Produto Físico');
  assert.equal(offer.item_type, 'physical');

  const htmlOg = `<!doctype html><html><head>
    <meta property="og:title" content="Tênis Nike Pegasus 41 Masculino" />
    <meta property="product:price:amount" content="649,90" />
    <meta property="product:price:currency" content="BRL" />
    <meta property="og:image" content="https://img.nike.com.br/pegasus.jpg" />
  </head><body></body></html>`;

  const offerOg = extractOfferFromHtml(htmlOg, 'https://www.nike.com.br/tenis-pegasus-41');
  assert.ok(offerOg);
  assert.equal(offerOg.store, 'Nike');
  assert.equal(offerOg.price, 649.9);
  assert.equal(offerOg.delivery_type, 'Produto Físico');
});

test('Histórico de preços: detecta menor preço histórico, abaixo da média e acima da média', () => {
  const sampleHistory = [
    { key: 'amazon|BRL|air fryer mondial 4 l', name: 'Air Fryer Mondial 4L', store: 'Amazon', currency: 'BRL' as const, price: 380, recorded_at: '2026-11-01T00:00:00Z' },
    { key: 'amazon|BRL|air fryer mondial 4 l', name: 'Air Fryer Mondial 4L', store: 'Amazon', currency: 'BRL' as const, price: 400, recorded_at: '2026-11-10T00:00:00Z' },
    { key: 'amazon|BRL|air fryer mondial 4 l', name: 'Air Fryer Mondial 4L', store: 'Amazon', currency: 'BRL' as const, price: 420, recorded_at: '2026-11-20T00:00:00Z' }
  ];

  const lowest = evaluatePriceInsight({ name: 'Air Fryer Mondial 4L', store: 'Amazon', currency: 'BRL', price: 349.9 }, sampleHistory);
  assert.equal(lowest.verdict, 'menor_historico');

  const above = evaluatePriceInsight({ name: 'Air Fryer Mondial 4L', store: 'Amazon', currency: 'BRL', price: 460 }, sampleHistory);
  assert.equal(above.verdict, 'acima_media');
});

test('Segurança v6.0: Cron fail-closed em produção, APP_API_TOKEN e SSRF com DNS', async () => {
  const prevVercel = process.env.VERCEL;
  const prevCron = process.env.CRON_SECRET;
  const prevApiToken = process.env.APP_API_TOKEN;
  try {
    process.env.VERCEL = '1';
    delete process.env.CRON_SECRET;
    assert.equal(isAuthorizedCron(undefined), false, 'Cron deve ser fail-closed em produção sem CRON_SECRET');

    process.env.APP_API_TOKEN = 'meu-token-privado';
    assert.equal(isAuthorizedApiRequest(undefined), false);
    assert.equal(isAuthorizedApiRequest('Bearer errado'), false);
    assert.equal(isAuthorizedApiRequest('Bearer meu-token-privado'), true);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
    if (prevApiToken === undefined) delete process.env.APP_API_TOKEN;
    else process.env.APP_API_TOKEN = prevApiToken;
  }

  assert.equal(await validateExternalFetchUrlWithDns('http://localhost/admin'), null);
  assert.equal(await validateExternalFetchUrlWithDns('http://127.0.0.1/internal'), null);
});


test('Buscapé parser e validação de cupons com valor mínimo e preço estimado', async () => {
  const { parseBuscapeHtml } = await import('../lib/providers/buscape.js');
  const sampleHtml = `<html><head></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      initialReduxState: {
        hits: {
          hits: [
            {
              name: 'Fritadeira Elétrica Air Fryer Mondial 4L',
              price: 240,
              loweringPercentage: 20,
              image: 'https://image.zst.com.br/airfryer.jpg',
              url: '/fritadeira/air-fryer-mondial-4l',
              bestOffer: { merchantName: 'Magazine Luiza' },
              installments: { amount_months: 4, price: 65, total_value: 260 }
            }
          ]
        }
      }
    }
  })}</script></body></html>`;

  const offers = parseBuscapeHtml(sampleHtml, 'Air Fryer Mondial');
  assert.equal(offers.length, 1);
  assert.equal(offers[0]?.store, 'Magazine Luiza');
  assert.equal(offers[0]?.price, 240);
  assert.equal(offers[0]?.original_price, 300);
  assert.equal(offers[0]?.discount, 20);

  const rawCoupons = filterActiveStoreCoupons([
    {
      code: 'MAGALU10',
      title: '10% OFF em eletrodomésticos acima de R$ 200',
      store_name: 'Magalu',
      url: 'https://cupomdescontos.com/ir/magalu',
      source_url: 'https://cupomdescontos.com/cupom/magalu'
    },
    {
      code: 'CARO500',
      title: 'R$ 80 OFF em todo o site acima de R$ 500',
      store_name: 'Magazine Luiza',
      url: 'https://cupomdescontos.com/ir/magalu',
      source_url: 'https://cupomdescontos.com/cupom/magalu'
    }
  ], 'Magazine Luiza');

  assert.equal(rawCoupons.length, 2);

  // Produto de R$ 240: MAGALU10 passa (mínimo 200 <= 240) e calcula R$ 216,00; CARO500 é rejeitado (mínimo 500 > 240)
  const validated = filterCouponsForProduct(rawCoupons, 'Air Fryer Mondial', 'Casa e Eletro', 240);
  assert.equal(validated.length, 1);
  assert.equal(validated[0]?.code, 'MAGALU10');
  assert.equal(validated[0]?.estimated_savings, 24);
  assert.equal(validated[0]?.estimated_price_with_coupon, 216);
  assert.equal(validated[0]?.validated_for_product, true);
});
