import { deliveryTypeToItemType, detectDeliveryType } from '../classifier.js';
import { matchesSearchTerm, scoreOfferRelevance } from '../relevance.js';
import { cleanHttpUrl } from '../security.js';
import type { Offer } from '../types.js';
import { fetchTextSafe } from './base.js';

interface BuscapeHit {
  name?: string;
  shortName?: string;
  price?: number;
  loweringPercentage?: number;
  image?: string;
  url?: string;
  installments?: {
    amount_months?: number;
    price?: number;
    total_value?: number;
  };
  bestOffer?: {
    id?: string;
    merchantName?: string;
  };
  merchants?: Array<{ id?: string; name?: string }>;
}

/**
 * Extrai ofertas reais (preço atual, preço original, desconto e loja) do HTML
 * de resultados do Buscapé (__NEXT_DATA__ -> initialReduxState.hits.hits).
 */
export function parseBuscapeHtml(html: string, term: string): Offer[] {
  const nextMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!nextMatch?.[1]) return [];

  let parsed: Record<string, any>;
  try {
    parsed = JSON.parse(nextMatch[1]) as Record<string, any>;
  } catch {
    return [];
  }

  const hits: BuscapeHit[] = parsed?.props?.initialReduxState?.hits?.hits ?? [];
  if (!Array.isArray(hits)) return [];

  const out: Offer[] = [];

  for (const hit of hits.slice(0, 20)) {
    const title = String(hit.name || hit.shortName || '').replace(/\s+/g, ' ').trim();
    if (!title || !matchesSearchTerm(title, term)) continue;

    const price = Number(hit.price ?? 0);
    if (!Number.isFinite(price) || price <= 0) continue;

    const loweringPct = Number(hit.loweringPercentage ?? 0);
    const installmentTotal = Number(hit.installments?.total_value ?? 0);

    let originalPrice = price;
    let discount = 0;

    if (Number.isFinite(loweringPct) && loweringPct > 0 && loweringPct < 95) {
      originalPrice = Number((price / (1 - loweringPct / 100)).toFixed(2));
      discount = Math.round(loweringPct);
    } else if (Number.isFinite(installmentTotal) && installmentTotal > price * 1.01) {
      originalPrice = Number(installmentTotal.toFixed(2));
      discount = Math.round(((originalPrice - price) / originalPrice) * 100);
    }

    const store = String(
      hit.bestOffer?.merchantName || hit.merchants?.[0]?.name || 'Buscapé'
    )
      .trim()
      .slice(0, 80);

    const rawUrl = hit.url
      ? hit.url.startsWith('http')
        ? hit.url
        : `https://www.buscape.com.br${hit.url.startsWith('/') ? '' : '/'}${hit.url}`
      : `https://www.buscape.com.br/search?q=${encodeURIComponent(term)}`;

    const safeUrl = cleanHttpUrl(rawUrl);
    if (!safeUrl) continue;

    const delivery = detectDeliveryType(title, store);
    const installmentInfo =
      hit.installments?.amount_months && hit.installments?.price
        ? `ou ${hit.installments.amount_months}x de R$ ${Number(hit.installments.price).toFixed(2)}`
        : undefined;

    out.push({
      name: title.slice(0, 180),
      store,
      kind: 'Comparador / Loja',
      delivery_type: delivery,
      item_type: deliveryTypeToItemType(delivery),
      currency: 'BRL',
      price: Number(price.toFixed(2)),
      original_price: Number(originalPrice.toFixed(2)),
      discount: Math.max(0, Math.min(99, discount)),
      url: safeUrl,
      thumb: cleanHttpUrl(hit.image) || undefined,
      shipping_info: installmentInfo,
      relevance: scoreOfferRelevance(title, term),
      checked_at: new Date().toISOString()
    });
  }

  return out;
}

export async function buscapeSearch(term: string): Promise<Offer[]> {
  const url = `https://www.buscape.com.br/search?q=${encodeURIComponent(term)}`;
  const { text } = await fetchTextSafe(url, {
    maxBytes: 1_500_000,
    timeoutMs: 9_000,
    verifyDns: true
  });
  return parseBuscapeHtml(text, term);
}
