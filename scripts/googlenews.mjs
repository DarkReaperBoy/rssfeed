const DEFAULT_BASE = 'https://news.google.com';
const UA = 'Mozilla/5.0 (compatible; ghrss-fetcher/1.0; +https://github.com/DarkReaperBoy/rssfeed)';
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const BATCH_SIZE = 50;
const DEFAULT_CONCURRENCY = 4;

export const googleNewsBase = () =>
  String(process.env.GHRSS_GN_BASE || DEFAULT_BASE).replace(/\/+$/, '');

const googleNewsPath = (u) => {
  const s = String(u || '');
  const base = googleNewsBase();
  return s.startsWith(base + '/') ? s.slice(base.length) : null;
};

export const isGoogleNewsLink = (u) => {
  const p = googleNewsPath(u);
  return !!p && /\/articles\/[^/?#]+/i.test(p);
};

export const isGoogleNewsFeed = (u) => {
  const p = googleNewsPath(u);
  return !!p && /^\/rss\//i.test(p);
};

export const googleNewsToken = (u) => {
  const m = /\/articles\/([^/?#]+)/i.exec(String(u || ''));
  return m ? m[1] : null;
};

export function parseGoogleNewsPage(html) {
  const s = String(html || '');
  const sg = /data-n-a-sg="([^"]+)"/.exec(s)?.[1];
  const ts = /data-n-a-ts="([^"]+)"/.exec(s)?.[1];
  if (!sg || !ts || !/^\d+$/.test(ts)) return null;
  return { sg, ts: Number(ts) };
}

export function parseGoogleNewsDecodeResponse(text) {
  const s = String(text || '');
  const start = s.indexOf('[[');
  if (start < 0) return [];
  let rows;
  try { rows = JSON.parse(s.slice(start)); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row[0] !== 'wrb.fr' || row[1] !== 'Fbv4je') continue;
    if (typeof row[2] !== 'string') { out.push(null); continue; }
    try {
      const payload = JSON.parse(row[2]);
      out.push(Array.isArray(payload) && payload[0] === 'garturlres' && typeof payload[1] === 'string' ? payload[1] : null);
    } catch { out.push(null); }
  }
  return out;
}

const safeTarget = (u) =>
  (typeof u === 'string' && u.length <= 2048 && /^https?:\/\//i.test(u) ? u : null);

const decodeInner = (token, { sg, ts }) => JSON.stringify([
  'garturlreq',
  [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0],
  token,
  ts,
  sg,
]);

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), list.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function fetchPage(url, fetchImpl, timeoutMs) {
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_PAGE_BYTES) return null;
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

async function decodeChunk(entries, fetchImpl, timeoutMs) {
  const body = 'f.req=' + encodeURIComponent(JSON.stringify([entries.map((e) => ['Fbv4je', decodeInner(e.token, e)])]));
  try {
    const res = await fetchImpl(googleNewsBase() + '/_/DotsSplashUi/data/batchexecute', {
      method: 'POST',
      headers: {
        'User-Agent': UA,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        Accept: '*/*',
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const urls = parseGoogleNewsDecodeResponse(await res.text());
    return urls.length === entries.length ? urls : null;
  } catch {
    return null;
  }
}

export async function resolveGoogleNewsLinks(urls, {
  fetchImpl = fetch,
  concurrency = Number(process.env.GHRSS_GN_CONCURRENCY) || DEFAULT_CONCURRENCY,
  timeoutMs = 20000,
} = {}) {
  const list = [...new Set((Array.isArray(urls) ? urls : []).filter(isGoogleNewsLink))];
  const out = new Map();
  if (!list.length) return out;

  const pages = await mapLimit(list, concurrency, async (url) => {
    const token = googleNewsToken(url);
    if (!token) return null;
    const html = await fetchPage(url, fetchImpl, timeoutMs);
    const params = html ? parseGoogleNewsPage(html) : null;
    return params ? { url, token, ...params } : null;
  });

  const found = pages.filter(Boolean);
  for (let i = 0; i < found.length; i += BATCH_SIZE) {
    const chunk = found.slice(i, i + BATCH_SIZE);
    const decoded = await decodeChunk(chunk, fetchImpl, timeoutMs);
    if (!decoded) continue;
    for (let j = 0; j < chunk.length; j++) {
      const target = safeTarget(decoded[j]);
      if (target) out.set(chunk[j].url, target);
    }
  }
  return out;
}
