import { validateExternalFetchUrl, validateExternalFetchUrlWithDns } from '../security.js';

export async function fetchJson<T>(
  url: string,
  timeoutMs = 10_000,
  extraHeaders: Record<string, string> = {}
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'PromoMonitor/6.0 (Universal Price Monitor)',
        Accept: 'application/json',
        ...extraHeaders
      },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTextSafe(
  rawUrl: string,
  options: {
    maxBytes?: number;
    timeoutMs?: number;
    accept?: string;
    verifyDns?: boolean;
  } = {}
): Promise<{ text: string; finalUrl: string }> {
  const maxBytes = options.maxBytes ?? 1_500_000;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const verifyDns = options.verifyDns ?? true;

  const safeUrl = verifyDns
    ? await validateExternalFetchUrlWithDns(rawUrl)
    : validateExternalFetchUrl(rawUrl);

  if (!safeUrl) {
    throw new Error('URL bloqueada por política de segurança SSRF');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(safeUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; PromoMonitor/6.0; +https://github.com/monitordepromocoes)',
        Accept: options.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7'
      },
      redirect: 'follow',
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const finalUrl = res.url || safeUrl;
    const finalSafe = verifyDns
      ? await validateExternalFetchUrlWithDns(finalUrl)
      : validateExternalFetchUrl(finalUrl);
    if (!finalSafe) {
      throw new Error('Redirecionamento bloqueado por política de segurança SSRF');
    }

    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > maxBytes) {
      throw new Error(`Resposta excede o limite máximo permitido (${Math.round(maxBytes / 1024)} KB)`);
    }

    const reader = res.body?.getReader();
    if (!reader) {
      const text = await res.text();
      return { text: text.slice(0, maxBytes), finalUrl: finalSafe };
    }

    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > maxBytes) {
          controller.abort();
          throw new Error(`Resposta excede o limite máximo permitido (${Math.round(maxBytes / 1024)} KB)`);
        }
        chunks.push(value);
      }
    }

    const combined = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { text: new TextDecoder('utf-8').decode(combined), finalUrl: finalSafe };
  } finally {
    clearTimeout(timer);
  }
}
