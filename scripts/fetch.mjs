import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Parser from 'rss-parser';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import sanitizeHtml from 'sanitize-html';
import { chanThreadsFromCatalog, chanThreadPasses, chanThreadToArticle } from './4chan.mjs';
import { hnHitToArticle, hnFeedOptions, hnFetchAllPages, hnPassesThresholds } from './hackernews.mjs';
import { isTelegramFeed, tgChannelOf, tgFetchChannel, tgArticleId, tgMessageToArticle, TG_DEFAULT_MAX_PAGES, TG_FRESH_MAX_PAGES, TG_FRESH_MONTH_MS } from './telegram.mjs';
import { isGoogleNewsFeed, isGoogleNewsLink, resolveGoogleNewsLinks } from './googlenews.mjs';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
const FEEDS_DIR = path.join(DATA_DIR, 'feeds');
const UA = 'Mozilla/5.0 (compatible; ghrss-fetcher/1.0; +https://github.com/DarkReaperBoy/rssfeed)';
const TEXT_EXTRACT_BUDGET = 20;
const TEXT_EXTRACT_MIN_LEN = 400;
const DEFAULT_RETENTION_DAYS = 60; 
const FETCH_CONCURRENCY = 5;       
const parser = new Parser({
  headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8' },
  customFields: { item: [['media:group', 'mediaGroup'], ['media:content', 'mediaContent', { keepArray: true }], ['media:thumbnail', 'mediaThumbnail'], ['enclosure', 'enclosures', { keepArray: true }]] },
});
const sanitizeOpts = {
  allowedTags: [...new Set(sanitizeHtml.defaults.allowedTags.concat([
    'img', 'h1', 'h2', 'figure', 'figcaption', 'picture', 'source', 'video', 'audio', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'br', 'blockquote', 'pre', 'code', 'iframe', 'span',
  ]))],
  allowedAttributes: {
    ...sanitizeHtml.defaults.allowedAttributes,
    a: ['href', 'title', 'rel', 'target'],
    img: ['src', 'srcset', 'alt', 'title', 'width', 'height', 'loading', 'decoding', 'referrerpolicy'],
    source: ['src', 'type', 'srcset'],
    video: ['src', 'controls', 'width', 'height', 'poster', 'preload', 'autoplay', 'loop', 'muted', 'playsinline'],
    audio: ['src', 'controls', 'preload'],
    iframe: ['src', 'width', 'height', 'frameborder', 'allow', 'allowfullscreen', 'loading', 'title'],
    div: ['data-blocked-embed'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'], iframe: ['https'], video: ['https'], audio: ['https'] },
  allowProtocolRelative: false,
  transformTags: {
    a: (tag, attrs) => ({
      tagName: 'a',
      attribs: { ...attrs, rel: 'noopener noreferrer', target: '_blank' },
    }),
    img: (tag, attrs) => ({
      tagName: 'img',
      attribs: { ...attrs, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' },
    }),
    iframe: (tag, attrs) => {
      const src = attrs.src || '';
      const ok = /^https:\/\/(www\.)?(youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/|w\.soundcloud\.com\/player\/)/.test(src);
      return ok ? { tagName: 'iframe', attribs: attrs } : { tagName: 'div', attribs: { 'data-blocked-embed': src } };
    },
  },
};
export const sanitize = (html) => sanitizeHtml(html || '', sanitizeOpts);
export const stripTags = (html) =>
  (html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|blockquote)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => { try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ' '; } })
    .replace(/&#(\d+);/g, (m, dec) => { try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ' '; } })
    .replace(/&mdash;/gi, '\u2014').replace(/&ndash;/gi, '\u2013').replace(/&hellip;/gi, '\u2026')
    .replace(/&rsquo;|&lsquo;/gi, "'").replace(/&rdquo;|&ldquo;/gi, '"').replace(/&middot;/gi, '\u00b7')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
export const stableId = (key) => sha1(String(key)).slice(0, 16);
const isYouTubeFeed = (url) => /(?:^https?:\/\/)(?:www\.)?youtube\.com\/feeds\//i.test(url || '');
export function isShortItem(link, title, content) {
  if (/\/shorts\//i.test(link || '')) return true;
  return /(^|[\s>([\]])#shorts?(?![\w])/i.test(`${title || ''} ${stripTags(content || '')}`);
}
export function compileMatcherSrv(v) {
  const s = String(v);
  const m = s.match(/^\/(.+)\/([a-z]*)$/);
  if (m) {
    let flags = (m[2] || '').replace(/g/g, '');
    if (!flags.includes('i')) flags += 'i';
    try { const re = new RegExp(m[1], flags); return (hay) => re.test(String(hay || '')); }
    catch { return () => false; }
  }
  const lc = s.toLowerCase();
  return (hay) => String(hay || '').toLowerCase().includes(lc);
}
export function compileBlockSrv(block) {
  const out = {};
  for (const [field, norm] of [['title', 'title'], ['content', 'content'], ['subject', 'subject'], ['capcode', 'capcode'], ['author', 'author'], ['authors', 'author'], ['link', 'link'], ['links', 'link']]) {
    const arr = block?.[field];
    if (Array.isArray(arr) && arr.length) {
      if (!out[norm]) out[norm] = [];
      out[norm].push(...arr.map(compileMatcherSrv));
    }
  }
  return Object.keys(out).length ? out : null;
}
function blockHay(a, field) {
  if (field === 'title') return a.title || '';
  if (field === 'content') return stripTags(a.content || '') + ' ' + (a.summary || '');
  if (field === 'subject') return a.subject || '';
  if (field === 'capcode') return a.capcode || '';
  if (field === 'author') return a.author || '';
  return a.link || '';
}
function blockMatchesSrv(block, a) {
  for (const [field, matchers] of Object.entries(block)) {
    if (!matchers.some((fn) => fn(blockHay(a, field)))) return false; 
  }
  return true;
}
const asBlockArr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
export function compileBlockArrSrv(v) {
  if (!v) return null;
  const blocks = asBlockArr(v).map(compileBlockSrv).filter(Boolean);
  return blocks.length ? blocks : null;
}
export function feedFilterDrop(a, blocks) {
  if (!blocks) return false;
  if (asBlockArr(blocks.exclude).some((b) => blockMatchesSrv(b, a))) return true;
  const inc = asBlockArr(blocks.include);
  if (inc.length && !inc.some((b) => blockMatchesSrv(b, a))) return true;
  return false;
}
function compileFeedFilter(feed) {
  if (!feed?.filter || typeof feed.filter !== 'object') return null;
  const blocks = { include: compileBlockArrSrv(feed.filter.include), exclude: compileBlockArrSrv(feed.filter.exclude) };
  return (blocks.include || blocks.exclude) ? blocks : null;
}
export function compileConfigFilters(filters) {
  return (Array.isArray(filters) ? filters : []).filter((f) => f && f.enabled !== false).map((f) => {
    const scope = Array.isArray(f.feeds) && f.feeds.length ? new Set(f.feeds.map(String)) : null;
    const actions = Object.assign({ hide: f.actions && Object.keys(f.actions).length ? false : true }, f.actions || {});
    return {
      id: f.id || 'filter',
      inScope: (feedId, folders) => !scope || scope.has('*') || scope.has(feedId) || (folders || []).some((x) => scope.has(x)),
      include: compileBlockArrSrv(f.include),
      exclude: compileBlockArrSrv(f.exclude),
      actions,
    };
  });
}
export function configFilterActions(a, feedId, folders, rules) {
  const res = { hidden: false, markRead: false, keepUnread: false, highlight: false };
  for (const f of rules) {
    if (!f.inScope(feedId, folders)) continue;
    let hideMatch, actMatch;
    if (!f.include && !f.exclude) { hideMatch = true; actMatch = true; }
    else {
      const inc = f.include ? f.include.some((b) => blockMatchesSrv(b, a)) : null;
      const exc = f.exclude ? f.exclude.some((b) => blockMatchesSrv(b, a)) : false;
      hideMatch = exc || (inc === null ? false : !inc);
      actMatch = !exc && (inc === null ? true : inc);
    }
    if (f.actions.hide && hideMatch) res.hidden = true;
    if (f.actions.markRead && actMatch) res.markRead = true;
    if (f.actions.keepUnread && actMatch) res.keepUnread = true;
    if (f.actions.highlight && actMatch) res.highlight = true;
  }
  return res;
}
const applyActions = (a, r) => {
  delete a.autoRead; delete a.keepUnread; delete a.highlight;
  if (r?.markRead) a.autoRead = true;
  if (r?.keepUnread) a.keepUnread = true;
  if (r?.highlight) a.highlight = true;
};
export function applyConfigFilters(list, feedId, folders, rules) {
  let hidden = 0;
  const out = [];
  for (const a of list) {
    const r = rules.length ? configFilterActions(a, feedId, folders, rules) : null;
    if (r?.hidden) { hidden++; continue; }
    applyActions(a, r);
    out.push(a);
  }
  return { list: out, hidden };
}
const dedupeByLink = (list) => {
  const winners = new Map();
  const noLink = [];
  for (const a of list) {
    const link = typeof a?.link === 'string' && /^https?:\/\//i.test(a.link) ? a.link : null;
    if (!link) { noLink.push(a); continue; }
    const prev = winners.get(link);
    if (!prev || (a.date ?? 0) >= (prev.date ?? 0)) winners.set(link, a);
  }
  return [...noLink, ...winners.values()];
};
export function mediaKindsOf(a) {
  const content = String(a.content || '');
  const enc = a.enclosures || [];
  const kinds = [];
  if (enc.some((e) => /^image\//.test(e.type || '')) || /<img\b/i.test(content)) kinds.push('photo');
  if (enc.some((e) => /^video\//.test(e.type || '')) || /<video\b/i.test(content)) kinds.push('video');
  if (enc.some((e) => /^audio\//.test(e.type || '')) || /<audio\b/i.test(content)) kinds.push('audio');
  return kinds;
}
export function mergeArticles(prevList, freshList) {
  const byId = new Map();
  for (const a of [...prevList, ...freshList]) byId.set(a.id, a);
  return dedupeByLink([...byId.values()]);
}
const feedFolders = (feed) => (Array.isArray(feed.folders) ? feed.folders.filter(Boolean) : feed.folder ? [feed.folder] : []);
async function fetchText(url, { maxBytes = 5_000_000 } = {}) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(25000),
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  if (type && !/html|xml/.test(type)) return null;
  const len = Number(res.headers.get('content-length') || 0);
  if (len && len > maxBytes) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) return null;
  return decodeBuffer(buf, type);
}
function decodeBuffer(buf, contentType) {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1];
  if (!charset) charset = /encoding=["']?([\w-]+)/i.exec(buf.subarray(0, 256).toString('latin1'))?.[1];
  try { return new TextDecoder(charset || 'utf-8').decode(buf); } catch { return buf.toString('utf8'); }
}
async function extractFullText(link) {
  if (!/^https?:\/\//.test(link || '')) return null;
  const html = await fetchText(link);
  if (!html) return null;
  const dom = new JSDOM(html, { url: link, runScripts: 'outside-only' });
  try {
    for (const s of [...dom.window.document.querySelectorAll('script, noscript, iframe[src*="doubleclick"], ins')]) s.remove();
    const reader = new Readability(dom.window.document);
    const parsed = reader.parse();
    if (!parsed || !parsed.content) return null;
    const clean = sanitize(parsed.content);
    return stripTags(clean).length >= 120 ? clean : null;
  } finally {
    dom.window.close();
  }
}
function pickDate(item) {
  for (const v of [item.isoDate, item.pubDate, item.published, item.updated, item.created]) {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) return t;
  }
  return null;
}
const LOOKS_HTML = /<\/(?:p|div|span|a|b|i|u|em|strong|li|ul|ol|h[1-6]|blockquote|pre|code|table|td|tr|figure|figcaption)\b|<(?:p|br|div|span|a|img|figure|figcaption|h[1-6]|ul|ol|li|table|tbody|tr|td|th|blockquote|pre|code|hr|em|strong|b|i|u|sub|sup|center|small|font)\b/i;
const linkify = (text) => text.replace(/https?:\/\/[^\s<]+/gi, (u0) => {
  let u = u0;
  while (/[.,;:!?'"]$/.test(u) || (/\)$/.test(u) && !/\(/.test(u))) u = u.slice(0, -1);
  if (!/^https?:\/\/.{4,}/i.test(u)) return u0; 
  const attr = u.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const trail = u0.slice(u.length);
  return `<a href="${attr}">${attr}</a>${trail}`;
});
export function pickTitle(item) {
  return stripTags(item.title || '').slice(0, 300) || '(untitled)';
}
export function pickContent(item) {
  let raw = item['content:encoded'] || item.content || item.description || item.summary || item.contentSnippet || '';
  if (!raw && item.mediaGroup) {
    const desc = item.mediaGroup['media:description'];
    raw = Array.isArray(desc) ? (desc[0] || '') : (desc?._ || desc || '');
  }
  raw = typeof raw === 'string' ? raw : String(raw ?? '');
  if (raw && !LOOKS_HTML.test(raw)) {
    raw = linkify(raw);
    raw = raw.split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
  }
  return raw;
}
function pickEnclosures(item) {
  const out = [];
  const seen = new Set();
  const EMBED_JUNK = /(?:youtube\.com\/(?:v|e|embed|watch)|youtu\.be\/|googlevideo\.com\/)/i;
  const push = (url, type) => {
    if (!url || !/^https?:\/\//.test(url)) return;
    if (/x-shockwave-flash/i.test(type || '')) return;
    if (EMBED_JUNK.test(url)) return;
    if (seen.has(url)) return; 
    seen.add(url);
    out.push({ url, type: (type || '').split(';')[0].trim() });
  };
  for (const e of item.enclosures || []) push(e.url ?? e.$?.url, e.type ?? e.$?.type);
  if (item.enclosure) push(item.enclosure.url, item.enclosure.type);
  for (const m of item.mediaContent || []) push(m.$?.url, m.$?.type);
  const thumb = item.mediaThumbnail?.$?.url;
  if (thumb) push(thumb, 'image/thumbnail');
  const mg = item.mediaGroup;
  if (mg) {
    for (const m of mg['media:content'] || []) push(m.$?.url, m.$?.type);
    const t = (mg['media:thumbnail'] || [])[0]?.$?.url;
    if (t) push(t, 'image/thumbnail');
  }
  return out;
}
async function loadJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}
const trimStr = (t, cap = 300) => (typeof t === 'string' && t.trim() ? t.trim().slice(0, cap) : '');
const httpOr = (u, fb = '') => (typeof u === 'string' && /^https?:\/\//i.test(u) ? u : fb);
function feedMetaFor(feed, prevMeta, parsed = null) {
  const parsedTitle = parsed ? trimStr(parsed.title) : '';
  const title = trimStr(feed.title) || parsedTitle || trimStr(prevMeta?.title) || feed.id;
  const origTitle = trimStr(feed.title)
    ? (parsed ? (parsedTitle && parsedTitle !== feed.title.trim() ? parsedTitle : null) : (trimStr(prevMeta?.origTitle) || null))
    : null;
  const site = trimStr(feed.site) || httpOr(parsed?.link) || httpOr(prevMeta?.site);
  const image = httpOr(parsed?.image?.url || parsed?.icon || parsed?.logo, httpOr(prevMeta?.image, selfHostedAvatar(prevMeta?.image)));
  return { title, origTitle, site, xml: feed.url || null, image };
}
function summarizeFeed(feed, articles) {
  const sorted = [...articles].sort((a, b) => b.date - a.date);
  const folders = feedFolders(feed);
  return {
    title: feed.title || feed.id,
    origTitle: feed.origTitle || null,
    site: feed.site || '',
    xml: feed.xml || null,
    image: feed.image || null,
    folder: folders[0] || null,
    folders,
    count: articles.length,
    newest: sorted[0]?.date || null,
    oldest: sorted[sorted.length - 1]?.date || null,
  };
}
const slugify = (s, fallback) => {
  const out = String(s || '')
    .toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '') 
    .replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return out || fallback;
};
function parseOpml(xml) {
  const dom = new JSDOM(xml, { contentType: 'application/xml' });
  try {
    const doc = dom.window.document;
    const root = doc.getElementsByTagName('body')[0] || doc.documentElement;
    const feeds = [];
    const folders = new Map(); 
    const seenIds = new Set();
    const uniqueId = (base) => { let id = base, i = 2; while (seenIds.has(id)) id = `${base}-${i++}`; seenIds.add(id); return id; };
    const visit = (el, folderId) => {
      for (const o of [...el.children]) {
        if (String(o.nodeName || '').toLowerCase() !== 'outline') continue;
        const xmlUrl = o.getAttribute('xmlUrl') || '';
        const title = (o.getAttribute('title') || o.getAttribute('text') || '').trim();
        if (xmlUrl) {
          feeds.push({
            id: uniqueId(slugify(title, `feed-${feeds.length}`)),
            title: title || xmlUrl,
            url: xmlUrl,
            site: o.getAttribute('htmlUrl') || '',
            folder: folderId || null,
          });
        } else {
          const fid = uniqueId(slugify(title, `folder-${folders.size}`));
          folders.set(fid, { id: fid, name: title || fid });
          visit(o, fid);
        }
      }
    };
    visit(root, null);
    if (!feeds.length) throw new Error('no outlines with xmlUrl found');
    return { feeds, folders: [...folders.values()] };
  } finally {
    dom.window.close();
  }
}
const isHnFeed = (f) => f?.type === 'hackernews' || f?.type === 'hn';
const deriveFeedId = (f) => {
  if (f.id) return String(f.id);
  if (f.type === '4chan') return `4chan-${slugify(String(f.board || '').toLowerCase().replace(/\//g, ''), 'board')}`;
  if (isHnFeed(f)) return 'hackernews';
  const tgCh = isTelegramFeed(f) ? tgChannelOf(f) : null;
  if (tgCh) return `tg-${slugify(tgCh.toLowerCase(), 'channel')}`;
  const u = String(f.url || '');
  try {
    const url = new URL(u);
    const host = url.hostname.replace(/^www\./i, '');
    if (/(^|\.)youtube\.com$/i.test(host)) {
      const yt = url.searchParams.get('channel_id') || url.searchParams.get('user') || url.searchParams.get('playlist_id');
      if (yt) return `yt-${String(yt).toLowerCase()}`;
    }
    const hostSlug = slugify(host, 'feed');
    const pathSlug = slugify(url.pathname.replace(/\.(xml|rss|atom|json)$/i, ''), '');
    return `${hostSlug}${pathSlug ? '-' + pathSlug : ''}`.slice(0, 64);
  } catch { return slugify(u, 'feed').slice(0, 64); }
};
async function resolveFeeds(config) {
  const feedKey = (f) => {
    const tgCh = isTelegramFeed(f) ? tgChannelOf(f) : null;
    if (tgCh) return `telegram:${tgCh.toLowerCase()}`;
    return f.url || (f.type === '4chan' ? `4chan:${String(f.board || '').toLowerCase().replace(/\//g, '')}` : isHnFeed(f) ? `hackernews:${f.id || 'default'}` : `id:${f.id}`);
  };
  const usable = (f) => f && (f.url || f.type === '4chan' || isHnFeed(f) || isTelegramFeed(f));
  const configFeeds = (config.feeds || []).filter(usable);
  for (const f of config.feeds || []) if (!usable(f)) console.warn(`skip feed (no url/board/type): ${JSON.stringify(f)}`);
  const byId = new Map(configFeeds.filter((f) => f.id).map((f) => [f.id, f]));
  const byUrl = new Map(configFeeds.filter((f) => f.url).map((f) => [f.url, f]));
  const feeds = [];
  const seenUrls = new Set();
  const seenIds = new Set();
  const addFeed = (f) => {
    const key = feedKey(f);
    if (seenUrls.has(key)) return; 
    seenUrls.add(key);
    const base = deriveFeedId(f);
    let id = base;
    let i = 2;
    while (seenIds.has(id)) id = `${base}-${i++}`;
    seenIds.add(id);
    feeds.push({ ...f, id });
  };
  let opmlFolders = [];
  try {
    const xml = await fs.readFile(path.join(ROOT, 'feeds.opml'), 'utf8');
    const parsed = parseOpml(xml);
    opmlFolders = parsed.folders;
    const consumed = new Set();
    for (const f of parsed.feeds) {
      const ov = byId.get(f.id) || (f.url ? byUrl.get(f.url) : null); 
      if (ov) { consumed.add(ov); addFeed(Object.assign({}, f, ov)); }
      else addFeed(f);
    }
    for (const f of configFeeds) if (!consumed.has(f)) addFeed(f);
    console.log(`feeds.opml: imported ${parsed.feeds.length} feeds in ${parsed.folders.length} folders (merged with config.json: ${feeds.length} feeds total)`);
  } catch (err) {
    if (err.code === 'ENOENT') {
      for (const f of configFeeds) addFeed(f); 
    } else {
      console.warn(`feeds.opml found but unreadable (${err.message}) — ignoring it`);
      for (const f of configFeeds) addFeed(f);
    }
  }
  const folderMap = new Map();
  for (const f of opmlFolders) folderMap.set(f.id, { ...f });
  for (const f of config.folders || []) if (f && f.id) folderMap.set(f.id, Object.assign({}, folderMap.get(f.id) || { id: f.id }, f));
  return { feeds, folders: [...folderMap.values()] };
}
const CHAN_API = process.env.GHRSS_CHAN_API || 'https://a.4cdn.org';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let chanLastReq = 0;
async function chanThrottle() {
  const wait = chanLastReq + 1100 - Date.now();
  if (wait > 0) await sleep(wait);
  chanLastReq = Date.now();
}
let chanBoardsCache = null;
let tgLastReq = 0;
async function tgThrottle() {
  const wait = tgLastReq + 1100 - Date.now();
  if (wait > 0) await sleep(wait);
  tgLastReq = Date.now();
}
// YouTube lane: the feeds endpoint throttles rapid parallel requests with
// bare 404/429/500s, so YouTube feeds never ride the shared concurrency pool —
// they fetch in one serialized chain, spaced by YT_THROTTLE_MS, and a throttled
// status retries with backoff. Three straight feeds that burn the full retry
// budget disarm retries for the rest of the run (a hard-throttled IP does not
// recover mid-run; the next run re-arms) so an outage can't blow the job's clock.
const YT_THROTTLE_MS = Number(process.env.GHRSS_YT_THROTTLE_MS) || 1100;
const YT_RETRY_DELAYS = String(process.env.GHRSS_YT_RETRY_DELAYS || '2500,7000')
  .split(',').map((s) => Number(s)).filter((n) => Number.isFinite(n) && n >= 0);
const YT_RETRYABLE = new Set([404, 429, 500, 503]);
const YT_TEST_BASE = process.env.GHRSS_YT_BASE || '';
const isYouTubeLike = (url) => isYouTubeFeed(url) || (YT_TEST_BASE !== '' && String(url || '').startsWith(YT_TEST_BASE));
let ytLastReq = 0;
async function ytThrottle() {
  const wait = ytLastReq + YT_THROTTLE_MS - Date.now();
  if (wait > 0) await sleep(wait);
  ytLastReq = Date.now();
}
let ytThrottleMisses = 0;
// YouTube icons: the channel's own avatar, scraped from the channel page's
// og:image and downscaled to favicon size on Google's resizable yt3 CDN —
// a video thumbnail is never the channel's face. The value caches in feed
// meta, so an iconless feed costs one extra (throttled) page fetch once;
// legacy thumbnail icons from earlier runs are retired wherever they surface.
const YT_THUMB_ICON_RE = /^https?:\/\/i\d*\.ytimg\.com\/vi\//i;
const YT_PAGE_SCAN_MAX = 4 * 1024 * 1024;
const YT_CHANNEL_PAGE_RE = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:channel\/|@|user\/|c\/)/i;
const YT_AVATAR_HOST_RE = /^https?:\/\/yt[23]\.(?:googleusercontent|ggpht)\.com\//i;
const ytAvatarPageUrl = (u) => {
  if (!YT_TEST_BASE) return u;
  try { return new URL(YT_TEST_BASE).origin + new URL(u).pathname; } catch { return u; }
};
const downscaleYtAvatar = (u) => (YT_AVATAR_HOST_RE.test(u) ? String(u).replace(/=s\d+/, '=s96') : u);
function ogImageUrl(html) {
  const m = /<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i.exec(html)
    || /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image["']/i.exec(html);
  return m ? m[1] : null;
}
async function ytChannelAvatar(channelUrl) {
  await ytThrottle();
  const res = await fetch(ytAvatarPageUrl(channelUrl), {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    signal: AbortSignal.timeout(25000),
    redirect: 'follow',
  });
  if (!res.ok) return null;
  const type = res.headers.get('content-type') || '';
  if (type && !/html/i.test(type)) return null;
  const html = (await res.text()).slice(0, YT_PAGE_SCAN_MAX);
  const og = ogImageUrl(html);
  return og && /^https?:\/\//i.test(og) ? downscaleYtAvatar(og) : null;
}
async function ytHealIcon(fmeta, channelUrl) {
  if (fmeta.image && !YT_THUMB_ICON_RE.test(fmeta.image)) return;
  fmeta.image = null;
  if (!channelUrl || !YT_CHANNEL_PAGE_RE.test(channelUrl)) return;
  try { fmeta.image = await ytChannelAvatar(channelUrl); } catch { fmeta.image = null; }
}

const tgDoFetch = async (url) => {
  await tgThrottle();
  return fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    signal: AbortSignal.timeout(35000),
    redirect: 'follow',
  });
};
// Telegram gap tracking: intervals of message ids no walk has fetched yet.
// A gap {floor, ceil} means every message with floor < id < ceil may be missing:
// floor is the highest id known fetched below the hole (0 = unknown bottom),
// ceil the lowest id known fetched above it. Gaps survive runs and failures in
// status.tgGaps; each run chews the newest hole first until the list empties.
const TG_NATURAL_STOPS = new Set(['caught up with stored messages', 'start of history', 'retention window covered', 'pagination stalled']);
// Media refresh: telesco.pe file URLs are tokened and expire with age, so each run
// sweeps a slice of stored history through anchored re-walks (one page per walk,
// oldest-token-first via a persistent cursor) to hand old messages fresh tokens.
const TG_TOKEN_MEDIA_RE = /telesco\.pe\//i;
const tgHasTokenMedia = (a) => (a.enclosures || []).some((e) => TG_TOKEN_MEDIA_RE.test(e.url || '')) || TG_TOKEN_MEDIA_RE.test(a.content || '');
const TG_MEDIA_PAGES = (() => {
  const raw = Number(process.env.GHRSS_TG_MEDIA_PAGES);
  return Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 40;
})();
// freshly scraped tokens are not worth a re-walk yet
const TG_MEDIA_MIN_AGE_MS = (() => {
  const raw = Number(process.env.GHRSS_TG_MEDIA_MIN_AGE_MS);
  return Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 12 * 3600000;
})();
// Avatar caching: the channel og:image is a tokened telesco.pe URL that dies within
// hours, so each run stores a local copy under data/avatars/ and publishes that
// relative path instead — the published logo never rots. When GHRSS_TG_BASE points
// the web preview at a proxy, telesco.pe file urls ride the same base.
const AVATARS_DIR = path.join(DATA_DIR, 'avatars');
const AVATAR_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const selfHostedAvatar = (u) => (/^data\/avatars\/[\w.-]+$/.test(String(u || '')) ? String(u) : null);
const tgCdnUrl = (u) => {
  const base = process.env.GHRSS_TG_BASE ? String(process.env.GHRSS_TG_BASE).replace(/\/+$/, '') : '';
  if (!base) return u;
  try {
    const p = new URL(u);
    if (/telesco\.pe$/i.test(p.hostname)) return base + p.pathname + p.search;
  } catch {}
  return u;
};
async function cacheTgAvatar(feedId, imageUrl, prevImage) {
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return selfHostedAvatar(prevImage) || imageUrl || null;
  let host = '';
  try { host = new URL(imageUrl).hostname; } catch {}
  if (!/telesco\.pe$/i.test(host)) return imageUrl;
  try {
    const res = await fetch(tgCdnUrl(imageUrl), { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'User-Agent': UA, Accept: 'image/*' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ext = AVATAR_EXT[(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()];
    if (!ext) throw new Error('not an image');
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 2_000_000) throw new Error('bad avatar size');
    const existing = (await fs.readdir(AVATARS_DIR).catch(() => [])).filter((f) => f.startsWith(`${feedId}.`));
    const name = `${feedId}${ext}`;
    const current = existing.find((f) => f === name);
    if (current && (await fs.readFile(path.join(AVATARS_DIR, current))).equals(buf)) return `data/avatars/${current}`;
    await fs.mkdir(AVATARS_DIR, { recursive: true });
    await fs.writeFile(path.join(AVATARS_DIR, name), buf);
    for (const f of existing) if (f !== name) await fs.unlink(path.join(AVATARS_DIR, f)).catch(() => {});
    return `data/avatars/${name}`;
  } catch (err) {
    if (selfHostedAvatar(prevImage)) return selfHostedAvatar(prevImage);
    console.error(`[${feedId}] avatar cache failed: ${err.message} — publishing the telesco.pe url as-is`);
    return imageUrl;
  }
}
const tgDeepest = (msgs) => (msgs.length ? Math.min(...msgs.map((m) => m.id)) : 0);
function tgMergeGaps(raw) {
  const cleaned = [];
  for (const g of Array.isArray(raw) ? raw : []) {
    const floor = Math.max(0, Math.floor(Number(g?.floor) || 0));
    const ceil = Math.max(0, Math.floor(Number(g?.ceil) || 0));
    if (ceil > floor + 1) cleaned.push({ floor, ceil }); // an empty interval is nothing to fetch
  }
  cleaned.sort((a, b) => a.floor - b.floor);
  const out = [];
  for (const g of cleaned) {
    const last = out[out.length - 1];
    if (last && g.floor <= last.ceil) last.ceil = Math.max(last.ceil, g.ceil);
    else out.push(g);
  }
  // cap pathological growth: merge the two oldest until bounded — a re-walk over already-stored ids just dedupes
  while (out.length > 40) {
    const old = out.shift();
    out[0] = { floor: old.floor, ceil: Math.max(old.ceil, out[0].ceil) };
  }
  return out.sort((a, b) => b.ceil - a.ceil); // newest hole first
}
async function getChanBoards() {
  if (chanBoardsCache) return chanBoardsCache;
  try {
    await chanThrottle();
    const res = await fetch(`${CHAN_API}/boards.json`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(35000), redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    chanBoardsCache = (await res.json())?.boards || null;
  } catch (err) {
    console.warn(`boards.json failed (${err.message}) — continuing without board metadata`);
    chanBoardsCache = null;
  }
  return chanBoardsCache;
}
async function fetchChanCatalog(board, ifModifiedSince) {
  const headers = { 'User-Agent': UA, Accept: 'application/json' };
  if (ifModifiedSince) headers['If-Modified-Since'] = ifModifiedSince;
  await chanThrottle();
  const res = await fetch(`${CHAN_API}/${encodeURIComponent(board)}/catalog.json`, {
    headers, signal: AbortSignal.timeout(35000), redirect: 'follow',
  });
  if (res.status === 304) return { notModified: true };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { json: await res.json(), lastModified: res.headers.get('last-modified') || null };
}
export function channelKeyOf(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./i, '');
    if (!/(^|\.)youtube\.com$/i.test(host)) return null;
    const cid = u.searchParams.get('channel_id') || u.searchParams.get('user') || u.searchParams.get('playlist_id');
    return cid ? String(cid).toLowerCase() : null;
  } catch { return null; }
}
export function findPrevIdFor(feed, prevFeedMeta) {
  const ck = feed.url ? channelKeyOf(feed.url) : null;
  for (const [oldId, m] of Object.entries(prevFeedMeta || {})) {
    if (ck && typeof m?.site === 'string' && m.site.toLowerCase().includes(ck)) return oldId;
    if (feed.url && m?.xml === feed.url) return oldId;
  }
  return null;
}
async function main() {
  const config = await loadJson(path.join(ROOT, 'config.json'), null);
  if (!config) {
    console.error('config.json missing or unreadable');
    process.exit(1);
  }
  const settings = config.settings || {};
  const fullTextDefault = !!settings.fullTextDefault;
  const dropShortsDefault = settings.dropShorts !== false; 
  const retentionDays = Number(settings.retentionDays) > 0 ? Number(settings.retentionDays) : DEFAULT_RETENTION_DAYS;
  const { feeds, folders: folderDefs } = await resolveFeeds(config);
  if (!feeds.length) {
    console.error('no feeds found (config.json feeds or feeds.opml)');
    process.exit(1);
  }
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(FEEDS_DIR, { recursive: true });
  const now = Date.now();
  const retainMs = retentionDays * 86400000;
  const prevIndex = await loadJson(path.join(DATA_DIR, 'index.json'), { generatedAt: 0, feeds: {} });
  const prevFeedMeta = prevIndex.feeds || {};
  const index = { generatedAt: now, folders: folderDefs, feeds: {} };
  let failures = 0;
  let tgMediaBudget = TG_MEDIA_PAGES;
  const configRules = compileConfigFilters(config.filters);
  if (configRules.length) console.log(`config filters: ${configRules.length} rule(s) applied at fetch time (server-side)`);
  const currentFeedIds = new Set();
  const written = new Map(); 
  const inWindow = (a) => now - a.date < retainMs;
  const purgePrev = (prev, { ytShorts = false, feedBlocks = null, cf = null } = {}) => {
    let list = prev.articles || [];
    if (ytShorts) list = list.filter((a) => !isShortItem(a.link, a.title, a.content));
    if (feedBlocks) list = list.filter((a) => !feedFilterDrop(a, feedBlocks));
    if (cf) list = cf(list);
    return list.filter(inWindow);
  };
  const processFeed = async (feed) => {
    currentFeedIds.add(feed.id);
    const file = path.join(FEEDS_DIR, `${feed.id}.json`);
    let prev = await loadJson(file, { articles: [] });
    let prevStatus = prevFeedMeta[feed.id]?.status || {};
    let prevMeta = prevFeedMeta[feed.id] || null;
    const tgReset = ['1', 'true'].includes(String(process.env.GHRSS_RESET_TELEGRAM || '').toLowerCase()) && isTelegramFeed(feed);
    if (tgReset && (prev.articles || []).length) {
      console.log(`[${feed.id}] RESET: dropping ${prev.articles.length} stored message(s) — re-scraped fresh (stored media URLs expire with age)`);
      prev = { articles: [] };
      prevStatus = {};
      prevMeta = null;
    }
    const gnReset = ['1', 'true'].includes(String(process.env.GHRSS_RESET_GOOGLE_NEWS || '').toLowerCase()) && isGoogleNewsFeed(feed.url);
    if (gnReset && (prev.articles || []).length) {
      console.log(`[${feed.id}] RESET: dropping ${prev.articles.length} stored article(s) — re-scraped fresh (links re-resolved)`);
      prev = { articles: [] };
      prevStatus = {};
      prevMeta = null;
    }
    if (!(prev.articles || []).length && !tgReset && !gnReset) {
      const adoptId = findPrevIdFor(feed, prevFeedMeta);
      if (adoptId) {
        const adopted = await loadJson(path.join(FEEDS_DIR, `${adoptId}.json`), { articles: [] });
        if ((adopted.articles || []).length) {
          prev = adopted;
          prevStatus = { ...prevStatus, ...(prevFeedMeta[adoptId]?.status || {}) };
          prevMeta = prevFeedMeta[adoptId] || prevMeta;
          console.log(`[${feed.id}] adopted ${adopted.articles.length} articles from previous id "${adoptId}"`);
        }
      }
    }
    const prevById = new Map((prev.articles || []).map((a) => [a.id, a]));
    const prevIdByKey = new Map();
    for (const a of prev.articles || []) prevIdByKey.set(a.link ? `l:${a.link}` : `t:${a.title}`, a.id);
    const status = {
      ok: true,
      lastAttempt: now,
      lastSuccess: prevStatus.lastSuccess || null,
      consecutiveFailures: prevStatus.consecutiveFailures || 0,
      error: null,
      etag: prevStatus.etag || null,
      lastModified: prevStatus.lastModified || null,
    };
    const feedBlocks = compileFeedFilter(feed);
    const folders = feedFolders(feed);
    let cfgHidden = 0;
    const cList = (list) => {
      const r = applyConfigFilters(list, feed.id, folders, configRules);
      cfgHidden += r.hidden;
      return r.list;
    };
    const keepRetained = () => cList((prev.articles || []).filter((a) => !feedFilterDrop(a, feedBlocks)));
    if (feed.enabled === false) {
      const kept = purgePrev(prev, { feedBlocks, cf: cList });
      await fs.writeFile(file, JSON.stringify({ articles: kept }));
      index.feeds[feed.id] = {
        ...summarizeFeed({ ...feed, ...feedMetaFor(feed, prevMeta) }, kept),
        status: {
          ok: false,
          disabled: true,
          lastAttempt: now,
          lastSuccess: status.lastSuccess,
          consecutiveFailures: 0,
          error: 'Feed disabled in config',
        },
      };
      written.set(feed.id, kept);
      console.log(`[${feed.id}] disabled, keeping ${kept.length} articles (last ${retentionDays} days)`);
      return;
    }
    if (feed.type === '4chan') {
      const board = String(feed.board || '').toLowerCase().replace(/^\/+|\/+$/g, '');
      const boards = await getChanBoards();
      const meta = boards?.find((b) => b.board === board) || null;
      if (!board) {
        failures++;
        const keptErr = keepRetained().filter(inWindow);
        await fs.writeFile(file, JSON.stringify({ articles: keptErr }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...feed, site: feed.site || 'https://boards.4channel.org' }, keptErr), status: { ...status, ok: false, error: '4chan feed needs a "board"' } };
        written.set(feed.id, keptErr);
        console.error(`[${feed.id}] CONFIG ERROR: 4chan feed needs a "board" (e.g. "g")`);
        return;
      }
      if (boards && !meta) {
        failures++;
        const keptErr = keepRetained().filter(inWindow);
        await fs.writeFile(file, JSON.stringify({ articles: keptErr }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...feed, site: feed.site || 'https://boards.4channel.org' }, keptErr), status: { ...status, ok: false, error: `unknown board /${board}/` } };
        written.set(feed.id, keptErr);
        console.error(`[${feed.id}] FETCH FAILED: unknown 4chan board /${board}/ — keeping ${keptErr.length} threads`);
        return;
      }
      const worksafe = meta ? meta.ws_board !== 0 : true;
      const effFeed = { ...feed, title: feed.title || meta?.title || `/${board}/`, site: feed.site || `https://${worksafe ? 'boards.4channel.org' : 'boards.4chan.org'}/${board}/` };
      const cap = Number(feed.maxThreads) > 0 ? Number(feed.maxThreads) : 0;
      let res;
      try {
        res = await fetchChanCatalog(board, prevStatus.lastModified || null);
      } catch (err) {
        failures++;
        status.ok = false;
        status.error = err.message;
        status.consecutiveFailures = (prevStatus.consecutiveFailures || 0) + 1;
        const keptFail = keepRetained().filter(inWindow);
        await fs.writeFile(file, JSON.stringify({ articles: keptFail }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...effFeed, ...feedMetaFor(effFeed, prevMeta) }, keptFail), status };
        written.set(feed.id, keptFail);
        console.error(`[${feed.id}] FETCH FAILED: ${err.message} — keeping ${keptFail.length} threads`);
        return;
      }
      status.ok = true;
      status.lastSuccess = now;
      status.consecutiveFailures = 0;
      status.error = null;
      status.lastModified = res.lastModified || prevStatus.lastModified || null;
      if (res.notModified) {
        const keptAll = keepRetained().filter(inWindow);
        const kept = cap ? keptAll.slice(0, cap) : keptAll;
        await fs.writeFile(file, JSON.stringify({ articles: kept }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...effFeed, ...feedMetaFor(effFeed, prevMeta) }, kept), status };
        written.set(feed.id, kept);
        console.log(`[${feed.id}] /${board}/: not modified — keeping ${kept.length} live threads${cfgHidden ? ` (dropped ${cfgHidden} by config filter)` : ''}`);
        return;
      }
      const opts = {
        minReplies: Number(feed.minReplies) || 0,
        maxReplies: Number(feed.maxReplies) || 0,
        minImages: Number(feed.minImages) || 0,
        maxImages: Number(feed.maxImages) || 0,
      };
      const articles = [];
      let skipped = 0;
      let filtered = 0;
      for (const t of chanThreadsFromCatalog(res.json)) {
        if (!chanThreadPasses(t, opts)) { skipped++; continue; }
        const a = chanThreadToArticle(t, { board, worksafe, now });
        if (feedBlocks && feedFilterDrop(a, feedBlocks)) { filtered++; continue; }
        const r = configFilterActions(a, feed.id, folders, configRules);
        if (r.hidden) { cfgHidden++; continue; }
        applyActions(a, r);
        a.content = sanitize(a.content);
        a.media = mediaKindsOf(a);
        articles.push(a);
      }
      const live = articles.filter(inWindow);
      const kept = cap ? live.slice(0, cap) : live;
      await fs.writeFile(file, JSON.stringify({ articles: kept }));
      index.feeds[feed.id] = { ...summarizeFeed({ ...effFeed, ...feedMetaFor(effFeed, prevMeta) }, kept), status };
      written.set(feed.id, kept);
      console.log(`[${feed.id}] /${board}/: ${kept.length} live threads${skipped ? ` (skipped ${skipped} below the reply/word filters)` : ''}${filtered ? ` (dropped ${filtered} by word filter)` : ''}${cfgHidden ? ` (dropped ${cfgHidden} by config filter)` : ''}${cap ? ` (capped at ${cap})` : ''}`);
      return;
    }
    if (isTelegramFeed(feed)) {
      const channel = tgChannelOf(feed) || '';
      if (!channel) {
        failures++;
        const keptErr = keepRetained().filter(inWindow);
        await fs.writeFile(file, JSON.stringify({ articles: keptErr }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...feed, site: feed.site || 'https://t.me' }, keptErr), status: { ...status, ok: false, error: 'telegram feed needs a channel (a t.me/<channel> url or a "channel" field)' } };
        written.set(feed.id, keptErr);
        console.error(`[${feed.id}] CONFIG ERROR: telegram feed needs a channel (a t.me/<channel> url or a "channel" field)`);
        return;
      }
      let knownMaxId = 0;
      let knownMinId = 0;
      const knownLink = new RegExp(`^https://t\\.me/(?:s/)?${channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\d+)$`, 'i');
      for (const a of prev.articles || []) {
        const m = knownLink.exec(a.link || '');
        if (m) {
          knownMaxId = Math.max(knownMaxId, Number(m[1]));
          knownMinId = knownMinId > 0 ? Math.min(knownMinId, Number(m[1])) : Number(m[1]);
        }
      }
      const pageCap = Number(feed.maxPages) > 0 ? Math.floor(Number(feed.maxPages)) : TG_DEFAULT_MAX_PAGES;
      // a fresh instance (no completed month sync yet) walks the whole latest month and marks that as the start;
      // the steady-state page budget only applies once the start exists
      const initialMonth = !prevStatus.tgMonthDone;
      const freshCap = Number(feed.freshMaxPages) > 0 ? Math.floor(Number(feed.freshMaxPages)) : TG_FRESH_MAX_PAGES;
      const runCap = initialMonth ? freshCap : pageCap;
      const walkCutoff = initialMonth ? now - TG_FRESH_MONTH_MS : now - retainMs;
      // hole tracking: persist unfetched id intervals; a legacy tgBacklog flag (pre-tgGaps state) migrates to a gap below the oldest stored message
      let gaps = tgMergeGaps(prevStatus.tgGaps);
      if (prevStatus.tgBacklog && !Array.isArray(prevStatus.tgGaps) && knownMinId > 0) gaps = tgMergeGaps([...gaps, { floor: 0, ceil: knownMinId }]);
      let result;
      const chewMsgs = [];
      let chewPages = 0;
      let chewedGaps = 0;
      try {
        result = await tgFetchChannel(tgDoFetch, channel, {
          cutoffMs: walkCutoff,
          knownMaxId,
          maxPages: runCap,
        });
        // a non-natural stop above the watermark leaves a hole: record it as a gap
        const deepest = tgDeepest(result.messages);
        if (!TG_NATURAL_STOPS.has(result.stopReason) && deepest > knownMaxId + 1) {
          gaps = tgMergeGaps([...gaps, { floor: knownMaxId, ceil: deepest }]);
        }
        // chew the tracked holes newest-first until the page budget runs out or the list empties
        let budget = runCap;
        while (budget > 0 && gaps.length) {
          const gap = gaps[0];
          let walk;
          try {
            walk = await tgFetchChannel(tgDoFetch, channel, {
              cutoffMs: walkCutoff,
              knownMaxId: gap.floor,
              maxPages: budget,
              startBefore: gap.ceil,
            });
          } catch (err) {
            if (err.code === 'NO_POSTS') { gaps = gaps.slice(1); continue; } // the region is gone — nothing to fetch
            break; // transport died before any page — keep the gap, retry next run
          }
          budget -= walk.pages;
          chewPages += walk.pages;
          chewedGaps++;
          chewMsgs.push(...walk.messages);
          const deep = tgDeepest(walk.messages);
          if (TG_NATURAL_STOPS.has(walk.stopReason) || deep <= gap.floor + 1) { gaps = gaps.slice(1); continue; } // healed down to the anchor
          gap.ceil = deep; // partial progress — the unfetched tail stays on the list
          if (walk.stopReason !== 'page budget') break; // mid-walk transport error — retry next run
        }
      } catch (err) {
        failures++;
        status.ok = false;
        status.error = err.message;
        status.consecutiveFailures = (prevStatus.consecutiveFailures || 0) + 1;
        if (gaps.length) {
          status.tgGaps = gaps;
          status.tgBacklog = true;
        }
        if (prevStatus.tgMonthDone) status.tgMonthDone = true;
        const keptFail = keepRetained().filter(inWindow);
        await fs.writeFile(file, JSON.stringify({ articles: keptFail }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...feed, ...feedMetaFor(feed, prevMeta) }, keptFail), status };
        written.set(feed.id, keptFail);
        console.error(`[${feed.id}] FETCH FAILED: ${err.message} — keeping ${keptFail.length} messages`);
        return;
      }
      status.ok = true;
      status.lastSuccess = now;
      status.consecutiveFailures = 0;
      status.error = null;
      status.tgBacklog = gaps.length > 0;
      if (gaps.length) status.tgGaps = gaps;
      if (prevStatus.tgMonthDone || !gaps.length) status.tgMonthDone = true;
      const effFeed = { ...feed, title: feed.title || result.info.title || channel, site: feed.site || `https://t.me/s/${channel}`, url: feed.url || `https://t.me/s/${channel}` };
      const fmetaRaw = feedMetaFor(effFeed, prevMeta, { title: result.info.title, link: `https://t.me/s/${channel}`, image: result.info.image ? { url: result.info.image } : null });
      const fmeta = { ...fmetaRaw, image: await cacheTgAvatar(feed.id, fmetaRaw.image, prevMeta?.image) };
      const prevById = new Map((prev.articles || []).map((a) => [a.id, a]));
      const seenMsg = new Set();
      const walked = [];
      for (const msg of [...result.messages, ...chewMsgs]) {
        const key = `${msg.channel}/${msg.id}`;
        if (seenMsg.has(key)) continue;
        seenMsg.add(key);
        walked.push(msg);
      }
      const articles = [];
      let filtered = 0;
      for (const msg of walked) {
        const id = tgArticleId(msg);
        const a = tgMessageToArticle(msg, { now, prevDate: prevById.get(id)?.date });
        if (feedBlocks && feedFilterDrop(a, feedBlocks)) { filtered++; continue; }
        const r = configFilterActions(a, feed.id, folders, configRules);
        if (r.hidden) { cfgHidden++; continue; }
        applyActions(a, r);
        a.content = sanitize(a.content);
        articles.push(a);
      }
      const byId = new Map();
      const prevList = keepRetained();
      for (const a of [...prevList, ...articles]) byId.set(a.id, a);
      let mediaRefreshed = 0;
      let mediaPages = 0;
      if (TG_MEDIA_PAGES > 0 && !initialMonth && tgMediaBudget > 0) {
        const artId = (a) => { const m = knownLink.exec(a.link || ''); return m ? Number(m[1]) : 0; };
        const mediaIds = new Set([...prevList, ...articles].filter((a) => now - (a.fetchedAt || 0) >= TG_MEDIA_MIN_AGE_MS && tgHasTokenMedia(a)).map(artId).filter((n) => n > 0));
        const covered = new Set(walked.map((m) => m.id));
        // cursor: targets live strictly below it; 0 means the sweep starts from the corpus top
        let cursor = Number(prevStatus.tgMediaCursor) > 0 ? Math.floor(Number(prevStatus.tgMediaCursor)) : 0;
        for (;;) {
          const targets = [...mediaIds].filter((n) => !covered.has(n) && (cursor === 0 || n < cursor));
          if (!targets.length) { cursor = 0; break; }
          let walk;
          try {
            walk = await tgFetchChannel(tgDoFetch, channel, { cutoffMs: 0, knownMaxId: Math.min(...targets), maxPages: tgMediaBudget, startBefore: Math.max(...targets) + 1 });
          } catch (err) {
            if (err.code === 'NO_POSTS' && cursor !== 0) { cursor = 0; continue; }
            break;
          }
          if (!walk.pages || !walk.messages.length) break;
          tgMediaBudget -= walk.pages;
          mediaPages += walk.pages;
          cursor = walk.messages[0].id;
          for (const msg of walk.messages) {
            const id = tgArticleId(msg);
            const a = tgMessageToArticle(msg, { now, prevDate: prevById.get(id)?.date });
            if (feedBlocks && feedFilterDrop(a, feedBlocks)) { continue; }
            const r = configFilterActions(a, feed.id, folders, configRules);
            if (r.hidden) { cfgHidden++; continue; }
            applyActions(a, r);
            a.content = sanitize(a.content);
            articles.push(a);
            mediaRefreshed++;
          }
          if (TG_NATURAL_STOPS.has(walk.stopReason)) break;
          if (tgMediaBudget <= 0) break;
        }
        if (mediaPages || mediaRefreshed) {
          status.tgMediaCursor = [...mediaIds].some((n) => n < cursor) ? cursor : null;
          status.tgMediaRefreshed = mediaRefreshed;
          status.tgMediaPages = mediaPages;
        }
      }
      const merged = mergeArticles(prevList, articles).sort((a, b) => b.date - a.date).filter(inWindow);
      await fs.writeFile(file, JSON.stringify({ articles: merged }));
      index.feeds[feed.id] = { ...summarizeFeed({ ...effFeed, ...fmeta }, merged), status };
      written.set(feed.id, merged);
      const missing = gaps.reduce((n, g) => n + (g.ceil - g.floor - 1), 0);
      const budgetNote = gaps.length ? ` — ${missing} message(s) in ${gaps.length} unfetched gap(s): raise "${initialMonth ? 'freshMaxPages' : 'maxPages'}" (now ${initialMonth ? freshCap : pageCap}) or later runs keep healing` : '';
      const healNote = chewPages ? ` — healed ${chewMsgs.length} message(s) from tracked gap(s) (${chewPages} page(s), ${chewedGaps} walk(s))` : '';
      const monthNote = initialMonth ? (gaps.length ? ' — initial month sync still healing' : ' — initial month sync done, marked as the start') : '';
      const sweepNote = mediaPages || mediaRefreshed ? ` — refreshed ${mediaRefreshed} media message(s) via ${mediaPages} sweep page(s)` : '';
      console.log(`[${feed.id}] t.me/${channel}: ${merged.length} messages (${result.pages} fresh page(s)${chewPages ? ` + ${chewPages} gap page(s)` : ''}, stopped: ${result.stopReason}${budgetNote})${monthNote}${healNote}${sweepNote}${filtered ? ` (dropped ${filtered} by word filter)` : ''}${cfgHidden ? ` (dropped ${cfgHidden} by config filter)` : ''}`);
      return;
    }
    if (isHnFeed(feed)) {
      const effFeed = { ...feed, title: feed.title || 'Hacker News', site: feed.site || 'https://news.ycombinator.com/' };
      const { minPoints, minComments } = hnFeedOptions(feed);
      let hits = [];
      let hnComplete = false;
      let hnStartSec = 0;
      try {
        const res = await hnFetchAllPages(
          (url) => fetch(url, {
            headers: { 'User-Agent': UA, Accept: 'application/json' },
            signal: AbortSignal.timeout(35000), redirect: 'follow',
          }),
          feed, { retentionDays, now },
        );
        hits = res.hits;
        hnComplete = res.complete;
        hnStartSec = res.startSec;
        if (res.requests > 1) console.log(`[${feed.id}] ${retentionDays}-day window needed ${res.requests} ranged requests (Algolia's 1000-hit response cap)`);
        if (res.truncated) console.log(`[${feed.id}] note: request cap hit — window partially covered, the next run heals the rest`);
      } catch (err) {
        failures++;
        status.ok = false;
        status.error = err.message;
        status.consecutiveFailures = (prevStatus.consecutiveFailures || 0) + 1;
        let keptFail = keepRetained();
        const beforeFail = keptFail.length;
        if (minPoints || minComments) keptFail = keptFail.filter((a) => hnPassesThresholds(a, { minPoints, minComments }));
        const retroDroppedFail = beforeFail - keptFail.length;
        keptFail = keptFail.filter(inWindow);
        await fs.writeFile(file, JSON.stringify({ articles: keptFail }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...effFeed, ...feedMetaFor(effFeed, prevMeta) }, keptFail), status };
        written.set(feed.id, keptFail);
        console.error(`[${feed.id}] FETCH FAILED: ${err.message} — keeping ${keptFail.length} stories from last ${retentionDays} days${retroDroppedFail ? ` (retro-dropped ${retroDroppedFail} stored stories)` : ''}`);
        return;
      }
      status.ok = true;
      status.lastSuccess = now;
      status.consecutiveFailures = 0;
      status.error = null;
      const fmeta = feedMetaFor(feed, prevMeta);
      const articles = [];
      let filtered = 0;
      for (const hit of hits) {
        if (!hit || !hit.objectID) continue;
        const a = hnHitToArticle(hit, { now });
        if (feedBlocks && feedFilterDrop(a, feedBlocks)) { filtered++; continue; }
        const r = configFilterActions(a, feed.id, folders, configRules);
        if (r.hidden) { cfgHidden++; continue; }
        applyActions(a, r);
        a.content = sanitize(a.content);
        a.media = mediaKindsOf(a);
        articles.push(a);
      }
      let prevList = keepRetained();
      let retroDropped = 0;
      if (minPoints || minComments) {
        const beforeRetro = prevList.length;
        prevList = prevList.filter((a) => hnPassesThresholds(a, { minPoints, minComments }));
        retroDropped += beforeRetro - prevList.length;
        if (hnComplete) {
          const seenHnIds = new Set(hits.map((h) => String(h?.objectID || '')).filter(Boolean));
          const floorMs = hnStartSec * 1000;
          const beforePurge = prevList.length;
          prevList = prevList.filter((a) => !(a.hnId && a.date > floorMs && !seenHnIds.has(String(a.hnId))));
          retroDropped += beforePurge - prevList.length;
        }
      }
      const byId = new Map();
      for (const a of [...prevList, ...articles]) byId.set(a.id, a);
      const merged = mergeArticles(prevList, articles).sort((a, b) => b.date - a.date).filter(inWindow);
      await fs.writeFile(file, JSON.stringify({ articles: merged }));
      index.feeds[feed.id] = { ...summarizeFeed({ ...effFeed, ...fmeta }, merged), status };
      written.set(feed.id, merged);
      const capsDesc = minPoints && minComments
        ? `${minPoints}+ points and ${minComments}+ comments`
        : minPoints ? `${minPoints}+ points` : minComments ? `${minComments}+ comments` : 'front page';
      console.log(`[${feed.id}] ${merged.length} stories (${capsDesc}, last ${retentionDays} days)${filtered ? ` (dropped ${filtered} by word filter)` : ''}${cfgHidden ? ` (dropped ${cfgHidden} by config filter)` : ''}${retroDropped ? ` (retro-dropped ${retroDropped} stored stories)` : ''}`);
      return;
    }
    let xml;
    const ytLike = isYouTubeLike(feed.url);
    let ytExhausted = false;
    try {
      const headers = { ...parser.options.headers };
      if (prevStatus.etag) headers['If-None-Match'] = prevStatus.etag;
      else if (prevStatus.lastModified) headers['If-Modified-Since'] = prevStatus.lastModified;
      const ytFetch = async () => {
        if (ytLike) await ytThrottle();
        return fetch(feed.url, { headers, signal: AbortSignal.timeout(35000), redirect: 'follow' });
      };
      let res = await ytFetch();
      if (ytLike && YT_RETRYABLE.has(res.status)) {
        for (const delay of ytThrottleMisses >= 3 ? [] : YT_RETRY_DELAYS) {
          try { await res.body?.cancel(); } catch {}
          await sleep(delay);
          res = await ytFetch();
          if (!YT_RETRYABLE.has(res.status)) break;
        }
        if (YT_RETRYABLE.has(res.status)) ytExhausted = true;
      }
      if (res.status === 304) {
        status.ok = true;
        status.lastSuccess = now;
        status.consecutiveFailures = 0;
        status.error = null;
        if (ytLike) ytThrottleMisses = 0;
        const kept = purgePrev(prev, {
          ytShorts: isYouTubeLike(feed.url) && (feed.dropShorts ?? dropShortsDefault),
          feedBlocks,
          cf: cList,
        });
        const fmeta304 = feedMetaFor(feed, prevMeta);
        if (ytLike) await ytHealIcon(fmeta304, fmeta304.site);
        await fs.writeFile(file, JSON.stringify({ articles: kept }));
        index.feeds[feed.id] = { ...summarizeFeed({ ...feed, ...fmeta304 }, kept), status };
        written.set(feed.id, kept);
        console.log(`[${feed.id}] not modified — keeping ${kept.length} articles${cfgHidden ? ` (dropped ${cfgHidden} by config filter)` : ''}`);
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 5_000_000) throw new Error('feed exceeds 5 MB');
      xml = decodeBuffer(buf, res.headers.get('content-type'));
      status.etag = res.headers.get('etag') || null;
      status.lastModified = res.headers.get('last-modified') || null;
    } catch (err) {
      if (ytLike && ytExhausted) ytThrottleMisses++;
      failures++;
      status.ok = false;
      status.error = err.message;
      status.consecutiveFailures = (prevStatus.consecutiveFailures || 0) + 1;
      const kept = keepRetained().filter(inWindow);
      await fs.writeFile(file, JSON.stringify({ articles: kept }));
      const fmetaFail = feedMetaFor(feed, prevMeta);
      if (ytLike && fmetaFail.image && YT_THUMB_ICON_RE.test(fmetaFail.image)) fmetaFail.image = null;
      index.feeds[feed.id] = {
        ...summarizeFeed({ ...feed, ...fmetaFail }, kept),
        status,
      };
      written.set(feed.id, kept);
      console.error(`[${feed.id}] FETCH FAILED: ${err.message} — keeping ${kept.length} articles from last ${retentionDays} days (${status.consecutiveFailures} consecutive failures)`);
      return;
    }
    let parsed;
    try {
      parsed = await parser.parseString(xml);
    } catch (err) {
      failures++;
      status.ok = false;
      status.error = `Parse error: ${err.message}`;
      status.consecutiveFailures = (prevStatus.consecutiveFailures || 0) + 1;
      let kept = keepRetained().filter(inWindow);
      await fs.writeFile(file, JSON.stringify({ articles: kept }));
      const fmetaParse = feedMetaFor(feed, prevMeta);
      if (ytLike && fmetaParse.image && YT_THUMB_ICON_RE.test(fmetaParse.image)) fmetaParse.image = null;
      index.feeds[feed.id] = {
        ...summarizeFeed({ ...feed, ...fmetaParse }, kept),
        status,
      };
      written.set(feed.id, kept);
      console.error(`[${feed.id}] PARSE FAILED: ${err.message} — keeping ${kept.length} articles from last ${retentionDays} days`);
      return;
    }
    status.ok = true;
    status.lastSuccess = now;
    status.consecutiveFailures = 0;
    status.error = null;
    if (ytLike) ytThrottleMisses = 0;
    const fmeta = feedMetaFor(feed, prevMeta, parsed);
    if (ytLike) await ytHealIcon(fmeta, httpOr(parsed?.link));
    const wantText = feed.fullText ?? fullTextDefault;
    let textBudget = wantText ? TEXT_EXTRACT_BUDGET : 0;
    const ytShorts = isYouTubeLike(feed.url) && (feed.dropShorts ?? dropShortsDefault);
    const articles = [];
    let shortsDropped = 0;
    let filterDropped = 0;
    const resolveGoogleNews = feed.resolveGoogleNews === true;
    const resolvedGoogleLinks = new Map();
    const attemptedGoogleLinks = new Set();
    const isHttpUrl = (u) => typeof u === 'string' && /^https?:\/\//i.test(u.replace(/[\s\u0000-\u001f]+/g, ''));
    const rssLinkOf = (item) => (isHttpUrl(item.link) ? item.link : (isHttpUrl(item.guid) ? item.guid : ''));
    const rssIdOf = (item, link, title) => prevIdByKey.get(link ? `l:${link}` : `t:${title}`) || stableId(item.guid || item.id || link || title);
    if (resolveGoogleNews) {
      const pending = new Set();
      for (const item of parsed.items || []) {
        const link = rssLinkOf(item);
        if (!isGoogleNewsLink(link)) continue;
        const id = rssIdOf(item, link, pickTitle(item));
        const prevLink = prevById.get(id)?.link;
        if (prevLink && !isGoogleNewsLink(prevLink)) continue;
        pending.add(link);
      }
      if (pending.size) {
        for (const link of pending) attemptedGoogleLinks.add(link);
        try {
          const resolved = await resolveGoogleNewsLinks([...pending]);
          for (const [from, to] of resolved) resolvedGoogleLinks.set(from, to);
          console.log(`[${feed.id}] resolved ${resolved.size}/${pending.size} Google News link(s)`);
        } catch (err) {
          console.warn(`[${feed.id}] Google News link resolution failed: ${err.message} — keeping redirect links`);
        }
      }
    }
    for (const item of parsed.items || []) {
      const title = pickTitle(item);
      const rawLink = rssLinkOf(item);
      const content = pickContent(item);
      if (ytShorts && isShortItem(rawLink, title, content)) { shortsDropped++; continue; }
      const author = stripTags(item.creator || item.author || '').slice(0, 120) || null;
      if (feedBlocks && feedFilterDrop({ title, content, author, link: rawLink, summary: '' }, feedBlocks)) { filterDropped++; continue; }
      const id = rssIdOf(item, rawLink, title);
      const prevA = prevById.get(id);
      let link = rawLink;
      if (resolveGoogleNews && isGoogleNewsLink(link)) {
        const prevDirect = prevA?.link && !isGoogleNewsLink(prevA.link) ? prevA.link : null;
        link = prevDirect || resolvedGoogleLinks.get(link) || link;
      }
      const date = pickDate(item) ?? prevA?.date ?? now;
      const plain = stripTags(content);
      const summary = plain.slice(0, 300);
      let text = prevA?.text || null;
      const feedGivesEnough = plain.length >= TEXT_EXTRACT_MIN_LEN;
      if (wantText && !text && !feedGivesEnough && textBudget > 0 && now - date < retainMs && link) {
        textBudget--;
        try {
          text = await extractFullText(link);
          if (text) console.log(`[${feed.id}] extracted text: ${title.slice(0, 60)}`);
        } catch (err) {
          console.warn(`[${feed.id}] extract failed for ${link}: ${err.message}`);
        }
      }
      const art = {
        id,
        title,
        link,
        author,
        date,
        summary,
        content: sanitize(content),
        text,
        enclosures: pickEnclosures(item),
        fetchedAt: now,
      };
      const r = configFilterActions(art, feed.id, folders, configRules);
      if (r.hidden) { cfgHidden++; continue; }
      applyActions(art, r);
      art.media = mediaKindsOf(art);
      articles.push(art);
    }
    if (shortsDropped) console.log(`[${feed.id}] dropped ${shortsDropped} YouTube short(s)`);
    if (filterDropped) console.log(`[${feed.id}] dropped ${filterDropped} article(s) by the feed's word filter`);
    if (cfgHidden) console.log(`[${feed.id}] dropped ${cfgHidden} article(s) by the config filter`);
    const prevList = purgePrev(prev, { ytShorts, feedBlocks, cf: cList });
    let merged = mergeArticles(prevList, articles).sort((a, b) => b.date - a.date).filter(inWindow);
    if (resolveGoogleNews) {
      const pending = [...new Set(merged
        .filter((a) => isGoogleNewsLink(a.link) && !attemptedGoogleLinks.has(a.link))
        .map((a) => a.link))];
      if (pending.length) {
        try {
          const resolved = await resolveGoogleNewsLinks(pending);
          let healed = 0;
          for (const a of merged) {
            const direct = resolved.get(a.link);
            if (direct) { a.link = direct; healed++; }
          }
          if (healed) {
            merged = dedupeByLink(merged).sort((a, b) => b.date - a.date).filter(inWindow);
            console.log(`[${feed.id}] healed ${healed}/${pending.length} stored Google News redirect link(s)`);
          }
        } catch (err) {
          console.warn(`[${feed.id}] stored Google News link healing failed: ${err.message} — keeping redirect links`);
        }
      }
    }
    await fs.writeFile(file, JSON.stringify({ articles: merged }));
    index.feeds[feed.id] = {
      ...summarizeFeed({ ...feed, ...fmeta }, merged),
      status,
    };
    written.set(feed.id, merged);
    console.log(`[${feed.id}] ${merged.length} articles (last ${retentionDays} days, no cap) from "${fmeta.origTitle || fmeta.title}"`);
  };
  const chanFeeds = feeds.filter((f) => f.type === '4chan');
  const tgFeeds = feeds.filter((f) => isTelegramFeed(f));
  const ytFeeds = feeds.filter((f) => f.type !== '4chan' && !isTelegramFeed(f) && isYouTubeLike(f.url));
  const poolFeeds = feeds.filter((f) => f.type !== '4chan' && !isTelegramFeed(f) && !isYouTubeLike(f.url));
  const runOne = async (feed) => {
    try { await processFeed(feed); }
    catch (err) { failures++; console.error(`[${feed.id}] FAILED: ${err.message}`); }
  };
  const chanChain = (async () => { for (const feed of chanFeeds) await runOne(feed); })();
  const tgChain = (async () => { for (const feed of tgFeeds) await runOne(feed); })();
  const ytChain = (async () => { for (const feed of ytFeeds) await runOne(feed); })();
  const pool = Array.from({ length: Math.min(FETCH_CONCURRENCY, poolFeeds.length) }, async () => {
    while (poolFeeds.length) await runOne(poolFeeds.shift());
  });
  await Promise.all([...pool, chanChain, tgChain, ytChain]);
  for (const [oldId] of Object.entries(prevFeedMeta)) {
    if (!currentFeedIds.has(oldId)) {
      try {
        await fs.unlink(path.join(FEEDS_DIR, `${oldId}.json`));
        console.log(`[${oldId}] removed from config - purged feed data`);
      } catch {}
      for (const name of await fs.readdir(AVATARS_DIR).catch(() => []).then((l) => l || [])) {
        if (name.startsWith(`${oldId}.`)) await fs.unlink(path.join(AVATARS_DIR, name)).catch(() => {});
      }
    }
  }
  try {
    for (const name of await fs.readdir(FEEDS_DIR)) {
      if (!name.endsWith('.json')) continue;
      const fid = name.slice(0, -5);
      if (currentFeedIds.has(fid) || fid in prevFeedMeta) continue;
      try {
        await fs.unlink(path.join(FEEDS_DIR, name));
        console.log(`[${fid}] orphan feed data swept`);
      } catch {}
    }
  } catch {}
  const allArticles = [];
  for (const feed of feeds) {
    for (const a of written.get(feed.id) || []) allArticles.push({ ...a, _feed: feed.id });
  }
  const allFeedsJson = JSON.stringify({ articles: allArticles });
  await fs.writeFile(path.join(DATA_DIR, 'all-feeds.json'), allFeedsJson);
  await fs.writeFile(path.join(DATA_DIR, 'all-feeds.json.gz'), zlib.gzipSync(allFeedsJson, { level: 9 }));
  await fs.writeFile(path.join(DATA_DIR, 'index.json'), JSON.stringify(index));
  console.log(`done: ${Object.keys(index.feeds).length} feeds, ${failures} failure(s), keeping last ${retentionDays} days (no per-feed cap; 4chan feeds are live)`);
}
const invokedAsCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedAsCli) {
  main().catch((err) => { console.error(err); process.exit(1); });
}