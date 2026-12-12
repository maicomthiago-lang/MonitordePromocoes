import { deliveryTypeToItemType, detectDeliveryType } from '../classifier.js';
import { matchesSearchTerm, scoreOfferRelevance } from '../relevance.js';
import { cleanHttpUrl, parsePriceString } from '../security.js';
import type { Offer } from '../types.js';
import { fetchJson } from './base.js';

interface ShoppingResultItem {
  title?: string;
  source?: string;
  seller?: string;
  link?: string;
  product_link?: string;
  extracted_price?: number;
  price?: string;
  extracted_old_price?: number;
  old_price?: string;
  thumbnail?: string;
  delivery?: string;
}

/**
 * Pesquisa universal no Google Shopping Brasil via SerpApi (SERPAPI_API_KEY)
 * ou SearchAPI (SEARCHAPI_KEY), cobrindo qualquer categoria de produto no varejo.
 */
export async function googleShoppingSearch(term: string): Promise<{ offers: Offer[]; configured: boolean }> {
  const serpApiKey = (process.env.SERPAPI_API_KEY || '').trim();
  const searchApiKey = (process.env.SEARCHAPI_KEY || '').trim();

  if (!serpApiKey && !searchApiKey) {
    return { offers: [], configured: false };
  }

  let endpoint: string;
  if (serpApiKey) {
    const u = new URL('https://serpapi.com/search.json');
    u.searchParams.set('engine', 'google_shopping');
    u.searchParams.set('q', term);
    u.searchParams.set('gl', 'br');
    u.searchParams.set('hl', 'pt');
    u.searchParams.set('api_key', serpApiKey);
    endpoint = u.toString();
  } else {
    const u = new URL('https://www.searchapi.io/api/v1/search');
    u.searchParams.set('engine', 'google_shopping');
    u.searchParams.set('q', term);
    u.searchParams.set('gl', 'br');
    u.searchParams.set('hl', 'pt');
    u.searchParams.set('api_key', searchApiKey);
    endpoint = u.toString();
  }

  const data = await fetchJson<{ shopping_results?: ShoppingResultItem[] }>(endpoint, 10_000);
  const rawItems = Array.isArray(data.shopping_results) ? data.shopping_results : [];
  const offers: Offer[] = [];

  for (const item of rawItems.slice(0, 15)) {
    const title = String(item.title || '').trim();
    if (!title || !matchesSearchTerm(title, term)) continue;

    const url = cleanHttpUrl(item.link || item.product_link);
    if (!url) continue;

    const price =
      typeof item.extracted_price === 'number' && Number.isFinite(item.extracted_price)
        ? item.extracted_price
        : parsePriceString(String(item.price || ''), false);
    if (!Number.isFinite(price) || price <= 0) continue;

    const oldPrice =
      typeof item.extracted_old_price === 'number' && Number.isFinite(item.extracted_old_price)
        ? item.extracted_old_price
        : parsePriceString(String(item.old_price || ''), false);

    const orig = Number.isFinite(oldPrice) && oldPrice > price ? oldPrice : price;
    const discount = orig > price ? Math.round(((orig - price) / orig) * 100) : 0;
    const store = String(item.source || item.seller || 'Google Shopping').slice(0, 80);
    const delivery = detectDeliveryType(title, store);

    offers.push({
      name: title.slice(0, 180),
      store,
      kind: 'Google Shopping',
      delivery_type: delivery,
      item_type: deliveryTypeToItemType(delivery),
      currency: 'BRL',
      price: Number(price.toFixed(2)),
      original_price: Number(orig.toFixed(2)),
      discount,
      url,
      thumb: cleanHttpUrl(item.thumbnail) || undefined,
      seller: item.seller ? String(item.seller).slice(0, 80) : undefined,
      shipping_info: item.delivery ? String(item.delivery).slice(0, 80) : undefined,
      relevance: scoreOfferRelevance(title, term),
      checked_at: new Date().toISOString()
    });
  }

  return { offers, configured: true };
}
