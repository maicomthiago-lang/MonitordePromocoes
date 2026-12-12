import { deliveryTypeToItemType, detectDeliveryType } from '../classifier.js';
import { scoreOfferRelevance } from '../relevance.js';
import { cleanHttpUrl, parsePriceString } from '../security.js';
import type { CurrencyCode, Offer } from '../types.js';
import { fetchTextSafe } from './base.js';

function storeNameFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, '');
    const base = host.split('.')[0] || host;
    const known: Record<string, string> = {
      amazon: 'Amazon',
      mercadolivre: 'Mercado Livre',
      produto: 'Mercado Livre',
      kabum: 'KaBuM!',
      magazineluiza: 'Magazine Luiza',
      magalu: 'Magazine Luiza',
      casasbahia: 'Casas Bahia',
      extra: 'Extra',
      pontofrio: 'Ponto',
      fastshop: 'Fast Shop',
      americanas: 'Americanas',
      submarino: 'Submarino',
      shopee: 'Shopee',
      aliexpress: 'AliExpress',
      netshoes: 'Netshoes',
      centauro: 'Centauro',
      nike: 'Nike',
      adidas: 'Adidas',
      pichau: 'Pichau',
      terabyteshop: 'TerabyteShop',
      carrefour: 'Carrefour',
      kalunga: 'Kalunga',
      drogaraia: 'Droga Raia',
      drogasil: 'Drogasil',
      sephora: 'Sephora',
      beleza: 'Beleza na Web',
      nuuvem: 'Nuuvem'
    };
    return known[base.toLowerCase()] || base.charAt(0).toUpperCase() + base.slice(1);
  } catch {
    return 'Loja Online';
  }
}

function normalizeCurrency(raw: unknown): CurrencyCode {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'USD' || s === 'US$' || s === '$') return 'USD';
  return 'BRL';
}

function collectProductNodes(node: unknown, out: Array<Record<string, any>>): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectProductNodes(item, out);
    return;
  }
  const obj = node as Record<string, any>;
  const rawType = obj['@type'];
  const types = Array.isArray(rawType) ? rawType : rawType ? [rawType] : [];
  if (types.some((t) => typeof t === 'string' && /Product|Offer|Book|SoftwareApplication/i.test(t))) {
    out.push(obj);
  }
  if (Array.isArray(obj['@graph'])) {
    collectProductNodes(obj['@graph'], out);
  }
}

function extractOfferFromJsonLdNode(node: Record<string, any>, pageUrl: string, fallbackTitle: string): Offer | null {
  const offersField = node.offers;
  const offerCandidates = Array.isArray(offersField)
    ? offersField
    : offersField
      ? [offersField]
      : [node];

  let bestPrice = Number.NaN;
  let originalPrice = Number.NaN;
  let currency: CurrencyCode = 'BRL';
  let seller = '';

  for (const cand of offerCandidates) {
    if (!cand || typeof cand !== 'object') continue;
    const curr = normalizeCurrency(cand.priceCurrency || node.priceCurrency);
    const isUsd = curr === 'USD';
    const rawPrice = cand.price ?? cand.lowPrice ?? cand.priceSpecification?.price;
    const parsed = parsePriceString(String(rawPrice ?? ''), isUsd);
    if (Number.isFinite(parsed) && parsed > 0) {
      if (!Number.isFinite(bestPrice) || parsed < bestPrice) {
        bestPrice = parsed;
        currency = curr;
        const high = parsePriceString(String(cand.highPrice ?? cand.priceSpecification?.maxPrice ?? ''), isUsd);
        if (Number.isFinite(high) && high > parsed) {
          originalPrice = high;
        }
        if (typeof cand.seller?.name === 'string') {
          seller = cand.seller.name.trim().slice(0, 80);
        }
      }
    }
  }

  if (!Number.isFinite(bestPrice) || bestPrice <= 0) return null;

  const title = String(node.name || fallbackTitle || 'Produto').replace(/\s+/g, ' ').trim().slice(0, 180);
  const store = storeNameFromUrl(pageUrl);
  const delivery = detectDeliveryType(title, store);
  const imageField = Array.isArray(node.image) ? node.image[0] : node.image;
  const thumb = cleanHttpUrl(typeof imageField === 'string' ? imageField : imageField?.url);
  const orig = Number.isFinite(originalPrice) && originalPrice > bestPrice ? originalPrice : bestPrice;
  const discount = orig > bestPrice ? Math.round(((orig - bestPrice) / orig) * 100) : 0;

  return {
    name: title,
    store,
    kind: 'URL Direta',
    delivery_type: delivery,
    item_type: deliveryTypeToItemType(delivery),
    currency,
    price: Number(bestPrice.toFixed(2)),
    original_price: Number(orig.toFixed(2)),
    discount,
    url: cleanHttpUrl(pageUrl),
    thumb: thumb || undefined,
    seller: seller || undefined,
    checked_at: new Date().toISOString()
  };
}

function extractMetaContent(html: string, attrName: string, attrVal: string): string {
  const re1 = new RegExp(
    `<meta[^>]+${attrName}=["']${attrVal}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const m1 = html.match(re1);
  if (m1?.[1]) return m1[1].trim();

  const re2 = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${attrVal}["']`,
    'i'
  );
  const m2 = html.match(re2);
  return m2?.[1]?.trim() || '';
}

/**
 * Extrai dados reais de produto a partir de HTML de qualquer loja (JSON-LD Schema.org + OpenGraph).
 */
export function extractOfferFromHtml(html: string, pageUrl: string, searchTerm?: string): Offer | null {
  const titleTag = (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim();
  const ogTitle = extractMetaContent(html, 'property', 'og:title');
  const fallbackTitle = ogTitle || titleTag || 'Produto';

  // 1. Prioridade: Schema.org JSON-LD (<script type="application/ld+json">)
  const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = ldRegex.exec(html)) !== null) {
    const rawJson = (match[1] || '').trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      const nodes: Array<Record<string, any>> = [];
      collectProductNodes(parsed, nodes);
      for (const node of nodes) {
        const offer = extractOfferFromJsonLdNode(node, pageUrl, fallbackTitle);
        if (offer) {
          if (searchTerm) {
            offer.relevance = scoreOfferRelevance(offer.name, searchTerm);
          }
          return offer;
        }
      }
    } catch {
      // Ignora bloco JSON-LD malformado
    }
  }

  // 2. Fallback: Meta tags OpenGraph / Product / Microdata
  const metaPrice =
    extractMetaContent(html, 'property', 'product:price:amount') ||
    extractMetaContent(html, 'property', 'og:price:amount') ||
    extractMetaContent(html, 'itemprop', 'price');

  if (metaPrice) {
    const metaCurr =
      extractMetaContent(html, 'property', 'product:price:currency') ||
      extractMetaContent(html, 'property', 'og:price:currency') ||
      extractMetaContent(html, 'itemprop', 'priceCurrency') ||
      'BRL';
    const currency = normalizeCurrency(metaCurr);
    const price = parsePriceString(metaPrice, currency === 'USD');
    if (Number.isFinite(price) && price > 0) {
      const store = storeNameFromUrl(pageUrl);
      const delivery = detectDeliveryType(fallbackTitle, store);
      const thumb = cleanHttpUrl(extractMetaContent(html, 'property', 'og:image'));
      const offer: Offer = {
        name: fallbackTitle.slice(0, 180),
        store,
        kind: 'URL Direta',
        delivery_type: delivery,
        item_type: deliveryTypeToItemType(delivery),
        currency,
        price: Number(price.toFixed(2)),
        original_price: Number(price.toFixed(2)),
        discount: 0,
        url: cleanHttpUrl(pageUrl),
        thumb: thumb || undefined,
        checked_at: new Date().toISOString()
      };
      if (searchTerm) {
        offer.relevance = scoreOfferRelevance(offer.name, searchTerm);
      }
      return offer;
    }
  }

  return null;
}

export async function extractOfferFromUrl(rawUrl: string, searchTerm?: string): Promise<Offer | null> {
  const { text, finalUrl } = await fetchTextSafe(rawUrl, {
    maxBytes: 1_500_000,
    timeoutMs: 8_000,
    verifyDns: true
  });
  return extractOfferFromHtml(text, finalUrl, searchTerm);
}
