import { XMLParser } from 'fast-xml-parser';
import { deliveryTypeToItemType, detectDeliveryType } from './classifier.js';
import { enrichOffersWithPriceHistory } from './history.js';
import { fetchJson, fetchTextSafe } from './providers/base.js';
import { buscapeSearch } from './providers/buscape.js';
import {
  attachValidatedCouponsToOffers,
  filterActiveStoreCoupons,
  filterCouponsForProduct,
  type CouponApiRecord
} from './providers/coupons.js';
import { googleShoppingSearch } from './providers/google-shopping.js';
import { extractOfferFromUrl } from './providers/url-extractor.js';
import { detectQueryCategory, matchesSearchTerm, scoreOfferRelevance } from './relevance.js';
import { cleanHttpUrl, parsePriceString, validateExternalFetchUrl } from './security.js';
import type {
  CurrencyFilter,
  MonitorItem,
  Offer,
  ProductCategory,
  QuickLink,
  RssFeedConfig,
  SearchResponse
} from './types.js';

export { filterActiveStoreCoupons, filterCouponsForProduct, type CouponApiRecord };

export const CS_STORES: Record<string, string> = {
  '1': 'Steam',
  '2': 'GamersGate',
  '3': 'Green Man Gaming',
  '7': 'GOG',
  '11': 'Humble Store',
  '13': 'Ubisoft Store',
  '15': 'Fanatical',
  '21': 'WinGameStore',
  '23': 'GameBillet',
  '24': 'Voidu',
  '25': 'Epic Games',
  '27': 'Gamesplanet',
  '28': 'Gamesload',
  '29': '2Game',
  '30': 'IndieGala',
  '31': 'Blizzard Shop',
  '33': 'DLGamer',
  '34': 'Noctre',
  '35': 'DreamGame'
};

const GAME_ONLY_SOURCES = new Set(['Steam', 'Epic Games', 'GOG', 'Nuuvem', 'CheapShark (USD)', 'CheapShark']);

const UNIVERSAL_DEFAULT_SOURCES = [
  'Google Shopping',
  'Mercado Livre',
  'Amazon',
  'Magazine Luiza',
  'KaBuM!',
  'Shopee',
  'Buscapé',
  'Sites de cupons',
  'Promobit (RSS)'
];

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: false, // Protege contra entity expansion (XXE / Billion Laughs)
  trimValues: true
});

let cachedUsdRate: { rate: number; expiresAt: number } | null = null;

export async function getUsdToBrlRate(): Promise<number | null> {
  const now = Date.now();
  if (cachedUsdRate && cachedUsdRate.expiresAt > now) {
    return cachedUsdRate.rate;
  }

  try {
    const data = await fetchJson<{ USDBRL?: { bid?: string } }>(
      'https://economia.awesomeapi.com.br/json/last/USD-BRL',
      4_000
    );
    const rate = Number.parseFloat(data?.USDBRL?.bid || '');
    if (Number.isFinite(rate) && rate > 1 && rate < 50) {
      cachedUsdRate = { rate, expiresAt: now + 30 * 60_000 };
      return rate;
    }
  } catch {
    // Fallback para segunda API aberta
  }

  try {
    const data = await fetchJson<{ rates?: { BRL?: number } }>('https://open.er-api.com/v6/latest/USD', 4_000);
    const rate = Number(data?.rates?.BRL ?? 0);
    if (Number.isFinite(rate) && rate > 1 && rate < 50) {
      cachedUsdRate = { rate, expiresAt: now + 30 * 60_000 };
      return rate;
    }
  } catch {
    // Sem rede ou indisponível
  }

  return null;
}

export async function steamSearch(term: string): Promise<Offer[]> {
  const out: Offer[] = [];
  const searchUrl = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=br&l=brazilian`;
  const data = await fetchJson<{
    items?: Array<{ id?: number; name?: string; tiny_image?: string; price?: { final?: number; initial?: number } }>;
  }>(searchUrl);

  const items = (data.items ?? []).filter((app) => app.name && matchesSearchTerm(app.name, term)).slice(0, 8);

  const detailsPromises = items.map(async (app): Promise<Offer | null> => {
    if (!app.id) return null;
    try {
      const detailUrl = `https://store.steampowered.com/api/appdetails?appids=${app.id}&cc=br&l=brazilian`;
      const detail = await fetchJson<Record<string, { data?: Record<string, any> }>>(detailUrl, 8_000);
      const entry = detail[String(app.id)]?.data;
      const itemName = String(entry?.name || app.name || term);
      if (!matchesSearchTerm(itemName, term)) return null;

      if (!entry?.price_overview) {
        if (app.price?.final) {
          const cents = Number(app.price.final);
          const orig = Number(app.price.initial ?? cents);
          const disc = orig > cents ? Math.round(((orig - cents) / orig) * 100) : 0;
          const delivery = detectDeliveryType(itemName, 'Steam');
          return {
            name: itemName,
            store: 'Steam',
            kind: 'Loja oficial',
            delivery_type: delivery,
            item_type: deliveryTypeToItemType(delivery),
            currency: 'BRL',
            price: cents / 100,
            original_price: orig / 100,
            discount: disc,
            url: `https://store.steampowered.com/app/${app.id}/`,
            thumb: cleanHttpUrl(app.tiny_image),
            relevance: scoreOfferRelevance(itemName, term),
            checked_at: new Date().toISOString()
          };
        }
        return null;
      }

      const p = entry.price_overview;
      const cents = Number(p.final ?? 0);
      const orig = Number(p.initial ?? cents);
      const delivery = detectDeliveryType(itemName, 'Steam');

      return {
        name: itemName,
        store: 'Steam',
        kind: 'Loja oficial',
        delivery_type: delivery,
        item_type: deliveryTypeToItemType(delivery),
        currency: 'BRL',
        price: cents / 100,
        original_price: orig / 100,
        discount: Number(p.discount_percent ?? 0),
        url: cleanHttpUrl(entry.store_url || `https://store.steampowered.com/app/${app.id}/`),
        thumb: cleanHttpUrl(entry.header_image || app.tiny_image),
        relevance: scoreOfferRelevance(itemName, term),
        checked_at: new Date().toISOString()
      };
    } catch {
      if (app.price?.final && app.name && matchesSearchTerm(app.name, term)) {
        const cents = Number(app.price.final);
        const orig = Number(app.price.initial ?? cents);
        const disc = orig > cents ? Math.round(((orig - cents) / orig) * 100) : 0;
        const itemName = String(app.name);
        const delivery = detectDeliveryType(itemName, 'Steam');
        return {
          name: itemName,
          store: 'Steam',
          kind: 'Loja oficial',
          delivery_type: delivery,
          item_type: deliveryTypeToItemType(delivery),
          currency: 'BRL',
          price: cents / 100,
          original_price: orig / 100,
          discount: disc,
          url: `https://store.steampowered.com/app/${app.id}/`,
          thumb: cleanHttpUrl(app.tiny_image),
          relevance: scoreOfferRelevance(itemName, term),
          checked_at: new Date().toISOString()
        };
      }
      return null;
    }
  });

  const resolved = await Promise.all(detailsPromises);
  for (const item of resolved) {
    if (item) out.push(item);
  }
  return out;
}

export async function cheapsharkSearch(
  term: string,
  storeFilter?: string,
  customStoreLabel?: string
): Promise<Offer[]> {
  let url = `https://www.cheapshark.com/api/1.0/deals?title=${encodeURIComponent(term)}&pageSize=15&sortBy=Price`;
  if (storeFilter) {
    url += `&storeID=${encodeURIComponent(storeFilter)}`;
  }
  const data = await fetchJson<Array<Record<string, any>>>(url);
  if (!Array.isArray(data)) return [];

  const out: Offer[] = [];
  for (const d of data) {
    const title = String(d.title || '');
    if (!title || !matchesSearchTerm(title, term)) continue;

    const storeName = customStoreLabel || CS_STORES[String(d.storeID)] || `CheapShark (Loja ${d.storeID ?? '?'})`;
    const isOfficial = storeFilter === '25' || storeFilter === '7' || String(d.storeID) === '1';
    const delivery = detectDeliveryType(title, storeName);
    out.push({
      name: title,
      store: storeName,
      kind: isOfficial ? 'Loja oficial' : 'Revendedor',
      delivery_type: delivery,
      item_type: deliveryTypeToItemType(delivery),
      currency: 'USD',
      price: Number(d.salePrice ?? 0),
      original_price: Number(d.normalPrice ?? 0),
      discount: Number(d.savings ?? 0),
      url: cleanHttpUrl(`https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(String(d.dealID ?? ''))}`),
      thumb: cleanHttpUrl(d.thumb),
      relevance: scoreOfferRelevance(title, term),
      checked_at: new Date().toISOString()
    });
  }
  return out;
}

export async function gogDirectSearch(term: string): Promise<Offer[]> {
  try {
    const catalogUrl = `https://catalog.gog.com/v1/catalog?limit=10&countryCode=BR&currencyCode=BRL&productType=in:game,pack&query=like:${encodeURIComponent(term)}`;
    const data = await fetchJson<{ products?: Array<Record<string, any>> }>(catalogUrl, 8_000);
    const products = (data.products ?? []).filter((p) => p.title && matchesSearchTerm(String(p.title), term)).slice(0, 6);
    const out: Offer[] = [];

    for (const p of products) {
      const priceObj = p.price;
      if (!priceObj) continue;
      const finalAmount = parsePriceString(String(priceObj.finalMoney?.amount ?? priceObj.final ?? '0'), false);
      const baseAmount = parsePriceString(String(priceObj.baseMoney?.amount ?? priceObj.base ?? finalAmount), false);
      if (!Number.isFinite(finalAmount) || finalAmount <= 0) continue;

      const currCode = String(priceObj.finalMoney?.currency || '').toUpperCase();
      const currency: 'BRL' | 'USD' = currCode === 'USD' ? 'USD' : 'BRL';
      const title = String(p.title || term);
      const discountRaw = String(priceObj.discount || '0').replace(/[^\d]/g, '');
      const discount =
        Number(discountRaw) || (baseAmount > finalAmount ? Math.round(((baseAmount - finalAmount) / baseAmount) * 100) : 0);
      const delivery = detectDeliveryType(title, 'GOG');

      out.push({
        name: title,
        store: 'GOG',
        kind: 'Loja oficial',
        delivery_type: delivery,
        item_type: deliveryTypeToItemType(delivery),
        currency,
        price: finalAmount,
        original_price: Number.isFinite(baseAmount) && baseAmount > 0 ? baseAmount : finalAmount,
        discount,
        url: cleanHttpUrl(
          p.storeLink || (p.slug ? `https://www.gog.com/en/game/${p.slug}` : `https://www.gog.com/en/games?query=${encodeURIComponent(term)}`)
        ),
        thumb: cleanHttpUrl(p.coverHorizontal || p.coverVertical),
        relevance: scoreOfferRelevance(title, term),
        checked_at: new Date().toISOString()
      });
    }

    if (out.length > 0) return out;
  } catch {
    // Fallback abaixo
  }

  try {
    const url = `https://embed.gog.com/games/ajax/filtered?mediaType=game&search=${encodeURIComponent(term)}`;
    const data = await fetchJson<{ products?: Array<Record<string, any>> }>(url, 8_000);
    const products = (data.products ?? []).filter((p) => p.title && matchesSearchTerm(String(p.title), term)).slice(0, 6);
    const out: Offer[] = [];
    for (const p of products) {
      if (!p.price) continue;
      const symbol = String(p.price.symbol || '').toUpperCase();
      const isUsd = !(symbol.includes('R$') || symbol.includes('BRL'));
      const finalAmount = parsePriceString(String(p.price.finalAmount ?? p.price.amount ?? '0'), isUsd);
      const baseAmount = parsePriceString(String(p.price.baseAmount ?? finalAmount), isUsd);
      if (!Number.isFinite(finalAmount) || finalAmount <= 0) continue;
      const title = String(p.title || term);
      const delivery = detectDeliveryType(title, 'GOG');
      out.push({
        name: title,
        store: 'GOG',
        kind: 'Loja oficial',
        delivery_type: delivery,
        item_type: deliveryTypeToItemType(delivery),
        currency: isUsd ? 'USD' : 'BRL',
        price: finalAmount,
        original_price: Number.isFinite(baseAmount) && baseAmount > 0 ? baseAmount : finalAmount,
        discount: Number(p.price.discountPercentage ?? p.price.discount ?? 0),
        url: cleanHttpUrl(
          p.url ? `https://www.gog.com${p.url}` : `https://www.gog.com/en/games?query=${encodeURIComponent(term)}`
        ),
        relevance: scoreOfferRelevance(title, term),
        checked_at: new Date().toISOString()
      });
    }
    if (out.length > 0) return out;
  } catch {
    // Fallback para CheapShark
  }

  return cheapsharkSearch(term, '7', 'GOG');
}

export async function mercadoLivreSearch(term: string): Promise<Offer[]> {
  const token = (process.env.ML_ACCESS_TOKEN || '').trim();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const url = `https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(term)}&limit=12`;
    const data = await fetchJson<{ results?: Array<Record<string, any>> }>(url, 6_000, headers);
    const results = (data.results ?? []).filter((r) => r.title && matchesSearchTerm(String(r.title), term));
    const out: Offer[] = [];

    for (const r of results.slice(0, 8)) {
      const price = Number(r.price ?? 0);
      const origPrice = Number(r.original_price ?? price);
      if (!Number.isFinite(price) || price <= 0) continue;
      const title = String(r.title);
      const discount = origPrice > price ? Math.round(((origPrice - price) / origPrice) * 100) : 0;
      const delivery = detectDeliveryType(title, 'Mercado Livre');
      out.push({
        name: title,
        store: 'Mercado Livre',
        kind: 'Loja oficial',
        delivery_type: delivery,
        item_type: deliveryTypeToItemType(delivery),
        currency: 'BRL',
        price,
        original_price: origPrice > 0 ? origPrice : price,
        discount,
        url: cleanHttpUrl(r.permalink),
        thumb: cleanHttpUrl(String(r.thumbnail || '').replace(/^http:\/\//i, 'https://')),
        shipping_info: r.shipping?.free_shipping ? 'Frete grátis' : undefined,
        relevance: scoreOfferRelevance(title, term),
        checked_at: new Date().toISOString()
      });
    }

    return out;
  } catch {
    return [];
  }
}

function normalizeXmlText(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number') return String(val);
  if (val && typeof val === 'object' && '#text' in (val as Record<string, unknown>)) {
    return String((val as Record<string, unknown>)['#text'] || '');
  }
  return '';
}

function extractXmlLink(linkField: unknown): string {
  if (typeof linkField === 'string') return linkField;
  if (Array.isArray(linkField)) {
    for (const entry of linkField) {
      const candidate = extractXmlLink(entry);
      if (candidate) return candidate;
    }
    return '';
  }
  if (linkField && typeof linkField === 'object') {
    const obj = linkField as Record<string, unknown>;
    if (typeof obj['@_href'] === 'string') return obj['@_href'];
    if (typeof obj['#text'] === 'string') return obj['#text'];
  }
  return '';
}

export function parseRssXmlOffers(xml: string, term: string, storeName: string): Offer[] {
  const out: Offer[] = [];

  let parsed: Record<string, any>;
  try {
    parsed = xmlParser.parse(xml) as Record<string, any>;
  } catch {
    return out;
  }

  const rawItems = parsed?.rss?.channel?.item ?? parsed?.feed?.entry ?? parsed?.['rdf:RDF']?.item ?? [];
  const itemsList = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

  for (const entry of itemsList) {
    if (!entry || typeof entry !== 'object') continue;
    const title = normalizeXmlText(entry.title).replace(/<[^>]+>/g, ' ').trim();
    if (!title || !matchesSearchTerm(title, term)) continue;

    const desc = normalizeXmlText(entry.description ?? entry.summary ?? entry.content)
      .replace(/<[^>]+>/g, ' ')
      .trim();
    const link = cleanHttpUrl(extractXmlLink(entry.link));
    if (!link) continue;

    const combinedText = `${title} ${desc}`;
    const dePorMatch = combinedText.match(
      /de\s+(R\$|BRL|US\$|USD|\$)\s*([\d.,]+)\s+(?:por|para)\s+(R\$|BRL|US\$|USD|\$)?\s*([\d.,]+)/i
    );

    let isUsd = false;
    let parsedPrice = Number.NaN;
    let originalPrice = Number.NaN;

    if (dePorMatch) {
      const currToken = dePorMatch[3] || dePorMatch[1] || '';
      isUsd = /^(US\$|USD|\$)$/i.test(currToken.trim());
      originalPrice = parsePriceString(dePorMatch[2] || '', isUsd);
      parsedPrice = parsePriceString(dePorMatch[4] || '', isUsd);
    } else {
      const priceMatch = combinedText.match(/(R\$|BRL|US\$|USD|\$)\s*([\d.,]+)/i);
      if (!priceMatch) continue;
      const currencyToken = priceMatch[1] || '';
      isUsd = /^(US\$|USD|\$)$/i.test(currencyToken.trim());
      parsedPrice = parsePriceString(priceMatch[2] || '', isUsd);
      originalPrice = parsedPrice;
    }

    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) continue;

    const pctMatch = combinedText.match(/(?:-|\b)(\d{1,2})\s*%\s*(?:off|desconto)?/i);
    let discount = pctMatch ? Number(pctMatch[1]) : 0;

    if (Number.isFinite(originalPrice) && originalPrice > parsedPrice) {
      discount = Math.round(((originalPrice - parsedPrice) / originalPrice) * 100);
    } else if (discount > 0 && discount < 100) {
      originalPrice = Number((parsedPrice / (1 - discount / 100)).toFixed(2));
    } else {
      originalPrice = parsedPrice;
    }

    const delivery = detectDeliveryType(title, storeName, desc);
    out.push({
      name: title.slice(0, 180),
      store: storeName,
      kind: 'RSS',
      delivery_type: delivery,
      item_type: deliveryTypeToItemType(delivery),
      currency: isUsd ? 'USD' : 'BRL',
      price: Number(parsedPrice.toFixed(2)),
      original_price: Number(originalPrice.toFixed(2)),
      discount: Math.max(0, Math.min(100, Math.round(discount))),
      url: link,
      relevance: scoreOfferRelevance(title, term),
      checked_at: new Date().toISOString()
    });
  }

  return out;
}

export async function rssSearch(
  term: string,
  extraFeeds: RssFeedConfig[] = []
): Promise<{ offers: Offer[]; errors: string[] }> {
  const out: Offer[] = [];
  const errors: string[] = [];

  let envFeeds: RssFeedConfig[] = [];
  try {
    const parsed = JSON.parse(process.env.RSS_FEEDS || '[]');
    if (Array.isArray(parsed)) envFeeds = parsed;
  } catch {
    envFeeds = [];
  }

  const feeds = [...envFeeds, ...extraFeeds].slice(0, 8);

  for (const feed of feeds) {
    const safeUrl = validateExternalFetchUrl(feed?.url);
    if (!safeUrl) {
      errors.push(`RSS bloqueado (URL inválida ou privada): ${String(feed?.url || '').slice(0, 80)}`);
      continue;
    }

    try {
      const { text: xml } = await fetchTextSafe(safeUrl, {
        maxBytes: 2 * 1024 * 1024,
        timeoutMs: 8_000,
        accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1',
        verifyDns: true
      });
      const storeName = (feed.name || 'Promobit / RSS').slice(0, 80);
      out.push(...parseRssXmlOffers(xml, term, storeName));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'erro de leitura';
      errors.push(`RSS (${feed.name || 'feed'}): ${msg}`);
    }
  }

  return { offers: out, errors };
}

export function normalizeOfferPricing(offer: Offer, usdToBrlRate: number | null = null): Offer {
  const price = Number.isFinite(Number(offer.price)) && Number(offer.price) > 0 ? Number(Number(offer.price).toFixed(2)) : 0;
  if (price <= 0) {
    return { ...offer, price: 0, original_price: 0, discount: 0 };
  }

  let originalPrice =
    Number.isFinite(Number(offer.original_price)) && Number(offer.original_price) > 0
      ? Number(Number(offer.original_price).toFixed(2))
      : price;

  let discount =
    Number.isFinite(Number(offer.discount)) && Number(offer.discount) > 0
      ? Math.min(100, Math.round(Number(offer.discount)))
      : 0;

  if (originalPrice < price) {
    originalPrice = price;
  }

  if (originalPrice > price) {
    discount = Math.max(0, Math.min(100, Math.round(((originalPrice - price) / originalPrice) * 100)));
  } else if (discount > 0 && discount < 100) {
    originalPrice = Number((price / (1 - discount / 100)).toFixed(2));
  } else {
    discount = 0;
  }

  const normalized: Offer = {
    ...offer,
    price,
    original_price: originalPrice,
    discount
  };

  if (offer.currency === 'USD' && usdToBrlRate && usdToBrlRate > 0) {
    normalized.price_brl_estimated = Math.round(Math.round(price * 100) * usdToBrlRate) / 100;
    normalized.original_price_brl_estimated = Math.round(Math.round(originalPrice * 100) * usdToBrlRate) / 100;
  }

  return normalized;
}

export function qualifies(item: MonitorItem, offer: Offer, usdToBrlRate: number | null = null): boolean {
  if (!Number.isFinite(offer.price) || offer.price <= 0) return false;

  const filterCurr = item.currency_filter || 'ALL';
  if (filterCurr !== 'ALL' && offer.currency !== filterCurr) return false;

  const hasRule = item.target_price !== null || item.min_discount !== null;
  if (!hasRule) return false;

  let priceOk = false;
  if (item.target_price !== null) {
    if (filterCurr === 'ALL') {
      if (offer.currency === 'BRL') {
        priceOk = offer.price <= item.target_price;
      } else if (offer.currency === 'USD' && usdToBrlRate && usdToBrlRate > 0) {
        priceOk = offer.price * usdToBrlRate <= item.target_price;
      }
    } else if (offer.currency === filterCurr) {
      priceOk = offer.price <= item.target_price;
    }
  }

  const discountOk = item.min_discount !== null && offer.discount >= item.min_discount;
  return priceOk || discountOk;
}

function buildQuickLink(store: string, term: string, category: Exclude<ProductCategory, 'Auto'>, reason: string): QuickLink | null {
  const q = encodeURIComponent(term);
  const slug = encodeURIComponent(term.trim().replace(/\s+/g, '-'));
  const map: Record<string, { name: string; url: string }> = {
    'Google Shopping': { name: `Buscar "${term}" no Google Shopping`, url: `https://www.google.com.br/search?tbm=shop&q=${q}` },
    'Mercado Livre': { name: `Buscar "${term}" no Mercado Livre`, url: `https://lista.mercadolivre.com.br/${slug}` },
    Amazon: { name: `Buscar "${term}" na Amazon Brasil`, url: `https://www.amazon.com.br/s?k=${q}` },
    'Magazine Luiza': { name: `Buscar "${term}" no Magalu`, url: `https://www.magazineluiza.com.br/busca/${slug}/` },
    'KaBuM!': { name: `Buscar "${term}" na KaBuM!`, url: `https://www.kabum.com.br/busca/${slug}` },
    Shopee: { name: `Buscar "${term}" na Shopee`, url: `https://shopee.com.br/search?keyword=${q}` },
    Buscapé: { name: `Comparar "${term}" no Buscapé`, url: `https://www.buscape.com.br/search?q=${q}` },
    'Sites de cupons': { name: `Promoções de "${term}" no Pelando`, url: `https://www.pelando.com.br/busca?q=${q}` },
    'Promobit (RSS)': { name: `Ofertas de "${term}" no Promobit`, url: `https://www.promobit.com.br/buscar/?q=${q}` },
    AllKeyShop: { name: `Comparar chaves de "${term}" no AllKeyShop`, url: `https://www.allkeyshop.com/blog/catalogue/search-${q}/` },
    Nuuvem: { name: `Buscar "${term}" na Nuuvem`, url: `https://www.nuuvem.com/br-pt/catalog/search/${q}` },
    'Epic Games': { name: `Buscar "${term}" na Epic Games`, url: `https://store.epicgames.com/pt-BR/browse?q=${q}&sortBy=relevancy` },
    GOG: { name: `Buscar "${term}" na GOG`, url: `https://www.gog.com/en/games?query=${q}` }
  };

  const entry = map[store];
  if (!entry) return null;
  return { name: entry.name, store, url: entry.url, category, reason };
}

export async function searchSources(
  term: string,
  sources: string[],
  extraFeeds: RssFeedConfig[] = [],
  currencyFilter: CurrencyFilter = 'ALL',
  category: ProductCategory = 'Auto',
  productUrl?: string,
  includeCoupons = false
): Promise<SearchResponse> {
  let offers: Offer[] = [];
  const quickLinks: QuickLink[] = [];
  const errors: string[] = [];
  const providersUsed: string[] = [];

  const trimmedTerm = term.trim();
  const directUrlCandidate = productUrl?.trim() || (/^https?:\/\//i.test(trimmedTerm) ? trimmedTerm : '');
  const detectedCategory = category === 'Auto' ? detectQueryCategory(trimmedTerm) : category;
  const isNonGameAuto = category === 'Auto' && detectedCategory !== 'Jogos';

  const ratePromise = getUsdToBrlRate();

  // 1. Extrator Universal de URL Direta (funciona para qualquer loja com JSON-LD / OpenGraph)
  if (directUrlCandidate) {
    providersUsed.push('URL Direta (JSON-LD)');
    try {
      const extracted = await extractOfferFromUrl(directUrlCandidate);
      if (extracted) {
        offers.push(extracted);
      } else {
        errors.push('URL Direta: não foi possível localizar preço estruturado (JSON-LD/OpenGraph) nesta página.');
      }
    } catch (err: unknown) {
      errors.push(`URL Direta: ${err instanceof Error ? err.message : 'erro ao consultar página'}`);
    }
  }

  // Se o usuário colou apenas uma URL como termo de busca, não pesquisa a URL como texto nas lojas
  const isUrlOnlySearch = /^https?:\/\//i.test(trimmedTerm);

  if (!isUrlOnlySearch) {
    const requestedSources =
      sources.length > 0
        ? sources
        : detectedCategory === 'Jogos'
          ? [...GAME_ONLY_SOURCES, ...UNIVERSAL_DEFAULT_SOURCES]
          : [...UNIVERSAL_DEFAULT_SOURCES];

    let effectiveSources = Array.from(new Set(requestedSources));
    if (isNonGameAuto) {
      const nonGameSelected = effectiveSources.filter((s) => !GAME_ONLY_SOURCES.has(s));
      effectiveSources = Array.from(new Set([...nonGameSelected, ...UNIVERSAL_DEFAULT_SOURCES]));
    }

    await Promise.all(
      effectiveSources.map(async (src) => {
        try {
          if (src === 'Steam') {
            providersUsed.push('Steam');
            offers.push(...(await steamSearch(trimmedTerm)));
          } else if (src === 'CheapShark (USD)' || src === 'CheapShark') {
            providersUsed.push('CheapShark');
            offers.push(...(await cheapsharkSearch(trimmedTerm)));
          } else if (src === 'Epic Games') {
            providersUsed.push('Epic Games');
            const epicDeals = await cheapsharkSearch(trimmedTerm, '25', 'Epic Games');
            if (epicDeals.length > 0) {
              offers.push(...epicDeals);
            } else if (detectedCategory === 'Jogos') {
              const ql = buildQuickLink('Epic Games', trimmedTerm, detectedCategory, 'Busca direta na loja');
              if (ql) quickLinks.push(ql);
            }
          } else if (src === 'GOG') {
            providersUsed.push('GOG');
            const gogDeals = await gogDirectSearch(trimmedTerm);
            if (gogDeals.length > 0) {
              offers.push(...gogDeals);
            } else if (detectedCategory === 'Jogos') {
              const ql = buildQuickLink('GOG', trimmedTerm, detectedCategory, 'Busca direta na loja');
              if (ql) quickLinks.push(ql);
            }
          } else if (src === 'Google Shopping') {
            const gs = await googleShoppingSearch(trimmedTerm);
            if (gs.configured) {
              providersUsed.push('Google Shopping API');
              offers.push(...gs.offers);
            }
            if (!gs.configured || gs.offers.length === 0) {
              const ql = buildQuickLink(
                'Google Shopping',
                trimmedTerm,
                detectedCategory,
                gs.configured ? 'Sem resultados na API' : 'Configure SERPAPI_API_KEY ou SEARCHAPI_KEY para preços automáticos'
              );
              if (ql) quickLinks.push(ql);
            }
          } else if (src === 'Buscapé') {
            providersUsed.push('Buscapé (Varejo BR)');
            const bcOffers = await buscapeSearch(trimmedTerm);
            if (bcOffers.length > 0) {
              offers.push(...bcOffers);
            } else {
              const ql = buildQuickLink('Buscapé', trimmedTerm, detectedCategory, 'Comparar preços no Buscapé');
              if (ql) quickLinks.push(ql);
            }
          } else if (src === 'Mercado Livre') {
            providersUsed.push('Mercado Livre');
            const mlOffers = await mercadoLivreSearch(trimmedTerm);
            if (mlOffers.length > 0) {
              offers.push(...mlOffers);
            } else {
              const ql = buildQuickLink(
                'Mercado Livre',
                trimmedTerm,
                detectedCategory,
                'Configure ML_ACCESS_TOKEN ou abra busca direta'
              );
              if (ql) quickLinks.push(ql);
            }
          } else if (src === 'Promobit (RSS)' || src === 'RSS' || src === 'Feeds RSS') {
            providersUsed.push('RSS');
            const rssRes = await rssSearch(trimmedTerm, extraFeeds);
            errors.push(...rssRes.errors);
            if (rssRes.offers.length > 0) {
              offers.push(...rssRes.offers);
            } else {
              const ql = buildQuickLink('Promobit (RSS)', trimmedTerm, detectedCategory, 'Comunidade de ofertas / adicione feeds RSS');
              if (ql) quickLinks.push(ql);
            }
          } else {
            const ql = buildQuickLink(src, trimmedTerm, detectedCategory, 'Busca direta na loja');
            if (ql) quickLinks.push(ql);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Erro na consulta';
          errors.push(`${src}: ${msg}`);
        }
      })
    );
  }

  const usdToBrlRate = await ratePromise;

  const seen = new Set<string>();
  offers = offers.filter((o) => {
    if (!Number.isFinite(o.price) || o.price <= 0) return false;
    if (!isUrlOnlySearch && o.kind !== 'URL Direta' && !matchesSearchTerm(o.name, trimmedTerm)) return false;
    if (!cleanHttpUrl(o.url)) return false;
    const key = `${o.store}|${o.currency}|${o.url}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  offers = offers.map((o) => normalizeOfferPricing(o, usdToBrlRate));

  if (currencyFilter === 'BRL' || currencyFilter === 'USD') {
    offers = offers.filter((o) => o.currency === currencyFilter);
  }

  if (includeCoupons) {
    providersUsed.push('Validador de Cupons');
    await attachValidatedCouponsToOffers(offers, isUrlOnlySearch ? (offers[0]?.name || '') : trimmedTerm, detectedCategory);
  }
  await enrichOffersWithPriceHistory(offers);

  offers.sort((a, b) => {
    const relA = a.relevance ?? 50;
    const relB = b.relevance ?? 50;
    if (Math.abs(relB - relA) >= 20) return relB - relA;
    const valA = a.currency === 'USD' && a.price_brl_estimated ? a.price_brl_estimated : a.price;
    const valB = b.currency === 'USD' && b.price_brl_estimated ? b.price_brl_estimated : b.price;
    return valA - valB;
  });

  return {
    offers,
    quick_links: quickLinks,
    errors,
    usd_to_brl_rate: usdToBrlRate,
    detected_category: detectedCategory,
    providers_used: Array.from(new Set(providersUsed)),
    coupons_checked: includeCoupons
  };
}
