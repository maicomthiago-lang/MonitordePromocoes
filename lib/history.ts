import { normalizeForSearch } from './relevance.js';
import { getStorageBackend, loadPriceHistory, savePriceHistory } from './storage.js';
import type { Offer, PriceInsight, PriceSnapshot } from './types.js';

export function buildHistoryKey(offer: Pick<Offer, 'name' | 'store' | 'currency'>): string {
  const normName = normalizeForSearch(offer.name).slice(0, 80);
  const normStore = normalizeForSearch(offer.store).slice(0, 40);
  return `${normStore}|${offer.currency}|${normName}`;
}

export function evaluatePriceInsight(offer: Pick<Offer, 'name' | 'store' | 'currency' | 'price'>, history: PriceSnapshot[]): PriceInsight {
  const key = buildHistoryKey(offer);
  const matching = history.filter((h) => h.key === key && Number.isFinite(h.price) && h.price > 0);

  if (matching.length === 0) {
    return {
      lowest_price: offer.price,
      average_price: offer.price,
      samples: 1,
      verdict: 'sem_historico',
      label: 'Primeiro registro de preço'
    };
  }

  const prices = matching.map((h) => h.price);
  const lowest = Math.min(...prices);
  const avg = prices.reduce((acc, p) => acc + p, 0) / prices.length;
  const roundedAvg = Number(avg.toFixed(2));
  const roundedLowest = Number(lowest.toFixed(2));

  if (offer.price <= lowest) {
    return {
      lowest_price: offer.price,
      average_price: roundedAvg,
      samples: matching.length + 1,
      verdict: 'menor_historico',
      label: 'Menor preço registrado'
    };
  }

  if (offer.price <= avg * 0.92) {
    const pctBelow = Math.round(((avg - offer.price) / avg) * 100);
    return {
      lowest_price: roundedLowest,
      average_price: roundedAvg,
      samples: matching.length + 1,
      verdict: 'abaixo_media',
      label: `${pctBelow}% abaixo da média histórica`
    };
  }

  if (offer.price >= avg * 1.08) {
    return {
      lowest_price: roundedLowest,
      average_price: roundedAvg,
      samples: matching.length + 1,
      verdict: 'acima_media',
      label: 'Acima da média histórica'
    };
  }

  return {
    lowest_price: roundedLowest,
    average_price: roundedAvg,
    samples: matching.length + 1,
    verdict: 'na_media',
    label: 'Na média histórica'
  };
}

/**
 * Anexa insights de histórico de preço às ofertas reais e grava novos snapshots
 * quando há backend de persistência configurado.
 */
export async function enrichOffersWithPriceHistory(offers: Offer[]): Promise<Offer[]> {
  const realOffers = offers.filter((o) => Number.isFinite(o.price) && o.price > 0);
  if (realOffers.length === 0) return offers;

  const backend = getStorageBackend();
  const history = backend !== 'none' ? await loadPriceHistory() : [];
  const now = new Date().toISOString();
  const newSnapshots: PriceSnapshot[] = [];

  for (const offer of realOffers) {
    offer.price_insight = evaluatePriceInsight(offer, history);

    if (backend !== 'none') {
      const key = buildHistoryKey(offer);
      const last = [...history].reverse().find((h) => h.key === key);
      const lastTime = last ? Date.parse(last.recorded_at) : 0;
      const shouldRecord = !last || last.price !== offer.price || Date.now() - lastTime > 6 * 3600_000;
      if (shouldRecord) {
        newSnapshots.push({
          key,
          name: offer.name.slice(0, 120),
          store: offer.store.slice(0, 60),
          currency: offer.currency,
          price: offer.price,
          recorded_at: now
        });
      }
    }
  }

  if (backend !== 'none' && newSnapshots.length > 0) {
    await savePriceHistory([...history, ...newSnapshots]).catch(() => {});
  }

  return offers;
}
