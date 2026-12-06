import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SANDBOX = path.join(HERE, '.e2e-sandbox');
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const now = Date.now();
let feed1Hits = 0;
let feed2Hits = 0;
let retitle = false;
let ftEtag = '"ft1"';
let ftFeedHits = 0;
let art1Hits = 0;
let art2Hits = 0;
const item = (i, t, extra = '') => `<item><title>${t}</title><link>https://example.test/a/${i}</link><guid>https://example.test/a/${i}</guid><pubDate>${new Date(now - i * 3600e3).toUTCString()}</pubDate><description>Body of ${t}${extra}</description></item>`;
const rss1Real = () => {
  const undated = '<item><title>Undated post</title><link>https://example.test/a/3</link><guid>https://example.test/a/3</guid><description>No date here</description></item>';
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed One</title><link>https://example.test/one</link>${item(1, retitle ? 'First post (EDITED TITLE)' : 'First post')}${item(2, 'Second post')}${undated}</channel></rss>`;
};
let rss1Body = rss1Real();
const rss2 = () => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed Two</title><link>https://example.test/two</link><image><url>https://example.test/two.png</url><title>Feed Two</title></image>${item(10, 'Other feed post')}</channel></rss>`;
const hostileRss = () => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Hostile Feed</title><link>javascript:alert(1)</link><description>evil channel</description>
<item><title>Script payload item</title><link>javascript:alert(document.domain)</link><guid>h-1</guid><description><![CDATA[<p>real text</p><script>alert(1)</script><img src=x onerror="alert(2)"><a href="javascript:alert(3)">evil link</a><iframe src="https://evil.example/embed"></iframe>]]></description></item>
<item><title>${'T'.repeat(3000)}</title><link>https://example.test/long</link><guid>h-2</guid><enclosure url="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==" type="image/png"/><enclosure url="javascript:alert(4)" type="audio/mpeg"/><enclosure url="https://ok.example/pic.jpg" type="image/jpeg"/><description>enclosure boundary test</description></item>
<item><title>Duplicate guid one</title><link>https://example.test/dup1</link><guid>h-dup</guid><description>first</description></item>
<item><title>Duplicate guid two</title><link>https://example.test/dup2</link><guid>h-dup</guid><description>second</description></item>
</channel></rss>`;
const brokenRss = '<?xml version="1.0"?><rss><channel><title>Broken</title><item><title>never closes';
const ftItem = (i, link, desc) => `<item><title>FT story ${i}</title><link>${link}</link><guid>ft-${i}</guid><pubDate>${new Date(now - i * 3600e3).toUTCString()}</pubDate><description>${desc}</description></item>`;
const ftRss = () => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>FT Feed</title><link>https://example.test/ft</link>${ftItem(1, `http://127.0.0.1:${port}/article1.html`, 'short teaser one')}${ftItem(2, `http://127.0.0.1:${port}/article2.html`, 'short teaser two')}${ftItem(3, `http://127.0.0.1:${port}/article3.html`, 'short teaser three')}${ftItem(4, `http://127.0.0.1:${port}/article4.html`, 'X'.repeat(420))}</channel></rss>`;
const article1Html = `<!doctype html><html><head><title>FT Article One</title></head><body><article><h1>FT Article One</h1><p>This is the extracted body of article one. It carries the READABILITY_MARKER_PHRASE deep inside a paragraph so the pipeline can prove the text landed. Around it sit more sentences with ordinary words so the extractor sees enough content to keep the page. The quick brown fox jumps over the lazy dog again and again while the reader keeps counting words toward the extraction threshold.</p><p>A second paragraph with more plain prose ensures the result comfortably clears the one hundred twenty character minimum imposed on extracted text.</p><script>EVIL_SCRIPT_BODY()</script></article></body></html>`;
const article2Html = '<!doctype html><html><head><title>FT Two</title></head><body><p>tiny</p></body></html>';
let chanMode = 'ok';
let hnRoutes = null;
const CHAN_LM = 'Mon, 01 Jan 2024 00:00:00 GMT';
const tgMsg = (channel, m) => `
    <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="${channel}/${m.id}" data-view="x">
      <div class="tgme_widget_message_bubble">
        <div class="tgme_widget_message_author accent_color"><a class="tgme_widget_message_owner_name" href="https://t.me/${channel}"><span dir="auto">${channel}</span></a></div>
        ${m.inner}
        <div class="tgme_widget_message_footer compact js-message_footer"><div class="tgme_widget_message_info short js-message_info"><span class="tgme_widget_message_views">1.2K</span><span class="copyonly"> views</span><span class="tgme_widget_message_meta"><a class="tgme_widget_message_date" href="https://t.me/${channel}/${m.id}"><time datetime="${new Date(now - m.mins * 60000).toISOString()}" class="time">10:00</time></a></span></div></div>
      </div>
    </div></div>`;
const tgText = (t) => `<div class="tgme_widget_message_text js-message_text" dir="auto">${t}</div>`;
let tgMediaGen = 1;
const tgPhoto = (u) => `<a class="tgme_widget_message_photo_wrap 1 2" href="#" style="width:653px;background-image:url('${u}${tgMediaGen > 1 ? `?gen=${tgMediaGen}` : ''}')"><div class="tgme_widget_message_photo" style="padding-top:100%"></div></a>`;
const tgVideo = `<a class="tgme_widget_message_video_player js-message_video_player" href="#"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/vthumb.jpg')"></i><div class="tgme_widget_message_video_wrap" style="width:100px;padding-top:50%"><video src="https://cdn4.telesco.pe/file/v.mp4?token=expiring" class="tgme_widget_message_video js-message_video" width="100%" height="100%"></video></div><div class="message_video_play js-message_video_play"></div><time class="message_video_duration js-message_video_duration">0:21</time></a>`;
const tgBigVideo = `<a class="tgme_widget_message_video_player not_supported js-message_video_player" href="https://t.me/bigchan/501"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/vbigthumb.jpg')"></i><div class="tgme_widget_message_video_wrap" style="width:880px;padding-top:81.81%"></div><div class="message_video_play js-message_video_play"></div><time class="message_video_duration js-message_video_duration">1:05</time><div class="message_media_not_supported_wrap"><div class="message_media_not_supported"><div class="message_media_not_supported_label">Media is too big</div><span class="message_media_view_in_telegram">VIEW IN TELEGRAM</span></div></div></a>`;
const tgLinkPreview = (id) => `<a class="tgme_widget_message_link_preview" href="https://howtogeek.com/sysinternals-linux-arrival"><div class="link_preview_site_name accent_color" dir="auto">How-To Geek</div><i class="link_preview_image" style="background-image:url('https://cdn4.telesco.pe/file/lp.jpg');padding-top:52.375%"></i><div class="link_preview_title" dir="auto">Linux finally gets one of Microsoft's most useful Windows utilities</div><div class="link_preview_description" dir="auto">Sysinternals just went cross-platform.</div></a>`;
const tgGifPlayer = `<a class="tgme_widget_message_video_player js-message_video_player" href="#"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/gifthumb.jpg')"></i><div class="tgme_widget_message_video_wrap" style="width:720px;padding-top:133.33333333%"><video src="https://cdn4.telesco.pe/file/gif.mp4?token=looping" class="tgme_widget_message_video js-message_video" width="100%" height="100%" autoplay loop muted></video></div><div class="message_video_play js-message_video_play"></div><time class="message_video_duration js-message_video_duration">0:01</time></a>`;
const tgBluredVideo = `<a class="tgme_widget_message_video_player blured js-message_video_player" href="#"><i class="tgme_widget_message_video_thumb" style="background-image:url('https://cdn4.telesco.pe/file/blurthumb.jpg')"></i><video src="https://cdn4.telesco.pe/file/blur.mp4?token=expiring" class="tgme_widget_message_video blured js-message_video_blured" muted=""></video><div class="tgme_widget_message_video_wrap" style="width:352px;padding-top:133.33333333%"><video src="https://cdn4.telesco.pe/file/blur.mp4?token=expiring" class="tgme_widget_message_video js-message_video" width="100%" height="100%"></video></div><div class="message_video_play js-message_video_play"></div><time class="message_video_duration js-message_video_duration">0:31</time></a>`;
const tgStickerStatic = `<div class="tgme_widget_message_sticker_wrap media_supported_cont"><i class="tgme_widget_message_sticker js-sticker_image" style="background-image:url('data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgNTEyIDUxMiI+PC9zdmc+')" data-webp="https://cdn4.telesco.pe/file/sticker.webp?token=t"><div style="padding-top:75%"></div></i></div>`;
const tgStickerVideo = `<div class="tgme_widget_message_sticker_wrap media_supported_cont js-videosticker"><video src="https://cdn4.telesco.pe/file/vsticker.webm?token=t" autoplay="" loop="" muted=""><img data-webp="https://cdn4.telesco.pe/file/vsthumb.webp?token=t" src="https://cdn4.telesco.pe/file/vsthumb.jpg"></video><div style="padding-top:75%"></div></div>`;
const tgVoicePlayer = `<div class="tgme_widget_message_voice_player js-message_voice_player"><audio class="js-message_voice" data-ogg="https://cdn4.telesco.pe/file/voice.ogg?token=t" preload="none"></audio><div class="tgme_widget_message_voice_duration js-message_voice_duration">1:23</div></div>`;
const tgRoundVideoPlayer = `<a class="tgme_widget_message_roundvideo_player js-message_roundvideo_player" href="#"><video class="tgme_widget_message_roundvideo js-message_roundvideo" src="https://cdn4.telesco.pe/file/round.mp4?token=t" muted="" loop=""></video><div class="tgme_widget_message_roundvideo_play js-message_roundvideo_play"></div><time class="tgme_widget_message_roundvideo_duration js-message_roundvideo_duration">0:12</time></a>`;
const tgDocumentCard = (id) => `<a class="tgme_widget_message_document_wrap" href="https://t.me/mediachan/${id}"><div class="tgme_widget_message_document_icon accent_bg"></div><div class="tgme_widget_message_document"><div class="tgme_widget_message_document_title accent_color" dir="auto">HashCalc_Gooyban.apk</div><div class="tgme_widget_message_document_extra" dir="auto">9.1 MB</div></div></a>`;
const tgMediaMsgs = () => [
  { id: 701, mins: 30, inner: tgGifPlayer },
  { id: 702, mins: 33, inner: tgStickerStatic },
  { id: 703, mins: 35, inner: tgStickerVideo },
  { id: 704, mins: 37, inner: tgVoicePlayer },
  { id: 705, mins: 39, inner: tgText('a round hello') + tgRoundVideoPlayer },
  { id: 706, mins: 41, inner: tgDocumentCard(706) },
  { id: 708, mins: 40, inner: tgText('read this: sysinternals on linux') + tgLinkPreview(708) },
  { id: 707, mins: 50, inner: tgLinkPreview(707) },
  { id: 709, mins: 45, inner: tgBluredVideo },
];
let tgNewMessage = null;
let tgEdited108 = false;
let tgDeepExtra = [];
let tgMonthNew = null;
const monthMsgs = () => Array.from({ length: 46 }, (_, i) => ({ id: 500 - i, mins: 60 + i * 1440, inner: tgText(`Month message ${500 - i}`) }));
const tgRequests = {};
const tgChannels = () => {
  const demo = [
    { id: 108, mins: 60, inner: tgText(tgEdited108 ? 'Fresh text post (edited) <b>bold</b>' : 'Fresh text post <b>bold</b>') },
    { id: 104, mins: 2 * 24 * 60, inner: tgPhoto('https://cdn4.telesco.pe/file/one.jpg') + tgPhoto('https://cdn4.telesco.pe/file/two.jpg') + tgText('Album caption') },
    { id: 103, mins: 3 * 24 * 60, inner: tgVideo },
    { id: 102, mins: 4 * 24 * 60, inner: tgText('Plain announcement') },
    { id: 101, mins: 5 * 24 * 60, inner: tgPhoto('https://cdn4.telesco.pe/file/solo.jpg') },
    { id: 99, mins: 35 * 24 * 60, inner: tgPhoto('https://cdn4.telesco.pe/file/ancient.jpg') },
  ];
  if (tgNewMessage) demo.unshift(tgNewMessage);
  return {
    demochan: { title: 'Demo Channel', messages: demo },
    burstchan: {
      title: 'Burst Feed',
      messages: Array.from({ length: 12 }, (_, i) => ({ id: 212 - i, mins: 30 + i * 55, inner: tgText(`Burst message ${212 - i}`) })),
    },
    deepchan: {
      title: 'Deep Channel',
      messages: [...tgDeepExtra, ...Array.from({ length: 9 }, (_, i) => ({ id: 309 - i, mins: 40 + i * 90, inner: tgText(`Deep message ${309 - i}`) }))],
    },
    bigchan: {
      title: 'Big Media Channel',
      messages: [{ id: 501, mins: 90, inner: tgBigVideo }],
    },
    mediachan: {
      title: 'Media Zoo Channel',
      messages: tgMediaMsgs(),
    },
    tgmedchan: {
      title: 'Media Stair Channel',
      messages: Array.from({ length: 9 }, (_, i) => ({ id: 601 + i, mins: 60 + i * 1440, inner: tgPhoto(`https://cdn4.telesco.pe/file/m${601 + i}.jpg`) + tgText(`Media stair ${601 + i}`) })),
    },
    monthchan: {
      title: 'Month Channel',
      messages: tgMonthNew ? [{ id: 501, mins: 10, inner: tgText('Month message 501') }, ...monthMsgs()] : monthMsgs(),
    },
    monthtight: {
      title: 'Month Tight',
      messages: monthMsgs(),
    },
  };
};
const tgFileHits = {};
let tgAvatarFail = false;
const tgRoutes = (req, res) => {
  const u = new URL(req.url, 'http://t.me');
  const fm = /^\/file\/([A-Za-z0-9_.-]+)$/.exec(u.pathname);
  if (fm) {
    tgFileHits[fm[1]] = (tgFileHits[fm[1]] || 0) + 1;
    if (tgAvatarFail) { res.writeHead(404); res.end(); return true; }
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 4, 5]));
    return true;
  }
  const m = /^\/s\/([A-Za-z0-9_]+)$/.exec(u.pathname);
  if (!m) return false;
  const channel = m[1];
  const chan = tgChannels()[channel];
  tgRequests[channel] = (tgRequests[channel] || 0) + 1;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (!chan) {
    res.end(`<!DOCTYPE html><html><head><title>Telegram Messenger</title></head><body><div class="tgme_page_wrap"><div class="tgme_page"><a href="https://t.me/">If you have Telegram, you can contact @${channel} right away.</a></div></div></body></html>`);
    return true;
  }
  const before = Number(u.searchParams.get('before') || 0);
  const filtered = chan.messages.filter((x) => !before || x.id < before).sort((a, b) => b.id - a.id);
  const PAGE = 3;
  const pageMsgs = filtered.slice(0, PAGE);
  const moreBefore = filtered.length > PAGE ? pageMsgs[pageMsgs.length - 1].id : null;
  const body = pageMsgs.slice().reverse().map((x) => tgMsg(channel, x)).join('');
  res.end(`<!DOCTYPE html><html><head><meta property="og:title" content="${chan.title}"><meta property="og:image" content="https://cdn4.telesco.pe/file/${channel}-avatar.jpg"></head><body><div class="tgme_container"><section class="tgme_channel_history js-message_history">${moreBefore ? `<div class="tgme_widget_message_centered js-messages_more_wrap"><a href="/s/${channel}?before=${moreBefore}" class="tme_messages_more js-messages_more" data-before="${moreBefore}"></a></div>` : ''}${body}</section></div></body></html>`);
  return true;
};
const ytEntry = (vid, title, hoursAgo, link, noThumb) => {
  const iso = new Date(now - hoursAgo * 3600e3).toISOString();
  return ` <entry>
  <id>yt:video:${vid}</id>
  <yt:videoId>${vid}</yt:videoId>
  <title>${title}</title>
  <link rel="alternate" href="${link || `https://www.youtube.com/watch?v=${vid}`}"/>
  <published>${iso}</published>
  <updated>${iso}</updated>
  <media:group>
   <media:title>${title}</media:title>
   <media:content url="https://www.youtube.com/v/${vid}?version=3" type="application/x-shockwave-flash" width="640" height="390"/>
${noThumb ? '' : `   <media:thumbnail url="https://i.ytimg.com/vi/${vid}/mqdefault.jpg" width="320" height="180"/>`}
  </media:group>
 </entry>`;
};
const ytChannels = {
  DEMOA: { title: 'Demo YT Channel', page: 'UCDEMOA', entries: [{ vid: 'NEWA', title: 'Newest video', hoursAgo: 12 }, { vid: 'OLD1', title: 'Older video', hoursAgo: 200 }] },
  RETRY1: { title: 'Retry Channel', page: 'UCRETRY1', entries: [{ vid: 'OLDERR', title: 'Older retry video', hoursAgo: 100 }, { vid: 'NEWER', title: 'Newer retry video', hoursAgo: 5 }] },
  ORDER2: { title: 'Oldest-First Channel', page: 'UCORDER2', entries: [{ vid: 'OLD2', title: 'Ancient video', hoursAgo: 300 }, { vid: 'NEW2', title: 'Fresh video', hoursAgo: 30 }] },
  NOTHUMB: { title: 'Thumbless Channel', page: 'UCNOTHUMB', entries: [{ vid: 'NOT1', title: 'Thumbless video', hoursAgo: 20, noThumb: true }] },
  LATEST1: { title: 'Shorts-Led Channel', page: 'UCLATEST1', entries: [{ vid: 'SHORTX', title: 'A short', hoursAgo: 3, link: 'https://www.youtube.com/shorts/S1' }, { vid: 'VIDOK', title: 'A real video', hoursAgo: 40 }] },
  AVONE: { title: 'Avatar One Channel', page: 'UCAV1', etag: '"av1v1"', entries: [{ vid: 'AVA1', title: 'Avatar one video', hoursAgo: 10 }, { vid: 'AVA0', title: 'Avatar one old video', hoursAgo: 300 }] },
  AVTWO: { title: 'Avatar Two Channel', page: 'UCAV2', entries: [{ vid: 'AVB1', title: 'Avatar two video', hoursAgo: 9 }] },
  AVNOPAGE: { title: 'No Page Channel', page: 'UCNOPAGE', entries: [{ vid: 'AVN1', title: 'No page video', hoursAgo: 8 }] },
  AVSHORTS: { title: 'Avatar Shorts Channel', page: 'UCAVS', entries: [{ vid: 'AVS1', title: 'A short', hoursAgo: 3, link: 'https://www.youtube.com/shorts/S9' }, { vid: 'AVS2', title: 'A real video', hoursAgo: 40 }] },
  AVPLAY: { title: 'Playlist Channel', alt: 'https://www.youtube.com/playlist?list=PLAV1', entries: [{ vid: 'AVP1', title: 'Playlist video', hoursAgo: 7 }] },
  AVBIG: { title: 'Avatar Big Channel', page: 'UCBIG', entries: [{ vid: 'AVG1', title: 'Big page video', hoursAgo: 5 }] },
  AVDEAD: { title: 'Dead Avatar Channel', page: 'UCAVDEAD', entries: [{ vid: 'AVD1', title: 'Dead channel video', hoursAgo: 6 }] },
};
const ytHardFail = new Set(['HFONE', 'HFTWO', 'HFTHREE', 'AVDEAD']);
const ytFirstFail = new Set(['RETRY1', 'AFTER1']);
const ytHits = {};
let ytBurstViolations = 0;
let ytLastHit = 0;
const YT_BURST_MS = 60;
const ytChannelPages = {
  UCAV1: 'https://yt3.googleusercontent.com/yti/AAA/av1=s900-c-k-c0x00ffffff-no-rj',
  UCAV2: 'https://yt3.googleusercontent.com/yti/BBB/av2=s900-c-k-c0x00ffffff-no-rj',
  UCAVS: 'https://yt3.googleusercontent.com/yti/CCC/shorts=s900-c-k-c0x00ffffff-no-rj',
  UCBIG: 'https://yt3.googleusercontent.com/yti/BIG/avbig=s900-c-k-c0x00ffffff-no-rj',
};
const ytBigPageFiller = 'x'.repeat(917504);
const ytPageHits = {};
const ytRoutes = (req, res) => {
  const u = new URL(req.url, 'http://www.youtube.com');
  if (u.pathname.startsWith('/channel/')) {
    const page = u.pathname.slice('/channel/'.length).replace(/\/+$/, '');
    ytPageHits[page] = (ytPageHits[page] || 0) + 1;
    const img = ytChannelPages[page];
    if (!img) { res.writeHead(404); res.end(); return true; }
    const metaTag = page === 'UCAV2'
      ? `<meta content="${img}" property="og:image">`
      : `<meta property="og:image" content="${img}">`;
    const headPad = page === 'UCBIG' ? `<script>var filler="${ytBigPageFiller}";</script>` : '';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html><html><head><title>${page}</title>${headPad}${metaTag}</head><body><div>channel</div></body></html>`);
    return true;
  }
  if (u.pathname !== '/feeds/videos.xml') return false;
  const cid = u.searchParams.get('channel_id') || u.searchParams.get('playlist_id');
  if (!cid) return false;
  ytHits[cid] = (ytHits[cid] || 0) + 1;
  const since = Date.now() - ytLastHit;
  ytLastHit = Date.now();
  if (since < YT_BURST_MS) {
    ytBurstViolations++;
    res.writeHead(404); res.end(); return true;
  }
  const chan = ytChannels[cid];
  if (ytHardFail.has(cid) || (ytFirstFail.has(cid) && ytHits[cid] === 1) || !chan) {
    res.writeHead(404); res.end(); return true;
  }
  if (chan.etag && req.headers['if-none-match'] === chan.etag) { res.writeHead(304); res.end(); return true; }
  const heads = { 'Content-Type': 'application/atom+xml; charset=utf-8' };
  if (chan.etag) heads.ETag = chan.etag;
  res.writeHead(200, heads);
  res.end(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <link rel="self" href="http://www.youtube.com/feeds/videos.xml?channel_id=${cid}"/>
 <id>yt:channel:${cid}</id>
 <yt:channelId>${cid}</yt:channelId>
 <title>${chan.title}</title>
 <link rel="alternate" href="${chan.alt || `https://www.youtube.com/channel/${chan.page}`}"/>
 <author>
  <name>${chan.title}</name>
  <uri>https://www.youtube.com/channel/${chan.page}</uri>
 </author>
 <published>2023-01-03T15:41:34+00:00</published>
${chan.entries.map((e) => ytEntry(e.vid, e.title, e.hoursAgo, e.link, e.noThumb)).join('\n')}
</feed>`);
  return true;
};
const thumbFeedRss = () => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Thumb Feed</title><link>https://plain.test/</link><item><title>Plain story</title><link>https://plain.test/a/1</link><guid>plain-1</guid><pubDate>${new Date(now - 7200e3).toUTCString()}</pubDate><description>plain body</description><media:thumbnail url="https://plain.test/thumb-1.jpg"/></item></channel></rss>`;
const chanCatalog = () => JSON.stringify([{ threads: [
  { no: 9001, time: Math.floor(now / 1000) - 3600, replies: 120, sub: 'Fresh thread', com: 'fresh op' },
  { no: 9002, time: Math.floor(now / 1000) - 90 * 86400, replies: 400, sub: 'Ninety-day-old thread', com: 'old op' },
] }]);
let gnItems = [];
let gnPageHits = 0;
let gnBatchHits = 0;
let gnFailTokens = new Set();
let gnFlaky = new Map();
let gnBatchFailures = 0;
const gnBase = () => `http://127.0.0.1:${port}/gn`;
const gnRss = () => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Google News Test</title><link>${gnBase()}/search?q=news</link>${gnItems.map((it) => `<item><title>${it.title}</title><link>${gnBase()}/articles/${it.token}?oc=5</link><guid isPermaLink="false">${it.token}</guid><pubDate>${new Date(now - it.mins * 60000).toUTCString()}</pubDate><description>${it.title}</description></item>`).join('')}</channel></rss>`;
const gnRoutes = (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/gn/rss/search') {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(gnRss());
    return true;
  }
  const pm = /^\/gn\/articles\/([^/]+)$/.exec(u.pathname);
  if (pm) {
    gnPageHits++;
    const token = pm[1];
    if (gnFailTokens.has(token)) { res.writeHead(500); res.end(); return true; }
    const flaky = gnFlaky.get(token) || 0;
    if (flaky > 0) { gnFlaky.set(token, flaky - 1); res.writeHead(503); res.end(); return true; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html><html><body><c-wiz data-n-a-sg="SG_${token}" data-n-a-ts="${Math.floor(now / 1000)}"></c-wiz></body></html>`);
    return true;
  }
  if (u.pathname === '/gn/_/DotsSplashUi/data/batchexecute') {
    gnBatchHits++;
    if (gnBatchFailures > 0) { gnBatchFailures--; res.writeHead(500); res.end(); return true; }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let reqs = [];
      try {
        const raw = decodeURIComponent(Buffer.concat(chunks).toString('utf8').replace(/^f\.req=/, ''));
        reqs = JSON.parse(raw)[0];
      } catch {}
      const rows = (Array.isArray(reqs) ? reqs : []).map(([, inner]) => {
        let token = '';
        try { token = JSON.parse(inner)[2]; } catch {}
        const it = gnItems.find((x) => x.token === token);
        return ['wrb.fr', 'Fbv4je', it ? JSON.stringify(['garturlres', it.target, 1]) : null, null, null, null, ''];
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(")]}'\n\n" + JSON.stringify([...rows, ['di', 38]]));
    });
    return true;
  }
  return false;
};
const chanRoutes = (req, res) => {
  if (req.url === '/boards.json') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ boards: [{ board: 'g', ws_board: 1, title: '/g/ - Technology' }] }));
    return true;
  }
  if (req.url === '/g/catalog.json') {
    if (chanMode === 'error') { res.writeHead(500); res.end(); return true; }
    if (chanMode === 'same' && req.headers['if-modified-since'] === CHAN_LM) { res.writeHead(304); res.end(); return true; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Last-Modified': CHAN_LM });
    res.end(chanCatalog());
    return true;
  }
  return false;
};
const server = http.createServer((req, res) => {
  const etag = '"v1"';
  if (req.url === '/feed1.xml') {
    feed1Hits++;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8', ETag: etag });
    res.end(rss1Body);
  } else if (req.url === '/feed2.xml') {
    feed2Hits++;
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(rss2());
  } else if (req.url === '/feed3.xml') {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(hostileRss());
  } else if (req.url === '/feed4.xml') {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(brokenRss);
  } else if (chanRoutes(req, res)) { /* served */ }
  else if (tgRoutes(req, res)) { /* served */ }
  else if (gnRoutes(req, res)) { /* served */ }
  else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
fs.rmSync(SANDBOX, { recursive: true, force: true });
fs.mkdirSync(path.join(SANDBOX, 'scripts'), { recursive: true });
for (const f of ['fetch.mjs', '4chan.mjs', 'hackernews.mjs', 'telegram.mjs', 'googlenews.mjs']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(SANDBOX, 'scripts', f));
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [
    { id: 'one', title: 'Feed One', url: `http://127.0.0.1:${port}/feed1.xml` },
    { id: 'two', title: 'Feed Two', url: `http://127.0.0.1:${port}/feed2.xml` },
  ],
}, null, 2));
const run = (env) => new Promise((resolve, reject) => {
  execFile('node', ['scripts/fetch.mjs'], { cwd: SANDBOX, encoding: 'utf8', env: { ...process.env, ...env } }, (err, stdout, stderr) => {
    if (err && !stdout) reject(err); else resolve(stdout + (stderr ? '\n' + stderr : ''));
  });
});
let pass = 0, fail = 0;
const ok = (c, name) => { c ? (pass++, console.log(`  ✓ ${name}`)) : (fail++, console.error(`  ✗ ${name}`)); };
console.log('run 1: cold fetch');
let out = await run();
const one1 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/one.json'), 'utf8'));
const two1 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/two.json'), 'utf8'));
const all1 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/all-feeds.json'), 'utf8'));
const idx1 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
ok(one1.articles.length === 3, `feed one stores 3 articles (${one1.articles.length})`);
ok(two1.articles.length === 1, 'feed two stores 1 article');
ok(all1.articles.length === 4, `all-feeds.json carries all 4 with _feed (${all1.articles.length})`);
{
  const zlib = await import('node:zlib');
  const gzPath = path.join(SANDBOX, 'data/all-feeds.json.gz');
  let gzOk = false, gzEqual = false, gzRawOk = false;
  try {
    const gzBuf = fs.readFileSync(gzPath);
    gzOk = gzBuf.length > 2 && gzBuf[0] === 0x1f && gzBuf[1] === 0x8b;
    const gunzipped = JSON.parse(zlib.gunzipSync(gzBuf).toString('utf8'));
    gzEqual = gunzipped.articles?.length === 4 && JSON.stringify(gunzipped) === JSON.stringify(all1);
    gzRawOk = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8') === fs.readFileSync(path.join(SANDBOX, 'data/all-feeds.json'), 'utf8');
  } catch {}
  ok(gzOk, `all-feeds.json.gz ships beside the plain file, in gzip format (${gzOk ? 'yes' : 'missing'})`);
  ok(gzEqual, 'the gz artifact decompresses to the exact same JSON payload');
  ok(gzRawOk, 'the plain and gz artifacts are byte-identical after decompression (the gz is a pure transport copy)');
}
ok(idx1.feeds.one.status.ok === true && idx1.feeds.one.status.etag === '"v1"', 'etag stored in status for conditional GET');
const first1 = one1.articles.find((a) => a.title === 'First post');
const undated1 = one1.articles.find((a) => a.title === 'Undated post');
ok(!!undated1 && undated1.date > now - 60000, 'undated item got a first-seen date (now)');
console.log(out.trim().split('\n').map((l) => '    ' + l).join('\n'));
console.log('run 2: conditional GET (304) + retitle migration');
await new Promise((r) => setTimeout(r, 1100));
out = await run();
ok(feed1Hits === 2 && /not modified/.test(out), 'feed one answered 304 → kept stored set');
const one2 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/one.json'), 'utf8'));
ok(one2.articles.length === 3 && one2.articles.some((a) => a.title === 'Undated post'), '304 path keeps stored articles');
const undated2 = one2.articles.find((a) => a.title === 'Undated post');
ok(undated2.date === undated1.date, 'undated item did NOT get re-stamped now on the 304 run');
ok(idx1 !== null, 'index parsed');
console.log('run 3: retitle — the id must survive an edited title');
retitle = true;
rss1Body = rss1Real();
await new Promise((r) => setTimeout(r, 1100)); 
server.close();
let liveEtag = '"v2"';
const server2 = http.createServer((req, res) => {
  const etag = liveEtag;
  if (req.url === '/feed1.xml') {
    feed1Hits++;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8', ETag: etag });
    res.end(rss1Body);
  } else if (req.url === '/feed2.xml') {
    feed2Hits++;
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(rss2());
  } else if (req.url === '/feed3.xml') {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(hostileRss());
  } else if (req.url === '/feed4.xml') {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(brokenRss);
  } else if (req.url === '/ftfeed.xml') {
    ftFeedHits++;
    if (req.headers['if-none-match'] === ftEtag) { res.writeHead(304); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8', ETag: ftEtag });
    res.end(ftRss());
  } else if (req.url === '/article1.html') {
    art1Hits++;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(article1Html);
  } else if (req.url === '/article2.html') {
    art2Hits++;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(article2Html);
  } else if (req.url === '/thumbfeed.xml') {
    res.writeHead(200, { 'Content-Type': 'application/rss+xml; charset=utf-8' });
    res.end(thumbFeedRss());
  } else if (chanRoutes(req, res)) { /* served */ }
  else if (tgRoutes(req, res)) { /* served */ }
  else if (ytRoutes(req, res)) { /* served */ }
  else if (gnRoutes(req, res)) { /* served */ }
  else if (hnRoutes && hnRoutes(req, res)) { /* served */ }
  else { res.writeHead(404); res.end(); }
});
await new Promise((r) => server2.listen(port, '127.0.0.1', r));
out = await run();
const one3 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/one.json'), 'utf8'));
ok(one3.articles.length === 3, `retitle run: still 3 articles, no duplicate (${one3.articles.length})`);
const edited = one3.articles.find((a) => a.title === 'First post (EDITED TITLE)');
ok(!!edited, 'retitled article present under the new title');
ok(edited && edited.id === first1.id, `retitled article KEPT its id (${edited?.id} vs ${first1.id}) — read state and deep links survive`);
ok(one3.articles.filter((a) => a.title === 'First post').length === 0, 'old-title copy is gone (no duplicate)');
console.log('run 4: minimal config — no id/title/site; the backend derives everything it can from the feed');
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [
    { url: `http://127.0.0.1:${port}/feed1.xml` },
    { url: `http://127.0.0.1:${port}/feed2.xml`, title: 'Custom Two' },
  ],
}, null, 2));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
const idOne = '127-0-0-1-feed1', idTwo = '127-0-0-1-feed2';
ok(fs.existsSync(path.join(SANDBOX, 'data/feeds', `${idOne}.json`)), `the data file is named by the URL-derived id (${idOne}.json)`);
const idx4 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
ok(idx4.feeds[idOne] && idx4.feeds[idOne].title === 'Feed One', 'title comes from the feed itself when the config omits it');
ok(idx4.feeds[idOne].site === 'https://example.test/one', 'site comes from the channel link when the config omits it');
ok(idx4.feeds[idOne].xml === `http://127.0.0.1:${port}/feed1.xml`, 'the index records the raw feed URL (xml)');
ok(idx4.feeds[idOne].origTitle === null, 'no origTitle when nothing was renamed');
ok(idx4.feeds[idTwo].title === 'Custom Two', 'a config title still wins when set');
ok(idx4.feeds[idTwo].origTitle === 'Feed Two', 'the source self-title is preserved as origTitle under a rename');
ok(idx4.feeds[idTwo].image === 'https://example.test/two.png', 'a channel image is captured for the modal pfp');
ok(!fs.existsSync(path.join(SANDBOX, 'data/feeds/one.json')) && !fs.existsSync(path.join(SANDBOX, 'data/feeds/two.json')), 'the old explicit-id files for the same URLs are wiped (config no longer names them)');
ok(!('one' in idx4.feeds) && !('two' in idx4.feeds), 'the index carries no trace of the old ids');
const one4 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds', `${idOne}.json`), 'utf8'));
ok(one4.articles.find((a) => a.title === 'First post (EDITED TITLE)').id === first1.id, 'article ids survive the feed-id change (guid-keyed) — read state and deep links keep working');
console.log('run 5: removing a feed from the config wipes its cached data (and orphans are swept)');
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [{ url: `http://127.0.0.1:${port}/feed1.xml` }],
}, null, 2));
fs.writeFileSync(path.join(SANDBOX, 'data/feeds/ghost.json'), JSON.stringify({ articles: [] }));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
ok(!fs.existsSync(path.join(SANDBOX, 'data/feeds', `${idTwo}.json`)), 'the removed feed\u2019s data file is deleted');
ok(!fs.existsSync(path.join(SANDBOX, 'data/feeds/ghost.json')), 'an orphan file with no config entry is swept too');
const idx5 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
ok(!(idTwo in idx5.feeds), 'the removed feed leaves the index');
const all5 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/all-feeds.json'), 'utf8'));
ok(all5.articles.length > 0 && all5.articles.every((a) => a._feed === idOne), 'the removed feed leaves all-feeds.json entirely');
console.log('run 6: renaming a feed id adopts the previous data (lossless id migration)');
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [{ id: 'renamed-one', url: `http://127.0.0.1:${port}/feed1.xml` }],
}, null, 2));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
ok(/adopted 3 articles from previous id/.test(out), 'the run logs the adoption');
ok(fs.existsSync(path.join(SANDBOX, 'data/feeds/renamed-one.json')), 'the renamed id owns the data file now');
const one6 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/renamed-one.json'), 'utf8'));
ok(one6.articles.length === 3, `the renamed id kept all 3 articles (${one6.articles.length})`);
ok(one6.articles.find((a) => a.title === 'First post (EDITED TITLE)').id === first1.id, '…with identical article ids (read state survives the rename)');
ok(!fs.existsSync(path.join(SANDBOX, 'data/feeds/127-0-0-1-feed1.json')), 'the pre-rename file is wiped');
const idx6 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
ok(!('127-0-0-1-feed1' in idx6.feeds) && 'renamed-one' in idx6.feeds, 'the index carries only the new id');
ok(idx6.feeds['renamed-one'].status.ok === true, 'the adopted status keeps the crawl healthy');
console.log('run 7: global filters run in the backend — hide drops, markRead/keepUnread/highlight become article flags');
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [{ id: 'renamed-one', url: `http://127.0.0.1:${port}/feed1.xml` }],
  filters: [
    { id: 'f-hide', name: 'hide', feeds: ['renamed-one'], exclude: { title: ['Second'] }, actions: { hide: true } },
    { id: 'f-read', name: 'mr', feeds: ['renamed-one'], include: { title: ['First'] }, actions: { markRead: true } },
    { id: 'f-keep', name: 'ku', feeds: ['renamed-one'], include: { title: ['Undated'] }, actions: { keepUnread: true } },
    { id: 'f-hl', name: 'hl', feeds: ['renamed-one'], include: { title: ['Undated'] }, actions: { highlight: true } },
  ],
}, null, 2));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
{
  const one7 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/renamed-one.json'), 'utf8'));
  ok(one7.articles.length === 2, `the hidden article is dropped retroactively — even on a 304 run (${one7.articles.length} left)`);
  ok(!one7.articles.some((a) => a.title === 'Second post'), 'no banned article slips: "Second post" never reaches the data files');
  const first7 = one7.articles.find((a) => /First post/.test(a.title));
  const undated7 = one7.articles.find((a) => a.title === 'Undated post');
  ok(first7?.autoRead === true, 'the markRead filter bakes an autoRead flag into the article');
  ok(undated7?.keepUnread === true && undated7?.highlight === true, 'the keepUnread and highlight filters bake their flags');
  ok(first7?.keepUnread === undefined && first7?.highlight === undefined, 'unmatched actions leave no flag keys behind');
  const all7 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/all-feeds.json'), 'utf8'));
  ok(!all7.articles.some((a) => a.title === 'Second post') && all7.articles.length === 2, 'all-feeds.json carries the filtered set only');
  const idx7 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idx7.feeds['renamed-one'].count === 2, 'the index count reflects the post-filter list');
  ok(/dropped 1 by config filter/.test(out), 'the run logs the config-filter drop');
}
console.log('run 8: a failing feed still re-applies filters to retained data (no banned article slips back during an outage)');
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [{ id: 'renamed-one', url: 'http://127.0.0.1:9/feed1.xml' }],
  filters: [
    { id: 'f-hide', name: 'hide', feeds: ['renamed-one'], exclude: { title: ['Second'] }, actions: { hide: true } },
    { id: 'f-read', name: 'mr', feeds: ['renamed-one'], include: { title: ['First'] }, actions: { markRead: true } },
  ],
}, null, 2));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
{
  const one8 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/renamed-one.json'), 'utf8'));
  ok(/FETCH FAILED/.test(out), 'the feed genuinely failed (connection refused)');
  ok(one8.articles.length === 2 && !one8.articles.some((a) => a.title === 'Second post'), 'the failure path kept the RETAINED data minus the banned article — nothing slipped back');
  ok(one8.articles.find((a) => /First post/.test(a.title))?.autoRead === true, 'flags survive the failure path');
}
console.log('run 9: removing a filter clears its flags and restores retention on the next run');
liveEtag = '"v3"';
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [{ id: 'renamed-one', url: `http://127.0.0.1:${port}/feed1.xml` }],
}, null, 2));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
{
  const one9 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/renamed-one.json'), 'utf8'));
  ok(one9.articles.length === 3, 'the un-banned article returns with the retained set (3 again)');
  ok(one9.articles.every((a) => a.autoRead === undefined && a.keepUnread === undefined && a.highlight === undefined), 'removing the filters clears every stale flag');
}
console.log('run 10: adversarial ingest — hostile payloads neutralized at every boundary');
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [{ id: 'three', title: 'Hostile Feed', url: `http://127.0.0.1:${port}/feed3.xml` }],
}, null, 2));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
{
  const three = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/three.json'), 'utf8'));
  const allTen = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/all-feeds.json'), 'utf8'));
  const idxTen = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(three.articles.length === 3, `four hostile items with duplicate guids collapse to three stored (${three.articles.length})`);
  const scriptItem = three.articles.find((a) => a.title === 'Script payload item');
  ok(!!scriptItem, 'the hostile item survives as data');
  ok(scriptItem.link === '', 'a javascript: item link degrades to empty (never an executable href)');
  ok(!/<script/i.test(scriptItem.content) && !/onerror/i.test(scriptItem.content), 'script tags and onerror attributes are stripped from stored content');
  ok(!/href="javascript:/i.test(scriptItem.content), 'no javascript: href survives in stored content');
  ok(!/<iframe[^>]+evil\.example/.test(scriptItem.content) && scriptItem.content.includes('data-blocked-embed'), 'an off-allowlist iframe becomes the blocked-embed marker, never a live frame');
  const longItem = three.articles.find((a) => /^T{300}$/.test(a.title));
  ok(!!longItem, `the 3000-char title is capped to 300 (${three.articles.find((a) => a.title.length > 300)?.title.length || 'none over'})`);
  const encItem = three.articles.find((a) => a.title.length === 300);
  ok(!!encItem && encItem.enclosures.length === 1 && encItem.enclosures[0].url === 'https://ok.example/pic.jpg', `RSS <enclosure> reaches the data: only the http(s) one survives, data: and javascript: dropped (${JSON.stringify(encItem?.enclosures)})`);
  ok(idxTen.feeds.three.site === '', 'a javascript: channel link never becomes the feed site');
  ok(allTen.articles.length === 3 && allTen.articles.every((a) => a._feed === 'three'), 'all-feeds.json carries the cleaned set');
  const dupTitles = three.articles.filter((a) => /^Duplicate guid (one|two)$/.test(a.title));
  ok(dupTitles.length === 1, `same-guid items merge into one stored article (${dupTitles.map((a) => a.title).join('/')})`);
}
console.log('run 11: malformed XML — parse failure keeps the retained set');
fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
  settings: { retentionDays: 30, fullTextDefault: false },
  feeds: [{ id: 'three', title: 'Hostile Feed', url: `http://127.0.0.1:${port}/feed4.xml` }],
}, null, 2));
await new Promise((r) => setTimeout(r, 1100));
out = await run();
{
  const three = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/three.json'), 'utf8'));
  const idxEleven = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(/PARSE FAILED/.test(out), 'the malformed feed reports a parse failure');
  ok(three.articles.length === 3, 'the parse failure keeps the previous cleaned set (3)');
  ok(idxEleven.feeds.three.status.ok === false && /Parse error/.test(idxEleven.feeds.three.status.error || ''), 'the crawl status records the parse error');
}
console.log('run 12: 4chan feeds — retention trims on EVERY write path (success, 304, failure)');
{
  const chanCfg = (retentionDays) => JSON.stringify({
    settings: { retentionDays, fullTextDefault: false },
    feeds: [{ type: '4chan', board: 'g', id: 'chang', title: '/g/ - Technology' }],
  }, null, 2);
  const readChang = () => JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/chang.json'), 'utf8'));
  const runChan = async (retentionDays) => run({ GHRSS_CHAN_API: `http://127.0.0.1:${port}` });

  chanMode = 'ok';
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), chanCfg(120));
  await new Promise((r) => setTimeout(r, 1100));
  out = await runChan();
  ok(readChang().articles.length === 2, `baseline: both live threads stored under a 120-day retention (${readChang().articles.length})`);
  ok(readChang().articles.some((a) => a.title === 'Ninety-day-old thread'), 'the 90-day-old thread is inside the wide window');

  fs.writeFileSync(path.join(SANDBOX, 'config.json'), chanCfg(30));
  await new Promise((r) => setTimeout(r, 1100));
  out = await runChan();
  ok(readChang().articles.length === 1 && readChang().articles[0].title === 'Fresh thread', `success path: a 30-day retention drops the 90-day-old live thread at ingest (${readChang().articles.length})`);

  fs.writeFileSync(path.join(SANDBOX, 'config.json'), chanCfg(120));
  await new Promise((r) => setTimeout(r, 1100));
  out = await runChan();
  ok(readChang().articles.length === 2, 're-widened: the old thread is back (catalog still live)');

  chanMode = 'same';
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), chanCfg(30));
  await new Promise((r) => setTimeout(r, 1100));
  out = await runChan();
  ok(/not modified/.test(out), 'the catalog answered 304');
  ok(readChang().articles.length === 1 && readChang().articles[0].title === 'Fresh thread', `304 path: retention re-trims the retained set (${readChang().articles.length})`);

  chanMode = 'error';
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), chanCfg(30));
  await new Promise((r) => setTimeout(r, 1100));
  out = await runChan();
  ok(/FETCH FAILED/.test(out), 'the catalog failed');
  ok(readChang().articles.length === 1 && readChang().articles[0].title === 'Fresh thread', `failure path: retained data stays retention-trimmed (${readChang().articles.length})`);
  chanMode = 'ok';
}
console.log('run 13: feeds.opml import — merge with config, folder nesting, url dedup');
{
  fs.writeFileSync(path.join(SANDBOX, 'feeds.opml'), `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>subs</title></head>
  <body>
    <outline text="Tech" title="Tech">
      <outline type="rss" text="Feed One" xmlUrl="http://127.0.0.1:${port}/feed1.xml" htmlUrl="https://opml.example/one"/>
      <outline type="rss" text="Custom Two" xmlUrl="http://127.0.0.1:${port}/feed2.xml"/>
    </outline>
    <outline type="rss" text="Duplicate Of Two" xmlUrl="http://127.0.0.1:${port}/feed2.xml"/>
  </body>
</opml>`);
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    folders: [{ id: 'f-config', name: 'From Config' }],
    feeds: [{ id: 'cfg-one', url: `http://127.0.0.1:${port}/feed1.xml`, folder: 'f-config' }],
  }, null, 2));
  await new Promise((r) => setTimeout(r, 1100));
  out = await run();
  ok(/feeds\.opml: imported 3 feeds in 1 folders \(merged with config\.json: 2 feeds total\)/.test(out), 'the run logs the OPML merge');
  const idx13 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(fs.existsSync(path.join(SANDBOX, 'data/feeds/cfg-one.json')), 'the config-owned id wins for the shared feed (cfg-one.json exists)');
  ok(fs.existsSync(path.join(SANDBOX, 'data/feeds/custom-two.json')), 'an OPML-only feed joins under its derived id (custom-two.json exists)');
  ok(Object.keys(idx13.feeds).length === 2, `exactly two feeds ship (url dedup dropped the duplicate outline) (${Object.keys(idx13.feeds).length})`);
  ok(idx13.feeds['cfg-one'].title === 'Feed One', 'the OPML title survives when the config names no title');
  ok(idx13.feeds['cfg-one'].folder === 'f-config', 'the config folder wins over the OPML folder for the merged feed');
  ok(idx13.feeds['cfg-one'].site === 'https://opml.example/one', 'the OPML htmlUrl becomes the feed site');
  ok(idx13.feeds['custom-two'].title === 'Custom Two' && idx13.feeds['custom-two'].folder === 'tech', 'an OPML-only feed lands in its nested OPML folder');
  ok(idx13.folders.map((f) => f.id).join(',') === 'tech,f-config', 'both the OPML folder and the config folder ship in the index');
  const cfgOne13 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/cfg-one.json'), 'utf8'));
  ok(cfgOne13.articles.length === 3 && JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/custom-two.json'), 'utf8')).articles.length === 1, 'both merged feeds carry their articles');
  ok(cfgOne13.articles.find((a) => /First post/.test(a.title))?.id === first1.id, 'article ids are unchanged by the OPML merge (read state and deep links survive)');
}
console.log('run 14: full-text extraction — extract once, reuse across runs, respect the feed-is-long-enough skip');
{
  fs.rmSync(path.join(SANDBOX, 'feeds.opml'), { force: true });
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: true },
    feeds: [{ id: 'ft', url: `http://127.0.0.1:${port}/ftfeed.xml` }],
  }, null, 2));
  await new Promise((r) => setTimeout(r, 1100));
  out = await run();
  ok(/extracted text: FT story 1/.test(out), 'the run logs the one successful extraction');
  const ft = () => JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/ft.json'), 'utf8'));
  ok(ft().articles.length === 4, 'all four items stored');
  const a1 = () => ft().articles.find((a) => a.title === 'FT story 1');
  ok(a1()?.text?.includes('READABILITY_MARKER_PHRASE'), 'the readable page text landed in a.text');
  ok(!a1()?.text?.includes('EVIL_SCRIPT_BODY'), 'script bodies never reach the extracted text');
  ok(ft().articles.find((a) => a.title === 'FT story 2')?.text === null, 'a too-thin page yields no text (the 120-char floor)');
  ok(ft().articles.find((a) => a.title === 'FT story 3')?.text === null, 'a 404 page yields no text (extraction failure is non-fatal)');
  ok(ft().articles.find((a) => a.title === 'FT story 4')?.text === null, 'a feed description over 400 chars skips extraction entirely');
  ok(ft().articles.find((a) => a.title === 'FT story 4')?.content?.includes('X'.repeat(420)), 'the long feed description is still stored as content');
  ok(art1Hits === 1 && art2Hits === 1, 'each page fetched exactly once on the cold run');
  await new Promise((r) => setTimeout(r, 1100));
  out = await run();
  ok(ftFeedHits === 2 && /not modified/.test(out), 'the second run is a conditional 304');
  ok(art1Hits === 1, 'the 304 path re-extracts nothing');
  ok(a1()?.text?.includes('READABILITY_MARKER_PHRASE'), 'the stored text survives the 304 run');
  ftEtag = '"ft2"';
  await new Promise((r) => setTimeout(r, 1100));
  out = await run();
  ok(ftFeedHits === 3 && !/not modified/.test(out), 'the third run re-parses the feed (new etag)');
  ok(art1Hits === 1 && art2Hits === 2, 'an item with stored text is never re-fetched; a textless item retries its page');
  ok(a1()?.text?.includes('READABILITY_MARKER_PHRASE'), 'the reused text is still intact after the re-parse');
}
console.log('run 15: telegram channels — every message is an article, images ride along, bursts paginate');
{
  const TG = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [
      { id: 'tgdemo', title: 'Demo Telegram', url: 'https://t.me/demochan' },
      { id: 'tgburst', url: 'https://t.me/burstchan' },
      { id: 'tgdeep', url: 'https://t.me/deepchan', maxPages: 2 },
      { id: 'tgbig', url: 'https://t.me/bigchan' },
      { id: 'tgmissing', url: 'https://t.me/missingchan' },
    ],
  }, null, 2));
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const tgFeed = (id) => JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds', `${id}.json`), 'utf8'));
  const demo15 = tgFeed('tgdemo').articles;
  ok(demo15.length === 5, `five demochan messages stored — the 35-day-old one is outside the 30-day window (${demo15.length})`);
  ok(demo15.every((a) => /^https:\/\/t\.me\/s\/demochan\/\d+$/.test(a.link)), 'every article links to its t.me web-preview message');
  const byLink = (n) => demo15.find((a) => a.link === `https://t.me/s/demochan/${n}`);
  const a104 = byLink(104);
  ok(!!a104 && a104.title === 'Album caption', 'the album caption is the title');
  ok(a104?.enclosures.length === 2 && a104.enclosures[0].type === 'image/thumbnail' && a104.enclosures[1].type === 'image/jpeg', 'album photos land in enclosures: first is the row thumbnail, the rest are attachments');
  ok(a104?.content.includes('https://cdn4.telesco.pe/file/one.jpg') && a104?.content.includes('https://cdn4.telesco.pe/file/two.jpg'), 'album photos are embedded in the article body');
  const a103 = byLink(103);
  ok(a103?.title === 'Video (0:21)' && a103.enclosures[0].type === 'image/thumbnail', 'video messages carry the poster thumbnail and a duration title');
  ok(/<video controls preload="metadata" poster="https:\/\/cdn4\.telesco\.pe\/file\/vthumb\.jpg" src="https:\/\/cdn4\.telesco\.pe\/file\/v\.mp4\?token=expiring"><\/video>/.test(a103?.content || ''), 'videos embed natively in the browser player: controls, metadata preload, poster, and the tokened src all survive the sanitizer');
  ok(a103 && /View on Telegram/.test(a103.content), 'the body still links to the post when the token expires');
  ok(byLink(102)?.title === 'Plain announcement', 'text message titles come from the first line');
  ok(byLink(101)?.title === 'Photo', 'a captionless photo still titles itself');
  const a108 = byLink(108);
  ok(a108?.content.includes('<b>bold</b>') && a108?.title === 'Fresh text post bold', 'markup survives into the body, the title is the flattened first line');
  ok(demo15.every((a) => a.content.includes('View on Telegram')), 'every message body links back to the post');
  const burst15 = tgFeed('tgburst').articles;
  ok(burst15.length === 12, `all 12 burst messages captured across 3-message pages (${burst15.length})`);
  ok(new Set(burst15.map((a) => a.link)).size === 12, 'each burst message is a distinct article');
  ok(burst15[0].link === 'https://t.me/s/burstchan/212' && burst15[11].link === 'https://t.me/s/burstchan/201', 'articles are ordered newest first');
  const deep15 = tgFeed('tgdeep').articles;
  ok(deep15.length === 9 && new Set(deep15.map((a) => a.link)).size === 9, `a brand-new channel syncs its whole history in the first walk — maxPages is a steady-state budget, not an initial-sync one (${deep15.length} stored, unique)`);
  ok(deep15.some((a) => a.link === 'https://t.me/s/deepchan/301'), 'message 301 — the oldest message — is stored in the very run that first saw the channel');
  ok(/\[tgdeep\] t\.me\/deepchan: 9 messages \(3 fresh page\(s\), stopped: start of history\)/.test(out), 'the cold crawl stops at the start of history, not at a page budget');
  ok(tgRequests.deepchan === 3, `the cold crawl covered all 3 pages of history (${tgRequests.deepchan} request(s))`);
  const big15 = tgFeed('tgbig').articles;
  ok(big15.length === 1 && big15[0].title === 'Video (1:05)', `a too-big video (player without a <video> tag) still titles itself with the duration (${big15[0]?.title})`);
  ok(big15[0].enclosures.length === 1 && big15[0].enclosures[0].url === 'https://cdn4.telesco.pe/file/vbigthumb.jpg' && big15[0].enclosures[0].type === 'image/thumbnail', 'the too-big video poster is carried as the row thumbnail');
  ok(big15[0].content.includes('vbigthumb.jpg') && big15[0].content.includes('View on Telegram'), 'the too-big video poster is embedded in the body next to the post link');
  const miss15 = tgFeed('tgmissing').articles;
  ok(miss15.length === 0, 'a channel with no public preview stores nothing');
  const idx15 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idx15.feeds.tgdemo.status.ok === true, 'the demo channel crawl is healthy');
  ok(idx15.feeds.tgdemo.title === 'Demo Telegram' && idx15.feeds.tgdemo.origTitle === 'Demo Channel', 'a config rename keeps the channel self-title as origTitle');
  ok(idx15.feeds.tgdemo.site === 'https://t.me/s/demochan' && idx15.feeds.tgdemo.image === 'data/avatars/tgdemo.jpg', 'site comes from the channel page and the avatar is a self-hosted copy (the telesco.pe og:image token dies within hours)');
  ok(idx15.feeds.tgburst.title === 'Burst Feed' && idx15.feeds.tgburst.origTitle === null, 'an untitled feed derives its title from the channel');
  ok(idx15.feeds.tgmissing.status.ok === false && /no public posts/.test(idx15.feeds.tgmissing.status.error || ''), 'a missing/private channel reports NO_POSTS in the crawl status');
  ok(idx15.feeds.tgdeep.status.tgBacklog === false, 'the cold-start gap healed in the same run — no backlog flag remains');
  ok(!idx15.feeds.tgdeep.status.tgGaps, 'no unfetched gap intervals persist once the gap walk reaches the start of history');
  const all15tg = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/all-feeds.json'), 'utf8'));
  ok(all15tg.articles.length === 5 + 12 + 9 + 1, `all-feeds.json carries every telegram article (${all15tg.articles.length})`);
  const demoBefore = Object.fromEntries(demo15.map((a) => [a.link, a.id]));

  console.log('run 16: telegram incremental — new + edited messages, overlap stop, failure keeps retained');
  tgNewMessage = { id: 109, mins: 5, inner: tgText('Brand new post') };
  tgEdited108 = true;
  await new Promise((r) => setTimeout(r, 1100));
  const reqBefore = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const demo16 = tgFeed('tgdemo').articles;
  ok(demo16.length === 6, `the new message landed, everything retained (${demo16.length})`);
  const a109 = demo16.find((a) => a.link === 'https://t.me/s/demochan/109');
  ok(a109?.title === 'Brand new post', 'message 109 is present');
  const a108e = demo16.find((a) => a.link === 'https://t.me/s/demochan/108');
  ok(a108e?.title === 'Fresh text post (edited) bold' && a108e?.id === demoBefore['https://t.me/s/demochan/108'], 'an author edit (re-scraped while still on the newest page) updates the title but NEVER the article id — read state survives');
  ok(demo16.find((a) => a.link === 'https://t.me/s/demochan/102')?.title === 'Plain announcement', 'older messages beyond the first page keep their stored form (same as any RSS feed)');
  ok(demo16.filter((a) => demoBefore[a.link]).every((a) => a.id === demoBefore[a.link]), 'every previously-stored message kept its id across runs');
  ok(tgRequests.demochan === reqBefore.demochan + 1, `the second run walked exactly one page (overlap stop: ${tgRequests.demochan - reqBefore.demochan} request)`);
  ok(tgRequests.burstchan === reqBefore.burstchan + 1, `an unchanged channel also stops after one page (${tgRequests.burstchan - reqBefore.burstchan} request)`);
  const deep16 = tgFeed('tgdeep').articles;
  ok(deep16.length === 9, `the fully-caught-up channel retains all 9 messages across runs (${deep16.length})`);
  ok(new Set(deep16.map((a) => a.link)).size === 9, 'each deepchan message is stored exactly once (no duplicates across runs)');
  ok(deep16.some((a) => a.link === 'https://t.me/s/deepchan/301'), 'the oldest message 301 — beyond the original page budget — is present after healing');
  ok(tgRequests.deepchan === reqBefore.deepchan + 1, `a caught-up channel costs exactly one page per run (overlap stop: ${tgRequests.deepchan - reqBefore.deepchan} request)`);
  const idxDeep = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idxDeep.feeds.tgdeep.status.tgBacklog === false, 'the backlog flag stays clear while the walk keeps up');

  console.log('run 16b: telegram reset — GHRSS_RESET_TELEGRAM wipes the stored cache and re-scrapes fresh');
  await new Promise((r) => setTimeout(r, 1100));
  const demoPre = tgFeed('tgdemo').articles;
  const idsPre = Object.fromEntries(demoPre.map((a) => [a.link, a.id]));
  const reqReset = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG, GHRSS_RESET_TELEGRAM: '1' });
  const demoR = tgFeed('tgdemo').articles;
  ok(demoR.length === 6, `the reset wipes the stored cache and re-scrapes the visible history (${demoR.length} messages, not the retained pile)`);
  ok(demoR.every((a) => idsPre[a.link] === a.id), 'message-keyed ids survive a reset — read state and deep links survive too');
  ok(!demoR.some((a) => a.link === 'https://t.me/s/demochan/99'), 'the out-of-window message stays out after the reset');
  ok(/RESET: dropping 6 stored message/.test(out), 'the reset log names the dropped message count');
  ok(tgRequests.demochan === reqReset.demochan + 3, `the reset re-walks the whole visible month (3 pages, not the 1-page overlap stop: ${tgRequests.demochan - reqReset.demochan})`);
  ok(tgRequests.burstchan === reqReset.burstchan + 4, `every configured telegram channel resets, not just one (${tgRequests.burstchan - reqReset.burstchan} pages)`);
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const demoAfter = tgFeed('tgdemo').articles;
  ok(demoAfter.length === 6 && tgRequests.demochan === reqReset.demochan + 3 + 1, `the run after a reset is a normal incremental one-page walk again (${tgRequests.demochan - reqReset.demochan - 3} request)`);

  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: 'http://127.0.0.1:9' });
  ok(/FETCH FAILED/.test(out), 'the network died (connection refused)');
  const demoFail = tgFeed('tgdemo').articles;
  ok(demoFail.length === 6 && demoFail.some((a) => a.link === 'https://t.me/s/demochan/109'), 'the failure path keeps every retained message');
  const deepFail = tgFeed('tgdeep').articles;
  ok(deepFail.length === 9, 'a failed run keeps the healed deepchan history too');
  const idxFail = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idxFail.feeds.tgdemo.status.ok === false && (idxFail.feeds.tgdemo.status.consecutiveFailures || 0) >= 1, 'the crawl status records the failure');

  console.log('run 17: telegram flood — a burst past the budget leaves no hole the same run');
  tgDeepExtra = Array.from({ length: 9 }, (_, i) => ({ id: 318 - i, mins: 3 + i, inner: tgText(`Flood message ${318 - i}`) }));
  await new Promise((r) => setTimeout(r, 1100));
  const req17 = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const idsOf = (arts) => arts.map((a) => Number(/(\d+)$/.exec(a.link)[1]));
  const deep17 = tgFeed('tgdeep').articles;
  const ids17 = idsOf(deep17);
  ok(deep17.length === 18 && new Set(deep17.map((a) => a.link)).size === 18, `an 18-message channel fully stores in one run despite maxPages=2 (${deep17.length})`);
  ok([310, 311, 312].every((n) => ids17.includes(n)), 'the hole between the budget stop (#313) and the old watermark (#309) is filled the same run');
  ok(tgRequests.deepchan === req17.deepchan + 4, `fresh walk (2 pages) + gap walk (2 pages) (${tgRequests.deepchan - req17.deepchan} requests)`);
  const idx17 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idx17.feeds.tgdeep.status.tgBacklog === false && !idx17.feeds.tgdeep.status.tgGaps, 'the burst left no tracked gap behind');

  console.log('run 18: sustained overflow — what exceeds the budget persists as a tracked gap');
  tgDeepExtra = [...Array.from({ length: 18 }, (_, i) => ({ id: 336 - i, mins: 2 + i, inner: tgText(`Flood two ${336 - i}`) })), ...tgDeepExtra];
  await new Promise((r) => setTimeout(r, 1100));
  const req18 = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const deep18 = tgFeed('tgdeep').articles;
  const ids18 = idsOf(deep18);
  ok(deep18.length === 30, `2×maxPages stores 30 of 36 messages in one run (${deep18.length})`);
  ok(ids18.every((n) => !(n >= 319 && n <= 324)), 'messages 319–324 are the honest known-missing hole — nothing silently dropped');
  ok([325, 336].every((n) => ids18.includes(n)), 'the two walks reached down to #325 and up to #336');
  const idx18 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  const gaps18 = idx18.feeds.tgdeep.status.tgGaps || [];
  ok(gaps18.length === 1 && gaps18[0].floor === 318 && gaps18[0].ceil === 325, `the unfetched hole is persisted as a gap interval {floor:318, ceil:325} (${JSON.stringify(gaps18)})`);
  ok(idx18.feeds.tgdeep.status.tgBacklog === true, 'a remaining gap keeps the backlog flag raised');
  ok(/raise "maxPages" \(now 2\)/.test(out), 'the log tells the operator the page budget is the limit');
  ok(tgRequests.deepchan === req18.deepchan + 4, `fresh (2) + gap chew (2) pages (${tgRequests.deepchan - req18.deepchan} requests)`);

  console.log('run 19: the persisted gap heals on the next run');
  await new Promise((r) => setTimeout(r, 1100));
  const req19 = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const deep19 = tgFeed('tgdeep').articles;
  const ids19 = idsOf(deep19);
  ok(deep19.length === 36 && new Set(deep19.map((a) => a.link)).size === 36, `all 36 messages stored after the gap heals (${deep19.length})`);
  ok([319, 320, 321, 322, 323, 324].every((n) => ids19.includes(n)), 'the hole 319–324 is closed');
  const idx19 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(!idx19.feeds.tgdeep.status.tgGaps && idx19.feeds.tgdeep.status.tgBacklog === false, 'the gap list empties and the flag clears');
  ok(tgRequests.deepchan === req19.deepchan + 3, `fresh (1, overlap stop) + gap chew (2) (${tgRequests.deepchan - req19.deepchan} requests)`);

  console.log('run 20: a bigger flood re-opens a gap, then the network dies with the gap in flight');
  tgDeepExtra = [...Array.from({ length: 15 }, (_, i) => ({ id: 351 - i, mins: 2 + i, inner: tgText(`Flood three ${351 - i}`) })), ...tgDeepExtra];
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const idx20 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  const gaps20 = idx20.feeds.tgdeep.status.tgGaps || [];
  ok(gaps20.length === 1 && gaps20[0].floor === 336 && gaps20[0].ceil === 340, `the 15-message flood leaves gap {floor:336, ceil:340} (${JSON.stringify(gaps20)})`);
  ok(idx20.feeds.tgdeep.status.tgBacklog === true, 'flag raised mid-overflow');

  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: 'http://127.0.0.1:9' });
  ok(/FETCH FAILED/.test(out), 'the network died again (connection refused)');
  const idxFail2 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  const gapsFail = idxFail2.feeds.tgdeep.status.tgGaps || [];
  ok(gapsFail.length === 1 && gapsFail[0].floor === 336 && gapsFail[0].ceil === 340, `a failed run keeps the in-flight gap so healing resumes after recovery (${JSON.stringify(gapsFail)})`);
  ok(idxFail2.feeds.tgdeep.status.tgBacklog === true, 'the backlog flag survives the failure');

  console.log('run 21: recovery — the surviving gap closes');
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const deep21 = tgFeed('tgdeep').articles;
  const ids21 = idsOf(deep21);
  ok(deep21.length === 51 && [337, 338, 339].every((n) => ids21.includes(n)), `all 51 messages stored, the in-flight gap 337–339 closed (${deep21.length})`);
  const idx21 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(!idx21.feeds.tgdeep.status.tgGaps && idx21.feeds.tgdeep.status.tgBacklog === false, 'gap list empty, flag clear after recovery');

  console.log('run 22: a legacy tgBacklog flag migrates into the gap list');
  const idxPath = path.join(SANDBOX, 'data/index.json');
  const idxLegacy = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  idxLegacy.feeds.tgdeep.status.tgBacklog = true;
  delete idxLegacy.feeds.tgdeep.status.tgGaps;
  fs.writeFileSync(idxPath, JSON.stringify(idxLegacy));
  await new Promise((r) => setTimeout(r, 1100));
  const req22 = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const idx22 = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  ok(idx22.feeds.tgdeep.status.tgBacklog === false && !idx22.feeds.tgdeep.status.tgGaps, 'a legacy flag heals as a gap below the oldest stored message and clears');
  ok(tgRequests.deepchan === req22.deepchan + 2, `fresh walk (1) + migrated-gap probe (1) (${tgRequests.deepchan - req22.deepchan} requests)`);

  tgNewMessage = null;
  tgEdited108 = false;
  tgDeepExtra = [];
}

console.log('run 22b: telegram media refresh — stale telesco.pe tokens re-tokenized by bounded anchored re-walks');
{
  const TG = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [ { id: 'tgmed', url: 'https://t.me/tgmedchan', maxPages: 1 } ],
  }, null, 2));
  const medAt = (arts, n) => arts.find((a) => a.link === `https://t.me/s/tgmedchan/${n}`);
  const medFeed = () => JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/tgmed.json'), 'utf8')).articles;
  const medIdx = () => JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8')).feeds.tgmed.status;
  tgMediaGen = 1;
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG, GHRSS_TG_MEDIA_PAGES: '0', GHRSS_TG_MEDIA_MIN_AGE_MS: '0' });
  const med1 = medFeed();
  ok(med1.length === 9, `the cold crawl stores the whole nine-message history (${med1.length})`);
  ok(medAt(med1, 601)?.enclosures[0]?.url === 'https://cdn4.telesco.pe/file/m601.jpg' && medAt(med1, 609)?.enclosures[0]?.url === 'https://cdn4.telesco.pe/file/m609.jpg', 'first-generation tokens stored');
  ok(tgRequests.tgmedchan === 3, `the cold walk covered all 3 pages (${tgRequests.tgmedchan})`);

  tgMediaGen = 2;
  await new Promise((r) => setTimeout(r, 1100));
  const req22b = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG, GHRSS_TG_MEDIA_PAGES: '2', GHRSS_TG_MEDIA_MIN_AGE_MS: '0' });
  const med2 = medFeed();
  ok(tgRequests.tgmedchan === req22b.tgmedchan + 3, `1 fresh page + 2 sweep pages (${tgRequests.tgmedchan - req22b.tgmedchan})`);
  ok(medAt(med2, 609)?.enclosures[0]?.url.endsWith('gen=2'), 'the newest page re-walked with fresh tokens as always');
  ok([601, 604, 606].every((n) => medAt(med2, n)?.enclosures[0]?.url.endsWith('gen=2')), 'the sweep re-tokenized the six messages below the walk depth');
  ok(medAt(med2, 604)?.content.includes('gen=2'), 'refresh rewrites the body HTML, not just enclosures');
  ok(medAt(med2, 604)?.id === medAt(med1, 604)?.id && medAt(med2, 604)?.date === medAt(med1, 604)?.date, 'refresh keeps the article id and the original date');
  ok(medAt(med2, 604)?.fetchedAt > medAt(med1, 604)?.fetchedAt, 'refresh resets the token age');
  ok(medIdx().tgMediaRefreshed === 6, `status counts the sweep-fetched messages (${medIdx().tgMediaRefreshed})`);
  ok(medIdx().tgMediaCursor === null, `the cursor wrapped after covering the corpus (${medIdx().tgMediaCursor})`);
  ok(/refreshed 6 media message/.test(out), 'the log names the refresh work');
  ok(medIdx().tgGaps === undefined && medIdx().tgBacklog === false, 'the sweep never disturbs gap bookkeeping');

  tgMediaGen = 3;
  await new Promise((r) => setTimeout(r, 1100));
  const req22c = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG, GHRSS_TG_MEDIA_PAGES: '1', GHRSS_TG_MEDIA_MIN_AGE_MS: '0' });
  const med3 = medFeed();
  ok(tgRequests.tgmedchan === req22c.tgmedchan + 2, `1 fresh page + 1 sweep page (${tgRequests.tgmedchan - req22c.tgmedchan})`);
  ok([604, 606].every((n) => medAt(med3, n)?.enclosures[0]?.url.endsWith('gen=3')) && medAt(med3, 601)?.enclosures[0]?.url.endsWith('gen=2'), `a one-page budget honestly stops: 604–606 re-tokenized, 601–603 wait (${medAt(med3, 601)?.enclosures[0]?.url})`);
  ok(medIdx().tgMediaRefreshed === 3, `the sweep fetched only three (${medIdx().tgMediaRefreshed})`);
  ok(medIdx().tgMediaCursor === 604, `the cursor persists at the lowest covered message (${medIdx().tgMediaCursor})`);

  tgMediaGen = 4;
  await new Promise((r) => setTimeout(r, 1100));
  const req22d = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG, GHRSS_TG_MEDIA_PAGES: '1', GHRSS_TG_MEDIA_MIN_AGE_MS: '0' });
  const med4 = medFeed();
  ok(tgRequests.tgmedchan === req22d.tgmedchan + 2, `the next run sweeps from where the cursor parked (${tgRequests.tgmedchan - req22d.tgmedchan})`);
  ok([601, 603].every((n) => medAt(med4, n)?.enclosures[0]?.url.endsWith('gen=4')) && medAt(med4, 604)?.enclosures[0]?.url.endsWith('gen=3'), 'already-refreshed messages are left alone while the cursor advances');
  ok(medIdx().tgMediaCursor === null, `the cursor wrapped to the top after covering the corpus (${medIdx().tgMediaCursor})`);

  tgMediaGen = 5;
  await new Promise((r) => setTimeout(r, 1100));
  const req22e = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG, GHRSS_TG_MEDIA_PAGES: '0', GHRSS_TG_MEDIA_MIN_AGE_MS: '0' });
  const med5 = medFeed();
  ok(tgRequests.tgmedchan === req22e.tgmedchan + 1, `a zero budget costs no sweep pages (${tgRequests.tgmedchan - req22e.tgmedchan})`);
  ok(medAt(med5, 601)?.enclosures[0]?.url.endsWith('gen=4') && medAt(med5, 609)?.enclosures[0]?.url.endsWith('gen=5'), 'GHRSS_TG_MEDIA_PAGES=0 keeps history tokens and still re-walks the newest page');

  tgMediaGen = 6;
  await new Promise((r) => setTimeout(r, 1100));
  const req22f = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG, GHRSS_TG_MEDIA_MIN_AGE_MS: '0' });
  const med6 = medFeed();
  ok(tgRequests.tgmedchan === req22f.tgmedchan + 3, `the default budget (40 pages) sweeps the whole corpus below the walk depth in one run (${tgRequests.tgmedchan - req22f.tgmedchan})`);
  ok([601, 604, 606].every((n) => medAt(med6, n)?.enclosures[0]?.url.endsWith('gen=6')), 'every history token is refreshed by default');
  ok(/refreshed 6 media message/.test(out), 'the default run logs the sweep');
  tgMediaGen = 1;
}

console.log('run 22c: self-hosted telegram avatars — og:image tokens die within hours, local copies do not');
{
  const TG = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [ { id: 'tgdemo', url: 'https://t.me/demochan' }, { id: 'tgburst', url: 'https://t.me/burstchan' } ],
  }, null, 2));
  const fileHitsPre = { ...tgFileHits };
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const av1 = fs.readFileSync(path.join(SANDBOX, 'data/avatars/tgdemo.jpg'));
  ok(av1[0] === 0xff && av1[1] === 0xd8, 'the channel avatar is stored as a real local JPEG copy under data/avatars/');
  const idxA = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idxA.feeds.tgdemo.image === 'data/avatars/tgdemo.jpg' && idxA.feeds.tgburst.image === 'data/avatars/tgburst.jpg', 'the published feed image is the self-hosted path, not the expiring token');
  ok((tgFileHits['demochan-avatar.jpg'] || 0) - (fileHitsPre['demochan-avatar.jpg'] || 0) === 1 && (tgFileHits['burstchan-avatar.jpg'] || 0) - (fileHitsPre['burstchan-avatar.jpg'] || 0) === 1, `exactly one CDN fetch per feed (${tgFileHits['demochan-avatar.jpg']}/${tgFileHits['burstchan-avatar.jpg']})`);
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const idxB = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idxB.feeds.tgdemo.image === 'data/avatars/tgdemo.jpg', 'the published path stays stable while the avatar bytes are identical');
  ok(fs.readdirSync(path.join(SANDBOX, 'data/avatars')).filter((f) => f.startsWith('tgdemo.')).length === 1, 'no stale avatar copies accumulate');
  tgAvatarFail = true;
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  tgAvatarFail = false;
  const idxC = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idxC.feeds.tgdemo.image === 'data/avatars/tgdemo.jpg' && idxC.feeds.tgdemo.status.ok === true, `a dead avatar CDN keeps the previous self-hosted copy and the feed stays green (${idxC.feeds.tgdemo.image})`);
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: 'http://127.0.0.1:9' });
  const idxD = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idxD.feeds.tgdemo.image === 'data/avatars/tgdemo.jpg' && idxD.feeds.tgdemo.status.ok === false, 'a failed crawl keeps the self-hosted avatar from the previous run');
}
console.log('run 23: telegram link previews — the real link_preview markup rides along');
{
  const TG = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 60, fullTextDefault: false },
    feeds: [
      { id: 'tgmedia', url: 'https://t.me/mediachan' },
    ],
  }, null, 2));
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const media23 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/tgmedia.json'), 'utf8')).articles;
  ok(media23.length === 9, `every media-zoo message stored (${media23.length})`);
  ok(!fs.existsSync(path.join(SANDBOX, 'data/avatars/tgdemo.jpg')), 'removing feeds from the config purges their self-hosted avatars with the rest of their data');
  const a701 = media23.find((a) => a.link === 'https://t.me/s/mediachan/701');
  ok(a701?.title === 'GIF', `a gif-only message titles itself GIF (${a701?.title})`);
  ok((a701?.content.match(/<video/g) || []).length === 1, `a GIF embeds exactly one video (${(a701?.content.match(/<video/g) || []).length} tag(s))`);
  ok(/<video autoplay loop muted playsinline preload="metadata" poster="https:\/\/cdn4\.telesco\.pe\/file\/gifthumb\.jpg" src="https:\/\/cdn4\.telesco\.pe\/file\/gif\.mp4\?token=looping"><\/video>/.test(a701?.content || ''), 'gifs embed as a silent autoplaying loop with poster and src');
  ok(a701?.enclosures.length === 1 && a701.enclosures[0].url === 'https://cdn4.telesco.pe/file/gifthumb.jpg' && a701.enclosures[0].type === 'image/thumbnail', 'the gif poster rides along as the row thumbnail');
  const a709 = media23.find((a) => a.link === 'https://t.me/s/mediachan/709');
  ok(a709?.title === 'Video (0:31)', `a blurred preview video titles itself Video (${a709?.title})`);
  ok((a709?.content.match(/<video/g) || []).length === 1 && /<video controls preload="metadata" poster="https:\/\/cdn4\.telesco\.pe\/file\/blurthumb\.jpg" src="https:\/\/cdn4\.telesco\.pe\/file\/blur\.mp4\?token=expiring"><\/video>/.test(a709?.content || ''), 'a blurred preview video embeds once with controls, never as an autoplaying GIF');
  const a702 = media23.find((a) => a.link === 'https://t.me/s/mediachan/702');
  ok(a702?.title === 'Sticker' && /<a href="https:\/\/t\.me\/s\/mediachan\/702"[^>]*><img src="https:\/\/cdn4\.telesco\.pe\/file\/sticker\.webp\?token=t" alt="Sticker"[^>]*><\/a>/.test(a702?.content || ''), 'static stickers embed from the data-webp url the placeholder hides');
  ok(a702?.enclosures[0].url === 'https://cdn4.telesco.pe/file/sticker.webp?token=t' && a702.enclosures[0].type === 'image/thumbnail', 'the sticker doubles as the row thumbnail');
  const a703 = media23.find((a) => a.link === 'https://t.me/s/mediachan/703');
  ok(/<video autoplay loop muted playsinline preload="metadata" poster="https:\/\/cdn4\.telesco\.pe\/file\/vsthumb\.webp\?token=t" src="https:\/\/cdn4\.telesco\.pe\/file\/vsticker\.webm\?token=t"><\/video>/.test(a703?.content || ''), 'video stickers embed as an autoplaying loop with the webp poster');
  const a704 = media23.find((a) => a.link === 'https://t.me/s/mediachan/704');
  ok(a704?.title === 'Voice message (1:23)' && /<audio controls preload="none" src="https:\/\/cdn4\.telesco\.pe\/file\/voice\.ogg\?token=t"><\/audio>/.test(a704?.content || ''), 'voice messages embed the native audio player with a duration title');
  const a705 = media23.find((a) => a.link === 'https://t.me/s/mediachan/705');
  ok(a705?.title === 'a round hello' && /<video controls preload="metadata" src="https:\/\/cdn4\.telesco\.pe\/file\/round\.mp4\?token=t"><\/video>/.test(a705?.content || ''), 'round video messages embed as videos next to their caption');
  const a706 = media23.find((a) => a.link === 'https://t.me/s/mediachan/706');
  ok(a706?.title === 'HashCalc_Gooyban.apk' && /<a href="https:\/\/t\.me\/mediachan\/706"[^>]*>HashCalc_Gooyban\.apk<\/a> — 9\.1 MB/.test(a706?.content || ''), 'documents render as a named card with size, linked to the post');
  const a707 = media23.find((a) => a.link === 'https://t.me/s/mediachan/707');
  ok(a707?.title === "Linux finally gets one of Microsoft's most useful Windows utilities", `a preview-only message titles itself from the preview (${a707?.title})`);
  ok(/<a href="https:\/\/howtogeek\.com\/sysinternals-linux-arrival"/.test(a707?.content || ''), 'the preview is a clickable block to the shared page');
  ok(a707?.content.includes('Sysinternals just went cross-platform.'), 'the preview description lands in the body');
  ok(a707?.content.includes('https://cdn4.telesco.pe/file/lp.jpg'), 'the preview image embeds in the body');
  ok(/View on Telegram/.test(a707?.content || ''), 'the post link still closes the body');
  const a708 = media23.find((a) => a.link === 'https://t.me/s/mediachan/708');
  ok(a708?.title === 'read this: sysinternals on linux', 'text over a preview titles from the first line');
  ok(a708?.content.includes('How-To Geek'), 'a text-plus-preview message carries the site attribution too');
}
console.log('run 24: a fresh telegram instance syncs the whole latest month and marks that as the start');
{
  const TG = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 60, fullTextDefault: false },
    feeds: [
      { id: 'tgmedia', url: 'https://t.me/mediachan' },
      { id: 'tgmonth', url: 'https://t.me/monthchan' },
      { id: 'tgtight', url: 'https://t.me/monthtight', freshMaxPages: 2 },
    ],
  }, null, 2));
  await new Promise((r) => setTimeout(r, 1100));
  const req24 = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const tgFeedX = (id) => JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds', `${id}.json`), 'utf8')).articles;
  const idsOf = (arts) => arts.map((a) => Number(/(\d+)$/.exec(a.link)[1]));
  const month24 = tgFeedX('tgmonth');
  const ids24 = idsOf(month24);
  ok(month24.length === 33, `the first run stores the whole 31-day month plus the last page's two stragglers (${month24.length})`);
  ok(Array.from({ length: 31 }, (_, i) => 500 - i).every((n) => ids24.includes(n)), 'every message of the latest month is stored in the very first run');
  ok(Math.min(...ids24) === 468, `the walk stopped at the 31-day month cutoff, not the 60-day retention (deepest id ${Math.min(...ids24)})`);
  ok(tgRequests.monthchan === 11, `11 pages of three walk exactly one month (${tgRequests.monthchan} request(s))`);
  const idx24 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idx24.feeds.tgmonth.status.tgMonthDone === true && !idx24.feeds.tgmonth.status.tgGaps, 'the completed month sync is marked — that mark IS the start');
  ok(/initial month sync done, marked as the start/.test(out), 'the run log names the mark');
  const tight24 = tgFeedX('tgtight');
  const tids24 = idsOf(tight24);
  ok(tight24.length === 12 && Math.max(...tids24) === 500 && Math.min(...tids24) === 489, `a freshMaxPages=2 feed syncs 12 of the month in its first run (${tight24.length})`);
  ok(tgRequests.monthtight === 4, `fresh walk (2 pages) + month-gap walk (2 pages) (${tgRequests.monthtight} request(s))`);
  const tstatus24 = idx24.feeds.tgtight.status;
  ok(tstatus24.tgMonthDone !== true && tstatus24.tgBacklog === true && (tstatus24.tgGaps || []).length === 1 && tstatus24.tgGaps[0].floor === 0 && tstatus24.tgGaps[0].ceil === 489, `the unfinished month tail persists as gap {floor:0, ceil:489} (${JSON.stringify(tstatus24.tgGaps)})`);
  ok(/initial month sync still healing/.test(out), 'the run log names the healing state');
  ok(/raise "freshMaxPages" \(now 2\)/.test(out), 'the healing note names the fresh-sync budget knob, not maxPages');
  ok(tgRequests.mediachan === req24.mediachan + 1, `a month-synced feed costs exactly one page per run (${tgRequests.mediachan - req24.mediachan})`);

  console.log('run 25: the marked start holds — new posts land, healing continues');
  tgMonthNew = true;
  await new Promise((r) => setTimeout(r, 1100));
  const req25 = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const month25 = tgFeedX('tgmonth');
  ok(month25.length === 34 && month25.some((a) => a.link === 'https://t.me/s/monthchan/501'), 'a new post above the mark lands');
  ok(tgRequests.monthchan === req25.monthchan + 1, `a month-synced feed stays a one-page walk (${tgRequests.monthchan - req25.monthchan} request(s))`);
  const idx25 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idx25.feeds.tgmonth.status.tgMonthDone === true, 'the mark survives incremental runs');
  const tight25 = tgFeedX('tgtight');
  const tstatus25 = idx25.feeds.tgtight.status;
  ok(tight25.length === 18, `the healing walk stores the next six messages (${tight25.length})`);
  ok((tstatus25.tgGaps || []).length === 1 && tstatus25.tgGaps[0].ceil === 483, `the gap tail shrinks to {floor:0, ceil:483} (${JSON.stringify(tstatus25.tgGaps)})`);
  ok(tstatus25.tgMonthDone !== true, 'the mark only lands once the whole month is covered');
  ok(tgRequests.monthtight === req25.monthtight + 3, `fresh walk (1) + healing walk (2) pages (${tgRequests.monthtight - req25.monthtight} request(s))`);

  console.log('run 26: healing grinds on — the gap keeps shrinking');
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const idx26 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(tgFeedX('tgtight').length === 24, `six more healed (${tgFeedX('tgtight').length})`);
  ok(idx26.feeds.tgtight.status.tgGaps[0].ceil === 477, `gap shrinks to {0,477} (${JSON.stringify(idx26.feeds.tgtight.status.tgGaps)})`);

  console.log('run 27: healing grinds on — one tail left');
  await new Promise((r) => setTimeout(r, 1100));
  out = await run({ GHRSS_TG_BASE: TG });
  const idx27 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(tgFeedX('tgtight').length === 30, `six more healed (${tgFeedX('tgtight').length})`);
  ok(idx27.feeds.tgtight.status.tgGaps[0].ceil === 471, `gap shrinks to {0,471} (${JSON.stringify(idx27.feeds.tgtight.status.tgGaps)})`);

  console.log('run 28: the month heals to the cutoff — the mark lands');
  await new Promise((r) => setTimeout(r, 1100));
  const req28 = { ...tgRequests };
  out = await run({ GHRSS_TG_BASE: TG });
  const tight28 = tgFeedX('tgtight');
  const tids28 = idsOf(tight28);
  const idx28 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(tight28.length === 33 && Array.from({ length: 31 }, (_, i) => 500 - i).every((n) => tids28.includes(n)), `the healed feed matches the full month (${tight28.length})`);
  ok(Math.min(...tids28) === 468, 'the healing walk stopped at the same 31-day cutoff — nothing older than the month start was fetched');
  ok(!idx28.feeds.tgtight.status.tgGaps && idx28.feeds.tgtight.status.tgMonthDone === true && idx28.feeds.tgtight.status.tgBacklog === false, 'gap list empty, mark landed, backlog clear');
  ok(tgRequests.monthtight === req28.monthtight + 2, `fresh walk (1) + final healing page (1) (${tgRequests.monthtight - req28.monthtight} request(s))`);
  tgMonthNew = null;
}
console.log('run 29: YouTube feeds ride their own spaced lane — no burst, retry on throttle, breaker after three');
{
  const YT_BASE = `http://127.0.0.1:${port}/feeds`;
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [
      { id: 'yt-demo', title: 'YT Demo', url: `${YT_BASE}/videos.xml?channel_id=DEMOA` },
      { id: 'yt-retry', title: 'YT Retry', url: `${YT_BASE}/videos.xml?channel_id=RETRY1` },
      { id: 'yt-hf1', title: 'YT Hard One', url: `${YT_BASE}/videos.xml?channel_id=HFONE` },
      { id: 'yt-hf2', title: 'YT Hard Two', url: `${YT_BASE}/videos.xml?channel_id=HFTWO` },
      { id: 'yt-hf3', title: 'YT Hard Three', url: `${YT_BASE}/videos.xml?channel_id=HFTHREE` },
      { id: 'yt-after', title: 'YT After Breaker', url: `${YT_BASE}/videos.xml?channel_id=AFTER1` },
      { id: 'yt-plain-thumb', title: 'Plain Thumb Feed', url: `http://127.0.0.1:${port}/thumbfeed.xml` },
      { id: 'yt-pool-mate', title: 'Pool Mate', url: `http://127.0.0.1:${port}/feed2.xml` },
    ],
  }, null, 2));
  out = await run({ GHRSS_YT_BASE: YT_BASE, GHRSS_YT_THROTTLE_MS: '120', GHRSS_YT_RETRY_DELAYS: '60,90' });
  ok(ytBurstViolations === 0, `YouTube requests never arrive in a burst — the parallel pool no longer hammers them (${ytBurstViolations} violation(s))`);
  ok(ytHits.DEMOA === 1, `a healthy channel fetches in exactly one spaced request (${ytHits.DEMOA || 0})`);
  const idx29 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  const demoFeed = idx29.feeds['yt-demo'];
  ok(demoFeed.status.ok === true && demoFeed.status.error === null, 'the demo YouTube feed is green');
  ok(demoFeed.count === 2, `both videos stored (${demoFeed.count})`);
  ok(demoFeed.site === 'https://www.youtube.com/channel/UCDEMOA', `the channel link becomes the site (${demoFeed.site})`);
  const retryFeed = idx29.feeds['yt-retry'];
  ok(retryFeed.status.ok === true && ytHits.RETRY1 === 2, `a throttled first attempt heals on retry (${ytHits.RETRY1 || 0} hit(s))`);
  for (const [fid, cid] of [['yt-hf1', 'HFONE'], ['yt-hf2', 'HFTWO'], ['yt-hf3', 'HFTHREE']]) {
    const f = idx29.feeds[fid];
    ok(f.status.ok === false && f.status.error === 'HTTP 404' && f.status.consecutiveFailures === 1, `${fid} fails clean after burning the retry budget`);
    ok(ytHits[cid] === 3, `${fid} burned exactly 3 attempts (1 + 2 retries) (${ytHits[cid] || 0})`);
  }
  const afterFeed = idx29.feeds['yt-after'];
  ok(afterFeed.status.ok === false && afterFeed.status.error === 'HTTP 404', 'the channel after the breaker fails too (YouTube was down hard this run)');
  ok(ytHits.AFTER1 === 1, `three straight throttle-failures disarm retries for the rest of the run — one attempt only (${ytHits.AFTER1 || 0})`);
  const plainFeed = idx29.feeds['yt-plain-thumb'];
  ok(plainFeed.status.ok === true && plainFeed.count === 1, 'the plain thumb-carrying feed fetches normally in the pool');
  ok(plainFeed.image === null, `thumbnail-derived icons are a YouTube-feed thing only (${plainFeed.image})`);
  const poolMate = idx29.feeds['yt-pool-mate'];
  ok(poolMate.status.ok === true && poolMate.image === 'https://example.test/two.png', 'non-YouTube feeds keep their channel image untouched');
  const plainArts = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/feeds/yt-plain-thumb.json'), 'utf8')).articles;
  ok(plainArts[0]?.enclosures?.some((e) => e.url === 'https://plain.test/thumb-1.jpg' && e.type === 'image/thumbnail'), 'item thumbnails still ride along as enclosures for any feed');
}
console.log('run 30: YouTube feeds icon from the channel avatar — never a video thumbnail');
{
  const YT_BASE = `http://127.0.0.1:${port}/feeds`;
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [
      { id: 'av1', title: 'Avatar One', url: `${YT_BASE}/videos.xml?channel_id=AVONE` },
      { id: 'av2', title: 'Avatar Two', url: `${YT_BASE}/videos.xml?channel_id=AVTWO` },
      { id: 'av-nopage', title: 'No Page', url: `${YT_BASE}/videos.xml?channel_id=AVNOPAGE` },
      { id: 'av-shorts', title: 'Shorts-Led', url: `${YT_BASE}/videos.xml?channel_id=AVSHORTS` },
      { id: 'av-playlist', title: 'Playlist Feed', url: `${YT_BASE}/videos.xml?playlist_id=AVPLAY` },
      { id: 'av-big', title: 'Avatar Big', url: `${YT_BASE}/videos.xml?channel_id=AVBIG` },
    ],
  }, null, 2));
  out = await run({ GHRSS_YT_BASE: YT_BASE, GHRSS_YT_THROTTLE_MS: '120', GHRSS_YT_RETRY_DELAYS: '60,90' });
  const idx30 = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idx30.feeds.av1.image === 'https://yt3.googleusercontent.com/yti/AAA/av1=s96-c-k-c0x00ffffff-no-rj', `the channel avatar becomes the icon, downscaled to 96px (${idx30.feeds.av1.image})`);
  ok(idx30.feeds.av2.image === 'https://yt3.googleusercontent.com/yti/BBB/av2=s96-c-k-c0x00ffffff-no-rj', `attribute order in the page meta does not matter (${idx30.feeds.av2.image})`);
  ok(idx30.feeds['av-nopage'].image === null && idx30.feeds['av-nopage'].status.ok === true, `a channel page that 404s leaves the feed healthy and iconless — the reader falls back to the classic YouTube logo (${idx30.feeds['av-nopage'].image})`);
  ok(idx30.feeds['av-shorts'].image === 'https://yt3.googleusercontent.com/yti/CCC/shorts=s96-c-k-c0x00ffffff-no-rj', `a shorts-led channel still gets its real avatar, never a video thumbnail (${idx30.feeds['av-shorts'].image})`);
  ok(idx30.feeds['av-playlist'].image === null, `playlist feeds never scrape a playlist thumbnail as the icon (${idx30.feeds['av-playlist'].image})`);
  ok(idx30.feeds['av-big'].image === 'https://yt3.googleusercontent.com/yti/BIG/avbig=s96-c-k-c0x00ffffff-no-rj', `the avatar is found even buried ~900 KB deep in a real-sized channel page — YouTube serves ~1.1 MB pages with og:image far past any small scan window (${idx30.feeds['av-big'].image})`);
  ok(ytPageHits.UCBIG === 1, `the big page was fetched exactly once (${ytPageHits.UCBIG || 0})`);
  ok(!Object.values(idx30.feeds).some((f) => /i\d?\.ytimg\.com\/vi\//.test(String(f?.image))), 'no feed anywhere carries a video-thumbnail icon');
  ok(ytPageHits.UCAV1 === 1 && ytPageHits.UCAV2 === 1, `one channel-page fetch per iconless feed (${ytPageHits.UCAV1 || 0}/${ytPageHits.UCAV2 || 0})`);
  ok(!ytPageHits.UCAVDEAD, `no channel-page fetch for feeds that failed their own fetch (${ytPageHits.UCAVDEAD || 0})`);
}
console.log('run 31: deployed thumbnail icons heal to avatars — even on a 304, and cached avatars never refetch');
{
  const YT_BASE = `http://127.0.0.1:${port}/feeds`;
  const idxPath = path.join(SANDBOX, 'data/index.json');
  const idxSeed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  idxSeed.feeds.av1.image = 'https://i1.ytimg.com/vi/LEGACY/mqdefault.jpg';
  fs.writeFileSync(idxPath, JSON.stringify(idxSeed));
  const before31 = { ...ytPageHits };
  out = await run({ GHRSS_YT_BASE: YT_BASE, GHRSS_YT_THROTTLE_MS: '120', GHRSS_YT_RETRY_DELAYS: '60,90' });
  const idx31 = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  ok(new RegExp('\\[av1\\] not modified').test(out), 'the feed itself answered 304 — the icon heals without refetching the feed');
  ok(idx31.feeds.av1.image === 'https://yt3.googleusercontent.com/yti/AAA/av1=s96-c-k-c0x00ffffff-no-rj', `a legacy video-thumbnail icon heals to the channel avatar on a not-modified run (${idx31.feeds.av1.image})`);
  ok(idx31.feeds.av1.status.ok === true, 'the healing 304 run stays green');
  ok((ytPageHits.UCAV1 || 0) === (before31.UCAV1 || 0) + 1, `the heal fetched the channel page exactly once (${(ytPageHits.UCAV1 || 0) - (before31.UCAV1 || 0)})`);
  ok((ytPageHits.UCAV2 || 0) === (before31.UCAV2 || 0), `an already-good avatar is never refetched (${ytPageHits.UCAV2} total)`);
}
console.log('run 32: a dead YouTube channel drops its legacy thumbnail without paying for a page fetch');
{
  const YT_BASE = `http://127.0.0.1:${port}/feeds`;
  const idxPath = path.join(SANDBOX, 'data/index.json');
  const idxSeed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  idxSeed.feeds['av-dead'] = {
    ...(idxSeed.feeds['av-dead'] || { title: 'Dead One', site: 'https://www.youtube.com/channel/UCAVDEAD', xml: `${YT_BASE}/videos.xml?channel_id=AVDEAD`, folder: null, folders: [], count: 0, newest: null, oldest: null }),
    image: 'https://i2.ytimg.com/vi/OLDDEAD/mqdefault.jpg',
  };
  fs.writeFileSync(idxPath, JSON.stringify(idxSeed));
  fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [
      { id: 'av-dead', title: 'Dead One', url: `${YT_BASE}/videos.xml?channel_id=AVDEAD` },
    ],
  }, null, 2));
  out = await run({ GHRSS_YT_BASE: YT_BASE, GHRSS_YT_THROTTLE_MS: '120', GHRSS_YT_RETRY_DELAYS: '60,90' });
  const idx32 = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  ok(idx32.feeds['av-dead'].status.ok === false, 'the dead channel fails its own fetch');
  ok(idx32.feeds['av-dead'].image === null, `its legacy thumbnail icon is stripped, not kept (${idx32.feeds['av-dead'].image})`);
  ok(!ytPageHits.UCAVDEAD, `a failing feed never pays for a channel-page fetch (${ytPageHits.UCAVDEAD || 0})`);
}
console.log('run 33: HN caps filter the STORED set too — re-received scores heal in place, absent stories purge, incomplete windows never purge');
{
  const hnFile = path.join(SANDBOX, 'data/feeds/hackernews.json');
  const hnNowSec = Math.floor(now / 1000);
  const HN_BASE = `http://127.0.0.1:${port}/api/v1`;
  const { pathToFileURL } = await import('node:url');
  const hnMod = await import(pathToFileURL(path.join(ROOT, 'scripts/hackernews.mjs')).href);
  let hnStories = [];
  let hnForceSplit = false;
  let hnFailOlderHalf = false;
  const hnReqs = [];
  const hnStats = { requests: 0, fails: 0 };
  const hnHitOf = (s) => ({ objectID: s.oid, title: s.title, url: `https://example.test/hn/${s.oid}`, author: `author${s.oid}`, points: s.points, num_comments: s.comments, created_at: new Date((hnNowSec - s.ageSec) * 1000).toISOString(), story_text: `<p>Body of ${s.title}</p>` });
  const hnSeedStories = () => [
    { oid: 9001, points: 300, comments: 45, title: 'HN Story One', ageSec: 2 * 3600 },
    { oid: 9002, points: 150, comments: 12, title: 'HN Story Two', ageSec: 25 * 86400 },
    { oid: 9003, points: 50, comments: 3, title: 'HN Story Three', ageSec: 3600 },
  ];
  const seedArt = (s) => hnMod.hnHitToArticle(hnHitOf(s), { now });
  const hnConfig = (minPoints) => fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [{ type: 'hackernews', title: 'HN Test', minPoints }],
  }, null, 2));
  hnRoutes = (req, res) => {
    const u = new URL(req.url, 'http://hn.algolia.com');
    if (!/\/search(_by_date)?$/.test(u.pathname)) return false;
    hnStats.requests++;
    const nf = decodeURIComponent(u.searchParams.get('numericFilters') || '');
    const fromSec = Number(nf.match(/created_at_i>(\d+)/)?.[1] || 0);
    const toSec = Number(nf.match(/created_at_i<=(\d+)/)?.[1] || 0);
    const minP = Number(nf.match(/points>=(\d+)/)?.[1] || 0);
    const minC = Number(nf.match(/num_comments>=(\d+)/)?.[1] || 0);
    hnReqs.push(nf);
    if (hnFailOlderHalf && toSec > 0) { hnStats.fails++; res.writeHead(500); res.end(); return true; }
    const isRoot = !toSec && hnNowSec - fromSec > 25 * 86400;
    const pool = hnStories.filter((s) => {
      const created = hnNowSec - s.ageSec;
      return created > fromSec && (!toSec || created <= toSec) && (!minP || s.points >= minP) && (!minC || s.comments >= minC);
    });
    let page = pool;
    let nbHits = pool.length;
    if (hnForceSplit && isRoot) {
      const halfFloor = Math.floor((fromSec + hnNowSec) / 2);
      page = pool.filter((s) => hnNowSec - s.ageSec > halfFloor);
      nbHits = Math.max(pool.length, 3);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ hits: page.map(hnHitOf), nbHits }));
    return true;
  };
  const hnReset = () => { hnReqs.length = 0; hnStats.requests = 0; hnStats.fails = 0; };
  const hnRead = () => JSON.parse(fs.readFileSync(hnFile, 'utf8'));

  hnConfig(100);
  hnStories = hnSeedStories();
  hnForceSplit = false; hnFailOlderHalf = false;
  hnReset();
  out = await run({ GHRSS_HN_BASE: HN_BASE });
  const hnA = hnRead();
  const hnA1 = hnA.articles.find((a) => a.hnId === '9001');
  const hnA2 = hnA.articles.find((a) => a.hnId === '9002');
  ok(hnA.articles.length === 2, `cold run stores the two stories clearing the cap (${hnA.articles.length})`);
  ok(!hnA.articles.some((a) => a.hnId === '9003'), 'the 50-point story is excluded server-side, never stored');
  ok(hnA1.points === 300 && hnA1.comments === 45, 'stored stories carry a stats snapshot (points/comments) for later retro-filtering');
  ok(hnReqs.length === 1 && hnReqs[0].includes('points>=100') && hnReqs[0].includes('created_at_i>'), 'the cap rides numericFilters over the retention window');
  const idxA = JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8'));
  ok(idxA.feeds.hackernews.count === 2 && idxA.feeds.hackernews.status.ok === true, 'the index summarizes the stored set under the derived id');

  hnStories = hnSeedStories();
  hnStories[0].points = 320;
  hnStories[1].points = 50;
  hnStories[2].points = 50;
  hnReset();
  out = await run({ GHRSS_HN_BASE: HN_BASE });
  const hnB = hnRead();
  const hnB1 = hnB.articles.find((a) => a.hnId === '9001');
  ok(hnB.articles.length === 1, 'the collapsed story is gone — absent from a complete window it purges from storage');
  ok(!!hnB1 && hnB1.id === hnA1.id, 'the surviving story keeps its id');
  ok(hnB1.points === 320 && hnB1.content.includes('320 points'), `the re-received copy reflects the updated score (${hnB1.points} points)`);
  ok(/retro-dropped 1 stored stories/.test(out), 'the log names the retro drop');

  hnConfig(400);
  hnReset();
  out = await run({ GHRSS_HN_BASE: HN_BASE });
  const hnC = hnRead();
  ok(hnC.articles.length === 0, `raising the cap to 400 empties stored stories retroactively (${hnC.articles.length})`);
  ok(/retro-dropped 1 stored stories/.test(out), 'the retro cap filter dropped the stored 320-point story');

  hnConfig(100);
  hnStories = hnSeedStories();
  hnForceSplit = true; hnFailOlderHalf = true;
  fs.writeFileSync(hnFile, JSON.stringify({ articles: hnSeedStories().filter((s) => s.oid !== 9003).map(seedArt) }));
  hnReset();
  out = await run({ GHRSS_HN_BASE: HN_BASE });
  const hnD = hnRead();
  const hnD2 = hnD.articles.find((a) => a.hnId === '9002');
  ok(hnStats.fails === 1, 'the older half of the split window failed — coverage is incomplete');
  ok(hnD.articles.length === 2, 'an incomplete window never purges: the absent story waits for the healing run');
  ok(!!hnD2 && hnD2.content.includes('150 points'), 'the story missing from the partial window stays stored');
  ok(!/retro-dropped/.test(out), 'nothing retro-dropped — both stories clear the cap');
  ok(hnD.articles.find((a) => a.hnId === '9001').id === hnA1.id, 'the re-received story heals in place under its id');

  hnConfig(400);
  hnReset();
  out = await run({ GHRSS_HN_BASE: HN_BASE });
  const hnE = hnRead();
  ok(hnStats.fails === 1, 'the window is incomplete again — the absence purge cannot fire');
  ok(hnE.articles.length === 0, 'the retro cap filter alone empties storage even on an incomplete window');
  ok(/retro-dropped 2 stored stories/.test(out), 'both stored stories are named as retro-dropped');

  hnConfig(100);
  hnStories = hnSeedStories();
  hnForceSplit = false; hnFailOlderHalf = false;
  hnReset();
  out = await run({ GHRSS_HN_BASE: HN_BASE });
  const hnF = hnRead();
  const hnF1 = hnF.articles.find((a) => a.hnId === '9001');
  const hnF2 = hnF.articles.find((a) => a.hnId === '9002');
  ok(hnF.articles.length === 2, 'caps back to 100 with a complete window — both stories return');
  ok(hnF1.id === hnA1.id && hnF2.id === hnA2.id, 'ids are hnId-keyed: stories keep their identity across purge/refetch cycles');
}
console.log('run 34: Google News — resolve redirect links to the publisher, cache, dedupe token rotation, fail open, opt-in only');
{
  const GN_BASE = gnBase();
  const gnFile = path.join(SANDBOX, 'data/feeds/gnews.json');
  const readGn = () => JSON.parse(fs.readFileSync(gnFile, 'utf8')).articles;
  const targets = {
    one: 'https://news.example.com/2026/12/story-one',
    two: 'https://blog.example.org/posts/story-two',
    three: 'https://example.net/tech/story-three',
    fail: 'https://daily.example.com/story-fail',
  };
  const gnConfig = (resolve) => fs.writeFileSync(path.join(SANDBOX, 'config.json'), JSON.stringify({
    settings: { retentionDays: 30, fullTextDefault: false },
    feeds: [{ id: 'gnews', title: 'Google News Test', url: `${GN_BASE}/rss/search?q=news`, ...(resolve ? { resolveGoogleNews: true } : {}) }],
  }, null, 2));
  gnItems = [
    { token: 'GN1', title: 'Publisher story one', target: targets.one, mins: 5 },
    { token: 'GN2', title: 'Publisher story two', target: targets.two, mins: 15 },
    { token: 'GN3', title: 'Publisher story three', target: targets.three, mins: 40 },
  ];
  gnPageHits = 0; gnBatchHits = 0; gnFailTokens = new Set(); gnFlaky = new Map(); gnBatchFailures = 0;
  gnConfig(true);

  out = await run({ GHRSS_GN_BASE: GN_BASE });
  const gnA = readGn();
  ok(gnA.length === 3, `cold run stores all three stories (${gnA.length})`);
  ok(gnA.every((a) => a.link === targets.one || a.link === targets.two || a.link === targets.three), 'every stored link is the direct publisher URL, not the Google redirect');
  ok(!gnA.some((a) => a.link.includes(GN_BASE)), 'no stored link still points at Google');
  ok(gnPageHits === 3 && gnBatchHits === 1, `three page reads + one batched decode (${gnPageHits}/${gnBatchHits})`);
  ok(/\[gnews\] resolved 3\/3 Google News link\(s\)/.test(out), 'the log names the resolved links');
  ok(JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8')).feeds.gnews.status.ok === true, 'the feed stays green');

  const pagesBefore = gnPageHits;
  out = await run({ GHRSS_GN_BASE: GN_BASE });
  const gnB = readGn();
  ok(gnB.length === 3 && gnB.every((a) => a.link === targets.one || a.link === targets.two || a.link === targets.three), 'a second run keeps every link direct');
  ok(gnPageHits === pagesBefore, `cached direct links cost zero extra page reads (${gnPageHits - pagesBefore})`);

  gnItems[0] = { ...gnItems[0], token: 'GN1B', mins: 1 };
  const pagesBeforeRotate = gnPageHits;
  out = await run({ GHRSS_GN_BASE: GN_BASE });
  const gnC = readGn();
  ok(gnC.length === 3, `a rotated Google token still yields three stories, not four (${gnC.length})`);
  ok(gnC.filter((a) => a.link === targets.one).length === 1, 'the rotated token collapses onto the same direct publisher URL');
  ok(gnPageHits === pagesBeforeRotate + 1, `only the new token pays for a page read (${gnPageHits - pagesBeforeRotate})`);

  gnItems.push({ token: 'GNFAIL', title: 'Unresolvable story', target: targets.fail, mins: 20 });
  gnFailTokens.add('GNFAIL');
  out = await run({ GHRSS_GN_BASE: GN_BASE });
  const gnD = readGn();
  const failed = gnD.find((a) => a.title === 'Unresolvable story');
  ok(gnD.length === 4, `the feed still ingests the unresolvable story (${gnD.length})`);
  ok(!!failed && failed.link.startsWith(`${GN_BASE}/articles/GNFAIL`), 'a failed decode fails open: the Google redirect link is kept');
  ok(/\[gnews\] resolved 0\/1 Google News link\(s\)/.test(out), 'the log reports the failure instead of hiding it');
  ok(JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8')).feeds.gnews.status.ok === true, 'a decode failure never fails the feed');

  gnFailTokens = new Set();
  const pagesBeforeHeal = gnPageHits;
  out = await run({ GHRSS_GN_BASE: GN_BASE });
  const gnE = readGn();
  const healed = gnE.find((a) => a.title === 'Unresolvable story');
  ok(!!healed && healed.link === targets.fail, 'the next run retries and heals the redirect to the direct link');
  ok(gnPageHits === pagesBeforeHeal + 1, `the retry costs exactly one page read (${gnPageHits - pagesBeforeHeal})`);

  const pagesBeforeReset = gnPageHits;
  out = await run({ GHRSS_GN_BASE: GN_BASE, GHRSS_RESET_GOOGLE_NEWS: '1' });
  const gnF = readGn();
  ok(/\[gnews\] RESET: dropping 4 stored article/.test(out), 'the Google News reset names the dropped store');
  ok(gnF.length === 4 && gnF.every((a) => a.link === targets.one || a.link === targets.two || a.link === targets.three || a.link === targets.fail), 'the reset re-scrapes and re-resolves every link');
  ok(gnPageHits === pagesBeforeReset + 4, `the reset re-reads all four articles (${gnPageHits - pagesBeforeReset})`);

  const pagesBeforeOff = gnPageHits;
  gnConfig(false);
  out = await run({ GHRSS_GN_BASE: GN_BASE, GHRSS_RESET_GOOGLE_NEWS: '1' });
  const gnG = readGn();
  ok(gnG.length === 4 && gnG.every((a) => a.link.startsWith(`${GN_BASE}/articles/`)), 'without resolveGoogleNews the redirect links are left untouched (opt-in)');
  ok(gnPageHits === pagesBeforeOff, `the disabled flag spends zero resolver requests (${gnPageHits - pagesBeforeOff})`);

  gnConfig(true);
  gnItems = [
    { token: 'GNRETRY', title: 'Flaky page story', target: targets.one, mins: 3 },
    { token: 'GNBATCH', title: 'Flaky decode story', target: targets.two, mins: 4 },
  ];
  gnFailTokens = new Set();
  gnFlaky = new Map([['GNRETRY', 2]]);
  gnBatchFailures = 1;
  const pagesBeforeFlaky = gnPageHits;
  const batchBeforeFlaky = gnBatchHits;
  out = await run({ GHRSS_GN_BASE: GN_BASE, GHRSS_RESET_GOOGLE_NEWS: '1' });
  const gnH = readGn();
  ok(gnH.length === 2 && gnH.every((a) => a.link === targets.one || a.link === targets.two), 'transient page and decode failures still resolve every link');
  ok(/\[gnews\] resolved 2\/2 Google News link\(s\)/.test(out), 'the retried run reports full resolution');
  ok(gnPageHits === pagesBeforeFlaky + 4, `two failed page reads are retried until the third succeeds (${gnPageHits - pagesBeforeFlaky})`);
  ok(gnBatchHits === batchBeforeFlaky + 2, `a failed batched decode is retried once (${gnBatchHits - batchBeforeFlaky})`);
  ok(JSON.parse(fs.readFileSync(path.join(SANDBOX, 'data/index.json'), 'utf8')).feeds.gnews.status.ok === true, 'transient resolver failures never fail the feed');
}

console.log('Google News decoder (unit)');
{
  const { pathToFileURL } = await import('node:url');
  const gn = await import(pathToFileURL(path.join(ROOT, 'scripts/googlenews.mjs')).href);
  ok(gn.isGoogleNewsLink('https://news.google.com/rss/articles/CBMiABC?oc=5'), 'a Google News RSS token link is recognized');
  ok(!gn.isGoogleNewsLink('https://example.com/feed.xml'), 'a direct feed link is not mistaken for Google News');
  ok(gn.googleNewsToken('https://news.google.com/rss/articles/CBMiABC?oc=5') === 'CBMiABC', 'the article token is extracted from the link');
  const page = gn.parseGoogleNewsPage('<c-wiz data-n-a-sg="SIG" data-n-a-ts="1796380081"></c-wiz>');
  ok(page?.sg === 'SIG' && page?.ts === 1796380081, 'the page decoder reads the signature and timestamp');
  ok(gn.parseGoogleNewsPage('<c-wiz></c-wiz>') === null, 'a page without decode params is rejected');
  const decoded = gn.parseGoogleNewsDecodeResponse(')]}\'\n\n[["wrb.fr","Fbv4je","[\\"garturlres\\",\\"https://example.com/article-x\\",1]",null,null,null,""],["di",38]]');
  ok(decoded.length === 1 && decoded[0] === 'https://example.com/article-x', 'the batchexecute response decodes to the target URL');
  const failed = gn.parseGoogleNewsDecodeResponse(')]}\'\n\n[["wrb.fr","Fbv4je",null,null,null,[3],""]]');
  ok(failed.length === 1 && failed[0] === null, 'a null RPC payload stays aligned as an unresolved slot');
  ok(gn.parseGoogleNewsDecodeResponse('not json').length === 0, 'garbage responses yield no resolutions');
}

console.log('id-migration matchers (unit)');
{
  const { pathToFileURL } = await import('node:url');
  const { channelKeyOf, findPrevIdFor } = await import(pathToFileURL(path.join(ROOT, 'scripts/fetch.mjs')).href);
  ok(channelKeyOf('https://www.youtube.com/feeds/videos.xml?channel_id=UCAbC') === 'ucabc', 'channelKeyOf extracts a lowercase channel id');
  ok(channelKeyOf('https://example.com/feed.xml') === null, 'non-YouTube urls have no channel key');
  const fakePrev = {
    'yt-ucabc': { site: 'https://www.youtube.com/channel/UCAbC', xml: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCAbC' },
    'old-xml': { site: '', xml: 'https://example.com/feed.xml' },
    'unrelated': { site: 'https://other.test', xml: 'https://other.test/rss' },
  };
  ok(findPrevIdFor({ url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCAbC' }, fakePrev) === 'yt-ucabc', 'a YouTube feed matches its predecessor via the channel id in the old site URL');
  ok(findPrevIdFor({ url: 'https://example.com/feed.xml' }, fakePrev) === 'old-xml', 'an exact xml match adopts too');
  ok(findPrevIdFor({ url: 'https://nowhere.test/x' }, fakePrev) === null, 'no false adoptions');
  ok(findPrevIdFor({ url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCXYZ' }, fakePrev) === null, 'a different channel never adopts');
}
server2.close();
fs.rmSync(SANDBOX, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);