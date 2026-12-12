import { detectQueryCategory, matchesSearchTerm, normalizeForSearch } from '../relevance.js';
import { cleanHttpUrl, parsePriceString } from '../security.js';
import type { Coupon, Offer, ProductCategory } from '../types.js';
import { fetchJson } from './base.js';

export type CouponApiRecord = {
  code?: string | null;
  title?: string;
  store_name?: string | null;
  store_slug?: string | null;
  discount_percent?: number | null;
  discount_fixed?: number | null;
  expires_at?: string | null;
  expires_at_brt?: string | null;
  conditions?: string | null;
  source?: string;
  url?: string;
  source_url?: string;
};

const STORE_ALIAS_GROUPS: string[][] = [
  ['magazine luiza', 'magalu', 'magazineluiza'],
  ['mercado livre', 'mercadolivre', 'ml'],
  ['amazon', 'amazon brasil', 'amazon br'],
  ['kabum', 'ka bum', 'kabum!'],
  ['terabyte', 'terabyteshop', 'terabyte shop'],
  ['casas bahia', 'casasbahia'],
  ['fast shop', 'fastshop'],
  ['ponto', 'ponto frio', 'pontofrio'],
  ['netshoes'],
  ['centauro'],
  ['shopee', 'shopee brasil'],
  ['aliexpress', 'ali express'],
  ['drogasil', 'droga raia', 'raia drogasil'],
  ['carrefour'],
  ['nike', 'nike brasil'],
  ['adidas', 'adidas brasil']
];

export function normalizeStoreAlias(storeName: string): string {
  const norm = normalizeForSearch(storeName);
  for (const group of STORE_ALIAS_GROUPS) {
    if (group.some((alias) => norm === alias || norm.includes(alias) || alias.includes(norm))) {
      return group[0]!;
    }
  }
  return norm;
}

export function extractMinSpendFromText(text: string): number | null {
  const patterns = [
    /(?:acima\s+de|a\s+partir\s+de|m[ií]nim[oa]\s*(?:de)?|pedidos?\s+(?:de|acima\s+de)|compras?\s+(?:de|acima\s+de|a\s+partir\s+de))\s*(?:R\$|BRL)\s*([\d.,]+)/i
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1]) {
      const val = parsePriceString(m[1], false);
      if (Number.isFinite(val) && val > 0) return Number(val.toFixed(2));
    }
  }
  return null;
}

export function extractDiscountFromText(text: string): { percent: number | null; fixed: number | null } {
  const pctMatch = text.match(/\b(\d{1,2})\s*%\s*(?:off|de\s+desconto|desconto)?/i);
  const percent = pctMatch ? Number(pctMatch[1]) : null;

  const fixedMatch = text.match(/(?:R\$|BRL)\s*([\d.,]+)\s*(?:off|de\s+desconto|desconto)/i);
  const fixed = fixedMatch?.[1] ? parsePriceString(fixedMatch[1], false) : null;

  return {
    percent: percent && percent > 0 && percent <= 90 ? percent : null,
    fixed: fixed && Number.isFinite(fixed) && fixed > 0 ? Number(fixed.toFixed(2)) : null
  };
}

export function filterActiveStoreCoupons(
  records: CouponApiRecord[],
  storeName: string,
  now = Date.now()
): Coupon[] {
  const storeAlias = normalizeStoreAlias(storeName);
  return records.flatMap((item): Coupon[] => {
    if (!item.code || !item.store_name || !item.url || !item.source_url) return [];
    if (normalizeStoreAlias(item.store_name) !== storeAlias) return [];
    if (item.expires_at && Date.parse(item.expires_at) <= now) return [];
    const couponUrl = cleanHttpUrl(item.url);
    const sourceUrl = cleanHttpUrl(item.source_url);
    if (!couponUrl || !sourceUrl) return [];

    const fullText = `${item.title || ''} ${item.conditions || ''}`;
    const parsedDisc = extractDiscountFromText(fullText);
    const minSpend = extractMinSpendFromText(fullText);

    return [{
      code: item.code.slice(0, 80),
      title: String(item.title || 'Cupom da loja').slice(0, 180),
      store_name: item.store_name.slice(0, 80),
      discount_percent: item.discount_percent ?? parsedDisc.percent,
      discount_fixed: item.discount_fixed ?? parsedDisc.fixed,
      min_spend: minSpend,
      expires_at_brt: item.expires_at_brt,
      conditions: item.conditions ? item.conditions.slice(0, 280) : null,
      url: couponUrl,
      source_url: sourceUrl,
      source: item.source || 'fonte externa',
      status: 'Vigente na fonte; checkout não testado'
    }];
  });
}

const BROAD_CATEGORY_PATTERNS: Record<string, RegExp> = {
  jogos: /\b(jogos?|games?|videogames?)\b/,
  software: /\b(software|licencas?|programas?)\b/,
  hardware: /\b(hardware|componentes? de computador|pecas? de computador|informatica|pc gamer)\b/,
  eletronicos: /\b(eletronicos?|celulares?|smartphones?|notebooks?|tvs?|informatica)\b/,
  'casa e eletro': /\b(eletrodomesticos?|eletroportateis|cozinha|fritadeiras?|geladeiras?|lavadoras?)\b/,
  'moda e esporte': /\b(moda|calcados|tenis|esporte|roupas|acessorios)\b/,
  'saude e beleza': /\b(beleza|perfumaria|saude|cosmeticos|perfumes?)\b/,
  livros: /\b(livros?|leitura|papelaria)\b/
};

const BROAD_OFFER_PATTERN =
  /\b(todos os produtos|qualquer produto|site todo|todo o site|loja toda|toda a loja|toda linha|todas as categorias|primeira compra|primeiro pedido|em qualquer compra)\b/;

export function filterCouponsForProduct(
  coupons: Coupon[],
  productTerm: string,
  productCategory: Exclude<ProductCategory, 'Auto'> = detectQueryCategory(productTerm),
  offerPrice?: number
): Coupon[] {
  const normalizedTerm = normalizeForSearch(productTerm);
  if (!normalizedTerm) return [];
  const exclusions = /\b(?:exceto|nao valido para|nao se aplica a|exclui)\s+([a-z0-9 ]{1,80})/g;

  const validated: Coupon[] = [];

  for (const coupon of coupons) {
    const text = `${coupon.title} ${coupon.conditions || ''}`;
    const normalizedText = normalizeForSearch(text);

    // 1. Checar exclusões explícitas
    exclusions.lastIndex = 0;
    let excluded = false;
    let exclusion: RegExpExecArray | null;
    while ((exclusion = exclusions.exec(normalizedText)) !== null) {
      const excludedText = exclusion[1] || '';
      const categoryPattern = BROAD_CATEGORY_PATTERNS[normalizeForSearch(productCategory)];
      const excludedAlternatives = excludedText.split(/\s+(?:e|ou)\s+/);
      if (
        excludedAlternatives.some((scope) => matchesSearchTerm(productTerm, scope)) ||
        categoryPattern?.test(excludedText)
      ) {
        excluded = true;
        break;
      }
    }
    if (excluded) continue;

    // 2. Checar compatibilidade de escopo (produto, categoria ou loja toda)
    const categoryPattern = BROAD_CATEGORY_PATTERNS[normalizeForSearch(productCategory)];
    const scopeOk =
      matchesSearchTerm(text, productTerm) ||
      BROAD_OFFER_PATTERN.test(normalizedText) ||
      Boolean(categoryPattern?.test(normalizedText));
    if (!scopeOk) continue;

    // 3. Validar valor mínimo de compra contra o preço do produto (quando informado)
    const minSpend = coupon.min_spend ?? extractMinSpendFromText(text);
    if (minSpend && offerPrice && offerPrice > 0 && offerPrice < minSpend) {
      continue;
    }

    // 4. Calcular preço final estimado com cupom aplicado
    let estimatedSavings: number | null = null;
    let estimatedPriceWithCoupon: number | null = null;

    if (offerPrice && offerPrice > 0) {
      if (coupon.discount_percent && coupon.discount_percent > 0 && coupon.discount_percent <= 90) {
        estimatedSavings = Number(((offerPrice * coupon.discount_percent) / 100).toFixed(2));
      } else if (coupon.discount_fixed && coupon.discount_fixed > 0 && coupon.discount_fixed < offerPrice) {
        estimatedSavings = Number(coupon.discount_fixed.toFixed(2));
      }

      if (estimatedSavings && estimatedSavings > 0) {
        estimatedPriceWithCoupon = Number(Math.max(0.01, offerPrice - estimatedSavings).toFixed(2));
      }
    }

    const checks = ['loja', 'vigência', 'categoria/regras'];
    if (minSpend && offerPrice && offerPrice >= minSpend) {
      checks.push(`mínimo R$ ${minSpend.toFixed(2)}`);
    }

    validated.push({
      ...coupon,
      min_spend: minSpend,
      estimated_savings: estimatedSavings,
      estimated_price_with_coupon: estimatedPriceWithCoupon,
      validated_for_product: true,
      validation_summary: `Validado no produto (${checks.join(', ')} OK)`,
      status: 'Validado pelas regras do produto; confirmação final no checkout'
    });
  }

  // Ordenar: cupons com maior economia estimada primeiro
  validated.sort((a, b) => (b.estimated_savings ?? 0) - (a.estimated_savings ?? 0));
  return validated;
}

const couponStoreCache = new Map<string, { coupons: Coupon[]; expiresAt: number }>();
let catalogCache: { records: CouponApiRecord[]; expiresAt: number } | null = null;

async function fetchGlobalCouponCatalog(): Promise<CouponApiRecord[]> {
  const now = Date.now();
  if (catalogCache && catalogCache.expiresAt > now) return catalogCache.records;

  try {
    const response = await fetchJson<{ data?: CouponApiRecord[] }>(
      'https://cupomdescontos.com/api/coupons?limit=200',
      7_000
    );
    const records = Array.isArray(response.data) ? response.data : [];
    catalogCache = { records, expiresAt: now + 10 * 60_000 };
    return records;
  } catch {
    return [];
  }
}

export async function findStoreCoupons(storeName: string): Promise<Coupon[]> {
  const key = normalizeStoreAlias(storeName);
  const cached = couponStoreCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.coupons;

  const now = Date.now();
  const collected: CouponApiRecord[] = [];

  try {
    const endpoint = new URL('https://cupomdescontos.com/api/coupons');
    endpoint.searchParams.set('q', storeName.slice(0, 60));
    endpoint.searchParams.set('limit', '30');
    const response = await fetchJson<{ data?: CouponApiRecord[] }>(endpoint.toString(), 6_000);
    if (Array.isArray(response.data)) collected.push(...response.data);
  } catch {
    // Fallback para catálogo global abaixo
  }

  if (collected.length === 0) {
    const globalRecords = await fetchGlobalCouponCatalog();
    collected.push(...globalRecords);
  }

  const dedup = new Map<string, Coupon>();
  for (const c of filterActiveStoreCoupons(collected, storeName, now)) {
    const dk = `${c.code.toUpperCase()}|${normalizeStoreAlias(c.store_name)}`;
    if (!dedup.has(dk)) dedup.set(dk, c);
  }

  const coupons = Array.from(dedup.values());
  couponStoreCache.set(key, { coupons, expiresAt: now + 10 * 60_000 });
  return coupons;
}

export async function attachValidatedCouponsToOffers(
  offers: Offer[],
  productTerm: string,
  productCategory: Exclude<ProductCategory, 'Auto'>
): Promise<void> {
  const storeNames = Array.from(new Set(offers.filter((o) => o.price > 0).map((o) => o.store))).slice(0, 8);
  const couponsByStore = new Map<string, Coupon[]>();

  await Promise.all(
    storeNames.map(async (store) => {
      couponsByStore.set(store, await findStoreCoupons(store));
    })
  );

  for (const offer of offers) {
    const storeCoupons = couponsByStore.get(offer.store);
    if (!storeCoupons?.length) continue;
    const validated = filterCouponsForProduct(storeCoupons, productTerm, productCategory, offer.price);
    if (validated.length > 0) {
      offer.coupons = validated.slice(0, 4);
    }
  }
}
