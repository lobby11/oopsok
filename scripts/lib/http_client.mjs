/**
 * Shared HTTP Fetch Utility with Retry, 429 Backoff, and Structured Error Reasons.
 * Reusable across all ROON platform scrapers.
 */

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
};

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fetch a URL with timeout, 429 Retry-After / exponential backoff, and explicit error reason codes.
 * @param {string} url
 * @param {object} [opts]
 * @returns {Promise<{ ok: boolean, status: number, text: string, errorReason: string | null }>}
 */
export async function fetchWithRetry(url, opts = {}) {
  const {
    timeoutMs = 15000,
    retries = 2,
    retryBaseMs = 1200,
    headers = {}
  } = opts;

  const mergedHeaders = { ...DEFAULT_HEADERS, ...headers };
  let lastStatus = 0;
  let lastReason = 'network_error';

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: mergedHeaders,
        signal: AbortSignal.timeout(timeoutMs)
      });
      lastStatus = res.status;

      if (res.ok) {
        const text = await res.text();
        return { ok: true, status: res.status, text, errorReason: null };
      }

      lastReason = `http_${res.status}`;
      const isRetryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
      if (!isRetryable || attempt === retries) {
        return { ok: false, status: res.status, text: '', errorReason: lastReason };
      }

      const retryAfterRaw = res.headers.get('retry-after');
      const retryAfterSec = retryAfterRaw ? parseInt(retryAfterRaw, 10) : NaN;
      const jitter = Math.floor(Math.random() * 400);
      const waitMs = !isNaN(retryAfterSec)
        ? Math.min(Math.max(retryAfterSec * 1000, 500), 10000)
        : retryBaseMs * (2 ** attempt) + jitter;
      await sleep(waitMs);
    } catch (err) {
      const msg = String(err?.name || err?.message || '').toLowerCase();
      lastReason = msg.includes('timeout') || msg.includes('abort') ? 'timeout' : 'network_error';
      if (attempt === retries) {
        return { ok: false, status: lastStatus, text: '', errorReason: lastReason };
      }
      const jitter = Math.floor(Math.random() * 400);
      await sleep(retryBaseMs * (2 ** attempt) + jitter);
    }
  }

  return { ok: false, status: lastStatus, text: '', errorReason: lastReason };
}
