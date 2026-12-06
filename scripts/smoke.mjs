import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
let pass = 0, fail = 0;
const ok = (cond, name) => { cond ? (pass++, console.log(`  ✓ ${name}`)) : (fail++, console.error(`  ✗ ${name}`)); };
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const now = Date.now();
const H = 3600e3;
const mkArticles = (feedId, titles) =>
  titles.map((t, i) => ({
    id: `${feedId}-${i}`, title: t, link: `https://example.com/${feedId}/${i}`,
    date: now - i * 3 * H - 5 * 60e3, author: 'Fixture Author',
    summary: `Summary for ${t}`, content: `<p>Body of ${t} with <b>markup</b>.</p>`,
    text: null, enclosures: [], fetchedAt: now,
  }));
const FIX = {
  'fixture-hn': {
    title: 'Hacker News', site: 'https://news.ycombinator.com', folder: 'tech',
    articles: mkArticles('fixture-hn', [
      'AI model beats benchmark',
      'Rust 2.0 released', 'Postgres 18 ships', 'New JS runtime',
      'Linux 7.0 out', 'Compiler optimizations', 'Open source drama',
      'WebGPU everywhere', 'Containers explained', 'Vim vs Emacs again',
    ]),
  },
  'fixture-verge': {
    title: 'The Verge', site: 'https://www.theverge.com', folder: 'tech',
    articles: mkArticles('fixture-verge', ['Phone review', 'Laptop preview', 'AI gadget', 'EV news', 'Space launch']),
  },
  'fixture-bbc': {
    title: 'BBC News', site: 'https://www.bbc.com/news', folder: 'news',
    articles: mkArticles('fixture-bbc', ['Election update', 'Climate summit', 'Market swing', 'Sports final', 'Tech regulation']),
  },
  'fixture-junk': {
    title: 'Junk Feed', site: 'https://junk.test', folder: 'junk',
    articles: [{
      id: 'fixture-junk-0', title: 'Hostile link article', link: 'javascript:alert(1)',
      date: now - 60 * 60e3, author: null, summary: 'junk',
      content: '<p>hello <iframe src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1"></iframe></p>',
      text: null, enclosures: [], fetchedAt: now,
    }],
  },
  'fixture-yt-down': {
    title: 'Down YT', site: '', folder: 'tech',
    articles: mkArticles('fixture-yt-down', ['Stale video story']),
  },
};
FIX['fixture-verge'].articles[2].text = '<p>Extracted full text present</p>';
FIX['fixture-verge'].articles[2].content = '<p>Short teaser only</p>';
// Backend filter flags ride on the article data (filters run in the fetcher, never in the browser)
FIX['fixture-verge'].articles[1].highlight = true;
const config = {
  settings: { siteName: 'My RSSFeed', theme: 'dark', refreshMinutes: 60 },
  folders: [], 
  feeds: [
    { id: 'fixture-hn', title: 'Hacker News', url: 'https://hnrss.test/frontpage', site: 'https://news.ycombinator.com', folder: 'tech' },
    { id: 'fixture-verge', title: 'The Verge', url: 'https://theverge.test/rss', site: 'https://www.theverge.com', folder: 'tech' },
    { id: 'fixture-bbc', title: 'BBC News', url: 'https://bbc.test/rss', site: 'https://www.bbc.com/news', folder: 'news' },
    { id: 'fixture-yt-down', title: 'Down YT', url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCDEAD00', site: '', folder: 'tech' },
  ],
};
const urlOf = Object.fromEntries(config.feeds.map((f) => [f.id, f.url]));
const index = {
  generatedAt: now,
  folders: [{ id: 'tech', name: 'Technology' }, { id: 'news', name: 'News' }],
  feeds: Object.fromEntries(Object.entries(FIX).map(([id, f]) => [id, {
    title: f.title, site: f.site, xml: urlOf[id] || null,
    origTitle: id === 'fixture-verge' ? 'The Verge (source self-title)' : null,
    image: id === 'fixture-bbc' ? 'https://www.bbc.test/logo.png' : (id === 'fixture-verge' ? 'data/avatars/fixture-verge.jpg' : null),
    folder: f.folder, folders: [f.folder],
    count: f.articles.length, newest: f.articles[0].date, oldest: f.articles.at(-1).date,
    status: id === 'fixture-junk'
      ? { ok: false, disabled: false, lastAttempt: now - 3600e3, lastSuccess: now - 48 * 3600e3, consecutiveFailures: 3, error: 'HTTP 500' }
      : { ok: true, disabled: false, lastAttempt: now - 600e3, lastSuccess: now - 600e3, consecutiveFailures: 0, error: null },
  }])),
};
const allFeeds = {
  articles: Object.entries(FIX).flatMap(([id, f]) => f.articles.map((a) => ({ ...a, _feed: id }))),
};
const TOTAL = Object.values(FIX).reduce((n, f) => n + f.articles.length, 0);
const html = (await fs.readFile(path.join(ROOT, 'index.html'), 'utf8'))
  .replace(/<script src="assets\/app\.js\?v=[^"]*"><\/script>/, ''); 
const appSrc = await fs.readFile(path.join(ROOT, 'assets/app.js'), 'utf8');
const dom = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
const { window } = dom;
let dataFlip = false; 
let indexCalls = 0;
window.fetch = async (url) => {
  const p = String(url).split('?')[0];
  if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
  if (p === 'data/index.json') { indexCalls++; return { ok: true, status: 200, json: async () => structuredClone(dataFlip ? { ...index, generatedAt: now + 45 * 60000 } : index) }; }
  if (p === 'data/all-feeds.json') {
    const payload = dataFlip
      ? { articles: [...allFeeds.articles, { ...allFeeds.articles[0], id: 'fixture-hn-fresh', title: 'Fresh synced story', date: now + 40 * 60000, summary: 'Fresh synced story' }] }
      : allFeeds;
    return { ok: true, status: 200, json: async () => structuredClone(payload) };
  }
  const m = p.match(/^data\/feeds\/(.+)\.json$/);
  if (m && FIX[m[1]]) return { ok: true, status: 200, json: async () => structuredClone({ articles: FIX[m[1]].articles }) };
  return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
};
window.eval(appSrc);
await settle(1200);
const $ = (s) => window.document.querySelector(s);
const $$ = (s) => [...window.document.querySelectorAll(s)];
const click = (elOrSel) => {
  const el = typeof elOrSel === 'string' ? $(elOrSel) : elOrSel;
  if (!el) throw new Error(`click target missing: ${elOrSel}`);
  el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
};
const rowCount = () => $$('#list .row').length;
console.log('boot');
ok(!$('#feeds_nav').classList.contains('hidden'), 'feeds panel visible');
ok(!!$('.tree-item[data-scope="all"]'), 'Newsfeed row renders');
ok(!$('#parent_starred'), 'Starred sidebar row removed');
ok(!$('#i-star'), 'star icon removed');
ok(!$('#pdinner_today'), 'Today sidebar row removed entirely');
ok($('#tree').textContent.includes('Technology'), 'folder renders (from generated index.folders)');
ok($('#tree').textContent.includes('Hacker News'), 'feeds render');
ok(!$('#reader-placeholder'), 'reader placeholder removed');
ok(window.document.documentElement.dataset.theme === 'dark', 'config settings apply on every load (theme)');
ok(Number($('#badge-all-items').textContent) === TOTAL, 'unread badge counts all feeds');
console.log('list + filter');
let rows = $$('#list .row');
ok(rows.length === TOTAL, `rows rendered (${rows.length})`);
ok(!$$('#list .row .dot').length, 'blue unread dot removed');
ok(!$$('#list .row .star-btn').length, 'star buttons removed');
ok($$('#list .row [data-act="toggle-read"]').length === rows.length, 'every row has the read/unread tick');
ok($$('#list .row [data-act="keep"]').length === rows.length, 'every row has keep-unread');
ok($$('#list .row').filter((r) => r.querySelector('.feed-name')?.textContent === 'Hacker News' && /show hn/i.test(r.querySelector('.row-title').textContent)).length === 0, 'backend-hidden articles are simply absent (the two Show HN threads never shipped in the data)');
ok($$('#list .row.highlight').length === 1 && /laptop/i.test($$('#list .row.highlight .row-title')[0].textContent), 'a backend highlight flag tints ONLY the flagged row');
console.log('default sort: oldest → newest');
ok($$('#list .row')[0].dataset.id === 'fixture-hn-9', 'the list opens oldest-first by default (the oldest article leads)');
ok($('#sort-items [data-sort="oldest"]').classList.contains('on'), 'the sort menu marks "Oldest first" as the active default');
click('#btn-more');
await settle(20);
click('#sort-items [data-sort="newest"]');
await settle(80);
ok($$('#list .row').at(-1).dataset.id === 'fixture-hn-9', 'toggling "Newest first" flips the order (the oldest article is now last)');
ok(JSON.parse(window.localStorage.getItem('ghrss:ui') || '{}').sortDir === 'newest', 'the sort choice persists');
click('#sort-items [data-sort="oldest"]');
await settle(80);
ok($$('#list .row')[0].dataset.id === 'fixture-hn-9', 'back to oldest-first for the rest of the flow');
click('#btn-more');
await settle(20);
console.log('reading');
const firstRow = $('#list .row');
const firstId = firstRow.dataset.id;
const firstLink = firstRow.querySelector('[data-act="open-original"]').getAttribute('href');
ok($('#list .row.unread [data-act="toggle-read"] use')?.getAttribute('href') === '#i-unread', 'unread rows show the ○ state icon (title carries the action)');
click(firstRow);
await settle(50);
ok(!!$('#reader-slot .reader-body'), 'article opens');
ok($('#reader-slot .reader-title a')?.href === firstLink, 'reader title links to the original article');
ok($('#list .row').classList.contains('expanded'), 'open row is highlighted in the list');
ok(Number($('#badge-all-items').textContent) === TOTAL - 1, 'opening marks read');
ok(window.location.hash === `#article/${firstId}`, 'opening an article puts its id in the URL (#article/<id>)');
console.log('feed images (channel avatars) are the icons when present');
{
  const bbcTree = $('.tree-item[data-scope="feed:fixture-bbc"] .favicon');
  ok(bbcTree?.src === 'https://www.bbc.test/logo.png', 'a feed with an image uses it as the sidebar icon (telegram channel avatars, YouTube channel art)');
  ok(!!$('.tree-item[data-scope="feed:fixture-bbc"] .favicon-tile[hidden]'), 'the initial-letter fallback tile ships hidden inside the wrap (a broken avatar degrades to it)');
  const hnTree = $('.tree-item[data-scope="feed:fixture-hn"] .favicon');
  ok(hnTree?.src.includes('google.com/s2/favicons'), 'a feed without an image keeps the site favicon service');
  const bbcRow = [...window.document.querySelectorAll('#list .row')].find((r) => r.dataset.id.startsWith('fixture-bbc'));
  ok(bbcRow?.querySelector('.row-meta .favicon')?.src === 'https://www.bbc.test/logo.png', 'article rows use the feed image as the row icon too');
  const vergeTree = $('.tree-item[data-scope="feed:fixture-verge"] .favicon');
  ok(vergeTree?.src.endsWith('data/avatars/fixture-verge.jpg'), `a self-hosted (relative-path) avatar renders as the icon, never falling back to the favicon service (${vergeTree?.src})`);
  const vergeRow = [...window.document.querySelectorAll('#list .row')].find((r) => r.dataset.id.startsWith('fixture-verge'));
  ok(vergeRow?.querySelector('.row-meta .favicon')?.src.endsWith('data/avatars/fixture-verge.jpg'), 'article rows use the self-hosted avatar path too');
  console.log('a feed with no site yet still shows its xml host favicon');
  {
    const ytDownTree = $('.tree-item[data-scope="feed:fixture-yt-down"] .favicon');
    ok(ytDownTree?.src === 'https://www.google.com/s2/favicons?domain=www.youtube.com&sz=64', `a never-succeeded YouTube feed (empty site, no image) falls back to its xml host for the favicon, not a letter tile (${ytDownTree?.src})`);
    ok(!!$('.tree-item[data-scope="feed:fixture-yt-down"] .favicon-tile[hidden]'), 'the fallback tile stays hidden behind the xml-host favicon');
    const ytDownRow = [...window.document.querySelectorAll('#list .row')].find((r) => r.dataset.id.startsWith('fixture-yt-down'));
    ok(ytDownRow?.querySelector('.row-meta .favicon')?.src === 'https://www.google.com/s2/favicons?domain=www.youtube.com&sz=64', 'article rows use the xml-host fallback too');
  }
}
console.log('reader prefers extracted full text over the feed teaser');
{
  click('#search-open');
  await settle(20);
  const s = $('#search-input');
  s.value = 'AI gadget';
  s.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(400);
  ok(rowCount() === 1, 'full-text fixture article found');
  const ftRow = $('#list .row');
  const ftId = ftRow.dataset.id;
  click(ftRow);
  await settle(50);
  ok($('#reader-slot .reader-body').textContent.includes('Extracted full text present'), 'the reader shows the extracted text (a.text)');
  ok(!$('#reader-slot .reader-body').textContent.includes('Short teaser only'), 'not the shorter feed teaser (a.content)');
  ok(!!$('#reader-slot [data-act="keep"]') && !!$('#reader-slot [data-act="toggle-read"]'), 'reader toolbar carries keep-unread + read toggle (narrow screens have no row buttons)');
  click('#search-close');
  await settle(50);
  ok(window.document.body.classList.contains('article-open'), 'clearing the search keeps the open article (search no longer closes it)');
  click($(`#list .row[data-id="${ftId}"] [data-act="toggle-read"]`)); 
  await settle(50);
  ok(Number($('#badge-all-items').textContent) === TOTAL - 1, 'state restored to one read article');
  click($('#reader-slot [data-act="collapse"]'));
  await settle(50);
  ok(!window.document.body.classList.contains('article-open'), 'reader collapsed');
}
console.log('double-click keeps the read row');
click($('#list .row')); 
await settle(30);
click($('#list .row')); 
await settle(50);
ok(!window.document.body.classList.contains('article-open'), 'reader closed');
ok(rowCount() === TOTAL, 'double-clicked article stays in the list (marked read, not removed)');
ok(!$('#list .row').classList.contains('unread'), 'the row now shows as read');
ok(Number($('#badge-all-items').textContent) === TOTAL - 1, 'badge unchanged by the collapse');
ok(!window.location.hash, 'collapsing the reader clears the hash (no history spam)');
console.log('moving on keeps the read row (Back/prev/k can still return to it)');
const secondRow = $$('#list .row')[1];
const secondId = secondRow.dataset.id;
click(secondRow);
await settle(50);
ok(rowCount() === TOTAL, 'the previously read row lingers (tick flips in place, no vanish)');
ok(!!$(`#list .row[data-id="${firstId}"]`), 'the old row is still in the list for Back/Previous to return to');
ok(window.document.body.classList.contains('article-open'), 'new article is selected');
console.log('browser Back/Forward (deep-link history)');
window.location.hash = `#article/${firstId}`; 
window.dispatchEvent(new window.Event('hashchange')); 
await settle(50);
ok($('#reader-slot .reader')?.dataset.id === firstId, 'Back reopens the previous article');
ok($(`#list .row[data-id="${firstId}"]`), 'Backed-into article is in the list again (it was read)');
window.location.hash = `#article/${secondId}`; 
window.dispatchEvent(new window.Event('hashchange'));
await settle(50);
ok($('#reader-slot .reader')?.dataset.id === secondId, 'Forward returns to the next article');
console.log('popstate-driven navigation (WebView hardening)');
window.location.hash = `#article/${firstId}`;
window.dispatchEvent(new window.Event('popstate')); 
await settle(50);
ok($('#reader-slot .reader')?.dataset.id === firstId, 'popstate-driven Back reopens the article');
window.location.hash = `#article/${secondId}`;
window.dispatchEvent(new window.Event('popstate'));
await settle(50);
ok($('#reader-slot .reader')?.dataset.id === secondId, 'popstate-driven Forward returns to the article');
console.log('mark unread');
click(`#list .row[data-id="${secondId}"] [data-act="toggle-read"]`);
await settle(50);
ok(Number($('#badge-all-items').textContent) === TOTAL - 1, 'mark unread restores count (the first article stays read)');
console.log('keep unread actually un-reads');
ok(!!$(`#list .row[data-id="${firstId}"]`), 'the read row lingers in place');
click(`#list .row[data-id="${firstId}"] [data-act="keep"]`);
await settle(50);
ok(Number($('#badge-all-items').textContent) === TOTAL, 'keep-unread deletes the read entry too (the badge counts it again)');
ok($(`#list .row[data-id="${firstId}"] [data-act="keep"]`)?.getAttribute('aria-pressed') === 'true', 'the keep button reports its pressed state');
ok($(`#list .row[data-id="${firstId}"] [data-act="keep"] use`)?.getAttribute('href') === '#i-bookmark-on', 'a kept article shows the FILLED bookmark glyph');
ok($$('#list .row')[1].querySelector('[data-act="keep"] use')?.getAttribute('href') === '#i-bookmark', 'an un-kept article shows the outline bookmark glyph (the old eye-off path rendered broken)');
click(`#list .row[data-id="${firstId}"] [data-act="keep"]`); 
await settle(50);
click($('#reader-slot [data-act="collapse"]'));
await settle(50);
console.log('mark-all split: the age slider');
const slider = () => $('#mark-age-slider');
const setAge = (w, days) => {
  const s = w.document.querySelector('#mark-age-slider');
  if (!s) throw new Error('mark-age slider missing');
  s.value = String(days);
  s.dispatchEvent(new w.Event('input', { bubbles: true }));
  s.dispatchEvent(new w.Event('change', { bubbles: true }));
};
click('#btn-mark-all-split');
await settle(20);
ok(!$('#mark-menu').classList.contains('hidden'), 'mark menu opens');
ok(!$('#mark-alt-toggle'), 'the inverse-direction expander is gone — one action at a time');
ok(!$('#mark-group-read') && !$('#mark-group-unread'), 'the dual preset groups are gone');
ok(!$$('#mark-menu .dropdown-item').length, 'the age preset buttons are gone');
ok(!$('#mark-date-read') && !$('#mark-date-unread'), 'the Before…/Since… date pickers are gone');
ok(!!slider(), 'the age slider exists');
ok(slider().min === '1' && slider().max === '30' && slider().step === '1', 'the slider spans 1–30 days');
ok(Number(slider().value) === 7, 'the slider opens at its default of 7 days');
ok($('#mark-age-title').textContent === 'Mark as read', 'unread articles exist → the offered action is mark-as-read');
ok($('#mark-age-desc').textContent === 'Articles older than', 'the sentence names the cutoff');
ok($('#mark-age-value').textContent === '7 days', 'the live value reads as a sentence');
ok($('#mark-age-apply').textContent === 'Mark as read', 'the apply button names the direction');
ok($('#mark-age-count').textContent === 'Nothing to mark here', '7 days: nothing that old is unread (fixtures span ~27 h)');
ok(slider().getAttribute('aria-valuetext') === '7 days', 'the slider announces its value to screen readers');
setAge(window, 1);
await settle(20);
ok($('#mark-age-value').textContent === '1 day', 'dragging updates the value live (singular grammar)');
ok($('#mark-age-count').textContent === 'Will mark 2 articles', 'the count preview names the day-old HN pair');
ok(slider().getAttribute('aria-valuetext') === '1 day', 'the announced value tracks the drag');
click('#mark-age-apply');
await settle(80);
ok($('#toast-text').textContent.includes('Marked 2 articles older than a day as read'), 'apply marks exactly the previewed set');
ok(rowCount() === TOTAL - 2, 'marked articles re-filter out');
ok($('#mark-menu').classList.contains('hidden'), 'apply closes the menu');
click($('#toast-action'));
await settle(50);
ok(rowCount() === TOTAL, 'undo restores the rows');
console.log('the dragged value persists across opens');
click('#btn-mark-all-split');
await settle(20);
ok(Number(slider().value) === 1, 'the menu reopens at the last-used value');
ok($('#mark-age-count').textContent === 'Will mark 2 articles', 'the preview rebuilds on open');
setAge(window, 7);
click('#btn-mark-all-split');
await settle(20);
console.log('filter-invisible restores explain themselves');
click('#badge-all-items');
await settle(80);
ok(rowCount() === 0, 'caught up: the unread view is empty');
ok($('#empty h3').textContent === 'All caught up 🎉', 'the caught-up empty state shows');
click('#search-open');
await settle(20);
const nz = $('#search-input');
nz.value = 'zzz-no-such-words';
nz.dispatchEvent(new window.Event('input', { bubbles: true }));
await settle(400);
ok(rowCount() === 0, 'a no-match search empties the view');
ok($('#empty h3').textContent === 'No matches', 'the empty state names the search');
click('#btn-mark-all-split');
await settle(20);
ok($('#mark-age-title').textContent === 'Mark as unread', 'caught up → the offered action is mark-as-unread');
ok($('#mark-age-desc').textContent === 'Read articles from the last', 'the restore direction describes its window');
ok($('#mark-age-apply').textContent === 'Mark as unread', 'the apply button flips with the direction');
setAge(window, 1);
await settle(20);
ok($('#mark-age-count').textContent === 'Will mark 20 articles', 'the preview names the twenty sub-day reads');
click('#mark-age-apply');
await settle(120);
ok($('#toast-text').textContent.includes('Marked 20 articles from a day ago as unread'), 'from-a-day-ago restores exactly the twenty sub-day reads');
ok($('#toast-text').textContent.includes('— hidden by the search'), 'the toast names the search that hides every restored row');
ok($('#toast-action-2').textContent === 'Clear search', 'the one-click Clear-search companion rides along');
ok(rowCount() === 0, 'the restored rows stay hidden behind the search');
click($('#toast-action-2'));
await settle(200);
ok(rowCount() === 20, 'Clear search reveals the restored sub-day rows');
click('#badge-all-items');
await settle(80);
ok(rowCount() === 0, 're-marked everything read for the wide-window restore');
click('#btn-mark-all-split');
await settle(20);
setAge(window, 30);
await settle(20);
ok($('#mark-age-count').textContent === 'Will mark 22 articles', 'a 30-day window covers every read article');
click('#mark-age-apply');
await settle(120);
ok($('#toast-text').textContent.includes('Marked 22 articles from 30 days ago as unread'), 'the widest restore window un-reads everything');
ok(rowCount() === TOTAL, 'every fixture row is back');
console.log('search');
click('#search-open');
await settle(20);
ok(!$('#search-box').classList.contains('hidden'), 'search expands');
const sinput = $('#search-input');
sinput.value = 'AI model';
sinput.dispatchEvent(new window.Event('input', { bubbles: true }));
await settle(400);
ok(rowCount() === 1, 'search narrows rows');
click('#search-close');
await settle(50);
ok(rowCount() === TOTAL, 'closing search clears the active filter');
ok($('#search-input').value === '', 'search input cleared');
console.log('views and date filter are gone — list is the only view');
ok(!$('#layouts'), 'the ⋯ menu View section (layouts) is gone');
ok(!$('#date-range'), 'the ⋯ menu Date section is gone');
ok(!$('#menu-settings') && !$('#settings-modal'), 'the Settings entry and Reading-settings modal are gone');
ok(!$$('#mark-menu [data-read-age]').length, 'the "By when you read them" presets are gone');
ok($('#list').classList.contains('view-list'), 'the list view is the one and only view');
ok($('#list').className.includes('density-comfort'), 'the default density applies');
console.log('header menus: minimal and reordered — Today / Recently read / Multiple select are gone');
click('#btn-more');
await settle(30);
ok(!$('#header-menu').classList.contains('hidden'), 'header menu opens');
ok(!$$('#status-items [data-status="today"]').length, 'no Today status item');
ok(!$$('#status-items [data-status="recently-read"]').length, 'no Recently read status item');
ok($$('#status-items .dropdown-item').length === 2, 'exactly two list statuses remain (All / Unread)');
ok(!$('#menu-select-mode'), 'no Multiple select entry');
ok(!$('#bulk-bar'), 'the bulk action bar is gone');
ok(!$('#i-bulk') && !$('#i-today') && !$('#i-eyeoff'), 'dead SVG symbols removed (bulk, today, eye-off)');
const menuOrder = $$('#header-menu .dropdown-item').map((b) => b.id || b.dataset.status || b.dataset.sort);
ok(JSON.stringify(menuOrder) === JSON.stringify(['all', 'unread', 'menu-refresh', 'newest', 'oldest', 'menu-reset-read']), `menu order: statuses → refresh → sort → reset (${menuOrder.join(', ')})`);
ok(!$('#btn-show-filtered'), 'the "Show filtered-out articles" button is gone (hidden articles never reach the browser)');
ok(!html.includes('id="i-eye"'), 'the now-unused eye icon symbol is pruned with it');
ok(!$('.row [title="Filtered"]'), 'no [filtered] tags: filtering is server-side only');
click('#btn-more');
await settle(20);
console.log('reset read state (menu)');
click('#btn-more');
await settle(20);
click('#menu-reset-read');
await settle(20);
ok(!$('#confirm-modal').classList.contains('hidden'), 'reset read state asks for confirmation');
click('#confirm-yes');
await settle(50);
ok(Number($('#badge-all-items').textContent) === TOTAL, 'reset makes every article unread');
ok(window.localStorage.getItem('ghrss:read') === '{}', 'stored read state is emptied');
ok(window.localStorage.getItem('ghrss:kept') === '{}', 'stored keep-unread state is emptied');
console.log('tab title format');
const tRow = $('#list .row');
const tTitle = tRow.querySelector('.row-title').textContent;
ok($('#badge-all-items').dataset.markread === 'all', 'Newsfeed badge is a working mark-all tick');
const unreadBefore = Number($('#badge-all-items').textContent);
click(tRow);
await settle(50);
ok(window.document.title === `(${unreadBefore - 1}) My RSSFeed - ${tTitle}`, 'open article → "(N) My RSSFeed - Article title"');
await settle(20);
click($('#list .row')); 
await settle(50);
ok(window.document.title === `(${unreadBefore - 1}) My RSSFeed`, 'closing → back to "(N) My RSSFeed"');
ok(!!$('#last-updated a[href="https://github.com/DarkReaperBoy/rssfeed"]'), 'sidebar footer credits the project');
ok($('#last-updated-text').textContent.includes('Updated'), 'updated line still shows under the credit');
console.log('mark-all ⇄ mark-as-unread toggle (same button)');
const rowsBeforeMarkAll = rowCount();
click('#badge-all-items');
await settle(50);
ok(rowCount() === 0, 'badge tick marks the whole Newsfeed read');
ok($('#empty').textContent.includes('All caught up'), 'empty state says "All caught up 🎉"');
ok(!!$('#empty .empty-hint'), 'caught-up hint points at the flipped button');
ok($('#btn-mark-all').title === 'Mark all as unread', 'the SAME button flips to "Mark all as unread"');
click('#btn-mark-all-split');
await settle(20);
ok($('#mark-age-title').textContent === 'Mark as unread', 'caught up → the menu offers mark-as-unread');
click('#btn-mark-all-split');
await settle(20);
click('#btn-mark-all');
await settle(20);
ok(!$('#confirm-modal').classList.contains('hidden'), 'mark-as-unread asks for confirmation');
click('#confirm-yes');
await settle(50);
ok(rowCount() === rowsBeforeMarkAll, 'mark as unread restores every article');
ok($('#toast-text').textContent.includes('articles as unread'), 'restore toast reports the count');
ok($('#btn-mark-all').title === 'Mark all as read', 'button flips back once articles are unread');
click('#btn-mark-all-split');
await settle(20);
ok($('#mark-age-title').textContent === 'Mark as read', 'the menu flips back with the articles');
click('#btn-mark-all-split');
await settle(20);
click('#badge-all-items'); 
await settle(50);
ok(rowCount() === 0, 'badge tick re-marks everything read');
click('#btn-mark-all-split');
await settle(20);
setAge(window, 1);
await settle(20);
click('#mark-age-apply');
await settle(80);
ok($('#toast-text').textContent.includes('Marked 20 articles from a day ago as unread'), 'bulk mark-all-read, then from-a-day-ago: exactly the sub-day news returns');
ok(rowCount() === 20, 'exactly the twenty sub-day articles came back');
ok($('#btn-mark-all').title === 'Mark all as read', 'with unread articles back, the button offers read again');
click('#badge-all-items');
await settle(50);
ok(rowCount() === 0, 'badge tick re-marks everything read for the caught-up restore');
click('#btn-mark-all'); 
await settle(20);
click('#confirm-yes');
await settle(50);
ok(rowCount() === rowsBeforeMarkAll, 'the plain caught-up restore still brings everything back');
console.log('the widest restore window un-reads everything');
click('#badge-all-items'); 
await settle(50);
ok(rowCount() === 0, 'badge tick re-marks everything read for the window test');
click('#btn-mark-all-split');
await settle(20);
setAge(window, 30);
await settle(20);
ok($('#mark-age-count').textContent === 'Will mark 22 articles', 'the 30-day restore window covers every read article');
click('#mark-age-apply');
await settle(120);
ok(rowCount() === rowsBeforeMarkAll, 'the widest window restores every read article');
console.log('zero-result toasts name the data boundary');
click('#btn-mark-all-split');
await settle(20);
setAge(window, 30);
await settle(20);
ok($('#mark-age-count').textContent === 'Nothing to mark here', 'nothing is older than 30 days (fixtures span ~27 h)');
click('#mark-age-apply');
await settle(120);
ok($('#toast-text').textContent.includes('No unread articles older than 30 days here'), 'read-side zero toast explains itself');
ok($('#toast-text').textContent.includes('data goes back to'), 'a cutoff past the data start names the boundary');
ok($('#toast-text').textContent.includes(new Date(FIX['fixture-hn'].articles.at(-1).date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })), 'the boundary date is the oldest article in the scope');
click('#tree .tree-item[data-scope="feed:fixture-hn"] .badge'); 
await settle(60);
click('.tree-item[data-scope="feed:fixture-hn"]'); 
await settle(60);
click('#btn-mark-all-split');
await settle(20);
ok($('#mark-age-title').textContent === 'Mark as unread', 'the caught-up feed view offers the restore direction');
setAge(window, 1);
await settle(20);
ok($('#mark-age-count').textContent === 'Will mark 8 articles', 'the preview names the eight sub-day reads in this feed');
click('#mark-age-apply');
await settle(120);
ok($('#toast-text').textContent.includes('Marked 8 articles from a day ago as unread'), 'from-a-day-ago un-reads exactly the eight sub-day reads in this feed');
click('#btn-mark-all-split');
await settle(20);
ok($('#mark-age-title').textContent === 'Mark as read', 'with the eight back, the read direction returns');
setAge(window, 1);
await settle(20);
ok($('#mark-age-count').textContent === 'Nothing to mark here', 'the eight unread articles are all sub-day');
click('#mark-age-apply');
await settle(120);
ok($('#toast-text').textContent === 'No unread articles older than a day here', 'cutoff within the data window: plain zero-result toast, no boundary clause');
click('.tree-item[data-scope="feed:fixture-hn"] .badge');
await settle(80);
click('#btn-mark-all');
await settle(20);
ok(!$('#confirm-modal').classList.contains('hidden'), 'caught up again → the button offers the mass un-read');
click('#confirm-yes');
await settle(80);
ok(rowCount() === 10, 'the caught-up restore brings the feed back (10 visible HN articles)');
click('.tree-item[data-scope="all"]'); 
await settle(60);
click('#badge-all-items'); 
await settle(60);
click('#btn-mark-all'); 
await settle(20);
click('#confirm-yes');
await settle(80);
ok(rowCount() === rowsBeforeMarkAll, 'state restored: everything unread again');
console.log('Newsfeed badge marks ALL feeds, even from inside a feed view');
click('.tree-item[data-scope="feed:fixture-verge"]'); 
await settle(60);
ok($('#scope-title').textContent === 'The Verge', 'viewing a single feed');
click('#badge-all-items'); 
await settle(150);
ok($('#toast-text').textContent.includes(`Marked ${TOTAL} articles as read`), `the Newsfeed badge covered every feed (${TOTAL}, not just the one in view)`);
click($('#toast-action'));
await settle(60);
click('.tree-item[data-scope="all"]'); 
await settle(60);
console.log('an info toast never stomps a live Undo');
click('#badge-all-items'); 
await settle(150);
ok($('#toast-action').style.display !== 'none', 'the mark-all toast carries a live Undo button');
const undoToastText = $('#toast-text').textContent;
click('#btn-more'); 
await settle(20);
click('#menu-refresh'); 
await settle(500);
ok($('#toast-text').textContent === undoToastText, 'the info toast does NOT replace the live Undo');
ok($('#toast-action').style.display !== 'none', 'the Undo button is still there');
click($('#toast-action')); 
await settle(60);
console.log('j/k keyboard navigation');
const idsNow = $$('#list .row').map((r) => r.dataset.id);
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'j', bubbles: true }));
await settle(80);
ok($('#reader-slot .reader')?.dataset.id === idsNow[0], 'j opens the first visible article when nothing is open');
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'j', bubbles: true }));
await settle(80);
ok($('#reader-slot .reader')?.dataset.id === idsNow[1], 'j again moves to the next article');
console.log('Escape peels one layer at a time');
click('#btn-more');
await settle(20);
ok(!$('#header-menu').classList.contains('hidden'), 'the \u22ef menu opens over the article');
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await settle(40);
ok($('#header-menu').classList.contains('hidden'), 'Escape closes the menu');
ok(window.document.body.classList.contains('article-open'), 'the open article SURVIVES that Escape (menu and article no longer close together)');
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await settle(60);
ok(!window.document.body.classList.contains('article-open'), 'a bare Escape closes the reader');
const rowsMid = $$('#list .row').map((r) => r.dataset.id);
click(`#list .row[data-id="${rowsMid[3]}"]`);
await settle(60);
window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', bubbles: true }));
await settle(80);
ok($('#reader-slot .reader')?.dataset.id === rowsMid[2], 'k walks back to the article above (the just-read row lingers)');
click('#btn-mark-all-split');
await settle(20);
setAge(window, 3);
await settle(20);
ok(!$('#mark-menu').classList.contains('hidden'), 'slider input events keep the menu open');
click('#mark-age-slider');
await settle(20);
ok(!$('#mark-menu').classList.contains('hidden'), 'clicking the slider keeps the menu open');
click('#btn-mark-all-split');
await settle(20);
console.log('sync: refresh picks up new data + announces it');
const rowsBeforeSync = rowCount();
dataFlip = true;
click('#menu-refresh');
await settle(500);
ok($('#toast-text').textContent.includes('1 new article synced'), 'refresh announces the synced article');
ok($('#last-updated-text').textContent.includes('just now'), 'updated line refreshes');
ok(rowCount() === rowsBeforeSync + 1, 'the fresh article appears in the list');
dataFlip = false;
click('#menu-refresh');
await settle(500);
ok($('#toast-text').textContent.includes('Already up to date'), 'manual refresh with unchanged data says "Already up to date"');
ok(rowCount() === rowsBeforeSync, 'state settles back to the fixture data');
indexCalls = 0;
for (let i = 0; i < 5; i++) click('#menu-refresh');
await settle(600);
ok(indexCalls === 2, `five rapid manual refreshes coalesce into one follow-up run (${indexCalls} index reads)`);
ok($('#toast-text').textContent.includes('Already up to date'), 'the coalesced refresh still reports its result');
click('#badge-all-items'); 
await settle(50);
click('#btn-mark-all-split');
await settle(20);
setAge(window, 30);
await settle(20);
click('#mark-age-apply');
await settle(120);
ok(rowCount() === rowsBeforeMarkAll, 'the 30-day restore clears the navigation reads before the folder test');
console.log('folder click selects, chevron expands');
const folderSel = '#tree .tree-folder .tree-item[data-folder="tech"]';
click(folderSel);
await settle(50);
let fRow = $(folderSel);
ok($('#scope-title').textContent === 'Technology', 'clicking a folder selects it');
ok(!fRow.closest('.tree-folder').classList.contains('open'), 'selecting the folder does NOT expand it');
ok(rowCount() === 16, 'folder view shows its feeds\' articles');
click(fRow.querySelector('.chev'));
await settle(50);
fRow = $(folderSel);
ok(fRow.closest('.tree-folder').classList.contains('open'), 'the chevron toggle expands the folder');
ok($$('#tree .tree-folder.open .tree-children .tree-item').length === 3, 'feed rows visible inside the folder');
ok($('#scope-title').textContent === 'Technology', 'expanding keeps the folder selected');
click($(folderSel).querySelector('.chev'));
await settle(50);
ok(!$(folderSel).closest('.tree-folder').classList.contains('open'), 'chevron collapses the folder');
ok($('#scope-title').textContent === 'Technology', 'collapsing keeps the folder selected');
click('.tree-item[data-scope="all"]'); 
await settle(50);
console.log('scope navigation starts the list at the top');
{
  const list = $('#list');
  list.scrollTop = 640;
  ok(list.scrollTop === 640, 'the list is scrolled down before navigating');
  click(folderSel);
  await settle(50);
  ok(list.scrollTop === 0, 'clicking a folder after scrolling returns the list to the top');
  list.scrollTop = 420;
  click('.tree-item[data-scope="feed:fixture-verge"]');
  await settle(50);
  ok(list.scrollTop === 0, 'clicking a feed after scrolling returns the list to the top');
  list.scrollTop = 300;
  click('.tree-item[data-scope="all"]');
  await settle(50);
  ok(list.scrollTop === 0, 'clicking the all-news row after scrolling returns the list to the top');
  list.scrollTop = 260;
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'ghrss:read' }));
  await settle(80);
  ok(list.scrollTop === 260, 'a background re-render (read state sync) still keeps the reading position');
  list.scrollTop = 0;
}
console.log('hostile feed links never become URLs');
{
  const junkRow = $('#list .row[data-id="fixture-junk-0"]');
  ok(!!junkRow, 'junk-feed article renders');
  ok(junkRow.querySelector('[data-act="open-original"]').getAttribute('href') === '#', 'a javascript: "link" degrades to # (never an executable href)');
  click(junkRow);
  await settle(60);
  ok(!$('#reader-slot .reader-title a'), 'the reader title is plain text when there is no usable http(s) link');
  ok(!!$('#reader-slot .reader-body iframe') && $('#reader-slot .reader-body iframe').src.includes('w.soundcloud.com/player/'), 'feed-embedded SoundCloud players survive the client sanitizer (allowlist now matches the server)');
  click($('#reader-slot [data-act="collapse"]'));
  await settle(50);
}
console.log('YouTube chapter timestamps become seekable links (Inoreader parity)');
{
  const vid = 'dQw4w9WgXcQ';
  const watch = `https://www.youtube.com/watch?v=${vid}`;
  const ytArts = [
    { id: 'yts-1', title: 'The Linux video with chapters', link: watch, date: now - 3600e3, author: 'Chan', summary: 's',
      content: '<p>Chapters:<br>0:00 The Hacker News post<br>1:07 Some brief context<br>2:04 The bugs in question<br>6:40 And then there\'s Chainguard<br>8:43 Why talk about this on a Linux channel?<br>10:03 The other half of the title<br>14:55 Outtakes<br>1:02:03 Hour-form chapter</p>',
      text: null, enclosures: [], fetchedAt: now },
    { id: 'yts-2', title: 'Not a video', link: 'https://example.test/plain', date: now - 2 * 3600e3, author: null, summary: 's',
      content: '<p>clock 24:61, ratio a1:07, v1.2.3, 1:2, and 1:2345 must all stay plain</p>', text: null, enclosures: [], fetchedAt: now },
    { id: 'yts-3', title: 'Link-wrapped timestamps', link: watch, date: now - 3 * 3600e3, author: null, summary: 's',
      content: '<p><a href="https://example.test/x">inside 1:07 stays</a> — outside 2:04 links</p>', text: null, enclosures: [], fetchedAt: now },
    { id: 'yts-4', title: 'Rapid fire', link: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', date: now - 4 * 3600e3, author: null, summary: 's',
      content: '<p>also watch <a href="https://www.youtube.com/watch?v=bbbbbbbbbbb">https://www.youtube.com/watch?v=bbbbbbbbbbb</a><br>0:00 start<br>1:00 one<br>2:00 two<br>3:00 three</p>', text: null, enclosures: [], fetchedAt: now },
  ];
  const idxY = { generatedAt: now, folders: [], feeds: { 'fixture-yt': { title: 'Yt Chapters', site: 'https://y.test', folder: null, folders: [], count: ytArts.length, newest: now - 3600e3, oldest: now - 3 * 3600e3 } } };
  const domY = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wY = domY.window;
  wY.fetch = async (u) => {
    const p = String(u).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(idxY) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone({ articles: ytArts.map((a) => ({ ...a, _feed: 'fixture-yt' })) }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wY.eval(appSrc);
  await settle(1200);
  const rowY = (id) => [...wY.document.querySelectorAll('#list .row')].find((r) => r.dataset.id === id);
  const bodyY = () => wY.document.querySelector('#reader-slot .reader-body');
  const tsAll = () => [...bodyY().querySelectorAll('a.ts')];
  rowY('yts-1').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(tsAll().length === 8, `every chapter timestamp became a link (${tsAll().length})`);
  ok(tsAll().every((a) => a.getAttribute('target') === '_blank' && a.getAttribute('rel') === 'noopener noreferrer'), 'timestamp links open safely (target _blank + noopener)');
  ok(tsAll().map((a) => a.dataset.t).join(',') === '0,67,124,400,523,603,895,3723', `seconds are computed from M:SS and H:MM:SS forms (${tsAll().map((a) => a.dataset.t).join(',')})`);
  ok(tsAll().every((a) => a.href === `${watch}&t=${a.dataset.t}s`), 'each href points at the same video at that second');
  ok(tsAll()[1].textContent === '1:07' && tsAll()[7].textContent === '1:02:03', 'the visible link text stays the raw timestamp');
  ok(tsAll().every((a) => a.title === 'Jump to this point'), 'each timestamp carries its jump title');
  const facade = bodyY().querySelector('.embed[data-self="1"] .embed-facade');
  ok(!!facade, 'the article video itself renders as the click-to-play facade');
  ok(facade.querySelector('img').src === `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`, 'the facade uses the video thumbnail');
  ok(!bodyY().querySelector('.embed:not([data-self="1"])'), 'no other embed was created in this article');
  console.log('plain left-click on a timestamp mounts the player at that second');
  tsAll()[3].dispatchEvent(new wY.MouseEvent('click', { bubbles: true, cancelable: true }));
  await settle(60);
  const ifr = bodyY().querySelector('.embed[data-self="1"] iframe');
  ok(!!ifr && ifr.src === `https://www.youtube-nocookie.com/embed/${vid}?autoplay=1&enablejsapi=1&start=400`, 'the 6:40 click starts the embed at 400s (autoplay from that point)');
  ok(!bodyY().querySelector('.embed[data-self="1"] .embed-facade'), 'the facade is gone once the player mounts');
  console.log('a second timestamp seeks the live player in place (no remount)');
  const sent = [];
  ifr.contentWindow.postMessage = (m) => sent.push(m);
  tsAll()[7].dispatchEvent(new wY.MouseEvent('click', { bubbles: true, cancelable: true }));
  await settle(60);
  ok(sent.length === 1 && sent[0].includes('"func":"seekTo"') && sent[0].includes('3723'), 'the 1:02:03 click posts a seekTo(3723) to the running player');
  ok(bodyY().querySelector('.embed[data-self="1"] iframe') === ifr, 'the iframe was not remounted (a seek, not a reload)');
  console.log('modified clicks keep the native open-in-new-tab behavior');
  const evCtrl = new wY.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  tsAll()[2].dispatchEvent(evCtrl);
  await settle(60);
  ok(!evCtrl.defaultPrevented && sent.length === 1, 'Ctrl-click is not intercepted (the browser opens the timestamped YouTube URL)');
  wY.document.querySelector('#reader-slot [data-act="collapse"]').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(50);
  rowY('yts-2').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(!wY.document.querySelector('#reader-slot .reader-body a.ts'), 'a non-YouTube article never linkifies its times');
  wY.document.querySelector('#reader-slot [data-act="collapse"]').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(50);
  rowY('yts-3').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(wY.document.querySelectorAll('#reader-slot .reader-body a.ts').length === 1, 'only the timestamp OUTSIDE the existing link was wrapped');
  const plain = wY.document.querySelector('#reader-slot .reader-body a:not(.ts)');
  ok(!!plain && plain.textContent.includes('1:07') && !plain.querySelector('a'), 'the time inside an existing link stayed plain text (no nested anchors)');
  wY.document.querySelector('#reader-slot [data-act="collapse"]').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(50);
  console.log('rapid timestamp spam + a competing video link in the description');
  rowY('yts-4').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(wY.document.querySelectorAll('#reader-slot .reader-body .embed').length === 2, 'the description\'s foreign video link ALSO became a facade (plus the article\'s own)');
  ok(!!wY.document.querySelector('#reader-slot .reader-body .embed[data-self="1"]'), 'the article\'s own embed is marked apart from the foreign one');
  const rapidAnchors = [...wY.document.querySelectorAll('#reader-slot .reader-body a.ts')];
  ok(rapidAnchors.length === 4, `the four chapter times linkified (${rapidAnchors.length})`);
  const sentRapid = [];
  const selfWrap = wY.document.querySelector('#reader-slot .reader-body .embed[data-self="1"]');
  selfWrap.querySelector('button').dispatchEvent(new wY.MouseEvent('click', { bubbles: true }));
  await settle(50);
  const rapidIfr = selfWrap.querySelector('iframe');
  ok(!!rapidIfr && rapidIfr.src.includes('/embed/aaaaaaaaaaa'), 'playing the article video mounts the self embed');
  rapidIfr.contentWindow.postMessage = (m) => sentRapid.push(m);
  for (let i = 0; i < 30; i++) rapidAnchors[i % rapidAnchors.length].dispatchEvent(new wY.MouseEvent('click', { bubbles: true, cancelable: true }));
  await settle(150);
  ok(sentRapid.length === 30 && sentRapid.every((m) => m.includes('"func":"seekTo"')), `30 rapid timestamp clicks all became seeks (${sentRapid.length})`);
  ok(selfWrap.querySelector('iframe') === rapidIfr, 'the spam never remounted the player');
  ok(wY.document.querySelectorAll('#reader-slot .reader-body .embed').length === 2, 'both embeds stay exactly as they were');
  domY.window.close();
}
console.log('telegram videos play natively; an expired token falls back to the post link');
{
  const tgLink = 'https://t.me/s/demochan/103';
  const arts = [
    { id: 'tgv-1', title: 'Video (0:21)', link: tgLink, date: now - 3600e3, author: null, summary: 's',
      content: `<p><video controls preload="metadata" poster="https://cdn4.telesco.pe/file/vthumb.jpg" src="https://cdn4.telesco.pe/file/v.mp4?token=expiredlongago"></video></p><p><a href="${tgLink}">View on Telegram</a></p>`,
      text: null, enclosures: [{ url: 'https://cdn4.telesco.pe/file/vthumb.jpg', type: 'image/thumbnail' }], fetchedAt: now },
    { id: 'tgv-2', title: 'Plain mp4', link: 'https://example.test/mp4post', date: now - 2 * 3600e3, author: null, summary: 's',
      content: '<p><video controls preload="metadata" src="https://example.test/clip.mp4"></video></p>',
      text: null, enclosures: [], fetchedAt: now },
    { id: 'tgv-3', title: 'GIF', link: tgLink, date: now - 3 * 3600e3, author: null, summary: 's',
      content: `<p><video autoplay loop muted playsinline preload="metadata" poster="https://cdn4.telesco.pe/file/gifthumb.jpg" src="https://cdn4.telesco.pe/file/gif.mp4?token=expiredlongago"></video></p><p><a href="${tgLink}">View on Telegram</a></p>`,
      text: null, enclosures: [{ url: 'https://cdn4.telesco.pe/file/gifthumb.jpg', type: 'image/thumbnail' }], fetchedAt: now },
  ];
  const idxT = { generatedAt: now, folders: [], feeds: { 'fixture-tg': { title: 'Tg Videos', site: 'https://t.me/s/demochan', folder: null, folders: [], count: arts.length, newest: now - 3600e3, oldest: now - 2 * 3600e3 } } };
  const domT = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wT = domT.window;
  wT.fetch = async (u) => {
    const p = String(u).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(idxT) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone({ articles: arts.map((a) => ({ ...a, _feed: 'fixture-tg' })) }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wT.eval(appSrc);
  await settle(1200);
  const rowT = (id) => [...wT.document.querySelectorAll('#list .row')].find((r) => r.dataset.id === id);
  rowT('tgv-1').dispatchEvent(new wT.MouseEvent('click', { bubbles: true }));
  await settle(80);
  const vid = wT.document.querySelector('#reader-slot .reader-body video');
  ok(!!vid && vid.controls === true && vid.preload === 'metadata', 'the telegram video renders in the native player with controls');
  ok(vid && vid.getAttribute('poster') === 'https://cdn4.telesco.pe/file/vthumb.jpg' && vid.src.includes('token='), 'the poster frame and the tokened src ride along');
  vid.dispatchEvent(new wT.Event('error'));
  await settle(60);
  const fallbackImg = wT.document.querySelector(`#reader-slot .reader-body a[href="${tgLink}"] img`);
  ok(!!fallbackImg, 'an expired token swaps the dead video for the linked poster frame');
  const fbAnchor = fallbackImg?.closest('a');
  ok(fbAnchor?.target === '_blank' && fbAnchor?.rel === 'noopener noreferrer', 'the fallback opens safely in a new tab');
  wT.document.querySelector('#reader-slot [data-act="collapse"]').dispatchEvent(new wT.MouseEvent('click', { bubbles: true }));
  await settle(50);
  rowT('tgv-2').dispatchEvent(new wT.MouseEvent('click', { bubbles: true }));
  await settle(80);
  const vid2 = wT.document.querySelector('#reader-slot .reader-body video');
  ok(!!vid2 && vid2.src.includes('clip.mp4'), 'a non-telegram mp4 keeps its native player');
  vid2.dispatchEvent(new wT.Event('error'));
  await settle(60);
  ok(wT.document.querySelector('#reader-slot .reader-body video') === vid2, 'a dead non-telegram video is NOT swapped for a telegram link (out of scope)');
  wT.document.querySelector('#reader-slot [data-act="collapse"]').dispatchEvent(new wT.MouseEvent('click', { bubbles: true }));
  await settle(50);
  rowT('tgv-3').dispatchEvent(new wT.MouseEvent('click', { bubbles: true }));
  await settle(80);
  const vids3 = [...wT.document.querySelectorAll('#reader-slot .reader-body video')];
  ok(vids3.length === 1 && vids3[0].hasAttribute('autoplay') && vids3[0].hasAttribute('loop') && vids3[0].hasAttribute('muted') && vids3[0].getAttribute('playsinline') !== null, `a gif embed stays a single silent autoplaying loop through the reader (${vids3.length} video(s))`);
  vids3[0].dispatchEvent(new wT.Event('error'));
  await settle(60);
  const gifFallback = wT.document.querySelector('#reader-slot .reader-body a img.video-fallback');
  ok(!!gifFallback && gifFallback.src === 'https://cdn4.telesco.pe/file/gifthumb.jpg', 'an expired gif token also falls back to the linked poster frame');
  domT.window.close();
}
console.log('search is global — it crosses the current feed/folder scope');
{
  click('.tree-item[data-scope="feed:fixture-bbc"]');
  await settle(60);
  ok($('#scope-title').textContent === 'BBC News', 'viewing a single feed');
  click('#search-open');
  await settle(20);
  const gs = $('#search-input');
  gs.value = 'Rust 2.0';
  gs.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(400);
  ok(rowCount() === 1 && /Rust 2\.0/.test($('#list .row .row-title').textContent), 'a search from inside one feed finds HN articles (the old scope clip hid them)');
  click('#search-close');
  await settle(60);
  ok(rowCount() === 5, 'closing search restores the feed view');
  click('.tree-item[data-scope="all"]');
  await settle(60);
}
console.log('a read click patches the sidebar in place (no favicon churn)');
{
  const bbcItem = $('.tree-item[data-scope="feed:fixture-bbc"]');
  const bbcBadge = bbcItem.querySelector('.badge');
  const before = Number(bbcBadge.textContent);
  click($('#list .row[data-id="fixture-bbc-0"]'));
  await settle(80);
  ok($('.tree-item[data-scope="feed:fixture-bbc"]') === bbcItem, 'the sidebar row ELEMENT survives a read click (no full tree rebuild — favicons/scroll stay put)');
  ok(Number($('.tree-item[data-scope="feed:fixture-bbc"] .badge').textContent) === before - 1, 'the badge count still updates');
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'm', bubbles: true }));
  await settle(80);
  ok(Number($('.tree-item[data-scope="feed:fixture-bbc"] .badge').textContent) === before, 'm toggles the open article back to unread (same path as the row tick)');
  click($('#reader-slot [data-act="collapse"]'));
  await settle(50);
}
console.log('reset the stage: everything back to unread');
click('#badge-all-items');
await settle(150);
click('#btn-mark-all');
await settle(20);
click('#confirm-yes');
await settle(80);
ok(rowCount() === TOTAL, 'back in the Newsfeed with every article unread');
console.log('shareable folder/feed links (#folder/…, #feed/…)');
click('.tree-item[data-scope="folder:tech"]');
await settle(60);
ok(window.location.hash === '#folder/Technology', 'clicking a folder puts #folder/<name> in the URL');
ok(rowCount() === 16, 'the folder link scopes the list to its feeds');
ok($$('#list .row .feed-name').every((n) => ['Hacker News', 'The Verge', 'Down YT'].includes(n.textContent)), 'only the folder\u2019s feeds are listed');
click('.tree-item[data-scope="feed:fixture-verge"]');
await settle(60);
ok(window.location.hash === '#feed/The%20Verge', 'clicking a feed puts #feed/<title> in the URL');
ok(rowCount() === 5, 'the feed link scopes the list to that feed');
window.location.hash = '#feed/hacker-news';
window.dispatchEvent(new window.Event('hashchange'));
await settle(60);
ok(rowCount() === 10, 'slug form (#feed/hacker-news) resolves the same feed');
window.location.hash = '#feed/hacker%20news';
window.dispatchEvent(new window.Event('hashchange'));
await settle(60);
ok(rowCount() === 10, 'lowercase-with-space form resolves the same feed');
window.location.hash = '#folder/nope';
window.dispatchEvent(new window.Event('hashchange'));
await settle(60);
ok(!window.location.hash, 'an unknown folder link clears the hash');
ok(!$('#toast').classList.contains('hidden'), 'an unknown folder link explains itself');
window.location.hash = '#folder/technology';
window.dispatchEvent(new window.Event('hashchange'));
await settle(60);
ok(rowCount() === 16, 'lowercase folder name still resolves');
click('.tree-item[data-scope="all"]');
await settle(60);
ok(!window.location.hash, 'returning to the Newsfeed clears the hash');
ok(rowCount() === TOTAL, 'the Newsfeed lists everything again');
console.log('boot with #folder/… and #feed/… in the URL');
{
  const domF = new JSDOM(html, { url: 'https://example.test/#folder/Technology', runScripts: 'outside-only', pretendToBeVisual: true });
  const wF = domF.window;
  wF.fetch = window.fetch;
  wF.eval(appSrc);
  await settle(1200);
  ok(wF.location.hash === '#folder/Technology', 'the folder hash survives boot');
  ok(!!wF.document.querySelector('.tree-item[data-scope="folder:tech"].active'), 'the folder row is marked active from the URL');
  ok(wF.document.querySelectorAll('#list .row').length === 16, 'booting on a folder link lists only that folder');
  domF.window.close();
}
{
  const domG = new JSDOM(html, { url: 'https://example.test/#feed/The%20Verge', runScripts: 'outside-only', pretendToBeVisual: true });
  const wG = domG.window;
  wG.fetch = window.fetch;
  wG.eval(appSrc);
  await settle(1200);
  ok(wG.location.hash === '#feed/The%20Verge', 'the feed hash survives boot');
  ok(wG.document.querySelectorAll('#list .row').length === 5, 'booting on a feed link lists only that feed');
  ok(!!wG.document.querySelector('.tree-item[data-scope="feed:fixture-verge"].active'), 'the feed row is marked active from the URL');
  domG.window.close();
}
{
  const domH = new JSDOM(html, { url: 'https://example.test/#feed/theverge', runScripts: 'outside-only', pretendToBeVisual: true });
  const wH = domH.window;
  wH.fetch = window.fetch;
  wH.eval(appSrc);
  await settle(1200);
  ok(wH.document.querySelectorAll('#list .row').length === 5, 'booting on the no-space slug form resolves the feed too');
  domH.window.close();
}
{
  const domI = new JSDOM(html, { url: 'https://example.test/#folder/Bogus', runScripts: 'outside-only', pretendToBeVisual: true });
  const wI = domI.window;
  wI.fetch = window.fetch;
  wI.eval(appSrc);
  await settle(1200);
  ok(!wI.location.hash, 'booting on an unknown folder link clears the hash');
  ok(!wI.document.querySelector('#toast').classList.contains('hidden'), 'booting on an unknown folder link explains itself');
  ok(wI.document.querySelectorAll('#list .row').length === TOTAL, 'the reader falls back to the Newsfeed');
  domI.window.close();
}
console.log('refresh/restore: boot with #article/<id> in the URL');
{
  const dom2 = new JSDOM(html, { url: 'https://example.test/#article/fixture-hn-1', runScripts: 'outside-only', pretendToBeVisual: true });
  const w2 = dom2.window;
  w2.fetch = window.fetch; 
  w2.eval(appSrc);
  await settle(1200);
  const reader2 = w2.document.querySelector('#reader-slot .reader');
  ok(!!reader2 && reader2.dataset.id === 'fixture-hn-1', 'refresh reopens the article from the URL hash');
  ok(w2.document.querySelector('#reader-slot .reader-title a')?.href === 'https://example.com/fixture-hn/1', 'the restored article is the right one');
  ok(Number(w2.document.querySelector('#badge-all-items').textContent) === TOTAL - 1, 'hash-restore marks it read exactly like a click');
  ok(w2.location.hash === '#article/fixture-hn-1', 'the hash survives boot');
  dom2.window.close();
}
console.log('feed-storage version reset');
{
  const dom3 = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w3 = dom3.window;
  w3.fetch = window.fetch;
  w3.localStorage.setItem('ghrss:read', JSON.stringify({ 'fixture-hn-0': 123 }));
  w3.localStorage.setItem('ghrss:kept', JSON.stringify({ 'fixture-hn-1': true }));
  w3.localStorage.setItem('ghrss:ui', JSON.stringify({ layout: 'cards', sortDir: 'newest', sortFlip: 1 }));
  w3.eval(appSrc);
  await settle(1200);
  ok(!Object.keys(JSON.parse(w3.localStorage.getItem('ghrss:read') || '{}')).length, 'old-version feed storage is wiped on upgrade');
  ok(w3.localStorage.getItem('ghrss:ver') === '3', 'the storage version is recorded');
  ok(Number(w3.document.querySelector('#badge-all-items').textContent) === TOTAL, 'all articles unread after the one-time reset');
  ok(w3.document.querySelector('#list').classList.contains('view-list'), 'the list view is forced (a stale saved layout is ignored)');
  ok([...w3.document.querySelectorAll('#list .row')].at(-1)?.dataset.id === 'fixture-hn-9', 'an explicit newest-first pref survives the one-time sort migration');
  dom3.window.close();
}
{
  const dom4 = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w4 = dom4.window;
  w4.fetch = window.fetch;
  w4.localStorage.setItem('ghrss:ver', '3'); 
  w4.localStorage.setItem('ghrss:read', JSON.stringify({ 'fixture-hn-3': 123 }));
  w4.eval(appSrc);
  await settle(1200);
  ok(Number(w4.document.querySelector('#badge-all-items').textContent) === TOTAL - 1, 'same-version storage is kept (no re-reset)');
  dom4.window.close();
}
console.log('mark-on-open is unconditional now — old markReadOnOpen/delay config keys are inert');
{
  const dom5 = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w5 = dom5.window;
  w5.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone({ ...config, settings: { ...config.settings, markReadOnOpen: false, markReadAfterSeconds: 0.3 } }) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(allFeeds) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  w5.eval(appSrc);
  await settle(1200);
  const badge5 = () => Number(w5.document.querySelector('#badge-all-items').textContent);
  const before5 = badge5();
  w5.document.querySelector('#list .row').dispatchEvent(new w5.MouseEvent('click', { bubbles: true }));
  await settle(60);
  ok(badge5() === before5 - 1, 'opening marks read instantly — no setting can turn it off anymore');
  const r2 = w5.document.querySelectorAll('#list .row')[1];
  const id2 = r2.dataset.id;
  r2.dispatchEvent(new w5.MouseEvent('click', { bubbles: true }));
  await settle(60);
  w5.document.querySelector(`#list .row[data-id="${id2}"] [data-act="toggle-read"]`).dispatchEvent(new w5.MouseEvent('click', { bubbles: true }));
  await settle(60);
  ok(badge5() === before5 - 1, 'an explicit un-read on the open article sticks immediately (the first opened row stays read)');
  await settle(500);
  ok(badge5() === before5 - 1, 'no delayed timer ever reverts the explicit un-read (the machinery is gone)');
  dom5.window.close();
}
console.log('an explicit un-read beats a backend markRead flag — even after a reload (flags re-materialize at load)');
{
  const dom6 = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w6 = dom6.window;
  const flagged6 = { articles: allFeeds.articles.map((a) => (a.title === 'Election update' ? { ...a, autoRead: true } : a)) };
  w6.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(flagged6) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  w6.eval(appSrc);
  await settle(1200);
  const badge6 = () => Number(w6.document.querySelector('#badge-all-items').textContent);
  const rowByTitle = (re) => [...w6.document.querySelectorAll('#list .row')].find((r) => re.test(r.querySelector('.row-title').textContent));
  ok(badge6() === TOTAL - 1, 'the backend markRead flag auto-reads its match at load (Election update)');
  w6.document.querySelector('#btn-more').dispatchEvent(new w6.MouseEvent('click', { bubbles: true }));
  await settle(20);
  w6.document.querySelector('#status-items [data-status="all"]').dispatchEvent(new w6.MouseEvent('click', { bubbles: true }));
  await settle(80);
  const electionRow = rowByTitle(/^Election update$/);
  ok(!!electionRow && !electionRow.classList.contains('unread'), 'the filter-read article shows as read');
  electionRow.querySelector('[data-act="toggle-read"]').dispatchEvent(new w6.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(badge6() === TOTAL, 'the user un-reads it');
  w6.document.querySelector('#menu-refresh').dispatchEvent(new w6.MouseEvent('click', { bubbles: true }));
  await settle(600);
  ok(badge6() === TOTAL, 'the explicit un-read SURVIVES the flag re-materializing (guard persisted, not session-scoped)');
  const electionRow2 = rowByTitle(/^Election update$/);
  ok(!!electionRow2 && electionRow2.classList.contains('unread'), 'the article is still unread after the reload');
  electionRow2.querySelector('[data-act="toggle-read"]').dispatchEvent(new w6.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(badge6() === TOTAL - 1, 're-reading it clears the guard (the flag owns it again)');
  w6.document.querySelector('#menu-refresh').dispatchEvent(new w6.MouseEvent('click', { bubbles: true }));
  await settle(600);
  ok(badge6() === TOTAL - 1, 'and stays read — no seesaw');
  dom6.window.close();
}
console.log('transport: the consolidated payload rides a gzipped artifact when the browser can inflate it');
{
  const domG = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wG = domG.window;
  wG.DecompressionStream = DecompressionStream;
  wG.Response = Response;
  const reqs = [];
  wG.fetch = async (url) => {
    const p = String(url).split('?')[0];
    reqs.push(p);
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json.gz') return { ok: true, status: 200, body: new Blob([zlib.gzipSync(JSON.stringify(allFeeds))]).stream() };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wG.eval(appSrc);
  await settle(1200);
  const gzCalls = reqs.filter((p) => p === 'data/all-feeds.json.gz').length;
  ok(gzCalls === 1, `the gz artifact is fetched exactly once (${gzCalls})`);
  ok(!reqs.includes('data/all-feeds.json'), 'the plain consolidated file is never touched when the gz loads (the multi-megabyte wire cost is gone)');
  const rowsG = wG.document.querySelectorAll('#list .row').length;
  ok(rowsG >= 5, `articles render from the inflated payload (${rowsG} rows)`);
  ok(Number(wG.document.querySelector('#badge-all-items').textContent) === TOTAL, 'unread counts survive the gz path');
  domG.window.close();
}
console.log('transport: a missing gz artifact falls back to the plain consolidated file');
{
  const domM = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wM = domM.window;
  wM.DecompressionStream = DecompressionStream;
  wM.Response = Response;
  const reqs = [];
  wM.fetch = async (url) => {
    const p = String(url).split('?')[0];
    reqs.push(p);
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json.gz') return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(allFeeds) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wM.eval(appSrc);
  await settle(1200);
  ok(reqs.includes('data/all-feeds.json.gz') && reqs.includes('data/all-feeds.json'), 'a 404 on the gz falls through to the plain file (transition-safe)');
  ok(wM.document.querySelectorAll('#list .row').length >= 5, 'articles still render from the plain fallback');
  domM.window.close();
}
console.log('transport: a corrupt gz artifact falls back to the plain consolidated file');
{
  const domC = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wC = domC.window;
  wC.DecompressionStream = DecompressionStream;
  wC.Response = Response;
  wC.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json.gz') return { ok: true, status: 200, body: new Blob([Buffer.from('this is not a gzip stream')]).stream() };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(allFeeds) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wC.eval(appSrc);
  await settle(1200);
  ok(wC.document.querySelectorAll('#list .row').length >= 5, 'a gz that fails to inflate never wedges the boot — the plain file answers');
  domC.window.close();
}
console.log('cache: boot paints from the HTTP cache, then revalidates in the background');
{
  const domC = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wC = domC.window;
  const calls = [];
  let configSettled = false;
  const oldIndex = { ...index, generatedAt: now - 3600e3 };
  const newIndex = { ...index, generatedAt: now };
  const retitle = (all, title) => ({ articles: all.articles.map((a, i) => i === 0 ? { ...a, title } : a) });
  const oldAll = retitle(allFeeds, 'Cached story');
  const newAll = retitle(allFeeds, 'Fresh story');
  wC.fetch = async (url, opts = {}) => {
    const p = String(url).split('?')[0];
    const mode = opts.cache || 'default';
    calls.push([p, mode, configSettled]);
    if (p === 'config.json') {
      await settle(80);
      configSettled = true;
      return { ok: true, status: 200, json: async () => structuredClone(config) };
    }
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(mode === 'default' ? oldIndex : newIndex) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(mode === 'default' ? oldAll : newAll) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wC.eval(appSrc);
  await settle(1200);
  const bootConsolidated = calls.find(([p, m]) => p === 'data/all-feeds.json' && m === 'default');
  ok(!!bootConsolidated && bootConsolidated[2] === false, 'the consolidated payload starts before config.json resolves (parallel boot)');
  ok(!!calls.find(([p, m]) => p === 'data/index.json' && m === 'default'), 'the first index read uses the HTTP cache (fast paint)');
  ok(!!calls.find(([p, m]) => p === 'data/index.json' && m === 'no-cache'), 'the background revalidation bypasses the HTTP cache');
  ok(calls.filter(([p, m]) => p === 'data/all-feeds.json' && m === 'no-cache').length === 1, 'a changed index reloads the consolidated payload fresh');
  ok(wC.document.querySelector(`#list .row[data-id="${allFeeds.articles[0].id}"] .row-title`)?.textContent === 'Fresh story', 'the fresh payload replaces the cached one');
  domC.window.close();
}
console.log('paint: the tree paints from index.json while the consolidated file is still in flight');
{
  const domP = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wP = domP.window;
  let consolidatedCalls = 0;
  wP.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json') { consolidatedCalls++; await settle(900); return { ok: true, status: 200, json: async () => structuredClone(allFeeds) }; }
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wP.eval(appSrc);
  await settle(350);
  const treeEarly = wP.document.querySelectorAll('#tree .tree-item').length;
  ok(treeEarly >= 4, `sidebar items render before the payload lands (${treeEarly})`);
  ok(wP.document.querySelector('#empty h3')?.textContent === 'Loading articles…', 'the empty state says it is loading, not that there is nothing');
  await settle(1300);
  ok(wP.document.querySelectorAll('#list .row').length >= 5, 'rows render once the payload lands');
  ok(consolidatedCalls === 1, `exactly one consolidated fetch for the whole boot (${consolidatedCalls})`);
  domP.window.close();
}
console.log('degraded network: hung feed fetches never wedge the UI');
{
  const domH = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wH = domH.window;
  const stalled = (opts) => new Promise((res, rej) => {
    opts?.signal?.addEventListener('abort', () => rej(new Error('The operation was aborted')));
  });
  wH.fetch = (url, opts) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return Promise.resolve({ ok: true, status: 200, json: async () => structuredClone(config) });
    if (p === 'data/index.json') return Promise.resolve({ ok: true, status: 200, json: async () => structuredClone(index) });
    return stalled(opts); 
  };
  wH.RSS_FETCH_TIMEOUT_MS = 120; 
  wH.eval(appSrc);
  await settle(700);
  const $$H = (s) => [...wH.document.querySelectorAll(s)];
  ok($$H('#tree .tree-item').length >= 4, 'sidebar renders from index.json even while feed fetches stall');
  ok(wH.document.querySelector('.btn-group-markread').classList.contains('hidden'), 'stalled loads hide the mark-all button entirely — a stalled feed never fakes "caught up"');
  ok(wH.document.querySelector('#empty h3').textContent === "Couldn't load articles", 'the empty state names the load failure instead of celebrating');
  ok(!!wH.document.querySelector('#empty [data-retry]'), 'the failed-load state offers a retry');
  domH.window.close();
}
console.log('degraded network: a click during a slow load is visible, then lands');
{
  const domS = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wS = domS.window;
  const DELAY = 2600;
  wS.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json') return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
    await new Promise((r) => setTimeout(r, DELAY)); 
    const m = p.match(/^data\/feeds\/(.+)\.json$/);
    if (m && FIX[m[1]]) return { ok: true, status: 200, json: async () => structuredClone({ articles: FIX[m[1]].articles }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wS.eval(appSrc);
  await settle(300); 
  wS.document.querySelector('#btn-mark-all-split').dispatchEvent(new wS.MouseEvent('click', { bubbles: true }));
  await settle(30);
  setAge(wS, 30);
  wS.document.querySelector('#mark-age-apply').dispatchEvent(new wS.MouseEvent('click', { bubbles: true }));
  await settle(1700); 
  ok(wS.document.querySelector('#toast-text').textContent.includes('Still loading this view'), 'a click during a slow load announces itself instead of silently doing nothing');
  await settle(1800); 
  ok(wS.document.querySelector('#toast-text').textContent.includes('No unread articles older than 30 days here'), 'the action lands over the FULL data once loading completes');
  domS.window.close();
}
console.log('refresh fallback: a failed reload keeps the articles on screen');
{
  const domR = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wR = domR.window;
  let feedsFail = false;
  let indexGen = now;
  wR.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone({ ...index, generatedAt: indexGen }) };
    if (p === 'data/all-feeds.json') return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
    if (feedsFail) return { ok: false, status: 503, statusText: 'Service Unavailable', json: async () => { throw new Error('503'); } };
    const m = p.match(/^data\/feeds\/(.+)\.json$/);
    if (m && FIX[m[1]]) return { ok: true, status: 200, json: async () => structuredClone({ articles: FIX[m[1]].articles }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wR.eval(appSrc);
  await settle(1200);
  const rowsR = () => [...wR.document.querySelectorAll('#list .row')].length;
  ok(rowsR() === TOTAL, 'boot loads rows via per-feed files (consolidated 404)');
  indexGen = now + 45 * 60000; 
  feedsFail = true; 
  wR.document.querySelector('#menu-refresh').dispatchEvent(new wR.MouseEvent('click', { bubbles: true }));
  await settle(600);
  ok(rowsR() === TOTAL, 'a failed reload keeps the previous articles (no blank feed)');
  ok(!wR.document.querySelector('#toast-text').textContent.includes('new article'), 'nothing is announced as synced when the reload fails');
  feedsFail = false;
  wR.document.querySelector('#menu-refresh').dispatchEvent(new wR.MouseEvent('click', { bubbles: true }));
  await settle(600);
  ok(rowsR() === TOTAL, 'the next successful refresh restores the normal flow');
  domR.window.close();
}
console.log('YouTube shorts detection (fetch.mjs)');
{
  const fetchMod = await import('./fetch.mjs');
  ok(fetchMod.isShortItem('https://www.youtube.com/shorts/abc', 'Whatever', '') === true, '/shorts/ link detected');
  ok(fetchMod.isShortItem('https://www.youtube.com/shorts/abc', 'Old cached short', '<p>stored content</p>') === true, 'previously STORED shorts (merge purge) are detected by link');
  ok(fetchMod.isShortItem('https://www.youtube.com/watch?v=abc', 'Old cached video', '<p>stored content with #shorts</p>') === true, 'previously stored #shorts-tagged articles are purged too');
  ok(fetchMod.isShortItem('https://www.youtube.com/watch?v=abc', 'Real video', '<p>stored content</p>') === false, 'regular stored articles survive the merge purge');
  ok(fetchMod.isShortItem('https://www.youtube.com/watch?v=abc', 'My #SHORTS video', '') === true, '#shorts tag detected (case-insensitive)');
  ok(fetchMod.isShortItem('https://www.youtube.com/watch?v=abc', 'try #short thing', '') === true, '#short tag detected');
  ok(fetchMod.isShortItem('https://www.youtube.com/watch?v=abc', 'Short film review', 'in short, no') === false, 'plain "short" text is not a Short');
  ok(fetchMod.isShortItem('https://www.youtube.com/watch?v=abc', '#shortfilm festival', '') === false, '#shortfilm is not #short(s)');
  ok(fetchMod.isShortItem('https://www.youtube.com/watch?v=abc', 'normal video', 'plain description') === false, 'regular videos pass');
}
console.log('per-feed ingest word filters (fetch.mjs)');
{
  const fetchMod = await import('./fetch.mjs');
  const blocks = {
    include: fetchMod.compileBlockSrv({ title: ['thinkpad'] }),
    exclude: fetchMod.compileBlockSrv({ title: ['/\\bgeneric\\b/'] }),
  };
  const art = (title, content = 'x') => ({ title, content, author: null, link: 'https://example.com/a' });
  ok(fetchMod.feedFilterDrop(art('Thinkpad deals'), blocks) === false, 'include match passes');
  ok(fetchMod.feedFilterDrop(art('Linux thread'), blocks) === true, 'include miss is dropped');
  ok(fetchMod.feedFilterDrop(art('thinkpad but generic mousepad'), blocks) === true, 'exclude match is dropped');
  ok(fetchMod.feedFilterDrop(art('Thinkpad deals'), { include: fetchMod.compileBlockSrv({ title: ['thinkpad'], content: ['/deal/'] }), exclude: null }) === true, 'AND across fields: content miss drops');
  ok(fetchMod.feedFilterDrop(art('Thinkpad deals', 'big deal content'), { include: fetchMod.compileBlockSrv({ title: ['thinkpad'], content: ['/deal/'] }), exclude: null }) === false, 'AND across fields: both match passes');
  // array-of-blocks: OR across blocks (the 4chan X "type:subject,comment" pattern)
  const tpRe = '/(\\/tpg\\/|\\btpg\\b|thinkpad general)/i';
  const arrBlocks = { include: null, exclude: [fetchMod.compileBlockSrv({ subject: [tpRe] }), fetchMod.compileBlockSrv({ content: [tpRe] })] };
  ok(fetchMod.feedFilterDrop({ title: 'x', content: 'nothing here', subject: '/tpg/ - ThinkPad General' }, arrBlocks) === true, 'array-of-blocks exclude: a subject-only hit drops (OR across blocks)');
  ok(fetchMod.feedFilterDrop({ title: 'x', content: 'welcome to the thinkpad general thread', subject: '' }, arrBlocks) === true, 'array-of-blocks exclude: a comment-only hit drops');
  ok(fetchMod.feedFilterDrop({ title: 'x', content: 'unrelated', subject: 'desktop thread' }, arrBlocks) === false, 'array-of-blocks exclude: neither hit → kept');
  // capcode field (the 4chan X "type:capcode" pattern)
  const capBlock = fetchMod.compileBlockSrv({ capcode: ['/^Mod$/'] });
  ok(fetchMod.feedFilterDrop({ title: 't', content: '', capcode: 'Mod' }, { include: null, exclude: capBlock }) === true, 'the capcode field matches staff posts');
  ok(fetchMod.feedFilterDrop({ title: 't', content: '', capcode: 'Admin' }, { include: null, exclude: capBlock }) === false, 'the anchored ^Mod$ capcode never matches Admin');
  ok(fetchMod.feedFilterDrop({ title: 't', content: '' }, { include: null, exclude: capBlock }) === false, 'a missing capcode never matches');
  // the λ regex from the real ban list
  const lambdaRe = fetchMod.compileMatcherSrv('/(\\(λ\\)|lisp general)/i');
  ok(lambdaRe('(λ) - Lisp General') === true && lambdaRe('Lisp General 9000') === true && lambdaRe('desktop thread') === false, 'the λ ban matcher matches lisp generals and nothing else');
  // subject rules see ONLY real subjects (strict 4chan X semantics)
  const subjOnly = fetchMod.compileBlockSrv({ subject: ['/\\?/'] });
  ok(fetchMod.feedFilterDrop({ title: 'is this good?', content: 'x', subject: 'is this good?' }, { include: null, exclude: subjOnly }) === true, 'subject rules match real subjects');
  ok(fetchMod.feedFilterDrop({ title: 'is this good?', content: 'x' }, { include: null, exclude: subjOnly }) === false, 'a subjectless thread (title from the comment) is NOT matched by subject-only rules');
}
console.log('global filter rules compile server-side (scope + actions, the browser never sees them)');
{
  const fetchMod = await import('./fetch.mjs');
  const rules = fetchMod.compileConfigFilters([
    { id: 'bare', feeds: ['feed-x'], exclude: { title: ['spam'] } },
    { id: 'scoped-folder', feeds: ['folder-y'], include: { title: ['lisp'] }, actions: { markRead: true } },
    { id: 'multi', feeds: ['*'], actions: { highlight: true } },
    { id: 'off', enabled: false, include: { title: ['everything'] }, actions: { hide: true } },
  ]);
  ok(rules.length === 3, 'disabled rules are dropped at compile time');
  const art2 = (title) => ({ title, content: '', link: 'https://e.test/x' });
  ok(fetchMod.configFilterActions(art2('spam here'), 'feed-x', [], rules).hidden === true, 'a bare filter (no actions key) defaults to hide');
  ok(fetchMod.configFilterActions(art2('spam here'), 'feed-other', [], rules).hidden === false, 'feed scoping contains the bare rule');
  ok(fetchMod.configFilterActions(art2('lisp thread'), 'feed-z', ['folder-y'], rules).markRead === true, 'folder scoping matches a feed folder');
  ok(fetchMod.configFilterActions(art2('lisp thread'), 'feed-z', ['folder-other'], rules).markRead === false, 'a non-matching folder leaves the rule out');
  const res3 = fetchMod.configFilterActions(art2('anything at all'), 'any-feed', [], rules);
  ok(res3.highlight === true && res3.hidden === false, 'a bare star-scoped actions:{highlight} rule tints every feed (actions fire on bare matches)');
  ok(fetchMod.configFilterActions(art2('everything'), 'feed-x', [], rules).hidden === false, 'the disabled rule never matches');
  const resInc = fetchMod.configFilterActions(art2('off-topic'), 'feed-z', ['folder-y'], rules);
  ok(resInc.hidden === false && resInc.markRead === false, 'an include miss with no hide action leaves the article alone');
  const rules2 = fetchMod.compileConfigFilters([{ id: 'keep-only', feeds: ['feed-x'], include: { title: ['lisp'] }, actions: { hide: true } }]);
  ok(fetchMod.configFilterActions(art2('lisp thread'), 'feed-x', [], rules2).hidden === false, 'include-match survives a hide action');
  ok(fetchMod.configFilterActions(art2('off-topic'), 'feed-x', [], rules2).hidden === true, 'include-miss IS hidden when actions.hide is set (include = keep-only)');
}
console.log('4chan catalog → articles (4chan.mjs)');
{
  const chan = await import('./4chan.mjs');
  const t = (o) => ({ no: 100, time: 1745000000, name: 'Anonymous', com: '>>99<br>check this out', ...o });
  const catalog = [{ threads: [
    t({ no: 101, replies: 299, sub: 'small thread' }),
    t({ no: 102, replies: 301, sticky: 1, sub: 'sticky mega' }),
    t({ no: 103, replies: 350, closed: 1, sub: 'closed one' }),
    t({ no: 104, replies: 800, sub: 'Thinkpad thread', com: 'my &amp; keyboard<br>line two', tim: 1745000000123, ext: '.png', images: 12 }),
    t({ no: 105, replies: 400, sub: 'generic thread' }),
    t({ no: 106, replies: 600, com: 'pc building thread edition<br>op post' }),
  ] }, { threads: [] }, { threads: null }];
  const threads = chan.chanThreadsFromCatalog(catalog);
  ok(threads.length === 6, 'catalog pages flatten (junk pages tolerated)');
  const passes = (opts) => threads.filter((x) => chan.chanThreadPasses(x, opts)).map((x) => x.no);
  ok(JSON.stringify(passes({ minReplies: 300 })) === '[103,104,105,106]', 'minReplies window; closed threads included, stickies always skipped');
  ok(JSON.stringify(passes({ minReplies: 300, includeSticky: true, includeClosed: false })) === '[103,104,105,106]', 'legacy sticky/closed options ignored: closed always in, sticky always out');
  ok(JSON.stringify(passes({ minReplies: 300, maxReplies: 500 })) === '[103,105]', 'maxReplies caps the window (closed threads count too)');
  ok(JSON.stringify(passes({ minReplies: 300, minImages: 5 })) === '[104]', 'minImages window');
  const a = chan.chanThreadToArticle(threads[3], { board: 'g', worksafe: true, now: 1746000000000 });
  ok(a.link === 'https://boards.4channel.org/g/thread/104', 'worksafe boards link to 4channel.org');
  ok(a.title === 'Thinkpad thread', 'title from the thread subject');
  ok(a.summary.includes('keyboard'), 'summary from the OP comment');
  ok(a.content.includes('800 replies') && a.content.includes('/g/thread/104'), 'content carries thread stats + link');
  ok(a.enclosures.length === 1 && a.enclosures[0].url === 'https://i.4cdn.org/g/1745000000123s.jpg' && a.enclosures[0].type === 'image/thumbnail', 'thumbnail enclosure for row thumbs');
  ok(a.author === null, 'Anonymous posts carry no author');
  ok(a.id === chan.chanThreadToArticle(threads[3], { board: 'g', worksafe: true, now: 1 }).id, 'thread ids are stable across fetches');
  ok(chan.chanThreadToArticle(threads[3], { board: 't', worksafe: false }).link.startsWith('https://boards.4chan.org/t/'), 'non-worksafe boards link to 4chan.org');
  const q = chan.chanThreadToArticle({ no: 107, time: 1745000000, sub: 'quotelink test', com: '<a href="#p106" class="quotelink">&gt;&gt;106</a><br><span class="quote">&gt;implying this works</span>', replies: 320 }, { board: 'g', worksafe: true, now: 1746000000000 });
  ok(q.content.includes('href="https://boards.4channel.org/g/thread/107#p106"'), 'same-thread quotelinks rewrite to absolute URLs (no more 404s off github.io)');
  ok(q.content.includes('<blockquote>&gt;implying this works</blockquote>'), 'greentext becomes a styled blockquote');
  const xq = chan.chanThreadToArticle({ no: 108, time: 1745000000, com: '<a href="/v/thread/99#p1">cross</a>', replies: 5 }, { board: 'g', worksafe: true });
  ok(xq.content.includes('href="https://boards.4chan.org/v/thread/99#p1"'), 'cross-board quotelinks go absolute too');
  const noSub = chan.chanThreadToArticle(threads[5], { board: 'g', worksafe: true });
  ok(noSub.title === 'pc building thread edition', 'no subject → first comment line is the title');
  ok(noSub.subject === undefined, 'subjectless threads carry NO subject field (subject rules cannot false-positive on them)');
  ok(a.subject === 'Thinkpad thread', 'a real subject is carried for subject-scoped filters');
  const modA = chan.chanThreadToArticle(t({ no: 109, replies: 400, sub: 'mod post', capcode: 'Mod' }), { board: 'g', worksafe: true });
  ok(modA.capcode === 'Mod', 'staff capcodes are carried for capcode filters');
  ok(noSub.capcode === undefined, 'regular posts carry no capcode field');
  const fetchMod = await import('./fetch.mjs');
  ok(fetchMod.feedFilterDrop(noSub, { include: fetchMod.compileBlockSrv({ title: ['building'] }), exclude: fetchMod.compileBlockSrv({ title: ['megathread'] }) }) === false, 'word filters work on 4chan threads (include+exclude pass)');
  ok(fetchMod.feedFilterDrop(noSub, { include: null, exclude: fetchMod.compileBlockSrv({ title: ['edition'] }) }) === true, 'word filters drop matching 4chan threads');
}
console.log('Hacker News → articles (hackernews.mjs)');
{
  const hn = await import('./hackernews.mjs');
  const url = hn.hnApiUrl({ minPoints: 100, minComments: 100 }, { retentionDays: 30, now: 1746000000000 });
  ok(url.startsWith('https://hn.algolia.com/api/v1/search_by_date?tags=story&numericFilters='), 'both caps → search_by_date over stories');
  ok(url.includes('points%3E%3D100') && url.includes('num_comments%3E%3D100'), 'both cap conditions present (AND on the server)');
  ok(url.includes('created_at_i%3E'), 'retention window bounds the query');
  const uPoints = hn.hnApiUrl({ minPoints: 100 }, { retentionDays: 30, now: 1746000000000 });
  ok(uPoints.includes('points%3E%3D100') && !uPoints.includes('num_comments'), 'only points set → comments condition omitted (ignore the unset cap)');
  const uComments = hn.hnApiUrl({ minComments: 50 }, { retentionDays: 30, now: 1746000000000 });
  ok(uComments.includes('num_comments%3E%3D50') && !uComments.includes('points'), 'only comments set → points condition omitted');
  ok(hn.hnApiUrl({}, {}) === 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=100', 'no caps → the live HN front page');
  const hit = { objectID: 50123456, title: 'Show HN: A & B <fast> tool', url: 'https://example.com/x', author: 'alice', points: 120, num_comments: 130, created_at: '2026-10-20T10:00:00Z', story_text: '<p>Hello &amp; welcome</p>' };
  const a = hn.hnHitToArticle(hit, { now: 1746000000000 });
  ok(a.id === hn.hnHitToArticle({ ...hit, points: 999, num_comments: 400, title: 'edited later' }, { now: 1 }).id, 'ids are objectID-based: edits/votes never rekey them');
  ok(a.title.includes('Show HN: A & B'), 'title HTML is flattened');
  ok(a.link === 'https://example.com/x', 'external url is the article link');
  ok(a.author === 'alice', 'author carried');
  ok(a.date === Date.parse('2026-10-20T10:00:00Z'), 'date parsed from created_at');
  ok(a.content.includes('120 points · 130 comments') && a.content.includes('Discuss on Hacker News'), 'stats line + discussion link in the body');
  ok(a.content.includes('Hello &amp; welcome'), 'story text passed through for the sanitize pipeline');
  const ask = hn.hnHitToArticle({ objectID: 50999, title: 'Ask HN: best distro?', points: 10, num_comments: 5, created_at: '2026-10-21T10:00:00Z' }, { now: 1746000000000 });
  ok(ask.link === 'https://news.ycombinator.com/item?id=50999', 'no-url stories (Ask HN) link to the HN item');
  ok(ask.summary.includes('10 points'), 'summary carries stats when there is no story text');
  const fetchMod2 = await import('./fetch.mjs');
  ok(fetchMod2.feedFilterDrop(a, { include: null, exclude: fetchMod2.compileBlockSrv({ title: ['show hn'] }) }) === true, 'word filters work on HN stories like any feed');
}
console.log('Telegram channel scraping → articles (telegram.mjs)');
{
  const tg = await import('./telegram.mjs');
  ok(tg.tgChannelFromUrl('https://t.me/demochan') === 'demochan', 'a plain t.me url yields the channel');
  ok(tg.tgChannelFromUrl('https://t.me/s/demochan') === 'demochan', 'an /s/ preview url yields the channel');
  ok(tg.tgChannelFromUrl('https://t.me/demochan/104') === 'demochan', 'a message link yields the channel');
  ok(tg.tgChannelFromUrl('https://telegram.me/Demo_Chan') === 'Demo_Chan', 'telegram.me mirrors work');
  ok(tg.tgChannelFromUrl('https://t.me/joinchat/xyz') === null, 'joinchat links are not channels');
  ok(tg.tgChannelFromUrl('https://t.me/') === null, 'a bare t.me root is not a channel');
  ok(tg.tgChannelFromUrl('https://evil.com/t.me/x') === null, 'a spoofed path on another host is not a channel');
  ok(tg.tgChannelFromUrl('https://example.com/feed.xml') === null, 'ordinary urls are not channels');
  ok(tg.tgChannelFromUrl('not a url') === null, 'garbage is not a channel');
  ok(tg.isTelegramFeed({ type: 'telegram' }) === true && tg.isTelegramFeed({ type: 'tg' }) === true, 'the telegram feed types are recognized');
  ok(tg.isTelegramFeed({ url: 'https://t.me/demochan' }) === true, 'a t.me url alone is enough (zero-maintenance entry, like YouTube feeds)');
  ok(tg.isTelegramFeed({ url: 'https://t.me/joinchat/xyz' }) === false, 'a joinchat link is not a feed');
  ok(tg.isTelegramFeed({ type: 'telegram', channel: 'foo' }) === true, 'an explicit channel field works with the type');
  ok(tg.tgChannelOf({ channel: '@foo' }) === 'foo', 'a leading @ is tolerated on the channel field');
  ok(tg.tgChannelOf({ url: 'https://t.me/s/bar' }) === 'bar', 'the channel comes from the url when the field is absent');
  const fetchModTg = await import('./fetch.mjs');
  ok(fetchModTg.stripTags('start <i class="emoji" style="background-image:url(\'//x\')"><b>🔥</b></i> end') === 'start 🔥 end', 'inline emoji render as their characters once markup is stripped');

  const NOW = 1762600000000;
  const msgHtml = (id, inner, datetime = '2026-11-08T10:00:00+00:00') => `
    <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="demochan/${id}" data-view="x">
      <div class="tgme_widget_message_bubble">
        <div class="tgme_widget_message_author accent_color"><a class="tgme_widget_message_owner_name" href="https://t.me/demochan"><span dir="auto">Demo Channel</span></a></div>
        ${inner}
        <div class="tgme_widget_message_footer compact js-message_footer"><div class="tgme_widget_message_info short js-message_info"><span class="tgme_widget_message_views">3.04K</span><span class="copyonly"> views</span><span class="tgme_widget_message_meta"><a class="tgme_widget_message_date" href="https://t.me/demochan/${id}"><time datetime="${datetime}" class="time">10:00</time></a></span></div></div>
      </div>
    </div></div>`;
  const albumMsg = msgHtml(104, `
        <a class="tgme_widget_message_photo_wrap 1 2" href="https://t.me/demochan/104" style="width:653px;background-image:url('https://cdn4.telesco.pe/file/one.jpg')"><div class="tgme_widget_message_photo" style="padding-top:100%"></div></a>
        <a class="tgme_widget_message_photo_wrap 1 2" href="https://t.me/demochan/104" style="width:653px;background-image:url('https://cdn4.telesco.pe/file/two.jpg')"><div class="tgme_widget_message_photo" style="padding-top:80%"></div></a>
        <div class="tgme_widget_message_text js-message_text" dir="auto">Album caption <i class="emoji" style="background-image:url('//telegram.org/img/emoji/40/F09F938D.png')"><b>🔥</b></i>line<br/><br/>second para with <a href="https://example.com/x" target="_blank">a link</a></div>`);
  const videoMsg = msgHtml(103, `
        <a class="tgme_widget_message_video_player js-message_video_player" href="https://t.me/demochan/103"><i class="tgme_widget_message_video_thumb" style="background-image:url('//cdn4.telesco.pe/file/vthumb.jpg')"></i>
        <div class="tgme_widget_message_video_wrap" style="width:1920px;padding-top:56.25%"><video src="https://cdn4.telesco.pe/file/v.mp4?token=expiring" class="tgme_widget_message_video js-message_video" width="100%" height="100%"></video></div>
        <div class="message_video_play js-message_video_play"></div><time class="message_video_duration js-message_video_duration">0:21</time></a>`, '2026-11-07T09:30:00+00:00');
  const textMsg = msgHtml(102, `<div class="tgme_widget_message_text js-message_text" dir="auto">Plain announcement<br/>two lines</div>`, '2026-11-06T08:00:00+00:00');
  const photoOnlyMsg = msgHtml(101, `<a class="tgme_widget_message_photo_wrap 9 8" href="https://t.me/demochan/101" style="width:400px;background-image:url('https://cdn4.telesco.pe/file/solo.jpg')"><div class="tgme_widget_message_photo" style="padding-top:75%"></div></a>`, '2026-11-05T07:00:00+00:00');
  const gifMsg = msgHtml(99, `<a class="tgme_widget_message_video_player js-message_video_player" href="https://t.me/demochan/99"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/gifthumb.jpg')"></i><div class="tgme_widget_message_video_wrap" style="width:720px;padding-top:133.33333333%"><video src="https://cdn4.telesco.pe/file/gif.mp4?token=looping" class="tgme_widget_message_video js-message_video" width="100%" height="100%" autoplay loop muted></video></div><div class="message_video_play js-message_video_play"></div><time class="message_video_duration js-message_video_duration">0:01</time></a>`, '2026-11-04T09:00:00+00:00');
  const bluredVideoMsg = msgHtml(97, `<a class="tgme_widget_message_video_player blured js-message_video_player" href="https://t.me/demochan/97"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/blurthumb.jpg')"></i><video src="https://cdn4.telesco.pe/file/blur.mp4?token=expiring" class="tgme_widget_message_video blured js-message_video_blured" muted=""></video><div class="tgme_widget_message_video_wrap" style="width:352px;padding-top:133.33333333%"><video src="https://cdn4.telesco.pe/file/blur.mp4?token=expiring" class="tgme_widget_message_video js-message_video" width="100%" height="100%"></video></div><div class="message_video_play js-message_video_play"></div><time class="message_video_duration js-message_video_duration">0:31</time></a>`, '2026-11-02T04:00:00+00:00');
  const replyMsg = msgHtml(96, `<a class="tgme_widget_message_reply user-color-default" href="https://t.me/demochan/95"><i class="tgme_widget_message_reply_thumb" style="background-image:url('https://cdn4.telesco.pe/file/replythumb.jpg')"></i><div class="tgme_widget_message_author accent_color"><span class="tgme_widget_message_author_name" dir="auto">Demo Channel</span></div><div class="tgme_widget_message_text js-message_reply_text" dir="auto">the quoted original text</div></a><div class="tgme_widget_message_text js-message_text" dir="auto">the actual reply text</div>`, '2026-11-01T03:00:00+00:00');
  const webpageMsg = msgHtml(100, `<div class="tgme_widget_message_text js-message_text" dir="auto">read this</div>
        <a class="tgme_widget_message_link_preview" href="https://example.com/story">
          <div class="link_preview_site_name accent_color" dir="auto">Example News</div>
          <i class="link_preview_image" style="background-image:url('https://cdn4.telesco.pe/file/lp.jpg');padding-top:52.375%"></i>
          <div class="link_preview_title" dir="auto">A big story</div>
          <div class="link_preview_description" dir="auto">What happened, in short</div>
        </a>`, '2026-11-04T06:00:00+00:00');
  const forwardedMsg = msgHtml(98, `<div class="tgme_widget_message_forwarded_from"><span class="copyonly">Forwarded from </span><a href="https://t.me/other">Other Channel</a></div>
        <div class="tgme_widget_message_text js-message_text" dir="auto">shared post body</div><span class="tgme_widget_message_signature">Demo Admin</span>`, '2026-11-03T05:00:00+00:00');
  const serviceMsg = `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message service_message message_service_condensed">Channel created</div></div>`;
  const pageHtml = `<!DOCTYPE html><html><head><title>Demo Channel – Telegram</title>
    <meta property="og:title" content="Demo Channel">
    <meta property="og:description" content="A channel for tests">
    <meta property="og:image" content="https://cdn4.telesco.pe/file/avatar.jpg">
    </head><body><div class="tgme_container"><section class="tgme_channel_history js-message_history">
    <div class="tgme_widget_message_centered js-messages_more_wrap"><a href="/s/demochan?before=98" class="tme_messages_more js-messages_more" data-before="98"></a></div>
    ${albumMsg}${videoMsg}${textMsg}${photoOnlyMsg}${gifMsg}${webpageMsg}${forwardedMsg}${bluredVideoMsg}${replyMsg}${serviceMsg}
    </section></div></body></html>`;
  const page = tg.tgParsePage(pageHtml);
  ok(page.title === 'Demo Channel' && page.description === 'A channel for tests' && page.image === 'https://cdn4.telesco.pe/file/avatar.jpg', 'og channel meta (title/description/avatar) captured');
  ok(page.moreBefore === 98, 'the more-link data-before drives pagination');
  ok(page.messages.length === 9, `nine real messages parsed, the service message is skipped (${page.messages.length})`);
  const m104 = page.messages.find((m) => m.id === 104);
  ok(m104.channel === 'demochan' && m104.link === 'https://t.me/s/demochan/104', 'message ids, channel, and the /s/ web-preview permalink come from data-post');
  ok(m104.date === Date.parse('2026-11-08T10:00:00+00:00'), 'message time comes from the <time datetime> attribute');
  ok(m104.photos.length === 2 && m104.photos[0] === 'https://cdn4.telesco.pe/file/one.jpg', 'album photos are pulled out of background-image styles');
  ok(/a link/.test(m104.textHtml) && /<br/.test(m104.textHtml), 'message text keeps its markup for the sanitize pipeline');
  const m103 = page.messages.find((m) => m.id === 103);
  ok(m103.videos.length === 1 && m103.videos[0].thumb === 'https://cdn4.telesco.pe/file/vthumb.jpg' && m103.videos[0].duration === '0:21', 'video thumbs and durations are captured');
  const m99 = page.messages.find((m) => m.id === 99);
  ok(m99.videos.length === 1 && m99.videos[0].gif === true && m99.videos[0].src === 'https://cdn4.telesco.pe/file/gif.mp4?token=looping' && m99.videos[0].duration === '0:01', `an autoplaying loop is detected as a GIF (${m99.videos.length})`);
  const m97 = page.messages.find((m) => m.id === 97);
  ok(m97.videos.length === 1 && m97.videos[0].gif === false && m97.videos[0].src === 'https://cdn4.telesco.pe/file/blur.mp4?token=expiring' && m97.videos[0].duration === '0:31', `a blurred preview video is not a GIF and its backdrop layer is skipped (${m97.videos.length})`);
  const m96 = page.messages.find((m) => m.id === 96);
  ok(m96.textHtml.includes('the actual reply text') && !m96.textHtml.includes('the quoted original text'), 'a reply keeps its own text, not the quoted message');
  const m100 = page.messages.find((m) => m.id === 100);
  ok(m100.webpage?.href === 'https://example.com/story' && m100.webpage?.title === 'A big story' && m100.webpage?.site === 'Example News' && m100.webpage?.description === 'What happened, in short', 'link previews carry site/title/description/href');
  ok(m100.webpage?.photo === 'https://cdn4.telesco.pe/file/lp.jpg', 'the preview image is pulled out of the background-image style');
  const m98 = page.messages.find((m) => m.id === 98);
  ok(m98.forwarded === 'Forwarded from Other Channel' && m98.signature === 'Demo Admin', 'forwarding note and author signature are captured');

  const a104 = tg.tgMessageToArticle(m104, { now: NOW });
  ok(a104.id === tg.tgArticleId(m104) && a104.id === tg.tgMessageToArticle(m104, { now: 1 }).id, 'article ids are message-keyed and edit/date independent');
  ok(a104.title === 'Album caption 🔥line', `the title is the first text line, emoji as characters (${a104.title})`);
  ok(a104.enclosures.length === 2 && a104.enclosures[0].type === 'image/thumbnail' && a104.enclosures[1].type === 'image/jpeg', 'album: first photo is the row thumbnail, the rest are image attachments');
  ok(a104.content.includes('<img src="https://cdn4.telesco.pe/file/one.jpg"') && a104.content.includes('<img src="https://cdn4.telesco.pe/file/two.jpg"'), 'every album photo is embedded in the content');
  ok(a104.content.includes('second para with'), 'double-br paragraphs split into separate <p> blocks');
  ok(a104.content.includes('View on Telegram'), 'the footer links to the post');
  ok(fetchModTg.sanitize(a104.content).includes('<img src="https://cdn4.telesco.pe/file/one.jpg"'), 'photo imgs survive the sanitizer');
  ok(!fetchModTg.sanitize(a104.content).includes('background-image'), 'inline styles never survive the sanitizer');
  const a103 = tg.tgMessageToArticle(m103, { now: NOW });
  ok(a103.title === 'Video (0:21)', 'a video message without text gets a duration title');
  ok(a103.enclosures.length === 1 && a103.enclosures[0].type === 'image/thumbnail', 'the video poster is the thumbnail enclosure');
  ok(/<video controls preload="metadata" poster="https:\/\/cdn4\.telesco\.pe\/file\/vthumb\.jpg" src="https:\/\/cdn4\.telesco\.pe\/file\/v\.mp4\?token=expiring"><\/video>/.test(a103.content), 'videos with a playable src embed natively (controls, metadata preload, poster)');
  ok(fetchModTg.sanitize(a103.content).includes('<video'), 'the native video embed survives the sanitizer');
  ok(a103.content.includes('View on Telegram'), 'the poster footer still links to the post when the token expires');
  const a99 = tg.tgMessageToArticle(m99, { now: NOW });
  ok(a99.title === 'GIF', 'a gif-only message titles itself GIF');
  ok((a99.content.match(/<video/g) || []).length === 1 && /autoplay loop muted playsinline/.test(a99.content) && /poster="https:\/\/cdn4\.telesco\.pe\/file\/gifthumb\.jpg"/.test(a99.content), 'the gif embeds exactly once as a silent autoplaying loop with the poster');
  ok(fetchModTg.sanitize(a99.content).includes('autoplay loop muted playsinline'), 'the gif autoplay attrs survive the sanitizer');
  const a97 = tg.tgMessageToArticle(m97, { now: NOW });
  ok(a97.title === 'Video (0:31)', `a blurred preview video gets a video title, not GIF (${a97.title})`);
  ok(/<video controls preload="metadata" poster="https:\/\/cdn4\.telesco\.pe\/file\/blurthumb\.jpg" src="https:\/\/cdn4\.telesco\.pe\/file\/blur\.mp4\?token=expiring"><\/video>/.test(a97.content), 'a blurred preview video embeds once with controls, never as an autoplaying GIF');
  const a96 = tg.tgMessageToArticle(m96, { now: NOW });
  ok(a96.title === 'the actual reply text' && a96.content.includes('the actual reply text') && !a96.content.includes('the quoted original text'), 'a reply article is built from the reply text, not the quoted message');
  const a101 = tg.tgMessageToArticle(page.messages.find((m) => m.id === 101), { now: NOW });
  ok(a101.title === 'Photo' && a101.summary === 'Photo', 'a photo with no caption still has a title');
  const a100 = tg.tgMessageToArticle(m100, { now: NOW });
  ok(a100.content.includes('<a href="https://example.com/story">A big story</a>'), 'the link preview becomes a linked block');
  const a98 = tg.tgMessageToArticle(m98, { now: NOW });
  ok(a98.author === 'Demo Admin', 'the author signature becomes the article author');
  ok(a98.content.startsWith('<p><em>Forwarded from Other Channel</em></p>'), 'forwarded messages carry the origin note first');
  const aNoText = tg.tgMessageToArticle({ id: 77, channel: 'demochan', date: null, textHtml: '', photos: [], videos: [], webpage: null, forwarded: '', signature: '', pollText: '', link: 'https://t.me/demochan/77' }, { now: NOW });
  ok(aNoText.title === 'Message #77', 'a media-less, text-less message still gets a stable fallback title');
  ok(aNoText.date === NOW && tg.tgMessageToArticle({ ...aNoText, raw: 1, id: 77, date: null, textHtml: '', photos: [], videos: [], webpage: null, forwarded: '', signature: '', pollText: '', link: 'https://t.me/demochan/77' }, { now: NOW, prevDate: 12345 }).date === 12345, 'an undated message keeps its first-seen date across runs (prevDate)');
  const mkPages = (pages) => {
    const calls = [];
    const doFetch = async (url) => {
      calls.push(url);
      const before = Number(new URL(url).searchParams.get('before') || 0);
      const entry = pages.find((p) => p.before === before);
      if (!entry) return { ok: false, status: 500, text: async () => '' };
      if (entry.error) return { ok: false, status: entry.error, text: async () => '' };
      return { ok: true, status: 200, text: async () => entry.html };
    };
    return { doFetch, calls };
  };
  const wrapMsg = (id, iso) => msgHtml(id, `<div class="tgme_widget_message_text js-message_text" dir="auto">m${id}</div>`, iso).trim();
  const mkPage = (ids, moreBefore, base = 'https://t.me') => `<!DOCTYPE html><html><head><meta property="og:title" content="Paged"></head><body><section class="tgme_channel_history js-message_history">${moreBefore ? `<div class="tgme_widget_message_centered js-messages_more_wrap"><a href="/s/x?before=${moreBefore}" class="tme_messages_more js-messages_more" data-before="${moreBefore}"></a></div>` : ''}${ids.map((x) => wrapMsg(x.id, x.iso)).join('')}</section></body></html>`;

  {
    const { doFetch, calls } = mkPages([
      { before: 0, html: mkPage([{ id: 4, iso: '2026-11-08T10:00:00Z' }, { id: 3, iso: '2026-11-08T09:00:00Z' }], 3) },
      { before: 3, html: mkPage([{ id: 2, iso: '2026-11-08T08:00:00Z' }, { id: 1, iso: '2026-11-08T07:00:00Z' }], null) },
    ]);
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { base: 'https://t.me' });
    ok(r.pages === 2 && r.messages.length === 4 && r.messages[0].id === 1 && r.messages[3].id === 4, 'pagination walks ?before= pages to the start of history');
    ok(r.stopReason === 'start of history', 'start of history is reported');
    ok(r.info.title === 'Paged', 'channel info comes from the first page');
    ok(calls[0] === 'https://t.me/s/demochan' && calls[1] === 'https://t.me/s/demochan?before=3', 'page urls are exactly the t.me preview form');
  }
  {
    const { doFetch, calls } = mkPages([
      { before: 0, html: mkPage([{ id: 4, iso: '2026-11-08T10:00:00Z' }, { id: 3, iso: '2026-11-08T09:00:00Z' }], 3) },
      { before: 3, html: mkPage([{ id: 2, iso: '2026-11-08T08:00:00Z' }, { id: 1, iso: '2026-11-08T07:00:00Z' }], null) },
    ]);
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { knownMaxId: 3, base: 'https://t.me' });
    ok(r.pages === 1 && r.stopReason === 'caught up with stored messages' && calls.length === 1, 'the overlap watermark stops the walk after one page when nothing new is beyond it');
    ok(r.messages.length === 2 && r.messages.some((m) => m.id === 4), 'the page that reached the watermark still contributes its new messages');
  }
  {
    const { doFetch } = mkPages([
      { before: 0, html: mkPage([{ id: 4, iso: '2026-11-08T10:00:00Z' }, { id: 3, iso: '2026-10-01T09:00:00Z' }], 3) },
    ]);
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { cutoffMs: Date.parse('2026-11-01T00:00:00Z'), base: 'https://t.me' });
    ok(r.pages === 1 && r.stopReason === 'retention window covered', 'the retention cutoff stops the walk once a page reaches past it');
  }
  {
    const { doFetch, calls } = mkPages([
      { before: 0, html: mkPage([{ id: 4, iso: '2026-11-08T10:00:00Z' }, { id: 3, iso: '2026-11-08T09:00:00Z' }], 3) },
      { before: 3, html: mkPage([{ id: 2, iso: '2026-11-08T08:00:00Z' }, { id: 1, iso: '2026-11-08T07:00:00Z' }], null) },
    ]);
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { startBefore: 3, base: 'https://t.me' });
    ok(r.pages === 1 && r.messages.length === 2 && r.messages.every((m) => m.id <= 2), 'startBefore resumes the walk below the watermark (backlog healing) without touching newer pages');
    ok(calls.length === 1 && calls[0] === 'https://t.me/s/demochan?before=3', 'the resumed walk opens directly at the backlog page');
  }
  {
    const { doFetch } = mkPages([
      { before: 0, html: mkPage([{ id: 4, iso: '2026-11-08T10:00:00Z' }, { id: 3, iso: '2026-11-08T09:00:00Z' }], 3) },
      { before: 3, html: mkPage([{ id: 2, iso: '2026-11-08T08:00:00Z' }, { id: 1, iso: '2026-11-08T07:00:00Z' }], null) },
    ]);
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { maxPages: 1, base: 'https://t.me' });
    ok(r.pages === 1 && r.stopReason === 'page budget' && r.messages.length === 2, 'the page budget caps the walk (raise maxPages to reach further back)');
  }
  {
    let threw = null;
    try { await tg.tgFetchChannel(async () => ({ ok: false, status: 503, text: async () => '' }), 'demochan'); } catch (e) { threw = e; }
    ok(threw && threw.code === 'HTTP', 'a failed first page throws HTTP — the feed reports failure, old messages kept');
  }
  {
    let threw = null;
    try { await tg.tgFetchChannel(async () => ({ ok: true, status: 200, text: async () => '<html><body><div class="tgme_page">If you have Telegram, you can contact @demochan</div></body></html>' }), 'demochan'); } catch (e) { threw = e; }
    ok(threw && threw.code === 'NO_POSTS', 'a channel with no public preview (missing/private/login wall) reports NO_POSTS');
  }
  {
    let n = 0;
    const doFetch = async () => {
      n++;
      if (n === 1) return { ok: true, status: 200, text: async () => mkPage([{ id: 4, iso: '2026-11-08T10:00:00Z' }, { id: 3, iso: '2026-11-08T09:00:00Z' }], 3) };
      throw new Error('connection reset');
    };
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { base: 'https://t.me' });
    ok(r.pages === 1 && r.messages.length === 2 && /network error/.test(r.stopReason), 'a later page failing mid-walk is a soft stop: the fresh first page still lands');
  }
  {
    let n = 0;
    const doFetch = async () => {
      n++;
      if (n === 1) return { ok: true, status: 200, text: async () => mkPage([{ id: 4, iso: '2026-11-08T10:00:00Z' }, { id: 3, iso: '2026-11-08T09:00:00Z' }], 3) };
      return { ok: true, status: 200, text: async () => '<html><body></body></html>' };
    };
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { base: 'https://t.me' });
    ok(r.pages === 1 && r.stopReason === 'start of history', 'an empty follow-up page reads as the end of history');
  }
  {
    const stallPage = `<!DOCTYPE html><html><head><meta property="og:title" content="S"></head><body><section class="tgme_channel_history js-message_history"><div class="tgme_widget_message_centered js-messages_more_wrap"><a href="/s/x?before=5" class="tme_messages_more js-messages_more" data-before="5"></a></div>${wrapMsg(5, '2026-11-08T10:00:00Z')}${wrapMsg(4, '2026-11-08T09:00:00Z')}</section></body></html>`;
    const doFetch = async () => ({ ok: true, status: 200, text: async () => stallPage });
    const r = await tg.tgFetchChannel(doFetch, 'demochan', { base: 'https://t.me' });
    ok(r.stopReason === 'pagination stalled', 'a data-before that never decreases can never loop the walker');
    ok(r.messages.length === 2, 'the stalled walk still returns what it has');
  }
  ok(tg.TG_DEFAULT_MAX_PAGES === 12, 'the default page budget (12 pages ≈ 240 messages/hour/channel) is exported and pinned');
  ok(fetchModTg.feedFilterDrop(tg.tgMessageToArticle(page.messages.find((m) => m.id === 102), { now: NOW }), { include: null, exclude: fetchModTg.compileBlockSrv({ title: ['announcement'] }) }) === true, 'word filters work on telegram messages like any feed');
}
  console.log('telegram media zoo — stickers, video stickers, voice, round video, and documents all embed');
  {
    const tg = await import('./telegram.mjs');
    const fetchModTg = await import('./fetch.mjs');
    const NOW = now;
    const zooMsg = (id, inner) => `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="zoochan/${id}" data-view="x"><div class="tgme_widget_message_bubble">${inner}<div class="tgme_widget_message_footer compact js-message_footer"><div class="tgme_widget_message_info short js-message_info"><span class="tgme_widget_message_meta"><a class="tgme_widget_message_date" href="https://t.me/zoochan/${id}"><time datetime="${new Date(NOW - id * 60000).toISOString()}" class="time">10:00</time></a></span></div></div></div></div></div>`;
    const stickerStatic = `<div class="tgme_widget_message_sticker_wrap media_supported_cont"><i class="tgme_widget_message_sticker js-sticker_image" style="background-image:url('data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgNTEyIDUxMiI+PC9zdmc+');width:256px" data-webp="https://cdn4.telesco.pe/file/sticker.webp?token=t"><div style="padding-top:75%"></div></i></div>`;
    const stickerVideo = `<div class="tgme_widget_message_sticker_wrap media_supported_cont js-videosticker"><video src="https://cdn4.telesco.pe/file/vsticker.webm?token=t" autoplay="" loop="" muted=""><img data-webp="https://cdn4.telesco.pe/file/vsthumb.webp?token=t" src="https://cdn4.telesco.pe/file/vsthumb.jpg"></video><div style="padding-top:75%"></div></div>`;
    const stickerTgs = `<div class="tgme_widget_message_sticker_wrap media_supported_cont"><i class="tgme_widget_message_sticker js-tgsticker_image" style="background-image:url('data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgNTEyIDUxMiI+PC9zdmc+');width:256px" data-frames="30"><div style="padding-top:100%"></div></i></div>`;
    const voicePlayer = `<div class="tgme_widget_message_voice_player js-message_voice_player"><audio class="js-message_voice" data-ogg="https://cdn4.telesco.pe/file/voice.ogg?token=t" preload="none"></audio><div class="tgme_widget_message_voice_duration js-message_voice_duration">1:23</div></div>`;
    const voiceBare = `<div class="tgme_widget_message_voice_player js-message_voice_player"><div class="tgme_widget_message_voice_duration js-message_voice_duration">0:34</div></div>`;
    const roundVideo = `<a class="tgme_widget_message_roundvideo_player js-message_roundvideo_player" href="#"><video class="tgme_widget_message_roundvideo js-message_roundvideo" src="https://cdn4.telesco.pe/file/round.mp4?token=t" muted="" loop=""></video><div class="tgme_widget_message_roundvideo_play js-message_roundvideo_play"></div><time class="tgme_widget_message_roundvideo_duration js-message_roundvideo_duration">0:12</time></a>`;
    const documentCard = `<a class="tgme_widget_message_document_wrap" href="https://t.me/zoochan/60"><div class="tgme_widget_message_document_icon accent_bg"></div><div class="tgme_widget_message_document"><div class="tgme_widget_message_document_title accent_color" dir="auto">HashCalc_Gooyban.apk</div><div class="tgme_widget_message_document_extra" dir="auto">9.1 MB</div></div></a>`;
    const pageHtmlZoo = `<!DOCTYPE html><html><body><div class="tgme_container"><section class="tgme_channel_history js-message_history">
      ${zooMsg(56, stickerStatic)}${zooMsg(55, stickerVideo)}${zooMsg(54, stickerTgs)}${zooMsg(53, voicePlayer)}${zooMsg(52, voiceBare)}${zooMsg(51, roundVideo)}${zooMsg(50, documentCard)}
      </section></div></body></html>`;
    const zoo = tg.tgParsePage(pageHtmlZoo);
    const zooById = (n) => zoo.messages.find((m) => m.id === n);
    ok(zoo.messages.length === 7, `all seven zoo messages parsed (${zoo.messages.length})`);
    ok(zooById(56).stickers.length === 1 && zooById(56).stickers[0].src === 'https://cdn4.telesco.pe/file/sticker.webp?token=t' && zooById(56).stickers[0].video === false, 'static stickers take the real image from data-webp behind the svg placeholder');
    ok(zooById(55).stickers.length === 1 && zooById(55).stickers[0].src === 'https://cdn4.telesco.pe/file/vsticker.webm?token=t' && zooById(55).stickers[0].poster === 'https://cdn4.telesco.pe/file/vsthumb.webp?token=t' && zooById(55).stickers[0].video === true, 'video stickers carry the webm src plus the webp poster');
    ok(zooById(54).stickers.length === 0, 'a lottie-only sticker (svg data-uri, no data-webp) embeds nothing — the placeholder never leaks');
    ok(zooById(53).voices.length === 1 && zooById(53).voices[0].src === 'https://cdn4.telesco.pe/file/voice.ogg?token=t' && zooById(53).voices[0].duration === '1:23', 'voice players capture the data-ogg url and duration');
    ok(zooById(52).voices.length === 1 && zooById(52).voices[0].src === null && zooById(52).voices[0].duration === '0:34', 'a voice player without a url still records its duration');
    ok(zooById(51).videos.length === 1 && zooById(51).videos[0].round === true && zooById(51).videos[0].src === 'https://cdn4.telesco.pe/file/round.mp4?token=t' && zooById(51).videos[0].duration === '0:12', 'round video messages parse as videos with the round flag');
    ok(zooById(50).documents.length === 1 && zooById(50).documents[0].title === 'HashCalc_Gooyban.apk' && zooById(50).documents[0].extra === '9.1 MB' && zooById(50).documents[0].href === 'https://t.me/zoochan/60', 'document cards carry name, size, and the post link');
    const az56 = tg.tgMessageToArticle(zooById(56), { now: NOW });
    ok(az56.title === 'Sticker' && /<a href="https:\/\/t\.me\/s\/zoochan\/56"><img src="https:\/\/cdn4\.telesco\.pe\/file\/sticker\.webp\?token=t" alt="Sticker"><\/a>/.test(az56.content), 'static stickers render as a linked image with an honest title');
    ok(az56.enclosures.length === 1 && az56.enclosures[0].type === 'image/thumbnail', 'the sticker becomes the row thumbnail');
    const az55 = tg.tgMessageToArticle(zooById(55), { now: NOW });
    ok(/<video autoplay loop muted playsinline preload="metadata" poster="https:\/\/cdn4\.telesco\.pe\/file\/vsthumb\.webp\?token=t" src="https:\/\/cdn4\.telesco\.pe\/file\/vsticker\.webm\?token=t"><\/video>/.test(az55.content), 'video stickers render as autoplaying loops like gifs');
    ok(az55.enclosures[0].url === 'https://cdn4.telesco.pe/file/vsthumb.webp?token=t', 'the video sticker poster is the enclosure');
    const az54 = tg.tgMessageToArticle(zooById(54), { now: NOW });
    ok(az54.title === 'Message #54' && !/data:image/.test(az54.content), 'an unembeddable sticker degrades to the plain message form — the svg placeholder never renders');
    const az53 = tg.tgMessageToArticle(zooById(53), { now: NOW });
    ok(az53.title === 'Voice message (1:23)' && /<audio controls preload="none" src="https:\/\/cdn4\.telesco\.pe\/file\/voice\.ogg\?token=t"><\/audio>/.test(az53.content), 'voice messages render the native audio player');
    ok(fetchModTg.sanitize(az53.content).includes('<audio'), 'the audio embed survives the sanitizer');
    const az52 = tg.tgMessageToArticle(zooById(52), { now: NOW });
    ok(az52.title === 'Voice message (0:34)' && /<a href="https:\/\/t\.me\/s\/zoochan\/52">Voice message \(0:34\)<\/a>/.test(az52.content), 'a url-less voice degrades to a duration link');
    const az51 = tg.tgMessageToArticle(zooById(51), { now: NOW });
    ok(az51.title === 'Video message (0:12)' && /<video controls preload="metadata" src="https:\/\/cdn4\.telesco\.pe\/file\/round\.mp4\?token=t"><\/video>/.test(az51.content), 'round videos render with controls (they carry audio, unlike a gif)');
    const az50 = tg.tgMessageToArticle(zooById(50), { now: NOW });
    ok(az50.title === 'HashCalc_Gooyban.apk' && /<a href="https:\/\/t\.me\/zoochan\/60">HashCalc_Gooyban\.apk<\/a> — 9\.1 MB/.test(az50.content) && az50.content.includes('View on Telegram'), 'documents render as a named card with the size, and the post link still closes the body');
}
console.log('fetch.mjs pure helpers (entity decode, linkify, ids, matchers)');
{
  const fetchMod = await import('./fetch.mjs');
  ok(fetchMod.stripTags('Don&#8217;t &mdash; a &amp; b &quot;q&quot; &#39;s&#39;') === 'Don\u2019t \u2014 a & b "q" \'s\'', 'entity decode: numeric + named decoded, &amp; last (no double-decode, no stray ";")');
  ok(fetchMod.pickContent({ content: '<img src="https://x.example/a.jpg"> look' }).includes('<img src="https://x.example/a.jpg">'), 'linkify never touches markup attributes (img src intact)');
  const p2 = fetchMod.pickContent({ content: 'watch https://youtu.be/abc12345 now' });
  ok(p2.includes('<a href="https://youtu.be/abc12345">') && !p2.includes('now</a>'), 'plain-text URLs linkify; trailing words stay out of the href');
  const p3 = fetchMod.pickContent({ content: 'see (https://a.dev/page) end' });
  ok(p3.includes('href="https://a.dev/page"') && p3.includes(') end'), 'a closing paren stays out of the href');
  ok(fetchMod.stableId('guid-x') === fetchMod.stableId('guid-x') && fetchMod.stableId('a') !== fetchMod.stableId('b'), 'stableId is deterministic and title-independent');
  const reCi = fetchMod.compileMatcherSrv('/pc build/');
  ok(reCi('PC BUILD') === true, 'regex without flags stays case-insensitive');
  const reFlagged = fetchMod.compileMatcherSrv('/pc build/m');
  ok(reFlagged('PC BUILD') === true, 'an explicit flag no longer silently drops the default i');
  const bAliased = fetchMod.compileBlockSrv({ authors: ['alice'], links: ['example.com'] });
  ok(!!bAliased && bAliased.author?.length === 1 && bAliased.link?.length === 1, 'per-feed filters accept BOTH author/authors and link/links spellings');
  ok(fetchMod.feedFilterDrop({ title: 't', content: '', author: 'alice', link: 'https://example.com/x' }, { include: bAliased }) === false, 'aliased fields match');
  ok(fetchMod.feedFilterDrop({ title: 't', content: '', author: 'bob', link: 'https://other.dev/' }, { include: bAliased }) === true, 'aliased-field miss drops');
}
console.log('RSS titles are capped at ingest (like 4chan/HN titles)');
{
  const fetchMod = await import('./fetch.mjs');
  ok(typeof fetchMod.pickTitle === 'function', 'pickTitle is exported');
  if (typeof fetchMod.pickTitle === 'function') {
    ok(fetchMod.pickTitle({ title: 'Normal title' }) === 'Normal title', 'a normal title passes through untouched');
    ok(fetchMod.pickTitle({}) === '(untitled)', 'a missing title falls back to (untitled)');
    ok(fetchMod.pickTitle({ title: '   ' }) === '(untitled)', 'a whitespace-only title falls back to (untitled)');
    ok(fetchMod.pickTitle({ title: '<b>XSS</b> attempt' }) === 'XSS attempt', 'title markup is flattened');
    const long = fetchMod.pickTitle({ title: 'T'.repeat(3000) });
    ok(long.length === 300, `a 3000-char title is capped to 300 (got ${long.length})`);
  }
}
console.log('server sanitizer: iframe allowlist mirrors the client (SoundCloud embeds)');
{
  const fetchMod = await import('./fetch.mjs');
  const kept = fetchMod.sanitize('<p><iframe src="https://w.soundcloud.com/player/?url=https%3A%2F%2Fapi.soundcloud.com%2Ftracks%2F1"></iframe></p>');
  ok(/<iframe[^>]+w\.soundcloud\.com\/player\//.test(kept), 'w.soundcloud.com/player iframes survive (the real embed URL — the old server regex allowed a form the client stripped)');
  const blocked = fetchMod.sanitize('<p><iframe src="https://soundcloud.com/player/?url=x"></iframe></p>');
  ok(!blocked.includes('<iframe'), 'non-player soundcloud.com iframes are converted, not passed through');
  ok(blocked.includes('data-blocked-embed'), 'the blocked-embed marker survives sanitization (client removes those nodes wholesale — the marker attr used to be stripped, littering empty divs)');
  const yt = fetchMod.sanitize('<p><iframe src="https://www.youtube-nocookie.com/embed/abc"></iframe></p>');
  ok(/<iframe[^>]+youtube-nocookie\.com/.test(yt), 'youtube-nocookie embeds still pass');
}
console.log('Hacker News deep windows — Algolia\'s 1000-hit cap splits into date ranges');
{
  const hn = await import('./hackernews.mjs');
  const mk = (from, n) => Array.from({ length: n }, (_, i) => ({ objectID: from + i, title: `story ${from + i}` }));
  const NOWS = 1746000000; 
  const NOW = NOWS * 1000;
  const START = NOWS - 60 * 86400;
  const bounds = (url) => {
    const f = Number(decodeURIComponent(url).match(/created_at_i>(\d+)/)?.[1] || 0);
    const t = Number(decodeURIComponent(url).match(/created_at_i<=(\d+)/)?.[1] || 0);
    return { f, t };
  };
  let calls = 0;
  const urls = [];
  const r = await hn.hnFetchAllPages(async (url) => {
    calls++; urls.push(url);
    const { f, t } = bounds(url);
    if (f === START && !t) return { ok: true, status: 200, json: async () => ({ hits: mk(1, 1000), nbHits: 1388 }) }; 
    if (f > START && !t) return { ok: true, status: 200, json: async () => ({ hits: mk(2000, 705), nbHits: 705 }) };   
    return { ok: true, status: 200, json: async () => ({ hits: mk(3000, 683), nbHits: 683 }) };                          
  }, { minPoints: 150, minComments: 100 }, { retentionDays: 60, now: NOW });
  ok(calls === 3 && r.requests === 3, 'a truncated window costs exactly 3 requests: probe + two halves');
  ok(r.hits.length === 1388 && !r.truncated, 'the split window returns EVERY hit (705 newer + 683 older = 1388)');
  ok(r.hits.some((h) => h.objectID >= 3000) && r.hits.some((h) => h.objectID >= 2000 && h.objectID < 3000), 'both halves\' stories are present');
  const lower = urls.map(bounds).find((b) => b.t > 0);
  ok(!!lower && lower.t > lower.f, 'the older half carries the closed upper bound created_at_i<=mid');
  ok(urls[0].includes('created_at_i%3E') && !urls[0].includes('%3C'), 'the root probe is the plain open window');
  let threw = false;
  try { await hn.hnFetchAllPages(async () => ({ ok: false, status: 503, json: async () => ({}) }), { minPoints: 150 }, { retentionDays: 60, now: NOW }); }
  catch { threw = true; }
  ok(threw, 'root failure throws — the feed reports failure, old articles kept');
  const soft = await hn.hnFetchAllPages(async (url) => {
    const { f, t } = bounds(url);
    if (f === START && !t) return { ok: true, status: 200, json: async () => ({ hits: mk(1, 1000), nbHits: 1388 }) };
    if (t > 0) return { ok: false, status: 500, json: async () => ({}) }; 
    return { ok: true, status: 200, json: async () => ({ hits: mk(2000, 705), nbHits: 705 }) };
  }, { minPoints: 150 }, { retentionDays: 60, now: NOW });
  ok(soft.hits.length === 705 && !soft.truncated, 'a half failing is a soft miss — the other half still lands');
  let n = 0;
  const capped = await hn.hnFetchAllPages(async () => { n++; return { ok: true, status: 200, json: async () => ({ hits: mk(n, 1), nbHits: 5000 }) }; }, { minPoints: 150 }, { retentionDays: 90, now: NOW, maxRequests: 6 });
  ok(n === 6 && capped.truncated, 'the request cap holds even when every range truncates — no loops in a scheduled job');
  let one = 0;
  const single = await hn.hnFetchAllPages(async () => { one++; return { ok: true, status: 200, json: async () => ({ hits: mk(1, 42), nbHits: 42 }) }; }, { minPoints: 150 }, { retentionDays: 30, now: NOW });
  ok(one === 1 && single.hits.length === 42 && !single.truncated, 'an untruncated window stays a single request');
  let fpCalls = 0;
  const fp = await hn.hnFetchAllPages(async () => { fpCalls++; return { ok: true, status: 200, json: async () => ({ hits: mk(1, 30), nbHits: 30 }) }; }, {}, { retentionDays: 30, now: NOW });
  ok(fpCalls === 1 && fp.hits.length === 30 && !fp.truncated, 'no-caps front_page queries never split (the URL ignores ranges — splitting would refetch and duplicate)');
  const dup = await hn.hnFetchAllPages(async () => ({ ok: true, status: 200, json: async () => ({ hits: [...mk(1, 10), ...mk(1, 10)], nbHits: 20 }) }), { minPoints: 150 }, { retentionDays: 30, now: NOW });
  ok(dup.hits.length === 10, 'duplicate objectIDs across range halves collapse (defensive dedup — a boundary change upstream can no longer double stories)');
  ok(hn.hnApiUrl({ minPoints: 150 }, { retentionDays: 60, now: NOW }).includes(`created_at_i%3E${START}`), 'window bound derives from retentionDays');
  const sliced = hn.hnApiUrl({ minPoints: 150 }, { retentionDays: 60, now: NOW, fromSec: START, toSec: NOWS - 30 * 86400 });
  ok(sliced.includes('created_at_i%3C%3D'), 'range slicing encodes the closed upper bound');
}
console.log('regression: marking with caught-up (badgeless) feeds in the tree must not freeze the counters');
{
  const dom10 = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w10 = dom10.window;
  w10.fetch = window.fetch;
  w10.localStorage.setItem('ghrss:ver', '3');
  const readSeed = {};
  for (const a of FIX['fixture-verge'].articles) readSeed[a.id] = now - 3600e3;
  for (const a of FIX['fixture-bbc'].articles) readSeed[a.id] = now - 3600e3;
  for (const a of FIX['fixture-junk'].articles) readSeed[a.id] = now - 3600e3;
  for (const a of FIX['fixture-yt-down'].articles) readSeed[a.id] = now - 3600e3;
  w10.localStorage.setItem('ghrss:read', JSON.stringify(readSeed));
  w10.eval(appSrc);
  await settle(1200);
  const hnBadge = () => w10.document.querySelector('#tree .tree-item[data-scope="feed:fixture-hn"] .badge');
  const titleCount10 = () => Number((w10.document.title.match(/^\((\d+)\)/) || [])[1] || 0);
  const unreadN = 10;
  ok(Number(hnBadge()?.textContent) === unreadN, 'the HN badge starts at its unread count');
  ok(!w10.document.querySelector('#tree .tree-item[data-scope="feed:fixture-verge"] .badge'), 'the caught-up feed is badgeless (the trap is set)');
  const row10 = [...w10.document.querySelectorAll('#list .row')].find((r) => /AI model beats benchmark/.test(r.querySelector('.row-title').textContent));
  row10.dispatchEvent(new w10.MouseEvent('click', { bubbles: true }));
  await settle(150);
  ok(Number(w10.document.querySelector('#tree .tree-item[data-scope="feed:fixture-hn"] .badge').textContent) === unreadN - 1, 'the sidebar badge still updates with badgeless caught-up feeds in the tree');
  ok(titleCount10() === unreadN - 1, 'the (N) title counter updates too — the handler no longer dies mid-click');
  [...w10.document.querySelectorAll('#list .row')].find((r) => /AI model beats benchmark/.test(r.querySelector('.row-title').textContent)).dispatchEvent(new w10.MouseEvent('click', { bubbles: true })); 
  await settle(60);
  const row10b = [...w10.document.querySelectorAll('#list .row')].find((r) => /AI model beats benchmark/.test(r.querySelector('.row-title').textContent));
  row10b.querySelector('[data-act="toggle-read"]').dispatchEvent(new w10.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(titleCount10() === unreadN, 'toggling back to unread also updates the counters');
  dom10.window.close();
}
console.log('mark-all round trip: mass read clears un-read guards, mass unread re-arms them (no read↔unread seesaw)');
{
  const dom7 = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w7 = dom7.window;
  const cfg7 = { ...config };
  const flagged7 = { articles: allFeeds.articles.map((a) => (a.title === 'Election update' ? { ...a, autoRead: true } : a)) };
  w7.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(cfg7) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(flagged7) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  w7.eval(appSrc);
  await settle(1200);
  const badge7 = () => Number(w7.document.querySelector('#badge-all-items').textContent);
  const rowByTitle7 = (re) => [...w7.document.querySelectorAll('#list .row')].find((r) => re.test(r.querySelector('.row-title').textContent));
  const refresh7 = async () => {
    w7.document.querySelector('#menu-refresh').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
    await settle(600);
  };
  w7.document.querySelector('#btn-more').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
  await settle(20);
  w7.document.querySelector('#status-items [data-status="all"]').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(badge7() === TOTAL - 1, 'the backend markRead flag auto-reads its match at load (Election update)');
  rowByTitle7(/^Election update$/).querySelector('[data-act="toggle-read"]').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(badge7() === TOTAL, 'explicit un-read wins for now');
  w7.document.querySelector('#btn-mark-all').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
  await settle(30);
  w7.document.querySelector('#confirm-yes').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
  await settle(200);
  ok(badge7() !== TOTAL, 'mark-all-as-read landed');
  const guardAfterRead = JSON.parse(w7.localStorage.getItem('ghrss:userUnread') || '{}');
  ok(!guardAfterRead['fixture-bbc-0'], 'mass read CLEARED the stale un-read guard (no ghost guard survives)');
  w7.document.querySelector('#btn-mark-all').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
  await settle(30);
  w7.document.querySelector('#confirm-yes').dispatchEvent(new w7.MouseEvent('click', { bubbles: true }));
  await settle(200);
  const guardAfterUnread = JSON.parse(w7.localStorage.getItem('ghrss:userUnread') || '{}');
  ok(guardAfterUnread['fixture-bbc-0'], 'mass unread ARMS a guard for the flag-owned article');
  await refresh7();
  ok(badge7() === TOTAL, 'after the refresh the flag-owned article is STILL unread — the guard beats the flag re-materializing (no seesaw)');
  ok(rowByTitle7(/^Election update$/).classList.contains('unread'), '…and the row shows unread');
  dom7.window.close();
}
console.log('mark-all button visibility: only with news to read, unread-restore only after a real clear');
{
  const emptyFix = { 'fixture-hn': FIX['fixture-hn'], 'fixture-empty': { title: 'Empty Feed', site: 'https://empty.test', folder: 'tech', articles: [] } };
  const idxE = { generatedAt: now, folders: index.folders, feeds: {
    'fixture-hn': index.feeds['fixture-hn'],
    'fixture-empty': { title: 'Empty Feed', site: 'https://empty.test', folder: 'tech', folders: ['tech'], count: 0, newest: null, oldest: null },
  } };
  const domE = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wE = domE.window;
  wE.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(idxE) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone({ articles: emptyFix['fixture-hn'].articles.map((a) => ({ ...a, _feed: 'fixture-hn' })) }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wE.eval(appSrc);
  await settle(1200);
  const wrapE = () => wE.document.querySelector('.btn-group-markread');
  const btnE = () => wE.document.querySelector('#btn-mark-all');
  ok(!wrapE().classList.contains('hidden') && btnE().title === 'Mark all as read', 'unread news exist → the button offers "Mark all as read"');
  wE.document.querySelector('.tree-item[data-scope="feed:fixture-empty"]').dispatchEvent(new wE.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(wrapE().classList.contains('hidden'), 'a scope with no articles at all hides the button (nothing to read, nothing to restore)');
  wE.document.querySelector('#scope-info').dispatchEvent(new wE.MouseEvent('click', { bubbles: true }));
  await settle(20);
  ok(!wE.document.querySelector('#feed-modal').classList.contains('hidden'), 'the info modal opens for an empty feed too');
  ok(wE.document.querySelector('#feed-modal-body').textContent.includes('Never'), 'Last post reads "Never" for a feed with no posts');
  wE.document.querySelector('#feed-modal-close').dispatchEvent(new wE.MouseEvent('click', { bubbles: true }));
  await settle(20);
  ok(wE.document.querySelector('#feed-modal').classList.contains('hidden'), 'the modal closes');
  wE.document.querySelector('.tree-item[data-scope="all"]').dispatchEvent(new wE.MouseEvent('click', { bubbles: true }));
  await settle(80);
  wE.document.querySelector('#badge-all-items').dispatchEvent(new wE.MouseEvent('click', { bubbles: true }));
  await settle(150);
  ok(!wrapE().classList.contains('hidden') && btnE().title === 'Mark all as unread', 'everything cleared by the user → the SAME button flips to "Mark all as unread"');
  wE.document.querySelector('#btn-mark-all').dispatchEvent(new wE.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wE.document.querySelector('#confirm-yes').dispatchEvent(new wE.MouseEvent('click', { bubbles: true }));
  await settle(150);
  ok(btnE().title === 'Mark all as read', 'unread articles exist again → the button flips back');
  domE.window.close();
}
console.log('hardened: read state survives a feed that transiently vanishes from the data');
{
  const gapAll = { articles: allFeeds.articles.filter((a) => a._feed !== 'fixture-bbc') };
  const mkDomGap = async (payloadAll, seed) => {
    const domG = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
    const wG = domG.window;
    wG.fetch = async (url) => {
      const p = String(url).split('?')[0];
      if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
      if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
      if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(payloadAll) };
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
    };
    if (seed) {
      wG.localStorage.setItem('ghrss:ver', '3');
      wG.localStorage.setItem('ghrss:read', JSON.stringify(seed));
    }
    wG.eval(appSrc);
    await settle(1200);
    return { wG, domG };
  };
  const readSeed = {};
  for (const a of allFeeds.articles) readSeed[a.id] = now - 60e3;
  const { wG: wGap, domG: domGap } = await mkDomGap(gapAll, readSeed);
  const lsGap = JSON.parse(wGap.localStorage.getItem('ghrss:read') || '{}');
  ok(lsGap['fixture-bbc-0'] === readSeed['fixture-bbc-0'], 'a feed missing from one publish does NOT delete its read keys (the old live-set prune destroyed them)');
  ok(!wGap.document.querySelector('.tree-item[data-scope="feed:fixture-bbc"] .badge'), 'the vanished feed shows no unread');
  ok(Number(wGap.document.querySelector('#badge-all-items').textContent) === 0, 'nothing appears as unread while the feed is missing');
  domGap.window.close();
  const { wG: wBack, domG: domBack } = await mkDomGap(allFeeds, readSeed);
  ok(Number(wBack.document.querySelector('#badge-all-items').textContent) === 0, 'the feed returns with its articles STILL READ — no phantom unread resurrection');
  wBack.document.querySelector('.tree-item[data-scope="folder:tech"]').dispatchEvent(new wBack.MouseEvent('click', { bubbles: true }));
  await settle(120);
  ok(wBack.document.querySelectorAll('#list .row').length === 0, 'THE USER\u2019S SCENARIO: mark-all-read → reload → click a folder → ZERO random unread news appear (same data)');
  const lsBack = JSON.parse(wBack.localStorage.getItem('ghrss:read') || '{}');
  ok(Object.keys(lsBack).length === Object.keys(readSeed).length, 'the read map is intact after the round trip');
  domBack.window.close();
}
console.log('progressive rendering: 400 rows chunk in, scroll grows the list, deep links materialize their row');
{
  const mkBig = (n) => Array.from({ length: n }, (_, i) => ({
    id: `big-${i}`, title: `Big story ${i}`, link: `https://example.com/big/${i}`,
    date: now - i * 60e3, author: null, summary: `s${i}`, content: `<p>body ${i}</p>`,
    text: null, enclosures: [], fetchedAt: now,
  }));
  const bigFix = { 'fixture-big': { title: 'Big Feed', site: 'https://big.test', folder: 'tech', articles: mkBig(400) } };
  const bigIndex = { generatedAt: now, folders: [], feeds: { 'fixture-big': { title: 'Big Feed', site: 'https://big.test', folder: 'tech', folders: ['tech'], count: 400, newest: now, oldest: now - 400 * 60e3 } } };
  const bigAll = { articles: bigFix['fixture-big'].articles.map((a) => ({ ...a, _feed: 'fixture-big' })) };
  const bootBig = async (w, url) => {
    w.fetch = async (reqUrl) => {
      const p = String(reqUrl).split('?')[0];
      if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
      if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(bigIndex) };
      if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(bigAll) };
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
    };
    w.eval(appSrc);
    await settle(1200);
  };
  const domB = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wB = domB.window;
  await bootBig(wB);
  ok(wB.document.querySelectorAll('#list .row').length === 150, 'only the first chunk (150 rows) renders at boot');
  ok(!!wB.document.querySelector('#list-tail'), 'the tail sentinel marks the unrendered remainder');
  ok(Number(wB.document.querySelector('#badge-all-items').textContent) === 400, 'the badge still counts all 400 unread');
  ok(wB.document.querySelector('#scope-count').textContent === '400 unread', 'the count chip is NOT clipped to the rendered chunk');
  wB.document.querySelector('#list').dispatchEvent(new wB.Event('scroll', { bubbles: false }));
  await settle(120); 
  ok(wB.document.querySelectorAll('#list .row').length === 400, 'a scroll event materializes the rest of the list');
  ok(!wB.document.querySelector('#list-tail'), 'the sentinel retires once everything is rendered');
  wB.document.querySelector('#btn-mark-all').dispatchEvent(new wB.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wB.document.querySelector('#confirm-yes').dispatchEvent(new wB.MouseEvent('click', { bubbles: true }));
  await settle(200);
  ok(wB.document.querySelector('#badge-all-items').textContent === '', 'mark-all-as-read covered every article — rendered or not');
  const lsB = JSON.parse(wB.localStorage.getItem('ghrss:read') || '{}');
  ok(Object.keys(lsB).length === 400, 'all 400 ids landed in the read state');
  domB.window.close();
  const domD = new JSDOM(html, { url: 'https://example.test/#article/big-350', runScripts: 'outside-only', pretendToBeVisual: true });
  const wD = domD.window;
  await bootBig(wD, '#article/big-350');
  ok(!!wD.document.querySelector('#reader-slot .reader') && wD.document.querySelector('#reader-slot .reader').dataset.id === 'big-350', 'a deep link into the tail opens the article');
  ok(!!wD.document.querySelector('.row[data-id="big-350"]'), 'the deep-linked row is materialized in the DOM (renderUpTo)');
  domD.window.close();
}
console.log('mark-as-unread: the publication window (from N ago / since a date)');
{
  const D = 864e5;
  const nowU = Date.now();
  const art = (id, ageDays, title) => ({
    id, title, link: `https://example.test/${id}`, date: nowU - ageDays * D,
    author: null, summary: title, content: `<p>${title}</p>`, text: null, enclosures: [], fetchedAt: nowU,
  });
  const articles = [
    art('u-fresh', 0.02, 'Published half an hour ago'),
    art('u-1d', 0.98, 'Published a day ago'),
    art('u-3d', 3, 'Published three days ago'),
    art('u-10d', 10, 'Published ten days ago'),
    art('u-40d', 40, 'Published forty days ago'),
    art('u-55d', 55, 'Published fifty-five days ago'),
  ];
  const readSeed = {
    'u-fresh': nowU - 2 * 3600e3, 
    'u-3d': nowU - 1 * 3600e3,    
    'u-10d': nowU - 5 * D,        
    'u-40d': nowU - 5 * D,        
    'u-55d': nowU - 20 * D,       
  };
  const idxU = { generatedAt: nowU, folders: [], feeds: { 'fixture-age': { title: 'Age Feed', site: 'https://age.test', folder: null, folders: [], count: articles.length, newest: articles[0].date, oldest: articles.at(-1).date } } };
  const domU = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wU = domU.window;
  wU.fetch = async (reqUrl) => {
    const p = String(reqUrl).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(idxU) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone({ articles: articles.map((a) => ({ ...a, _feed: 'fixture-age' })) }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wU.localStorage.setItem('ghrss:ver', '3');
  wU.localStorage.setItem('ghrss:read', JSON.stringify(readSeed));
  wU.eval(appSrc);
  await settle(1200);
  const unreadRow = (id) => {
    const r = wU.document.querySelector(`#list .row[data-id="${id}"]`);
    return r ? r.classList.contains('unread') : null;
  };
  wU.document.querySelector('#btn-more').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(20);
  wU.document.querySelector('#status-items [data-status="all"]').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(wU.document.querySelectorAll('#list .row').length === 6, 'all six rows render in the All-articles view');
  ok(unreadRow('u-3d') === false && unreadRow('u-fresh') === false, 'sanity: the seeded reads render as read');
  ok(unreadRow('u-10d') === false && unreadRow('u-40d') === false && unreadRow('u-55d') === false, 'sanity: the old reads render as read');
  ok(unreadRow('u-3d') === false, 'THE REPORTED CASE, rendered: read an hour ago (published 3 days ago) → row stays READ');
  ok(unreadRow('u-fresh') === false, 'read 2 h ago → stays read');
  ok(unreadRow('u-10d') === false && unreadRow('u-40d') === false && unreadRow('u-55d') === false, 'the older reads stay read too (one clock — no reading-age restore exists to resurrect them)');
  ok(unreadRow('u-1d') === true, 'the never-read article is untouched');
  ok(Number(wU.document.querySelector('#badge-all-items').textContent) === 1, 'badge: only the never-read article is unread');
  wU.document.querySelector('#btn-mark-all-split').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(20);
  setAge(wU, 2);
  wU.document.querySelector('#mark-age-apply').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(300);
  ok(wU.document.querySelector('#toast-text').textContent.includes('No unread articles older than two days here'), 'mark-as-read counts by PUBLICATION age — the 0.98-day unread article is too new to match');
  ok(unreadRow('u-1d') === true, 'the day-old unread article survives mark-read-older-than-two-days (published < 2 days ago)');
  console.log('publication clock: mark-all-read, then from-a-day-ago, then from-a-week-ago');
  wU.document.querySelector('#btn-mark-all').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wU.document.querySelector('#confirm-yes').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(200);
  ok(Number(wU.document.querySelector('#badge-all-items').textContent) === 0, 'mark-all-read lands (fresh timestamps, seconds old)');
  wU.document.querySelector('#btn-mark-all-split').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(20);
  ok(wU.document.querySelector('#mark-age-title').textContent === 'Mark as unread', 'caught up → the restore direction is offered');
  setAge(wU, 1);
  wU.document.querySelector('#mark-age-apply').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(300);
  ok(wU.document.querySelector('#toast-text').textContent.includes('Marked 2 articles from a day ago as unread'), 'THE USER\u2019S CASE: freshly marked-all-read, from-a-day-ago brings back ONLY the sub-day news');
  ok(unreadRow('u-fresh') === true && unreadRow('u-1d') === true, 'the fresh and 0.98-day articles are unread again');
  ok(unreadRow('u-3d') === false && unreadRow('u-10d') === false && unreadRow('u-40d') === false && unreadRow('u-55d') === false, 'everything published more than a day ago stays read');
  ok(Number(wU.document.querySelector('#badge-all-items').textContent) === 2, 'badge: 2 restored');
  const lsP = JSON.parse(wU.localStorage.getItem('ghrss:read') || '{}');
  ok(JSON.stringify(Object.keys(lsP).sort()) === JSON.stringify(['u-10d', 'u-3d', 'u-40d', 'u-55d']), 'persisted: only the beyond-a-day articles keep their read entries');
  wU.document.querySelector('#btn-mark-all').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wU.document.querySelector('#confirm-yes').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(200);
  wU.document.querySelector('#btn-mark-all-split').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(20);
  setAge(wU, 7);
  wU.document.querySelector('#mark-age-apply').dispatchEvent(new wU.MouseEvent('click', { bubbles: true }));
  await settle(300);
  ok(wU.document.querySelector('#toast-text').textContent.includes('Marked 3 articles from 7 days ago as unread'), 're-marked, then from-7-days-ago: exactly the three sub-week articles restore');
  ok(unreadRow('u-3d') === true && unreadRow('u-1d') === true && unreadRow('u-fresh') === true, 'the fresh, 0.98-day and three-day articles are unread');
  ok(unreadRow('u-10d') === false && unreadRow('u-40d') === false && unreadRow('u-55d') === false, 'the week-plus articles stay read (outside the window)');
  ok(Number(wU.document.querySelector('#badge-all-items').textContent) === 3, 'badge: 3 restored');
  domU.window.close();
}
console.log('unread-side zero result: a caught-up scope whose reads all predate the window');
{
  const D = 864e5;
  const nowB = Date.now();
  const mkB = (id, ageDays) => ({ id, title: `Old read ${id}`, link: `https://example.test/${id}`, date: nowB - ageDays * D, author: null, summary: `Old read ${id}`, content: '<p>old</p>', text: null, enclosures: [], fetchedAt: nowB });
  const articles = [mkB('b-45', 45), mkB('b-60', 60)];
  const idxB = { generatedAt: nowB, folders: [], feeds: { 'fixture-bound': { title: 'Boundary Feed', site: 'https://b.test', folder: null, folders: [], count: 2, newest: articles[0].date, oldest: articles[1].date } } };
  const domB = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wB = domB.window;
  wB.fetch = async (reqUrl) => {
    const p = String(reqUrl).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(idxB) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone({ articles: articles.map((a) => ({ ...a, _feed: 'fixture-bound' })) }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wB.localStorage.setItem('ghrss:ver', '3');
  wB.localStorage.setItem('ghrss:read', JSON.stringify({ 'b-45': nowB - 5 * D, 'b-60': nowB - 10 * D }));
  wB.eval(appSrc);
  await settle(1200);
  wB.document.querySelector('#btn-mark-all-split').dispatchEvent(new wB.MouseEvent('click', { bubbles: true }));
  await settle(20);
  ok(wB.document.querySelector('#mark-age-title').textContent === 'Mark as unread', 'caught up → the restore direction is offered');
  setAge(wB, 30);
  await settle(20);
  ok(wB.document.querySelector('#mark-age-count').textContent === 'Nothing to mark here', 'both reads predate the 30-day window');
  wB.document.querySelector('#mark-age-apply').dispatchEvent(new wB.MouseEvent('click', { bubbles: true }));
  await settle(300);
  ok(wB.document.querySelector('#toast-text').textContent === 'No read articles from 30 days ago here', 'unread-side zero toast is honest (cutoff inside the data window: no boundary clause)');
  domB.window.close();
}
console.log('read ⇄ unread toggles on the open article are immediate and final');
{
  const domW = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wW = domW.window;
  wW.fetch = window.fetch;
  wW.eval(appSrc);
  await settle(1200);
  const badgeW = () => Number(wW.document.querySelector('#badge-all-items').textContent);
  const beforeW = badgeW();
  const rowW = wW.document.querySelector('#list .row');
  const idW = rowW.dataset.id;
  rowW.dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(badgeW() === beforeW - 1, 'opening the article marks it read on the spot');
  wW.document.querySelector('#reader-slot [data-act="toggle-read"]').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(badgeW() === beforeW, 'explicit mark-as-unread on the open article lands');
  await settle(900);
  ok(badgeW() === beforeW, 'the explicit unread sticks — nothing delayed can revert it');
  ok(!!wW.document.querySelector(`#list .row[data-id="${idW}"]`)?.classList.contains('unread'), 'the row still shows unread');
  wW.document.querySelector('#btn-mark-all').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wW.document.querySelector('#confirm-yes').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(200);
  ok(badgeW() === 0, 'mark-all-as-read lands');
  wW.document.querySelector('#btn-mark-all').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wW.document.querySelector('#confirm-yes').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(200);
  ok(badgeW() === beforeW, 'mark-all-as-unread restores everything');
  wW.document.querySelector(`#list .row[data-id="${idW}"]`).dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(120);
  wW.document.querySelector('#btn-mark-all').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wW.document.querySelector('#confirm-yes').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(200);
  wW.document.querySelector('#btn-mark-all').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(30);
  wW.document.querySelector('#confirm-yes').dispatchEvent(new wW.MouseEvent('click', { bubbles: true }));
  await settle(400);
  ok(badgeW() === beforeW, 'mass unread over an open article is not reverted either');
  domW.window.close();
}
console.log('search: a trailing OR no longer matches everything; OR still unions groups');
{
  click('#search-open');
  await settle(20);
  const s = $('#search-input');
  s.value = 'zzz-nothing-matches-this OR';
  s.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(400);
  ok(rowCount() === 0, 'a trailing OR with a dead term does not degrade into match-everything');
  s.value = 'zzz-nothing-matches OR AI model';
  s.dispatchEvent(new window.Event('input', { bubbles: true }));
  await settle(400);
  ok(rowCount() === 1, 'OR still unions groups (dead term OR real term = the real one)');
  click('#search-close');
  await settle(50);
}
console.log('author shown only when it differs from the feed title');
{
  const domX = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wX = domX.window;
  const fixX = {
    'fixture-tect': {
      title: 'Tectone', site: 'https://youtube.test/tect', folder: 'tech',
      articles: [
        { id: 'x-1', title: 'Same author as channel', link: 'https://example.test/x1', date: now - 3600e3, author: 'Tectone', summary: 's', content: '<p>b</p>', text: null, enclosures: [], fetchedAt: now },
        { id: 'x-2', title: 'Guest author', link: 'https://example.test/x2', date: now - 2 * 3600e3, author: 'Someone Else', summary: 's', content: '<p>b</p>', text: null, enclosures: [], fetchedAt: now },
      ],
    },
  };
  const idxX = { generatedAt: now, folders: [], feeds: { 'fixture-tect': { title: 'Tectone', site: 'https://youtube.test/tect', folder: 'tech', folders: ['tech'], count: 2, newest: now, oldest: now - 2 * 3600e3 } } };
  wX.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(idxX) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone({ articles: fixX['fixture-tect'].articles.map((a) => ({ ...a, _feed: 'fixture-tect' })) }) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wX.eval(appSrc);
  await settle(1200);
  const rowsX = [...wX.document.querySelectorAll('#list .row')];
  const sameAuthorRow = rowsX.find((r) => r.dataset.id === 'x-1');
  const guestRow = rowsX.find((r) => r.dataset.id === 'x-2');
  ok(!sameAuthorRow.querySelector('.author'), 'no redundant "Tectone by Tectone" in the row meta');
  ok(!!guestRow.querySelector('.author') && guestRow.querySelector('.author').textContent === 'Someone Else', 'a genuinely different author still renders');
  guestRow.dispatchEvent(new wX.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(wX.document.querySelector('.reader-sub').textContent.includes('Someone Else'), 'the reader keeps the distinct author');
  wX.document.querySelector('#list .row[data-id="x-1"]').dispatchEvent(new wX.MouseEvent('click', { bubbles: true }));
  await settle(80);
  ok(!wX.document.querySelector('.reader-sub').textContent.includes('by Tectone'), 'the reader drops the duplicate author too');
  domX.window.close();
}
console.log('backend filter flags: keepUnread guards its matches (verified from a cold empty profile — the private-browsing case)');
{
  const domK = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wK = domK.window;
  const flaggedK = { articles: allFeeds.articles.map((a) => {
    if (a.title === 'Climate summit') return { ...a, keepUnread: true };
    if (a.title === 'Election update') return { ...a, autoRead: true };
    return a;
  }) };
  wK.fetch = async (url) => {
    const p = String(url).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone(config) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(index) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(flaggedK) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wK.eval(appSrc);
  await settle(1200);
  const badgeK = () => Number(wK.document.querySelector('#badge-all-items').textContent);
  ok(badgeK() === TOTAL - 1, 'the autoRead flag read its match at load; the keepUnread flag stays unread');
  const climate = [...wK.document.querySelectorAll('#list .row')].find((r) => /Climate summit/.test(r.querySelector('.row-title').textContent));
  ok(!!climate && climate.classList.contains('unread'), 'the keepUnread-flagged article renders unread');
  climate.dispatchEvent(new wK.MouseEvent('click', { bubbles: true }));
  await settle(150);
  ok(badgeK() === TOTAL - 1, 'opening a keepUnread-guarded article does NOT mark it read');
  ok(!!wK.document.querySelector('#list .row[data-id="fixture-bbc-1"]')?.classList.contains('unread'), 'the guarded row stays unread after open (reader open, row lingers)');
  wK.document.querySelector('#reader-slot [data-act="collapse"]').dispatchEvent(new wK.MouseEvent('click', { bubbles: true }));
  await settle(50);
  domK.window.close();
}
console.log('feed information modal — the info icon beside the scope title');
{
  ok($('#scope-info').classList.contains('hidden'), 'no info icon in the Newsfeed scope');
  click('.tree-item[data-scope="feed:fixture-bbc"]');
  await settle(80);
  ok(!$('#scope-info').classList.contains('hidden'), 'the info icon appears beside a feed\u2019s title');
  ok($('#scope-title').textContent === 'BBC News', 'sanity: the feed scope is active');
  click('#scope-info');
  await settle(20);
  ok(!$('#feed-modal').classList.contains('hidden'), 'clicking the icon opens the centered modal');
  const fb = () => $('#feed-modal-body');
  ok($('#feed-modal-title').textContent === 'BBC News', 'the modal names the feed');
  ok(!fb().textContent.includes('Original title'), 'no Original-title row when the config did not rename the feed');
  const webA = fb().querySelector('a[href="https://www.bbc.com/news"]');
  ok(!!webA && webA.getAttribute('rel') === 'noopener noreferrer', 'the Website row links out safely (noopener)');
  ok(!!fb().querySelector('a[href="https://bbc.test/rss"]'), 'the XML address row links the raw feed URL');
  ok(fb().textContent.includes('News'), 'the Folder row names the feed\u2019s folder');
  ok(/Last post/.test(fb().textContent) && /\d+[mh] ago/.test(fb().textContent), 'the Last post row shows a relative age');
  ok(fb().textContent.includes('Success'), 'Last crawled reports the success state');
  ok(fb().querySelector('.fi-pfp img')?.src === 'https://www.bbc.test/logo.png', 'a feed-provided image serves as the pfp');
  ok(/\d+ articles · \d+ unread/.test(fb().textContent), 'the modal carries article and unread counts');
  click('#feed-modal-close');
  await settle(20);
  ok($('#feed-modal').classList.contains('hidden'), 'the close button dismisses it');
  click('#scope-info');
  await settle(20);
  $('#feed-modal').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await settle(20);
  ok($('#feed-modal').classList.contains('hidden'), 'clicking the backdrop dismisses it');
  click('#scope-info');
  await settle(20);
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle(20);
  ok($('#feed-modal').classList.contains('hidden'), 'Escape dismisses it');
  click('.tree-item[data-scope="feed:fixture-verge"]');
  await settle(80);
  click('#scope-info');
  await settle(20);
  ok(fb().textContent.includes('Original title') && fb().textContent.includes('The Verge (source self-title)'), 'the Original-title row appears when the config renamed the feed');
  click('#feed-modal-close');
  await settle(20);
  click('.tree-item[data-scope="feed:fixture-junk"]');
  await settle(80);
  click('#scope-info');
  await settle(20);
  ok(fb().textContent.includes('Failed'), 'a failing feed reports the failed crawl state');
  ok(fb().textContent.includes('HTTP 500'), 'the crawl error is surfaced');
  ok(fb().textContent.includes('1h ago'), '…with the failed attempt\u2019s age');
  click('#feed-modal-close');
  await settle(20);
  click('.tree-item[data-scope="all"]');
  await settle(80);
  ok($('#scope-info').classList.contains('hidden'), 'the info icon hides again outside feed scopes');
}
console.log('resizable divider between the list and article panes');
{
  const domD = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wD = domD.window;
  wD.fetch = window.fetch;
  wD.localStorage.setItem('ghrss:ver', '3');
  wD.localStorage.setItem('ghrss:ui', JSON.stringify({ listW: 500 }));
  wD.eval(appSrc);
  await settle(1200);
  const rootD = wD.document.documentElement;
  const prop = (k) => rootD.style.getPropertyValue(k);
  ok(prop('--list-w') === '500px', 'a saved split restores on boot');
  ok(prop('--article-cap') === 'none', 'the 940px default cap lifts once a custom split exists');
  const rz = wD.document.querySelector('#reader_resizer');
  ok(!!rz, 'the resizer element exists');
  ok(wD.document.querySelector('#list_pane').nextElementSibling === rz && rz.nextElementSibling === wD.document.querySelector('#article_pane'), 'it sits exactly between the list and article panes');
  const drag = (from, to) => {
    rz.dispatchEvent(new wD.MouseEvent('pointerdown', { bubbles: true, clientX: from }));
    wD.document.dispatchEvent(new wD.MouseEvent('pointermove', { bubbles: true, clientX: to }));
    wD.document.dispatchEvent(new wD.MouseEvent('pointerup', { bubbles: true, clientX: to }));
  };
  drag(500, 640);
  await settle(20);
  ok(prop('--list-w') === '640px', 'dragging moves the split');
  ok(JSON.parse(wD.localStorage.getItem('ghrss:ui') || '{}').listW === 640, 'the split persists to localStorage on release');
  drag(500, 10);
  await settle(20);
  ok(prop('--list-w') === '260px', 'the split clamps at the list-pane minimum (260px)');
  drag(500, 5000);
  await settle(20);
  ok(prop('--list-w') === '704px', 'the split clamps so the article pane keeps at least 320px (jsdom viewport 1024)');
  rz.dispatchEvent(new wD.MouseEvent('dblclick', { bubbles: true }));
  await settle(20);
  ok(prop('--list-w') === '' && prop('--article-cap') === '', 'double-click resets to the default 44/56 split');
  ok(!('listW' in JSON.parse(wD.localStorage.getItem('ghrss:ui') || '{}')), 'the saved split is forgotten on reset');
  domD.window.close();
}
console.log('config.json contract — the shipped feed list itself');
{
  const cfgFile = JSON.parse(await fs.readFile(path.join(ROOT, 'config.json'), 'utf8'));
  const feeds = cfgFile.feeds || [];
  ok(feeds.length > 50, `the feed list is intact (${feeds.length} feeds)`);
  ok(feeds.every((f) => typeof f.title === 'string' && f.title.trim()), 'every feed carries a title (the config reads like a list of what you follow)');
  const chanFeed = feeds.find((f) => f.type === '4chan');
  ok(!!chanFeed, 'the 4chan feed exists');
  ok(chanFeed.board === 'g', 'the 4chan feed still points at /g/');
  ok(Number(chanFeed.minReplies) === 70, 'the /g/ reply floor is 70 (threads at 70+ replies count as news)');
  ok(chanFeed.site === 'https://boards.4channel.org/g/#catalog/reply-count', 'the /g/ website link opens the catalog sorted by reply count');
  const blocks = chanFeed.filter?.exclude;
  ok(Array.isArray(blocks) && blocks.length >= 38, `the 4chan X ban list is transferred (${Array.isArray(blocks) ? blocks.length : 0} blocks)`);
  if (Array.isArray(blocks)) {
    const flat = JSON.stringify(blocks);
    ok(blocks.some((b) => b.capcode?.length), 'the Mod capcode ban is there');
    ok(blocks.some((b) => b.subject?.some((s) => s.includes('?'))), 'the question-mark subject ban is there');
    ok(flat.includes('λ'), 'the lisp-general ban carries the λ glyph');
    let compileOk = true;
    for (const b of blocks) for (const arr of Object.values(b)) for (const m of arr) {
      const mm = String(m).match(/^\/(.+)\/([a-z]*)$/);
      if (mm) { try { new RegExp(mm[1], mm[2]); } catch { compileOk = false; } }
    }
    ok(compileOk, 'every ban-list matcher compiles');
    const FIELDS = new Set(['title', 'content', 'author', 'authors', 'link', 'links', 'subject', 'capcode']);
    ok(blocks.every((b) => Object.keys(b).every((k) => FIELDS.has(k))), 'no unknown field names in the ban list');
  }
}
console.log('RTL/LTR: every reader text block carries dir=auto — Persian flips, English stays put, the browser decides');
{
  const faArticle = {
    id: 'fa-1', title: 'هوش مصنوعی: مدل زبانی جدید معرفی شد', link: 'https://example.test/fa/1',
    date: now - 30 * 60e3, author: 'نویسنده', summary: 'خلاصه خبر فارسی',
    content: '<p style="color:red" class="evil">این یک متن فارسی است که باید راست‌به‌چپ نمایش داده شود.</p><blockquote><p>این نقل قول فارسی است.</p></blockquote><p>An English tail keeps its own direction.</p><ul><li>فارسی در فهرست</li></ul>',
    text: null, enclosures: [{ url: 'https://example.test/file.pdf', type: 'application/pdf' }], fetchedAt: now,
  };
  const enArticle = {
    id: 'en-1', title: 'Plain English story', link: 'https://example.test/en/1',
    date: now - 60 * 60e3, author: 'Jane Doe', summary: 'English summary',
    content: '<p>A plain English paragraph.</p>',
    text: null, enclosures: [], fetchedAt: now,
  };
  const bidiIndex = {
    generatedAt: now, folders: [{ id: 'world', name: 'World' }],
    feeds: { 'bidi-fa': { title: 'Persian Feed', site: 'https://fa.test', xml: 'https://fa.test/rss', folder: 'world', folders: ['world'], count: 2, newest: faArticle.date, oldest: enArticle.date } },
  };
  const bidiAll = { articles: [{ ...faArticle, _feed: 'bidi-fa' }, { ...enArticle, _feed: 'bidi-fa' }] };
  const domBi = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wBi = domBi.window;
  wBi.fetch = async (reqUrl) => {
    const p = String(reqUrl).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone({ settings: { siteName: 'My RSSFeed', theme: 'dark', refreshMinutes: 60 }, folders: [], feeds: [{ id: 'bidi-fa', title: 'Persian Feed', url: 'https://fa.test/rss', site: 'https://fa.test', folder: 'world' }] }) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(bidiIndex) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(bidiAll) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wBi.eval(appSrc);
  await settle(1200);
  wBi.document.querySelector('#list .row[data-id="fa-1"]').dispatchEvent(new wBi.MouseEvent('click', { bubbles: true }));
  await settle(150);
  const reader = wBi.document.querySelector('#reader-slot .reader');
  ok(!!reader && reader.dataset.id === 'fa-1', 'the Persian article opens in the reader pane');
  ok(reader.querySelector('.reader-title').getAttribute('dir') === 'auto', 'the Persian title carries dir=auto — the browser resolves it right-to-left');
  const subs = [...reader.querySelectorAll('.reader-sub > *')];
  ok(subs.length > 0 && subs.every((el) => el.getAttribute('dir') === 'auto'), `every sub line (feed/author/date) carries dir=auto (${subs.length})`);
  const body = reader.querySelector('.reader-body');
  ok(body.getAttribute('dir') === 'auto', 'the reader body resolves its own direction');
  const ps = [...body.querySelectorAll('p')];
  ok(ps.length === 3 && ps.every((el) => el.getAttribute('dir') === 'auto'), 'every paragraph — Persian or English — resolves its own direction');
  ok(ps[0].getAttribute('dir') === 'auto' && !ps[0].getAttribute('style') && !ps[0].getAttribute('class'), 'the bidi pass runs after sanitize: dir survives, style/class stay gone');
  ok(body.querySelector('blockquote').getAttribute('dir') === 'auto', 'the blockquote carries dir=auto (the stylesheet flips its accent bar with :dir(rtl))');
  ok(body.querySelector('li').getAttribute('dir') === 'auto' && body.querySelector('ul').getAttribute('dir') === null, 'list items resolve per item; the ul keeps the LTR marker rail');
  const att = reader.querySelector('.reader-attachments');
  ok(!!att && att.getAttribute('dir') === null, 'the attachments block keeps its layout untouched');
  wBi.document.querySelector('#list .row[data-id="en-1"]').dispatchEvent(new wBi.MouseEvent('click', { bubbles: true }));
  await settle(150);
  const readerEn = wBi.document.querySelector('#reader-slot .reader');
  ok(readerEn.dataset.id === 'en-1' && readerEn.querySelector('.reader-title').getAttribute('dir') === 'auto' && readerEn.querySelector('.reader-body p').getAttribute('dir') === 'auto', 'an English article gets the same treatment and resolves left-to-right');
  domBi.window.close();
}
console.log('relative times stay in days past the first week — no week or month buckets');
{
  const ages = [8, 14, 30, 45];
  const rtArticles = ages.map((d) => ({
    id: `rt-${d}`, title: `Age ${d} days`, link: `https://example.test/rt/${d}`,
    date: now - d * 864e5, author: null, summary: `Age ${d} days`, content: `<p>Age ${d} days</p>`,
    text: null, enclosures: [], fetchedAt: now,
  }));
  const rtIndex = {
    generatedAt: now, folders: [],
    feeds: { 'rt-feed': { title: 'Age Feed', site: 'https://example.test', folder: null, folders: [], count: rtArticles.length, newest: rtArticles[0].date, oldest: rtArticles.at(-1).date } },
  };
  const rtAll = { articles: rtArticles.map((a) => ({ ...a, _feed: 'rt-feed' })) };
  const domR = new JSDOM(html, { url: 'https://example.test/', runScripts: 'outside-only', pretendToBeVisual: true });
  const wR = domR.window;
  wR.fetch = async (reqUrl) => {
    const p = String(reqUrl).split('?')[0];
    if (p === 'config.json') return { ok: true, status: 200, json: async () => structuredClone({ settings: { siteName: 'My RSSFeed', theme: 'dark', refreshMinutes: 60 }, folders: [], feeds: [{ id: 'rt-feed', title: 'Age Feed', url: 'https://example.test/rss', site: 'https://example.test' }] }) };
    if (p === 'data/index.json') return { ok: true, status: 200, json: async () => structuredClone(rtIndex) };
    if (p === 'data/all-feeds.json') return { ok: true, status: 200, json: async () => structuredClone(rtAll) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => { throw new Error('404'); } };
  };
  wR.eval(appSrc);
  await settle(1200);
  for (const d of ages) {
    const time = wR.document.querySelector(`#list .row[data-id="rt-${d}"] .time`)?.textContent;
    ok(time === `${d}d`, `a ${d}-day-old article reads "${d}d" (got "${time}")`);
  }
  domR.window.close();
}
console.log('');
console.log(`${pass} passed, ${fail} failed`);
dom.window.close();
process.exit(fail ? 1 : 0);