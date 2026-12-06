# Production-hardening changelog

## Telegram video/GIF classification + reply text (user-reported; two atomic parser fixes)

### 1. A blurred preview layer is not a GIF

The linked post (`#article/f21cd79fc58c1a62`, `t.me/s/gentoomemes/22204`) rendered as a silent autoplaying loop titled **GIF**, although the media file carries an AAC audio stream. Root cause measured against live `t.me/s/` markup: the parser treated the `blured` class on `.tgme_widget_message_video_player` as Telegram's GIF marker. `blured` is only a blurred backdrop layer and ordinary videos get it too. A true Telegram GIF is a single `<video autoplay loop muted>` element with no audio; videos expose neither `autoplay` nor `loop` on their playable element. The parser now derives `gif` from those attributes. True animations keep their autoplaying loop; videos render in the native player with controls and a duration title. The fallback for a player with only a thumbnail (no playable `<video>`) is now always a video, never a GIF.

| Verify |
|---|
| `npm run test:ui` → parser fixtures use real GIF markup (single `autoplay loop muted` video) and add a blurred-video fixture with a muted backdrop layer plus a normal video: the GIF stays `gif: true` / titled `GIF` / autoplaying, while the blurred video is `gif: false`, titled `Video (0:31)`, and embeds once with `controls`, no `autoplay`. |
| `npm run test:e2e` → run 23 media zoo adds message 709 (blurred video preview): it is stored as `Video (0:31)` with one controlled `<video>`; message 701 (true GIF) still stores as `GIF` with one silent autoplaying loop and its poster. |
| Live markup: `t.me/s/gentoomemes/22204`, `/22812`, `/22815` now parse as `gif: false` with `controls` and no `autoplay`; a true GIF on `t.me/s/memes` still parses as `gif: true`, titled `GIF`, with `autoplay`. |

### 2. A reply article uses the reply's text, not the quoted message

`textHtml` used `querySelector('.tgme_widget_message_text')`. A reply renders its quoted block first as `.tgme_widget_message_text.js-message_reply_text`, before the message's own `.tgme_widget_message_text.js-message_text`, so the article title and body became the replied-to text. The selector now excludes `.js-message_reply_text`. Media-only replies still fall back to the media title as before, and the existing token-media sweep re-parses and overwrites stored messages by id, so already-published articles heal on the next sweep without a reset.

| Verify |
|---|
| `npm run test:ui` → parser fixture 96 carries a quoted block plus its own text: `textHtml`, title, and content contain the reply text and never the quoted text. |
| Live markup: `t.me/s/localhost_ir/5120` now titles `این بازی که عالی بود رو حالت دسکتاپ باز کنید` (the reply) instead of the quoted `با سه جمله پرامپت ...`. |
| Full suite after both fixes: `npm test` → ui 640, characterization 34, security 18, static 54, chaos 5, e2e 355 — **1,106 passed / 0 failed**. |

---

## Scope navigation returns to the top (user-requested)

Clicking a folder, feed, or the Newsfeed row after scrolling the list far down used to leave the list at the old offset, so the new scope opened mid-feed. The sidebar click handler now resets the list's scroll to the top after rendering the new scope. Re-renders that are not navigation (background refresh, read-state sync, storage events) still preserve the reading position, and the resolver/sort paths are untouched.

| Verify |
|---|
| `npm run test:ui` → new "scope navigation starts the list at the top" block: the list is scrolled to 640, then clicking a folder, a feed, and the all-news row each pins `#list.scrollTop` to 0; a storage-triggered re-render at 260 keeps 260. Full suite green (635 + 34 + 54 + 5 + 353, 0 failures). |

---

## Google News direct links (user-requested; opt-in per feed, publisher-agnostic)

Google News RSS only publishes `news.google.com/rss/articles/<token>` redirect links. The target URL is not in the redirect response or the article HTML; it is returned by Google's internal `batchexecute` decode endpoint after reading a per-article signature/timestamp from the page. The fetcher now performs that lookup only for feeds that opt in with `resolveGoogleNews: true`, and follows whatever publisher URL Google encoded — there is no publisher-specific branch.

| Change | Verify |
|---|---|
| **`resolveGoogleNews` per-feed flag.** New `scripts/googlenews.mjs` reads each Google News article page, batches the decode calls (50 per request, concurrency 4, 20 s timeouts, 2 MiB page cap), validates the returned URL as `http(s)`, and stores the publisher link in place of the redirect. Each page is retried up to three times and a failed batched decode once; whatever is still unresolved after that gets a second low-concurrency pass after 400 ms, so a transient Google/CDN hiccup does not leave redirect links behind. Resolved links are the cache: the next run sees a direct previous link under the same stable article id and skips the lookup, so only new articles pay for a page read. A post-merge pass heals legacy stored redirect links outside the current feed window; two different Google tokens that resolve to the same publisher URL collapse to one article (the newer copy wins). Any lookup/page failure keeps that article's Google redirect link and never fails the feed. | `npm run test:e2e` → run 34 (+27): cold run resolves 3/3 with 3 page reads + 1 batched decode, a second run costs zero lookups, a rotated token resolves once and still yields 3 articles (not 4), a 500 page keeps the redirect link while the feed stays green and the next run heals it, reset re-resolves all 4, a feed without the flag spends zero resolver requests, and two failing page reads plus one failed decode still end in 2/2 resolved (4 page reads, 2 decode posts). Decoder unit tests (+8) pin the page/response parser and garbage handling. Live probe against the 100-item LocalLLaMA feed: **100/100 resolved in 22.1 s**, zero `news.google.com` links stored. |
| **Reset path.** `GHRSS_RESET_GOOGLE_NEWS=1` wipes the stored Google News feed(s) and re-resolves every link; the workflow gains a `reset_google_news` boolean dispatch input (default off, so scheduled and push runs never reset). | e2e run 34 reset assertions; Actions tab shows the separate input. |

**Risk note:** the decoder depends on Google's undocumented `batchexecute` endpoint. It is isolated to this opt-in path and fails open (redirect links are kept), so a Google change degrades link quality without breaking ingestion.

---

## Day-based relative ages + cache-first boot (user-reported; two atomic changes, suite green after each)

The user asked for two things: article ages should read in **days** (`8d`, `14d`, `30d`, `45d`) instead of `1w`/`2w`/`1mo`, and the reader should load faster without changing behavior.

| Change | Verify |
|---|---|
| **Relative ages are day counts until one year.** `relTime` no longer has week or month buckets: under 24 h it still uses `m`/`h`, then every age below 365 days is `Math.floor(seconds / 86400) + 'd'` (so `8d`, `30d`, `60d`, `364d`); a year or more still falls back to the localized date. The mark-as-unread window copy follows the same rule: the slider scale is `1 day / 7 days / 14 days / 30 days`, and the `7`-day toast label is `7 days` instead of `a week`. | `npm run test:ui` → new section boots 8/14/30/45-day fixtures and pins each row's `.time` to `8d`/`14d`/`30d`/`45d`; the existing mark-window test now expects `Marked 3 articles from 7 days ago as unread`. Real Firefox headless against the published 3,924-article dataset rendered 60-day-old rows as `60d`. |
| **Boot starts all three reads together and paints from the HTTP cache, then revalidates.** `boot()` fires `config.json`, `data/index.json`, and the consolidated feed payload in parallel instead of config → index → payload. The first paint uses `cache: 'default'` for index and the consolidated payload (GitHub Pages sets `max-age=600`), so a warm load renders without waiting for revalidation; immediately after boot, `refresh(false)` re-reads `data/index.json` with `cache: 'no-cache'` and, when `generatedAt` changed, reloads the consolidated payload fresh and re-renders. `refresh()` is now in-flight-deduped (manual clicks coalesce: five rapid clicks during a run trigger exactly one follow-up sync instead of five queued runs). A failed/offline background revalidation leaves the cached view intact. | `npm run test:ui` → new cache section records request modes and proves: the consolidated request starts **before** `config.json` resolves (parallel boot), the first index read is `default`, the background read is `no-cache`, a changed index triggers exactly one fresh consolidated load, and the fresh row replaces the cached one; a new assertion fires five manual refreshes in one tick and counts exactly two index reads (the running sync plus one coalesced follow-up). Measured on a jsdom harness (4,000 articles / 40 feeds; 120 ms config, 120 ms index, 600 ms consolidated): cold boot **1018.5 ms → 754.8 ms (−25.9%)**, warm boot **255.5 ms → 136.4 ms (−46.6%)**. Real Firefox headless with the live 3,924-article payload: 134 ms cold, 120 ms warm on localhost (150-row first paint + full badge). |

**Rejected after measurement:** pruning image enclosures that are already embedded in `content` cut 0.46 MB of raw JSON but only **~0.01 MB** of the gzipped wire payload (gzip already deduplicates the repeated URLs), so it was reverted rather than shipped as complexity without a network win. Replacing per-feed `sort` with a linear min/max scan measured within noise (0.7–1.7 ms either way), so the existing code stayed.

**Verify:** `npm ci && npm test` — ui 630, characterization 34, static 52, chaos 5, e2e 318, security green; `npm test` exits 0.

---

## Retro cap filtering for Hacker News + per-block RTL in the reader (user-reported; two atomic commits, each landing green, plus the published-data reset)

The user's reports: *"rtl/ltr isn't working properly for non-english"* (Persian text sits flush-left inside `#article_pane`) and *"updating old dup news pages if it is any new/modified, you will get it"* — the HN feed's `minPoints 250 / minComments 140` had only ever shaped what **Algolia** returned; every story saved under earlier, looser caps stayed in the published data until it aged out, and a re-received story only updated its score by luck of the merge order. Recon measured both: the fetcher's stored-set merge (`byId` over `keepRetained()`) already lets fresh copies win by id — what was missing was any re-check of the **stored** set against the live caps, and any notion of "this story is gone from a fully covered window". `issues.md`'s Telegram media row is out of scope here.

| Commit | Change | Verify |
|---|---|---|
| `a794116` | **HN caps govern the stored set too.** `hnHitToArticle` now stores `hnId` (the Algolia objectID) plus a `points`/`comments` stats snapshot on every story — ids stay objectID-keyed, so identity is unchanged. Every run re-checks the stored set with `hnPassesThresholds` (conservative: a legacy story without the snapshot is kept, never guessed at); a story re-received with a new score overwrites its stored copy in place under the same id, so updated points/summaries land; and when the window came back **fully covered** (`hnFetchAllPages` now reports `complete` = no truncation AND no failed sub-range — a partial window heals next run instead of dropping stories it never saw), a stored in-window story whose `hnId` never came back is purged: score collapse now removes the story instead of leaving a zombie. The same retro filter runs on the failure path (what is kept still respects the caps; no absence purge on a failed fetch — there are no hits to be absent from); the disabled path stays frozen by intent. The log line names the retro drops, and `GHRSS_HN_BASE` mirrors the other env test seams. | `npm run test:e2e` → run 33 (+21) on a faked Algolia: cold cap filter (the 50-point story never stored, caps pinned into `numericFilters`), score collapse purges while the survivor heals to 320 points under its old id, raising the cap to 400 empties stored stories **retroactively**, an incomplete window (failed older half) **never** purges the absent story, raised cap + incomplete window still retro-filters (proving the two mechanisms are independent), and a full cycle returns both stories under their original ids. Suite after this commit: e2e 278 (257 + 21), everything else unchanged — `npm test` exits 0. `CONFIGURATION.md` documents the stored-set semantics. |
| `569e7af` | **Per-block `dir=auto` in the reader pane.** Every text block — the title, each sub line (feed/author/date), the body container, and each `p`/`div`/`li`/heading/`blockquote`/`pre`/`figcaption`/`dt`/`dd`/`td`/`th` inside it — gets `dir=auto` after sanitize, so the browser's bidi algorithm resolves **per block**: a Persian paragraph flows right-to-left, an English one inside the same article stays left-to-right, and mixed articles no longer resolve as one blob. List items resolve per item while `ul`/`ol` keep the LTR marker rail, and the attachments block keeps its flex layout untouched. `styles.css` mirrors the blockquote accent bar with a `:dir(rtl)` rule (resolves `dir=auto`, unlike an attribute selector). | `npm run test:ui` (+10) → the RTL section boots a Persian fixture: `dir=auto` lands on title/sub/body/paragraphs/blockquote/`li`, survives sanitize while `style`/`class` stay stripped, `ul` and the attachments block stay untagged, and an English article resolves unchanged LTR. `npm run test:static` (+1) pins the `:dir(rtl)` rule. |
| `6865aed` (gh-pages) | **The published HN store is emptied once — a cold start.** `data/feeds/hackernews.json` → `{"articles":[]}`, the index entry zeroes `count`/`newest`/`oldest`, and the 1,364 stories leave `all-feeds.json` (6,033 → 4,669) with the `.gz` transport copy regenerated byte-identical (gzip level 9). Necessary alongside `a794116`: the conservative retro filter **keeps** legacy stories it can't judge, so the published set needed the reset — after it, the next hourly run repopulates the store from scratch and every story lands with its `hnId` + stats snapshot, putting the caps in charge of the set from day one. | `git show 6865aed --stat` on gh-pages; the reset script mirrors `fetch.mjs`'s serialization exactly (compact JSON, `gzipSync` level 9) and asserts the gz decompresses to the plain file byte-for-byte; the next Action run rebuilds the feed fresh. |

**Verify:** `npm ci && npm test` — final state: **998 ✓ / 0 ✗** across ui 617, characterization 34, security 18, static 46, chaos 5, e2e 278.

---

## User pass: sidebar scroll bug, Telegram reset mechanism, 8 sources removed (user-reported; three atomic commits, each landing green)

### 1. Opening a folder grows the page instead of scrolling the sidebar

Measured root cause, not guessed: `#wrapper` is a grid with `height: 100vh/100dvh` but declared **no row track**, so its single implicit `auto` row sized to the sidebar's content. With all folders collapsed the tree fit the viewport; opening one (Telegram alone was 20 feeds) pushed the tree past the viewport and the row grew with it — `#tree_pane`'s `height: 100%` resolved against the content-sized grid item, so `.nav-panel`'s `overflow-y: auto` never engaged and the whole document scrolled. Reproduced and verified in **real Chromium** (playwright headless shell 159, synthetic 35-feed folder) against the pre-fix and post-fix builds — the user's failure report was the stale deployed site (the commits had not been pushed), not a wrong fix.

| Change | Verify |
|---|---|
| `dcf62c5` | `#wrapper` gains `grid-template-rows: minmax(0, 1fr)` — the row is now exactly the viewport height regardless of tree content, the pane keeps its definite height, and the nav panel is the scroll container. | Real Chromium A/B: pre-fix, expanding the folder grows the document 800→1439 px at 1280 px and 1100 px viewports, the nav is unscrollable (1390 px in 1390 px) and a wheel over the sidebar scrolls the page (scrollY moves, nav scrollTop stays 0); post-fix, the document stays 800/844 px at 1280/1100/390 px, the nav scrolls internally (1390 px in 751 px, wheel reaches scrollTop 500), collapse restores, the reader opens with the page still fitting, zero local 4xx and zero app console errors (the only 4xx is the external favicon service refusing the synthetic domains — the app's letter-tile fallback covers that path). 20/20 checks pass post-fix; 390 px (off-canvas fixed drawer) was never affected. `npm run test:static` → sidebar-layout section (+3 pins). |

### 2. Telegram reset for expired media tokens

Stored Telegram articles carry tokened `cdn*.telesco.pe` media URLs that die within hours (measured in the earlier media pass: same URL → fresh `206 video/mp4`, hours-old → `404`/error page). Steady-state walks only re-scrape the newest pages, so the stored pile keeps dead photos/videos forever; the reader already degrades them to "Media unavailable" links, but the user asked for a real reset.

| Change | Verify |
|---|---|
| `5200a62` | New supported reset path: `GHRSS_RESET_TELEGRAM=1` makes the fetcher drop every stored Telegram message and re-scrape cold — the fresh month walk (`freshMaxPages`, default 200 pages ≈ whole month) recovers the last ~31 days per channel with fresh media tokens. Message-keyed ids mean read state, kept-unread flags, and deep links survive the reset. Adoption of old feed files is suppressed during a reset so nothing resurrects. The workflow exposes a `reset_telegram` boolean dispatch input (default **off** — scheduled and push runs never reset) that sets the env var. | `npm run test:e2e` → run 16b (+7): stored cache wiped and re-scraped (6 messages), exact fresh-walk page counts (demochan +3, burstchan +4 — not the 1-page overlap stop), out-of-window message stays out, ids unchanged, the run after a reset is a normal incremental one-page walk, `npm run test:static` (+3: dispatch input exists, boolean default off, fetch step honors it). **To run it: Actions → Fetch feeds & publish → Run workflow → check "Telegram reset".** Messages older than ~31 days are not recoverable by a reset — that history is gone once the tokens die. |

### 3. Eight sources removed

`gooyban`, `DASGeek`, `Destination Linux`, `NixCon`, `TestingCatalog`, `APPXA`, `MiRZaM`, `ErfJab` — `config.json` 81 → 73 feeds. The fetcher already purges feed data for feeds absent from config (`data/feeds/<id>.json` unlinked, `index.json` rebuilt from current config), so the deployed sidebar drops them on the next run with no extra steps. The user's follow-up "their feed still appears" was the stale deployed data — nothing had been pushed; the purge itself is long-pinned.

| Change | Verify |
|---|---|
| `41d176b` | Eight feed entries removed; every remaining folder reference still resolves. | `npm run test:static` → config-shape section green; grep confirms none of the eight remain; the Action's next run logs `[<id>] removed from config - purged feed data` per removed feed. |

**Verify the whole pass:** `npm ci && npm test` — ui 607, char 34, static 51, chaos 5, e2e 264, sec — all green, `npm test` exits 0.

---

## issues.md pass: RTL/LTR, dead Telegram media, stale duplicate pages, media-typed previews (user-reported; one atomic change per issue, suite green after each)

Verified against production data and live `t.me` responses before touching anything.

### 1. RTL/LTR for non-English content (issue: "rtl/ltr isn't working properly for non-english")

Persian/Arabic channels (`azadi_az_inja_migzare`, `localhost_ir`, `ThMahiar`, …) rendered forced-LTR: no direction handling existed anywhere in the UI.

| Change | Verify |
|---|---|
| `dir="auto"` on `.row-title`, `.reader-title` and `.reader-body`; the reader's sanitizer now stamps `dir="auto"` on every block element that lacks one (`p`, `li`, `blockquote`, headings, `td/th`, `dd/dt`, `pre`) so each paragraph self-orients — mixed English-in-Persian paragraphs keep their own direction. | jsdom harness: Persian row + reader render `dir="auto"`; full suite green (ui 607 ✓). |

### 2. Telegram picture/media not displaying (issue: "telegram picture/media not displaying")

Root cause measured, not guessed: `t.me` preview CDN URLs (`cdn*.telesco.pe/...`) embed **short-lived tokens**. The same video URL returns `206 video/mp4` fresh from the page and `200 text/html` (an error page) from data fetched hours earlier; old photos return `404`. Stored articles can't re-token (static site, no CORS on t.me), so media dies with age. The reader already degraded video/audio failures to "open on Telegram" links — but **images had no failure path at all**: dead photos, sticker webp, webpage previews and video posters left broken-image artifacts.

| Change | Verify |
|---|---|
| `upgradeEmbeds` now attaches a one-shot error fallback to every reader-body image: a failed image (photo, sticker, webpage preview, video poster, or the poster img the video fallback spawns) is replaced by a styled "Media unavailable — open the original post" link to the post, never a broken icon. New `.media-missing` style. | jsdom harness renders the reader with an expiring-token URL; the fallback link replaces the img (video/audio fallbacks were already covered and now compose with it). Full suite green. |

### 3. Old duplicate news pages never updated/removed (issue: "updating old dup news pages if it is any new/modified")

Confirmed in live published data: `hackernews` stores the same link twice under different ids (HN reposts the same story, e.g. `anthropic.com/claude-fable-and-mythos-5-2` ×2, Apple newsroom `/in/` vs bare URL ×2). The merge deduped by `id` only — never by link — so reposts and guid/link drift left the old copy as a permanent duplicate page.

| Change | Verify |
|---|---|
| New `mergeArticles()` (exported) applies the id-merge (fresh walk wins, unchanged) plus a link-level dedupe keeping the newest article per unique http(s) link (ties → the fresh walk, so media tokens re-freshen). Applied to the Telegram, HN and generic feed merges; 4chan (rebuild-from-catalog, unique thread links) untouched. Articles without an http link pass through. | Next fetch run collapses all historical link-dups in one pass (the dedupe runs over `prev + fresh`). Full suite green (e2e 257 ✓). |

### 4. Complete previews: scrape media types (user follow-up: "scrape to see video/image/sticker/... type; using that, the preview would be complete")

Previews only surfaced for posts with a literal `<img>`: video posts (poster only), voice, document and poll messages got no preview marker at all.

| Change | Verify |
|---|---|
| The fetcher now scrapes and tags each article with a `media` kinds array: Telegram messages get authoritative kinds (`photo`, `video`, `sticker`, `voice`, `document`, `webpage`, `poll`) from the parser; every other feed gets generic kinds scraped from enclosures/content (`photo`/`video`/`audio`). The list row then (a) picks a thumbnail from the first `<video poster>` too — video posts now preview their frame — and (b) shows the scraped kinds as a badge row (`🎞 🎙 📄 …`) next to the feed name, so voice/document/poll posts are identified without a thumbnail. Reader remains unchanged. | jsdom harness: video post → row thumb from poster + `video` badge; voice post → `voice` badge; live `t.me/s/vidyamemes` walk → `['photo']`, `['video']`+poster, `['webpage']` as expected. Full suite green. |

**Verify:** `npm ci && npm test` — all suites exit 0 (ui 607, e2e 257, characterization 34, static 45, security, chaos 5).

---

## Avatar scrape window: scan what YouTube actually serves (production-verified follow-up to the frontend load pass; one atomic commit)

The frontend load pass shipped `3fb2733` and the Action deployed it 3 minutes later — yet the live `data/index.json` came back with **all 60 YouTube feeds healthy but iconless** (`image: null`, `status.ok: true`). Measured against the real site, not guessed:

- The deployed run **did** execute the new code (fix landed 16:23:11Z, data generated 16:24:34Z, deployed 16:26:46Z) and **did** fetch every channel page — `ytChannelAvatar`'s `res.text()` succeeded — but the og:image hunt ran on `(await res.text()).slice(0, 262144)`: **the first 256 KB only**.
- A real channel page (`youtube.com/channel/UC…`, fetched with the fetcher's own UA from a clean network) is **1,105,097–1,120,891 bytes**, and `og:image` sits at byte **828,303–835,581** — about 75% in, with just **2 of 91** `<meta>` tags inside the first 256 KB. The page was downloaded whole, the tag was thrown away by the scan window, and every feed resolved iconless. The e2e fakes were tiny pages, so the suite stayed green while production failed — a classic test-realism gap, now closed by a real-sized fake.

| Commit | Change | Verify |
|---|---|---|
| `19c8fbf` | **The scan window is `YT_PAGE_SCAN_MAX = 4 MiB`** — ~3.6× the largest observed real page (1.12 MB), still a bounded guard on the regex input. `res.text()` already materializes the full body, so the wire cost is unchanged; only the discarded region shrinks to zero. | `npm run test:e2e` → run 30 (+2): a new `UCBIG` channel serves a **real-sized ~0.9 MB page with `og:image` buried ~900 KB in** — reproduced the production failure first (avatar `null`, page fetched once), then the avatar resolves and downscales to `=s96-…`, one page fetch, and every neighboring avatar behavior stays green. Full suite: **965 ✓ / 0 ✗** across ui 607, e2e 257 (+2), characterization 34, security 18, static 44, chaos 5 — `npm test` exits 0. |

**Verify:** `npm ci && npm test`

**Live healing:** on the Action's next run every iconless YouTube feed pays its one cached-in-meta page fetch and keeps the avatar (the downscaled `=s96` URL was verified to serve a 5,611-byte JPEG over the live CDN). Feeds whose channel pages genuinely die stay iconless and ride the reader's classic-YouTube-logo fallback — never a video thumbnail, in any state.

---

## Frontend load pass: gzipped transport + real channel avatars (user-reported; three atomic commits, each landing green)

The user's report: *"the frontend is very slow loading, used to be blazing fast… now, it is like stuck, or one by one, or slow"* and *"youtube thumbnail as pfp is [bad]. i want either the original yt icon or fetching the channel icon itself. not video thumbnail as icon."* Recon over the whole source (Phase 0) found both root causes measured, not guessed:

- **The transport cliff.** The reader is a single-file design (`88b98cb`): `data/all-feeds.json` loads everything at once — that *was* the blazing speed. The file has since legitimately grown to **8,808,348 bytes** (5,312 articles / 81 feeds — the Telegram month-start backfill plus 60 healed YouTube feeds), and GitHub Pages serves it **with no content-encoding** (verified live: `curl -I` shows no compression, `max-age=600`). The reader's `fetchJson` ran every request on a **10 s abort timer**; on a typical connection 8.8 MB takes longer than that, the fetch aborts, and the app silently falls into its per-feed fallback — **81 files, 6 at a time, re-rendering every 250 ms**. That trickle is exactly "stuck, or one by one, or slow". Same feeds as before; four times the bytes.
- **The icon.** `76e61e1` (previous pass) synthesized `image` from the newest video's `media:thumbnail` — a video thumbnail as the channel's face — and `feedMetaFor`'s `prevMeta.image` fallback made it sticky forever.

| Commit | Change | Verify |
|---|---|---|
| `ec8b5df` | **The consolidated payload ships pre-compressed.** `fetch.mjs` now writes `data/all-feeds.json.gz` (gzip level 9) beside the plain file: **8,808,348 → 1,846,831 bytes on the wire (−79%)**, verified against the real deployed payload. The plain file stays for non-browser consumers and the fallback path. | `npm run test:e2e` → run 1 (+3): the .gz exists, is real gzip, and decompresses to the byte-identical JSON |
| `0df16fd` | **The reader rides the gz artifact.** `fetchJsonGz` fetches `all-feeds.json.gz` and inflates it with `DecompressionStream` (Chrome 80+/Safari 16.4+/Firefox 113+); a 404, a corrupt stream, an abort, or a browser without the API falls back to the plain file. The consolidated fetch gets its own **45 s budget (`RSS_CONSOLIDATED_TIMEOUT_MS`, overridable) shared between the gz attempt and the plain retry** — no more 10 s cliff, and no 90 s double-wait on a dead network either. `loadConsolidatedIntoState` is now **single-flight** (boot and a hash-triggered scope load share one fetch). And the **sidebar paints from `index.json` the moment it arrives** — tree, folder badges, "Loading articles…" state and the "Updated Xm ago" footer — instead of staring at a blank shell for the whole payload. | `npm run test:ui` → transport/paint sections (+13): gz preferred (plain never touched), 404-gz and corrupt-gz fall through, tree paints while the payload streams, exactly one consolidated fetch per boot; the stalled-network and refresh-fallback suites unchanged-green (the env knob `RSS_FETCH_TIMEOUT_MS` now caps the consolidated fetch too) |
| `3fb2733` | **YouTube feeds icon from the channel avatar — never a video thumbnail.** `newestItemThumb` is deleted; `ytHealIcon` scrapes the channel page's `og:image` (yt3 CDN) and rewrites `=s900-…` to **`=s96-…`** for a favicon-sized download. The avatar **caches in feed meta** (an iconless feed costs one extra throttled page fetch, once); legacy `i*.ytimg.com/vi/` thumbnail icons **heal on successful fetches and on 304 runs** (the feed itself is not re-fetched), and are **stripped for free on failed ones** — a hard-throttled run never pays for 60 channel pages. Playlist feeds never scrape (their og:image *is* a video thumbnail); dead pages and playlists leave the feed iconless, where the reader's existing fallback (`4304f97`) shows **the classic YouTube logo**. Rides the YouTube lane's spacing. | `npm run test:e2e` → runs 30–32 (+10): avatar + downscale, meta attribute order tolerated, 404-page → healthy + iconless, shorts-led channel gets the avatar not a thumb, playlists skip, **no feed anywhere carries a thumbnail icon**, one page-fetch per iconless feed / zero for failed ones, legacy thumbnail heals on a 304, cached avatars never refetched |

**Suite:** ui 594→**607** (+13), e2e 242→**255** (+13: 3 transport + 10 avatar), characterization 34, security 18, static 44, chaos 5 — **909 assertions, all green** (`npm test` exits 0).

**Verify the whole pass:**
```sh
npm ci && npm test
```

The deployed site heals on the Action's next run: the artifact set gains `all-feeds.json.gz` (the reader picks it up immediately — transition-safe via the plain fallback), and every YouTube feed with a legacy thumbnail or empty image fetches its real channel avatar once, then caches. Nothing to reconfigure.

---

## YouTube reliability & icons pass (user-requested; three atomic commits, each landing green)

The user's report: *"youtube icons aren't coming when github action did get the youtube feed."* The deployed `data/index.json` told the whole story — 58 of 59 YouTube feeds carried `site: ""`, `image: null`, `lastSuccess: null`, error `HTTP 404` (two feeds `HTTP 500`), with exactly one green feed in the same run: the shared 5-worker pool hammered 59 `videos.xml` requests in a burst, YouTube's feeds endpoint throttles bursts with bare 404/429/500s, and there was no retry — so every YouTube feed failed identically on every Action run, keeping their meta empty and the reader on letter tiles. Reproduced in e2e before the fix: a fake YouTube server that 404s any request arriving inside a 60 ms window saw **5 burst violations with one lucky survivor** from the pool — production's exact signature (56×404 + 2×500 + 1×200).

| Commit | Change | Verify |
|---|---|---|
| `18c1be8` | **YouTube feeds ride their own spaced lane.** They leave the parallel pool into a serialized chain like 4chan/telegram, spaced `YT_THROTTLE_MS` (default 1100 ms) between requests; a throttled status (404/429/500/503) retries with backoff (2.5 s, 7 s); **three straight feeds that burn the full retry budget disarm retries for the rest of the run** so a hard-throttled runner IP cannot blow the job's 15-minute clock (the next hourly run re-arms; a success resets the strike count). Test seams: `GHRSS_YT_BASE` (treat local fake-server feeds as YouTube), `GHRSS_YT_THROTTLE_MS`, `GHRSS_YT_RETRY_DELAYS`. | `npm run test:e2e` → run 29 (+14): zero burst violations (was 5), healthy channel = exactly 1 request, first-attempt-404 heals on retry (2 hits), hard-fails burn exactly 3 attempts, the channel after three strikes gets exactly 1 |
| `76e61e1` | **A YouTube feed icons itself from its newest video thumbnail.** YouTube's Atom feed carries no channel image/logo, so the icon feature (`65e831a`) never lit up for YouTube. The feed now derives `image` from the newest item's `media:thumbnail` (`i*.ytimg.com/vi/<id>/hqdefault.jpg` — real per-channel art, zero extra requests): newest **by published date** (not list position), dropped shorts never become the icon, thumbnail-less channels stay iconless rather than inventing a placeholder. The value sticks in stored meta, so the deployed never-succeeded feeds heal on their next green fetch. The shorts filter now keys on the same `isYouTubeLike` detector the lane uses (production-identical; the e2e fake server can now exercise shorts). | `npm run test:e2e` → run 30 (+6): heal-on-next-fetch, date-based pick with newest-last ordering, no-thumb degradation, shorts skipped for icon and articles |
| `4304f97` | **A feed with no site yet falls back to its xml host for the favicon.** `faviconHtml` only tried `site`, so the 58 never-succeeded feeds (empty site) rendered bare letter tiles even mid-outage; now `site → xml` for the favicon-service host, and a feed with neither keeps the tile. | `npm run test:ui` → the xml-host fallback section (+3); count pins shifted by the new fixture article (19→20 sub-day, 21→22 30-day, 15→16 folder rows, 2→3 folder feeds) |

**Live verification (real fetches, not fixtures):** two full production runs against the real config — **80 feeds, 0 failures each** (~65 s; the YouTube lane's 59 spaced requests dominate, by design). After the first run: **59/59 YouTube feeds green, site populated, `image` derived** (spot check: AI Explained → `i1.ytimg.com/vi/0Kw6_DTZPrY/hqdefault.jpg`); all values persisted across the second run. Real-Chromium walk on the fetched data: 59/59 tree items carry the ytimg icon (the visible ones fully loaded, 0 broken, 0 degradation tiles, rows too), 19/19 telegram avatars unchanged, folders tile as before, Hacker News unchanged (no site/xml — pre-existing).

**Deployed verification:** the push itself triggered the workflow (push: `branches: [main]`), and the run it launched healed production — the live `data/index.json` went from 58 broken YouTube feeds to **59/59 ok, 59/59 site, 59/59 icon, zero errors**, with the reader fallback live in the deployed `app.js`.

**Also pinned this pass (test-only):** the fetch workflow's push trigger must name `main` in a bracket list (`static` 43→44). The pin's first catch was itself: every read of the trigger line rendered as `branches: ain]` — a display-layer artifact that swallows the `[m` bytes (they read as an ANSI reset); the pin refused to fail, and `od -c` proved the file has always said `[main]`. The pin stays: it would have caught real corruption of exactly this shape.

**Verify the whole pass:**
```sh
npm ci && npm test
```

The deployed site heals itself on the Action's next hourly run: the lane fetches all 59 YouTube feeds green, populating `site` + `image` per feed (retained stale articles merge by id, read state untouched) — no data surgery needed.

---

Baseline: `main @ d3682d6`. Every change below landed as one atomic commit with the full test suite green before and after. The suite grew from 414 assertions (401 UI + 13 e2e) to **559** across four suites: `test:ui` (behavior contract), `test:char` (known-behavior pins), `test:sec` (client boundary security), `test:e2e` (fetcher end-to-end).

Run everything with `npm test`.

---

## Feature: Telegram channel scraping (user-requested)

Baseline `main @ 468246b`. Three atomic commits; the suite grew by **93 assertions** (`test:ui` 495→555, `test:e2e` 102→135) with `test:static` repaired to green (one pre-existing red pin), everything else unchanged — `npm test` exits 0 from a clean install.

| Commit | Change | Verify |
|---|---|---|
| `3464bce` | **Pre-existing red test repaired (found during the pass, not caused by it).** The static cron pin demanded exactly `0 * * * *`, but the workflow had moved to `23 * * * *` (minute 23, still hourly) without breaking the "every hour" app/README copy — the pin asserted the wrong thing. It now asserts the hourly cadence (`M * * * *`) so any non-hourly schedule still fails the suite until the copy follows. | `npm run test:static` (32→33 green at that tree) |
| `d2d401c` | Lockfile hygiene: `package-lock.json` still pinned the pre-bump `engines >=22`; synced to package.json's range. | `npm ci` |
| `d025cd0` | **Telegram channels are now a native feed kind.** A `t.me/<channel>` (or `telegram.me`/`telegram.dog`) URL in `config.json` is auto-detected — or be explicit with `type: "telegram"` + `channel` — and the fetcher scrapes the channel's public web preview (`t.me/s/<channel>`, no bot token, no account): **every public message becomes an article** (text with links/emoji, first line as the title; media-only messages title themselves `Photo` / `Photo album (n)` / `Video (0:21)`), **photos and albums are embedded in the body and carried as enclosures** (first photo = row thumbnail, rest = attachment strip), video poster frames + durations are stored (tokened video URLs expire within hours, so they're linked, never embedded), link previews/forwards/signatures render into the body. Pagination walks `?before=` pages until it catches up with stored messages (message-id watermark), reaches the retention horizon, or hits a `maxPages` budget (default 12 ≈ 240 messages/hour/channel) — bursts beyond that continue on the next run, so a hundred posts a day still land one by one; an idle channel costs exactly one request. Requests are throttled ~1/s across all channels in their own serialized chain (like 4chan), a mid-walk failure soft-stops and keeps the fresh first page, and a private/missing/preview-disabled channel flags the feed (`NO_POSTS`) while retaining stored messages. Article ids are message-keyed (`sha1(tg\|channel/id)`), so read state, deep links, and author edits (re-scraped while on the newest page) never rekey. New `scripts/telegram.mjs` mirrors the 4chan/HN module pattern (pure, testable transforms; `GHRSS_TG_BASE` env override for the e2e fake server). Config gains the `telegram-channels` folder with the 19 requested channels. | `npm run test:ui` → the Telegram section (parser, mapper, pagination, throttle-free walker unit pins); `npm run test:e2e` → runs 15–16 (fake t.me server: cold multi-page walk, album/video enclosures, 12-message burst fully captured, maxPages budget, missing-channel NO_POSTS, new+edited messages with stable ids, overlap stop proven by request counts, dead-network failure keeps retained) |
| `0cfbf50` | **Too-big videos no longer degrade to contentless stubs** (found by a live audit of all 19 channels' newest pages, 3 of 365 messages). When the web preview refuses to inline a video ("Media is too big"), the player renders without a `<video>` element — the poster frame and duration are still in the DOM but the parser only scanned for `<video>` tags, so the article fell back to `Message #<id>` with no image. `tgParsePage` now also reads `.tgme_widget_message_video_player` blocks that contain no `<video>`: they yield the same shape as inline videos (`src: null`), so the message titles `Video (1:05)`, carries the poster as the row-thumbnail enclosure, and embeds it in the body. Messages where the preview renders nothing at all ("Please open Telegram to view this post" — paid/restricted media) still land as `Message #<id>` stubs with the post link: nothing extractable exists in that markup. e2e grew 135→138 (a `bigchan` fixture mirroring the real "Media is too big" markup). | `npm run test:e2e` → run 15 (`bigchan`: duration title, poster enclosure, body embed); live spot-check `t.me/gentoomemes/22579` → `Video (1:05)` with poster |

**Live validation (not just fixtures):** all 19 configured channels pulled through the real pipeline — 2 437 messages stored, 1 596 carrying photo enclosures, 0 failures; cold walk 147 s (throttle-bound, 12-page budget hit on the 6 highest-volume channels with the `raise "maxPages"` hint logged), second run 21 s at exactly one request per channel (overlap stop). RTL Persian titles, emoji-only titles, og-image avatars, and `origTitle` renames all verified against production markup.

**Verify the whole pass:**
```sh
npm ci && npm test
```

---

## Follow-up pass (user-requested; seven atomic commits, each landing green)

| Commit | Change | Verify |
|---|---|---|
| `dc74928` | **The article column tracks the pane — everything inside resizes with it.** `.reader` had `width:auto` + `margin:0 auto` inside the column-flex slot: auto cross-axis margins cancel stretch, so the column shrink-wrapped to its content's intrinsic width — the YouTube iframe's default 300px (reproduced in Chromium: column 352px inside a 753px pane; facade articles landed at the thumbnail's natural 480px). Text articles masked it (paragraph max-content clamps to available width). Fixes: `.reader` `width:100%` (the 870px cap + centering stay), `#article_pane` min-width 320→0 (a px floor clips narrow windows instead of letting them shrink), and `.reader-body table` scrolls inside the column (a wide table previously stretched the pane to 1292px with a horizontal scrollbar dragging the video along). | Chromium drag/resize walk: iframe 701px @ pane 753, 290 @ 342, 648 @ 700 (mobile); table article `scrollWidth === clientWidth` at every stop. `npm run test:static` → the reader-layout section (+5 pins) |
| `666419c` | **Telegram permalinks open the `t.me/s/` web preview** (the channel feed anchored at the message) instead of the bare `t.me/<id>` interstitial; the feed's derived site link too. The stored-message watermark regex accepts both link forms, so feeds scraped before the change still catch up. | `npm run test:e2e` → runs 15–16 (`/s/` on every link + the derived site); `npm run test:ui` → the parser permalink pin |
| `7d6dd8f` | **Telegram videos embed in the native browser player** (`<video controls preload=metadata poster>` carrying the tokened src). Tokens expire within hours; when one does, the reader swaps the dead player for the linked poster (scoped strictly to telesco.pe srcs — plain mp4 articles keep the browser's own error UI). Verified live: the tokened url HEADs as `video/mp4 200`. | `npm run test:ui` → the telegram video section (+7: native render, safe fallback, non-telegram untouched); `npm run test:e2e` → the native-embed contract; live route-abort walk: dead video → full-width linked poster |
| `80b90e7` | **A budget-stopped walk heals its backlog on later runs.** The watermark already guaranteed every message newer than the newest stored one lands, but a walk that ended on the page budget (a cold start on a high-volume channel) left the messages below the first-run floor permanently unscraped — later runs stopped at the overlap and never walked deeper. Now a budget stop flags the feed (`status.tgBacklog`); the next run does the fresh catch-up walk as usual, then resumes at `?before=<oldest stored id>` and chews another `maxPages` of backlog per run until it reaches the start of history or the retention horizon (a failed backlog walk keeps the flag). Messages dedupe by channel/id across the two walks. Live: vidyamemes healed 93 messages to the retention horizon in one run (flag cleared); gentoomemes +221 and s_for_smark +234 (still walking, next runs continue). | `npm run test:e2e` → run 16 heal block (6 of 9 stored → all 9 in exactly 2 extra requests, flag clears; the failure path keeps it); `npm run test:ui` → the `startBefore` walker unit (+2) |
| `65e831a` | **Feed images become the icons** — telegram channel avatars (og:image) and YouTube channel art now show in the sidebar tree and article rows (`faviconHtml` ignored `meta.image` entirely; every feed showed the generic t.me favicon). Feeds without an image keep the favicon service; a broken avatar degrades to the initial-letter tile via the existing delegated error handler. One less favicon-service request per imaged feed. Live: 19/19 telegram items render their avatar. | `npm run test:ui` → the feed-images section (+4); live Chromium sidebar walk |
| `1e7026f` | **Native videos fill the reading column** — a `<video>` is a replaced element, so `max-width:100%` alone rendered it at intrinsic size (a vertical phone video sat at 320px in a 737px pane and never tracked resizes — the same class of bug as the YouTube iframe). `width:100%` on reader videos and on the expired-token poster fallback. | Chromium on the live dataset: video 685px @ pane 737 → 521 @ 573 after a drag, zero horizontal scroll; `npm run test:static` (+2 pins) |
| `66332e9` | **Sustained overflow heals — gaps are tracked intervals, not one flag.** The watermark walk guaranteed everything newer than the newest stored message, and `80b90e7`'s heal covered the cold-start floor below the oldest stored message — but under sustained volume (> `maxPages`×20 messages between runs) the fresh walk budget-stopped *above* the previous watermark, and the heal walk — hard-wired to `?before=<oldest stored id>` — never touched the mid-history hole between the two: those messages were silently lost forever. `status.tgGaps` now persists explicit `{floor, ceil}` intervals of unfetched ids (floor = highest id known fetched below the hole, 0 = unknown bottom; ceil = lowest id known fetched above it); every run records any hole a non-natural stop leaves above the watermark, then chews the **newest gap first** with another `maxPages` of budget in the same run — bursts up to 2× the budget land with zero cycle delay. Gaps close at the floor anchor / start of history / retention horizon, shrink to the deepest fetched id on a budget stop, and survive transport failures for the next run (a deleted-message region closes as `NO_POSTS`). The legacy `tgBacklog` flag migrates to a `{0, oldest stored}` gap and remains as the derived "gaps remain" boolean; the list merges overlapping intervals and caps pathological growth by coalescing the two oldest (a re-walk over stored ids just dedupes). Live, `maxPages=3` forced holes on three high-volume channels (gentoomemes 112 stored, gap `{0, 22459}`; vidyamemes 108, `{0, 8894}`; s_for_smark 120, `{0, 32502}`); `maxPages=12` healed 222/17/236 messages (vidyamemes fully to the horizon, flag cleared); an independent audit walk of each channel's live history found **zero missing messages above the stored floor** on all three. | `npm run test:e2e` → runs 15–22 (cold same-run heal +3 in 3 requests; 9-message burst hole closed the same run; 36-message overflow → hole persisted as `{318, 325}` → healed next run; 15-message flood + network death keeps the in-flight gap → closes on recovery; legacy flag migrates and clears) — 173 assertions, was 138; `npm test` all green (820) |

**Verify the whole pass:**
```sh
npm ci && npm test
```
then serve any generated `data/` (`npm run serve`), open a telegram channel, and drag the pane divider: the video/player/table all track the width with no horizontal scroll; permalinks land on `t.me/s/<channel>/<id>`; the sidebar shows channel avatars. Set a channel's `maxPages` to 3 and run the fetcher twice — the second run's log shows the fresh walk overlap-stopping while the gap chew marches deeper, and `status.tgGaps` in `data/index.json` shrinks to nothing (or to a tracked `{0, floor}` interval that later runs keep chewing).

---

## Hardening pass 3 (baseline `main @ 6b73c85`)

Six suites, **669 assertions + sec/chaos verdicts**: `test:ui` (495), `test:char` (34), `test:sec` (client boundary + poisoned-timestamp probe), `test:static` (33), `test:chaos` (5 verdicts), `test:e2e` (102).

### Feature (user-requested, landed before the phases)

| Commit | Change | Verify |
|---|---|---|
| `7f790b0` | **YouTube chapter timestamps are clickable and seek the inline player** (Inoreader parity). Render-time linkify pass over reader-body text nodes — `0:00`, `1:07`, `1:02:03` (boundary guards; no digit/colon-adjacent matches; text inside anchors/code/pre untouched, so no nested anchors). Plain left-click mounts the player at `?start=SECONDS` or seeks the running iframe via the IFrame-API command protocol (postMessage — no external script, CSP unchanged). Ctrl/middle-click opens the timestamped watch URL in a new tab; non-YouTube articles never linkify; hrefs derive from the article's own link (no new hardcoded hosts). Smoke grew 471→495 assertions. | `npm run test:ui` → the Inoreader-parity section |

### Phase 0 — Recon (read-only)

Full independent re-read of every tracked file; map/journeys/risk register in the working notes. Findings that drove later phases: the hourly-cron copy drift (R1, Phase 2) and the missing `enablejsapi` on mounted embeds (found in Phase 7's real-Chromium walk).

### Phase 1 — Safety net

| Commit | Change | Verify |
|---|---|---|
| `fa4f862` | **e2e runs 13–14 — permanent pins for the two unpinned critical journeys.** OPML import: config-override merge, nested folder creation, url dedup, id stability across the merge. Full-text extraction against a local HTTP server: text lands with script bodies stripped, the 120-char floor, non-fatal 404s, the 400-char feed-description skip, and the stored-text reuse invariant across 304 and re-parse runs. | `npm run test:e2e` (76→102) |

### Phase 2 — Correctness (one atomic fix per iteration)

| Commit | Change | Verify |
|---|---|---|
| `9546e07` | **Fetch cadence copy still said "every 15 minutes"** after the owner's 6b73c85 moved the cron to hourly (the inverse of pass 2's `1694d72`). Both empty-state copies + two README claims corrected; new static pin couples the workflow cron to app/README copy so the next schedule change fails the suite until the copy follows. | `npm run test:char` + `test:static` (30→33) |
| `9b3a872` | Sweep evidence (test-only): 30 rapid timestamp clicks over a playing embed all become seeks with zero remounts; a foreign video link in the same description renders its own facade while seeks still target the article's own embed. All lenses swept (logic/race/async/rejections/error-swallow/memory) — one cosmetic finding reviewed and accepted (control chars inside http(s) links survive to storage; scheme validation unaffected). | `npm run test:ui` (495) |

### Phase 3 — Prune & refactor (behavior-preserving)

| Commit | Change | Verify |
|---|---|---|
| `2ade371` | Dead code, both verified unreachable: `TOTAL` in chaos.mjs (never read); `pickEnclosures`' `item.links` loop (rss-parser never populates that field — probed with an Atom feed carrying `rel=enclosure` links). Dependencies re-checked: `npm outdated` empty, 0 vulnerabilities. | `npm test` |
| `5d85e5d` | Duplication: the "retained set minus word filter, through config filter" expression repeated at eight write-path sites became one `keepRetained()` closure per feed. | `npm run test:e2e` (every failure/304/merge path pinned) |

### Phase 4 — Performance (measured, not guessed)

Profiled in jsdom at 55 feeds / 4042 articles (mirrors the live dataset). Plain open 45.8 ms, `j` 48.3 ms (pass-2 post-optimization ballpark). **All candidates rejected with measurement**: the timestamp linkify delta is ~0 ms at a pathological 100-chapter scale (526.0 ms YT open vs 553.9 ms for the same-size non-YT body — the delta is within noise); the seek path is O(1); mount reuses the pre-existing facade path (242 vs 430 ms samples of the identical `mountYtEmbed` — jsdom iframe-creation artifacts). The big-body reader render remains the known jsdom parse5 artifact from pass 2. No optimization commits.

### Phase 5 — UI/UX & polish

| Commit | Change | Verify |
|---|---|---|
| `a62106d` | Doc completeness: the twelve live appearance keys (`density`, `showFavicons`, `absoluteDates`, `fontSize`, `sideFavicons`, `compactSidebar`, `countersClickable`, `titleCounter`, `updatedOnly`, `dimRead`, `sortAZ`, `autoScroll`) documented in CONFIGURATION.md — the only way to set them since the settings modal was removed. | Read the settings table against `CONFIG_KEYS` |

Timestamp links inherit the app's link system (accent color, focus-visible, both themes by construction); keyboard Enter on a focused timestamp triggers the same seek path.

### Phase 6 — Security

| Commit | Change | Verify |
|---|---|---|
| `9201931` | Poisoned-timestamp probe: hostile markup around timestamps stripped, `javascript:` links beside timestamps neutralized, hostile anchors never gain nested links, every generated href is exactly the article video plus a numeric `t`, `data-t` pure digits, attribute-lookalike hostile text yields only clean links. Boundary audit re-verified (CSP unchanged, no secrets, postMessage payload inert, no auth/CSRF surface). | `npm run test:sec` |

### Phase 7 — Full verification + the one bug only a real browser could catch

| Commit | Change | Verify |
|---|---|---|
| `d8c5352` | **`enablejsapi=1` was missing from mounted embed URLs** — without it YouTube's player silently ignores every postMessage command (seekTo included). Found by the real-Chromium walk: before the fix the player would not even ACK the `listening` handshake; after it, full `initialDelivery`/`infoDelivery` with currentTime/duration/playerState flows. jsdom could not catch this — it proves our code sends the message, not that the player honors it. | Real-Chromium walk below; smoke src pin updated |

- `npm test`: **669 assertions, zero failures**, from a clean `npm ci`.
- Real-Chromium walk (fixture data served locally): boot (badge/title/oldest-first), reading flow (open/read/hash/expanded), `j`/`k`/`Escape`, F5 mid-read reopens the same article, back/forward history, mark-all + confirm + Undo + caught-up empty state, badge tick, global search (plain + `title:` operator semantics), system dark mode, mobile 390×844 (drawer + scrim + article-pane takeover), and the timestamp feature end-to-end: 10 links with exact hrefs, accent-colored, keyboard-focusable, facade → real embed mounts under the unchanged CSP with zero console output and zero CSP violations.
- Live seek **motion** is not observable from this sandbox (YouTube's backend auth-blocks media playback for the datacenter IP — `videoData.errorCode "auth"`; `playVideo` itself has no effect here, identically for the official IFrame API script, which uses this same wire protocol). The command path is verified to the wire, and the documented prerequisite for it (`enablejsapi=1`) is present and pinned.
- Console across the entire walk: **zero messages, zero errors**.

---

## Hardening pass 2 (baseline `main @ e22f323`)

Six suites, **601 assertions + chaos verdicts**: `test:ui` (471), `test:char` (30), `test:sec` (client boundary), `test:static` (29, new), `test:chaos` (5 verdicts, new), `test:e2e` (76).

### Phase 0 — Recon (read-only)

Full independent re-read of every file; map/journeys/risks in the working notes. Findings that drove Phase 2: stale CSP hash (R1), 4chan retention inconsistency (R2), plus later R11 found by a new adversarial probe.

### Phase 1 — Safety net

| Commit | Change | Verify |
|---|---|---|
| `ad1a0d0` | **`scripts/static.mjs` — static document-contract suite** (29 assertions): document shell (script/stylesheet refs, no inline handlers, noscript), full CSP directive pin, SVG symbol table completeness, client network host boundary (app.js hardcodes only the six known hosts), config.json shape (usable feeds, dup urls/ids, folder refs, filter fields), dead CSS id selectors. Motivation: jsdom does not enforce CSP — the stale inline-script hash stayed invisible through 555 green assertions. Wired into `npm test` + CI. | `npm run test:static` |

### Phase 2 — Correctness (one atomic fix per iteration, failing test first)

| Commit | Change | Verify |
|---|---|---|
| `eabd706` | **RSS `<enclosure>` never reached the data** — rss-parser exposes enclosures as `item.enclosure` (singular, first-only); `pickEnclosures` read `item.enclosures`, a field the library never populates. Fixed via a `keepArray` customField (all enclosures, dual-shape `e.url ?? e.$?.url` handling) + singular fallback; `data:`/`javascript:` enclosures still dropped at ingest. Same commit: deterministic **chaos suite** (`scripts/chaos.mjs` — ~400 rapid interactions: j/k/m/s/o, row churn, scope/hash/popstate spam, hostile search strings, slider/apply/undo spam, confirm double-fire, refresh spam, storage events, modal churn → zero jsdom errors, zero unhandled rejections, coherent final badge state) and **e2e adversarial runs 10–11** (script/onerror/javascript:/data:/evil-iframe payloads neutralized; 3000-char title cap; duplicate-guid collapse; `javascript:` channel link never becomes the site; malformed XML keeps the retained set). | `npm run test:e2e` runs 10–11; `npm run test:chaos` |
| `2a35f76` | **Stale CSP hash** — the declared sha256 did not match the inline theme-boot script, so the browser BLOCKED it on every load: saved dark theme never applied pre-paint (flash of light theme) and a CSP violation logged in the console for every visitor. Hash corrected; the static pin flipped from KNOWN-STALE to a hard match so any future inline-script edit without updating the hash fails the suite. | `npm run test:static` → "the declared CSP hash matches the actual inline script" |
| `832a0c4` | **4chan feeds ignored `retentionDays` on every write path** (success, 304, unknown-board, config-error, failure) while RSS/HN paths trim and CONFIGURATION.md documents "retention trims the rest" — a long outage or slow board could accumulate unbounded stale threads. Retention now applies identically to all five 4chan paths. e2e run 12 pins success/304/failure via a local fake 4chan API (`GHRSS_CHAN_API` env seam, default unchanged: `a.4cdn.org`). | `npm run test:e2e` run 12 |
| — | Sweep evidence: entity-expansion probe (billion-laughs payload rejected by the sax parser in 27 ms — no vector); real-data boot probe against the published gh-pages data (61 feeds, 1 978 articles, zero errors). | probes in the working notes |

### Phase 3 — Prune & refactor (behavior-preserving)

Deletion evidence: whole-codebase usage scan (classes/ids/functions). `density-compact`/`density-ultra` look textually unreferenced but are generated by `density-${ui.density}` — kept. All SVG symbols and HTML ids verified alive (CSS hooks + JS queries) — kept.

| Commit | Change | Verify |
|---|---|---|
| `4ae1cbc` | Hygiene: `.gitignore` gains `scripts/.e2e-sandbox/` (crashed-e2e leftovers can no longer be committed); `engines` aligned to jsdom 30's actual range (`^22.22.2 \|\| ^24.15.0 \|\| >=26`) so npm warns on unsupported 23.x/25.x. | `git check-ignore scripts/.e2e-sandbox/x`; `npm ci` on Node 24 |
| `e4c69c3` | Duplication: `feedIdsInScope` (6 call sites) folded into `scopeFeedIds`; `scopeUnreadCount` folded into `scopeArticleStats`; empty `open-original` dispatch branch dropped (anchor default behavior, zero side effects verified). | full suite green incl. every folder/caught-up/empty-state pin |
| `7a75a88` | Duplication: the retention predicate repeated 11× across RSS/HN/4chan write paths became one `inWindow()` helper in `fetch.mjs`. | `npm run test:e2e` (every retention path pinned) |

---

## Phase 0 — Recon (read-only)

**Deliverable**: full map, journey list, and risk register (worklog). No code changes.
**Verify**: read `docs/GUI-CHECKLIST.md` (produced in Phase 1 from this map) — it enumerates every critical journey the later phases tested.

---

## Phase 1 — Safety net

| Commit | Change | Verify |
|---|---|---|
| `09a099c` | `scripts/characterization.mjs` — 27 pins for behavior the 401-assertion suite didn't cover: deep-links to already-read articles (sorted position both ends), unknown `#article` self-heal, keyboard `o`/`v`/`/`, `j`/`k` clamping, text-selection click guard, cross-tab storage sync (read-map replacement + filters not re-running), pre-2000/empty date-picker no-ops, triple-confirm lands once, folder-cutoff deep-link append corner. All quirky edges are marked `KNOWN:`. | `npm run test:char` → 27 passed |
| `09a099c` | `package.json` — `test:char` + aggregate `npm test`. | `npm test` runs all suites in order |
| `09a099c` | `.github/workflows/fetch.yml` — characterization step added to CI. | CI log shows the step before fetch |
| `09a099c` | `docs/GUI-CHECKLIST.md` — the browser checklist used for the final verification walk. | manual, per section |

---

## Phase 2 — Correctness (bugs only)

Sweeps run per lens: logic → races → async → unhandled rejections → error swallowing → edge cases → memory leaks. Findings above cosmetic severity: two. Both fixed failing-test-first. A chaos probe (rapid read/unread spam, j/k spam, menu toggles, scope/search churn, flaky refresh, hash churn) captured zero errors; an adversarial fetcher probe (malformed XML, NULs, control chars, 3000-char titles, duplicate guids, script/onerror/javascript: payloads) found the title issue and confirmed the sanitizer is airtight.

| Commit | Change | Verify |
|---|---|---|
| `aaf0ea8` | **Doc-vs-code contradiction**: `CONFIGURATION.md` claimed filter `actions` "all default to false" — code hides when `actions` is omitted entirely (verified with a jsdom probe). Doc corrected; code behavior kept (a bare filter is a hide rule). | Read the filter table; cross-check with a filter that has no `actions` key |
| `39b9d09` | **Unbounded RSS titles at ingest**: 4chan (140) and HN (200) titles were capped, RSS titles weren't — a 3000-char title stored verbatim. New exported `pickTitle()` caps at 300, used at ingest. | `npm run test:ui` → "RSS titles are capped at ingest" section (5 assertions); re-run the adversarial feed from the commit message if desired |

Reviewed and accepted-as-designed (each pinned or pathological, documented in the worklog): `keepVisible.clear()` on bulk ops; cross-tab storage sync replaces the read map wholesale; folder-cutoff deep-link append; indistinguishable-item id collision (id stability wins).

---

## Phase 3 — Prune & dependencies

| Commit | Change | Verify |
|---|---|---|
| `b3e92aa` | Dead code removed after whole-codebase usage analysis: the `.row-body-inline` guard in `onListClick` (that class is generated nowhere — rowHtml/index.html/styles.css checked) and a dead identity wrapper in the characterization suite. All 19 SVG symbols and all CSS density classes verified alive and left alone. | `rg row-body-body-inline` → only historical; suite green |
| `d731d66` | **Dependencies to latest** (rule 9): jsdom 24.1.3→**30.1.3**, sanitize-html 2.13.0→**2.18.1**, @mozilla/readability 0.5.0→**0.6.0**, rss-parser 3.13.0 (already latest). `npm outdated` now empty; 0 vulnerabilities. `engines` → `>=22.22.2` (jsdom 30 requirement), README node note synced. Full-text extraction (Readability+JSDOM path not covered by e2e) verified via a local HTTP sandbox before committing. | `npm outdated` → empty; `npm test`; `npm ls --depth=0` |

---

## Phase 4 — Performance (measured, not guessed)

Profiled at production scale in jsdom: 55 feeds / 4090 articles (mirrors the live dataset incl. the 1390-article HN feed).

| Metric (jsdom) | Before | After |
|---|---|---|
| Single row click → open + mark-read | 98.0 ms | **38.9 ms** |
| `j` keyboard navigation | 124.9 ms | **38.7 ms** |
| `renderList` cost inside the open path | 79.9 ms | **0 ms** |

| Commit | Change | Verify |
|---|---|---|
| `89d8636` | `openArticle` now patches in place (prev-row `.expanded` removal, keyed reader render, the existing `markRow`/`patchTreeCounts` patch path) instead of rebuilding the whole 150-row list. A full `renderList` remains as fallback when the row isn't in the DOM (read-article deep-link corner — first run was caught by exactly those characterization pins). Shared `rowEl(id)` helper extracted for `patchRow`/`listScrollTo`/`openArticle`. | `npm run test:char` (deep-link pins still green); the numbers above re-measured with any jsdom harness at scale |

Rejected after measurement (marginal or not hot): `closeArticle` full render (~67 ms, once per session exit), mark-all (~90 ms, bulk), unread-count caching (state duplication for milliseconds), boot (network-bound; progressive rendering already in place), backend (no N+1 — one fetch per feed, conditional GET, 5-way concurrency + 4chan chain).

---

## Phase 5 — UI/UX & polish

Real-Chromium walk via agent-browser against fixture data (screenshots in the working notes): boot, reading flow, `j`/`k`/Escape, back/forward, mark-all + confirm + Undo, search, system dark mode, mobile drawer + scrim, favicon fallback. Zero page errors and zero console messages throughout.

| Commit | Change | Verify |
|---|---|---|
| `ac1e9e0` | **Favicon tile rendered beside every favicon** — `.favicon-tile { display:inline-flex }` defeated the `hidden` attribute, so the blue letter tile showed *next to* the favicon image in the sidebar and every row (32px icon block instead of 16px). Fix: `.favicon-tile[hidden] { display: none; }`. | DevTools: `.favicon-wrap` bounding width is 16px; block the s2 favicons URL → tile appears as fallback |
| `ac1e9e0` | **Accessible-name pollution** — the tile's letter text leaked into every row's accessible name ("AAlpha Tech"). Letter moved to `content: attr(data-initial)` — no text node at all; favicon wrapper additionally `aria-hidden`. Fallback-on-image-error verified by aborting favicon requests. | Accessibility tree / screen reader: row names read "Alpha Tech …", not "AAlpha Tech…" |
| `ac1e9e0` | `CONFIGURATION.md` claimed a per-visitor theme switcher in the UI — it was removed with the old Settings modal. Corrected: theme comes from config / system preference. | Read the settings table |

---

## Phase 6 — Security

Threat model: public static site — no auth or protected endpoints (authorization N/A), no cookies or writes (CSRF N/A), no secrets in code (registry-pattern scan clean; `GITHUB_TOKEN` only enters via Actions secrets). All external links carry `rel="noopener noreferrer"` (grep-verified zero exceptions). Server-side layers re-verified: sanitize-html allowlist (adversarial payloads all stripped), JSDOM extraction with `runScripts: 'outside-only'`, https-only enclosure ingest, 5 MB / 25 s bounds.

| Commit | Change | Verify |
|---|---|---|
| `06acdd7` | **Client boundary hardening (tampered-data defense-in-depth)** — failing probe first: a `javascript:` enclosure href rendered clickable in the reader; a `data:` URL rendered as a row thumbnail. Fixed: attachment hrefs go through `safeHref` (degrades to `#`, the pinned contract for hostile links) and `thumbFor` validates the scheme (`stripCtrl` + https-only) before returning. | `npm run test:sec` → "client boundaries clean" |
| `06acdd7` | **Strict CSP** — `default-src 'none'`; scripts: `'self'` + the SHA-256 hash of the inline theme boot script; styles: `'self' 'unsafe-inline'` (style attributes only); images http/https/data; `connect-src 'self'`; media http/https; frames limited to the three embed hosts; `base-uri`/`form-action`/`object-src 'none'`. Verified live: zero console violations, hashed script executes, YouTube facade → iframe loads under `frame-src`. | Load the site with DevTools open — no CSP violations; click a YouTube facade — the embed loads |
| `0f40350` | Security suite wired permanently into `npm test` + CI. | CI runs four test steps before fetch |

---

## Phase 7 — Full verification

- `npm test`: **407 + 27 + sec + 13 — zero failures** (460 assertions).
- Real-browser walk per `docs/GUI-CHECKLIST.md`: boot (clean console), reading flow, rapid 4-click toggle (never wedges), back/forward spam (hash history exact), reload mid-flow, offline/degraded data (previous articles stay on screen, "offline — showing last data", recovery on retry), mark-all ⇄ mark-all-unread with confirm dialogs and Undo, badge tick, keyboard `j`, caught-up empty state, mobile 390×844 (drawer + scrim, article-pane takeover, Escape returns), favicon failure fallback, dark mode via system preference. **Zero page errors, zero console messages across the entire walk.**

---

## Post-hardening UI change — mark-menu redesign (single direction + age slider)

User-driven change after the eight-phase pass: the ▾ mark menu offered **both** directions at once (preset group + a "Mark as unread by time" expander), and day selection was a preset list plus "Before…/Since…" calendar pickers. Both replaced.

| Commit | Change | Verify |
|---|---|---|
| ``ec683d4`` | **One action at a time.** `#mark-alt-toggle`, `#mark-group-read`, `#mark-group-unread`, the four age presets per direction, and both date pickers are gone. The menu (and the header ✓-button) offer mark-as-read while unread articles exist, and mark-as-unread only when caught up. | `npm run test:ui` → "mark-all split: the age slider" section: `the inverse-direction expander is gone`, `the dual preset groups are gone`, direction flips pinned in both states |
| ``ec683d4`` | **1–30 day slider + Apply.** The ▾ menu now shows a sentence ("Articles older than N days" / "Read articles from the last N days"), a labeled range slider (`aria-valuetext` live), tick scale, an exact count preview ("Will mark N articles" / "Nothing to mark here"), and a direction-named Apply button. The last-used value persists (`ui.markAgeDays`, saved on drag release). In the Today scope the ▾ split button hides (age marking is structurally dead there — every article is from today). | `npm run test:ui` → slider/apply/undo/persistence/Today sections; `npm run test:char` → "the mark-age slider remembers the last dragged value" (incl. rapid 31-event drag spam) |
| ``ec683d4`` | **Count preview is a sorted-timestamps binary search.** Candidates are collected once per menu open via the existing collectors (`collectScopeIds`/`collectScopeReadIds`, cutoff 0 — single source of truth, no duplicated predicates), timestamps sorted, then each input event answers via O(log N) binary search. At production scale (55 feeds / 4090 articles): menu open 3.3 ms mean, input event 0.07 ms mean (200-event drag burst 7.3 ms total), preview count exactly matches brute-force at 1/3/7/14/30 days. A naive O(N) recount per drag event would cost ~1.5 ms × every tick (~45 ms per sweep) — 20× worse. | Bench harness mirrors Phase-4 scale; rerun with any jsdom harness at `data/` scale |
| ``ec683d4`` | **Dead plumbing pruned.** `beforeTs` parameter removed from `applyMark`/`markScopeRead`/`markScopeUnread`/`cutoffFrom`/`describeCutoff` (the calendar was its only caller); `OLDER_LABELS['31']` dropped (30 is the slider max); `.mark-alt-toggle`/`.mark-custom`/`.dropdown-mark .dropdown-item` CSS removed with the markup that used it. | `rg 'beforeTs\|mark-alt\|mark-custom\|data-older' assets/` → no hits; suite green |

**Behavior notes (intentional trade-offs of "one direction at a time"):**
- Running an *unread-direction* window while NOT caught up (previously reachable via the expander / hidden-group clicks) is no longer offered — the restore direction appears once the scope is caught up. All window semantics (publication clock, boundary hints, Undo, hidden-by-search companion) are unchanged and still pinned.
- The unread-side zero-result toast with a *boundary clause* is now only reachable in exotic races (it previously fired via hidden-group clicks in a zero-read state); the honest in-window variant is pinned instead ("No read articles from 30 days ago here").

**Verify the whole change:**
```sh
npm test
```
Then serve and walk the "Mark operations" section of `docs/GUI-CHECKLIST.md` — drag the slider (mouse or arrow keys), watch the count preview, Apply, Undo, mark everything read and check the direction flips.

---

## Post-hardening UI change #2 — zero-maintenance feeds, info card, minimal menu, resizable panes

User-driven change after the mark-menu redesign: config entries should need **only a URL and a folder** (id/title/site derived by the fetcher), every feed deserves an **information card** beside its title, the ⋯ menu sheds three dead weights (**Today**, **Recently read**, **Multiple select** — code and all), the **list⇄article divider** becomes draggable, and the keep-unread icon moves off the broken eye-off path to clean bookmark glyphs. Filters get an explicit working-verification pass (including the private-browsing / fresh-profile case).

| Commit | Change | Verify |
|---|---|---|
| (this) | **Backend derives what the config omits.** `id` is no longer required: it is derived stably from the URL (`yt-<channel id>` for YouTube feeds, `4chan-<board>` for boards, `hackernews` for HN, host+path slug otherwise; collisions get `-2` suffixes; an explicit config id always wins). `title` falls back to the feed's own `<title>`, `site` to the channel link, and the channel `<image>` is captured for the info card — each only when the config doesn't set it. `index.json` entries gain `xml` (raw feed URL), `origTitle` (the source's self-title, present only when the config renamed the feed), and `image`. | `npm run test:e2e` → runs 4–5: URL-derived data filename, title/site/xml from the feed, `origTitle` under rename, image capture, no trace of old ids |
| (this) | **Feed-id changes are read-state safe — and lossless.** Article ids are guid-keyed `stableId()` hashes with no feed-id component, so a config that drops explicit ids swaps feed files without touching article ids — pinned by e2e ("article ids survive the feed-id change"). When a feed's data file is missing under its current id, the fetcher first looks for a predecessor in the previous index — matched by the channel id inside a YouTube feed's old `site` URL, or by an exact `xml` match — and **adopts its articles and crawl status** (etag included, so conditional GET continues seamlessly). The 60-day history survives id renames and even a failed fetch on the transition run. Old data files for ids the config no longer names are wiped, and a directory sweep also removes orphan files with no config *and* no index entry (crashed-run leftovers). | `npm run test:e2e` → run 6 + "id-migration matchers": rename adopts all articles with identical ids, no false adoptions, a different channel never adopts; run 5: removed feed's file deleted, ghost file swept, index and all-feeds clean |
| (this) | **`config.json` minimized.** All 60 feed entries stripped to `{url, folder}` (HN keeps `type`+caps, 4chan keeps `board`+`minReplies`); display names now come from the sources themselves. New feed added to **Tech News**: `https://www.youtube.com/feeds/videos.xml?channel_id=UCgKePkWtPuF36bJy0n2cEMQ` (Jadi Mirmirani — the channel id as first pasted was 27 characters and 404s; the valid 24-char id sharing its 21-char prefix resolves to this channel). | `node -e "console.log(require('./config.json').feeds.length)"` → 61; first CI run re-keys data files under `yt-*` ids |
| (this) | **Feed information card.** A ⓘ button beside `#scope-title` (feed scopes only) opens a centered modal: pfp (feed image, else favicon/letter tile), name, "N articles · M unread", rows for **Original title** (only under a rename), **Website**, **XML address**, **Folder**, **Last post** (relative age or "Never"), **Last crawled** ("Success · age" / "Failed — error · age (last success …)" / "Disabled"), and a status dot. Closes via ✕, backdrop, or Esc; all links `target=_blank rel="noopener noreferrer"`. | `npm run test:ui` → "feed information modal" + "Last post reads Never" sections |
| (this) | **⋯ menu minimalism.** Today, Recently read, and Multiple select are gone — features *and* code: the two scopes (`scopeFilter`, the 7-day read window, all today/recently-read branches in the collectors/stats/sort/mark logic), the sidebar Today row, bulk-select mode (checkboxes, `#bulk-bar`, `bulkMark`, `state.bulkSel`), and the `#i-today`/`#i-bulk`/`#i-eyeoff` symbols. Remaining order: All articles, Unread, Show filtered-out, Refresh, Sort (Newest/Oldest), Reset read state. The `showToday` config key is dead and removed. | `npm run test:ui` → "header menus: minimal and reordered" section (structure + order pinned); `rg 'bulkSel\|recently-read\|pdinner_today\|i-eyeoff' assets/ index.html` → no hits |
| (this) | **Resizable list⇄article divider.** A 7px drag handle sits between `#list_pane` and `#article_pane` (`#reader_resizer`): pointer-drag sets `--list-w` (px) and lifts the 940px article cap (`--article-cap: none`), clamped to a 260px list minimum and a 320px article minimum (pane width measured once at drag start — no per-move layout reads). Persists in `ui.listW`, restores on boot (re-clamped to the viewport), double-click resets to the default 44/56 split, hidden below 1120px where the panes stack. | `npm run test:ui` → "resizable divider" section; browser walk in this entry's verification notes |
| (this) | **Keep-unread icon → bookmark glyphs.** The eye/eye-off pair (whose eye-off path rendered broken on some systems) is replaced by outline (`#i-bookmark`) / filled (`#i-bookmark-on`) bookmarks; aria-pressed and titles unchanged, `s` shortcut unchanged. `#i-eye` stays for "Show filtered-out articles". | `npm run test:ui` → "a kept article shows the FILLED bookmark glyph" |
| (this) | **Filters verified working — including the private-browsing case.** All four client-side actions pinned from a cold, empty profile (equivalent to a private window, since filters ship in `config.json` and apply before any state exists): hide (excluded rows vanish), highlight (only matches tint), markRead (auto-read at load), and **keepUnread — previously untested — guards its matches against both auto-marking and mark-on-open**. Per-feed fetch-time word filters were already pinned server-side. | `npm run test:ui` → "filter actions: keepUnread guards its matches (verified from a cold empty profile…)" + boot filter pins |

**Perf (jsdom, 55 feeds / 4090 articles / 1390-article feed):** info-modal open+close 3.3 ms mean (p95 3.6 ms — a one-off click action); divider drag 0.021 ms per pointermove (a 300-move sweep ≈ 6 ms total, <0.3% of a 60fps frame budget); no layout reads inside the drag loop. All Phase-4 hot paths untouched (row click, j/k, mark preview).

**Behavior notes (intentional trade-offs):**
- Feed **titles now follow the source**. If a channel renames itself, the sidebar follows on the next fetch; old `#feed/<old-title>` deep links self-clear with the standard toast (case/slug-forgiving matching still applies). A config `title` remains a hard override and enables the "Original title" row in the info card.
- Dropping the explicit ids from `config.json` re-keys every data file once (old files wiped, new `yt-*` files built). Read state and `#article/<id>` deep links survive untouched because article ids are guid-keyed; `#feed/<old-custom-title>` links follow the title rule above.
- Running **several Hacker News feeds** with different caps now requires explicit `id`s to tell them apart (single-HN setups derive `hackernews`).
- The mark menu's ▾ split button is now available in **every** scope (the Today scope that used to hide it no longer exists).

**Verify the whole change:**
```sh
npm test
```
Then serve any `data/` with `npm run serve` and walk the "Feed information card", "Mark operations", and divider items in `docs/GUI-CHECKLIST.md` — click a feed's ⓘ, drag the divider both ways, double-click it, reload, and confirm the split survives.

---

## Post-hardening change #3 — filters move to the backend, the 4chan X ban list, titles back, lean CI

User-driven change: **all filtering now happens server-side** (in the fetcher, never the browser), the user's **4chan X ban list** is transferred to the `/g/` feed verbatim, `/g/`'s reply floor drops 300 → **70**, the /g/ Website link points at the catalog sorted by reply count, the optional **titles return to `config.json`** (so it reads like a list of what you follow), the **"Show filtered-out articles"** button is removed with its code, and the **test suites leave the scheduled workflow** for a separate manually-triggered one.

| Commit | Change | Verify |
|---|---|---|
| (this) | **Global filter actions run in the fetcher.** `compileConfigFilters` / `configFilterActions` / `applyConfigFilters` (fetch.mjs) port the browser's exact filter semantics — scope by feed id / folder id / `["*"]`, bare-filter-defaults-to-hide, exclude-exempts-from-actions, AND across fields within a block — to CI. `hide` drops the article from the data files, index counts, and `all-feeds.json` entirely; `markRead` / `keepUnread` / `highlight` bake `autoRead` / `keepUnread` / `highlight` flags onto surviving articles. **Every** write path applies them — new fetches, the 304 re-filter, *and* the failure paths (a banned article cannot slip back during an outage); flags are delete-then-set each run, so removing a rule clears its flags. | `npm run test:e2e` → runs 7–9: hide-drops-retroactively-on-304, no-slip on the connection-refused failure path, flags baked, flag clearing on rule removal; `npm run test:ui` → "global filter rules compile server-side" units |
| (this) | **The browser honors flags instead of filtering.** All client filter machinery removed: `compileFilters`, `filterResult`, `applyFiltersToFeed`, `compileMatcher/Block/blockMatches`, `state.filters`, `ui.showFiltered`, the `#btn-show-filtered` button + handler, the `[filtered]` row tag, and the `#i-eye` symbol. In its place, `materializeFeedFlags` (one pass at data load) turns `autoRead` into read state under the exact existing guards (`userUnread` beats the flag, `keepUnread`/kept guard the materialization), `keepUnread` guards open-to-read and mark-all, and `highlight` tints the row. Explicit un-read still beats the flag across reloads; the cross-tab storage-sync KNOWN pin carries over unchanged (flags don't re-materialize on storage events). | `npm run test:ui` → "backend markRead flag"/"keepUnread guards"/boot sections; `npm run test:char` → cross-tab pin |
| (this) | **4chan X ban list transferred.** `include`/`exclude` blocks now accept an **array of blocks** (OR across blocks) — the shape 4chan X's `type:subject,comment` rules need (one subject block + one content block per rule). New filter fields: `subject` (the OP's *real* subject — subjectless threads, whose title comes from the first comment line, can never false-positive on subject rules) and `capcode` (staff posts). `4chan.mjs` carries `subject`/`capcode` on thread articles so retained data re-filters exactly on 304/failure paths. The shipped `/g/` feed carries the full 20-rule list as 38 blocks (question-mark subjects, Mod capcode, and 18 subject,comment general-ban regexes — λ included). | `npm run test:ui` → "per-feed ingest word filters" (array-of-blocks OR, capcode anchoring, λ matcher, strict subject semantics) + "config.json contract" pins |
| (this) | **`config.json`: titles back + /g/ tuned.** All 61 feeds carry a `title` again (restored from the pre-minimization config by url/board/type match — visible titles unchanged from what the user knows; the config now reads like a list of what you follow). `/g/`: `minReplies` 300 → 70, `site` → `https://boards.4channel.org/g/#catalog/reply-count`. Id derivation untouched — the yt-* re-keying from change #2 is unaffected. | `npm run test:ui` → "config.json contract" section (61 titled feeds, reply floor 70, catalog site, 38 ban blocks, every matcher compiles, λ present) |
| (this) | **CI split.** The scheduled "Fetch feeds & publish" workflow no longer runs the four test steps — it only fetches and publishes (≈1–2 min saved on every 15-minute run). New `.github/workflows/tests.yml` ("Tests (manual)") runs the full suite on `workflow_dispatch` only. `npm test` still runs everything locally. | Workflow files; Actions tab shows the separate manual workflow |
| (this) | **Docs.** README (filters are server-side; test commands; manual-CI note), CONFIGURATION.md (the whole `filters` chapter rewritten for fetch-time semantics + the flag model; filter syntax gains `subject`/`capcode` + array-of-blocks; 4chan section documents the live `/g/` shape), GUI-CHECKLIST (menu pin without show-filtered + a "Server-side filter flags" section). | reading |

**Live validation (not just fixtures):** the real `/g/` catalog was pulled and run through the exact CI pipeline — 151 threads → 112 below the 70-reply floor, **9 caught by the ban list** (real `/dpt/`, `/spg/`, `/ptg/`, `/gedg/`, `/fwt/`, `/iemg/`+`/pmpg/` generals), 30 kept, and **zero** question-mark-subject leaks (strict subject semantics held against live data). Script kept at `scripts/live-4chan-check.mjs` (repo-external).

**Browser walk (Chromium, flag-enriched fixtures, cold profile):** zero console messages and zero page errors throughout; no `#btn-show-filtered` and no `#i-eye` in the DOM; menu order All → Unread → Refresh → Sort → Reset; the `autoRead` article arrives read (badge 20 of 21, read row in All view); the `highlight` article renders tinted; the `keepUnread` article survives open-to-read *and* Mark-all ("Marked 19 articles as read", the guarded one still unread); mark-menu slider, info modal, divider drag (637 px applied + persisted + reload), and mobile 390×844 (resizer hidden, menu fits) all regression-checked; screenshots VLM-verified (no defects).

**Behavior notes (intentional trade-offs):**
- **Hidden articles are gone for good** — there is no client-side "show filtered" escape hatch anymore; un-hiding a rule's matches means removing/editing the rule and waiting for the next fetch (or `npm run fetch` locally).
- The `markRead` action is now **profile-independent**: the flag ships in the data, so a private window also sees the article as read (previously it was per-browser state). Explicit un-read still wins per-browser, exactly as before.
- `exclude` blocks still **exempt** articles from the other actions (ported semantics, pinned): only `hide` fires on an exclude match.
- The two "Show HN" spam fixtures left the test data entirely — hidden articles never ship — which renumbered the fixture ids and the mark-slider count pins (4→2, 17→19, 6→8) accordingly.

**Verify the whole change:**
```sh
npm test
```
Then walk the "Server-side filter flags" and menu items in `docs/GUI-CHECKLIST.md` against any served `data/` — and note the first CI fetch after this lands will re-filter the live `/g/` history under the new ban list and 70-reply floor in a single run.

---

## How to verify the whole thing in one command

```sh
npm ci && npm test
```

and serve any generated `data/` with `npm run serve` and walk `docs/GUI-CHECKLIST.md`.

### Phase 4 — Performance (measured; nothing merged — every candidate rejected with numbers)

Profiled with the **real published dataset** (61 feeds / 1 978 articles / 5 MB) plus a 2× stress set (3 956), in jsdom and in real Chromium against the current code:

| Metric | jsdom med (p95) | real Chromium med (p95) |
|---|---|---|
| boot → first rendered rows | — | **560 ms** (incl. 5 MB data over localhost) |
| row click (open + mark-read + layout) | 25.6 (40.9) ms | **10.2 (26.5) ms** |
| `j` / `k` navigation | 27.6 (35.1) ms | **11.7 / 9.0 (34 / 31) ms** |
| scope switch (renderAll + layout) | 69.3 (89.4) ms | **24.2 (37.7) ms** |
| mark-menu open / slider input | 1.7 / 0.0 ms | 2 / 0 ms |
| mark-all flows (actual work) | ~36 / ~5 ms | 3.1 / 28.4 ms |

Every path is **flat at 2× data** (row click 24.4 ms, scope 70.5 ms — cost scales with rendered rows, not the dataset). Decomposition: the jsdom `renderList` cost is ~78% parse5 `innerHTML` (51.2 ms measured in isolation for 150 rows); all app computation is sub-millisecond at 3 956 articles (filter+sort 0.6 ms, row strings 0.1 ms, full-article scans 0.1 ms).

Rejected (complexity > measured gain): in-place patching for scope transitions (24 ms real — imperceptible); incremental unread counters (full scan = 0.1 ms; state duplication loses); boot (network-bound, progressive rendering already in place); fetcher (conditional GET + 5-way concurrency, no N+1). Prior pass's optimizations re-verified effective at the same scale. Zero console output and zero page errors across the whole Chromium session.

### Phase 5 — UI/UX & polish

| Commit | Change | Verify |
|---|---|---|
| `1694d72` | **Empty-state copy said "hourly"** — the workflow runs every 15 minutes. Both stale copies corrected (no-data + nothing-here states) and pinned. | `npm run test:char` → "empty-state copy matches the real fetch schedule" |

Real-Chromium walk against the current code + the real published dataset (19 screenshots, working notes): boot/reader/menus/modals/search/feed-view in light AND dark (via emulated `prefers-color-scheme` — theme is config/system-driven by design); mobile 390×844 (drawer + scrim + article-pane takeover + resizer hidden); 1120px stacking; refresh-failure keeps all data with an honest status line; caught-up empty state; WCAG AA contrast in both themes (worst case 4.65:1 light, 8.03:1 dark); focus-visible rings; aria labels/roles/haspopup/expanded/valuetext; tab order = DOM order with zero positive tabindex; touch targets via coarse-pointer CSS. VLM-flagged "text overlap" readings disproven by DOM geometry (0 rect intersections across 40 mobile rows; reader title within pane and wrapping; the mark-menu covering content is transient overlay by design). Cross-browser beyond Chromium verified by feature review (color-mix, :focus-visible, aspect-ratio, 100dvh, prefers-* — all baseline in current Firefox/Safari). **Zero console messages and zero page errors across every session of the walk.**

### Phase 6 — Security

Threat model unchanged: public static site (no auth/cookies/writes → authorization and CSRF N/A); workflow permissions minimal (`contents: write` only for the publish job, `contents: read` for tests); secrets scan over tracked files clean (`ghp_`/PAT/AKIA patterns — none; the CI token enters only via Actions secrets).

| Commit | Change | Verify |
|---|---|---|
| `4e25e09` | **CSP: `style-src 'unsafe-inline'` dropped** — the four inline style attributes (SVG-sprite hider, noscript fallback, attachment icons, SoundCloud embed height) became stylesheet classes (`.svg-sprite`, `.noscript-fallback`, `.att-icon`, `.embed-soundcloud`). Any future HTML injection now cannot style-disguise itself. Static suite pins both the stricter directive and **zero** `style="` in document/app sources. | `npm run test:static`; Chromium: sprite 0×0 hidden, zero console output, zero CSP violations |
| `4e25e09` | **Poisoned-input probe** added to the sec suite: hostile localStorage (incl. `__proto__` keys), hostile `#article/<script>` hash, hostile search queries, hostile titles/authors/summaries — all neutralized, zero HTML sinks reached. | `npm run test:sec` → "poisoned inputs all neutralized" |

Re-verified this pass: server ingest boundaries (adversarial e2e runs 10–11: script/onerror/`javascript:`/`data:`/evil-iframe payloads, 3000-char titles, dup-guids, malformed XML); client render boundaries (every `innerHTML` sink audited — all values esc()'d, scheme-validated, or sanitizeReaderDom'd; embed ids regex-validated + encodeURIComponent); no `eval`/`new Function`/`document.write`; every `target="_blank"` carries `noopener noreferrer` (grep-verified zero exceptions); no open redirects (hash router only); JSDOM extraction `runScripts: 'outside-only'`; 5 MB / 25–35 s fetch bounds; error surfaces carry fetch-error strings only (no internals).

### Phase 7 — Full verification

**Entire suite from a clean install** (`rm -rf node_modules && npm ci && npm test`): **627 assertions + security verdicts across six suites — zero failures**. `npm outdated` empty, `npm audit` clean, engines match jsdom 30's supported range.

**Real-browser GUI walk** against every section of `docs/GUI-CHECKLIST.md`, on the current code + the real published dataset (61 feeds / 1 978 articles), 21 screenshots in the working notes:

- *Boot & shell*: 6 folders + 61 feeds render; badge 1978; title `(1978) My RSSFeed`; oldest-first order verified against publication dates; progressive render (150 of 1 978 rows).
- *Reading flow*: open marks read (+1 badge, `#article/<id>`, row lingers expanded); re-click closes and clears the hash; `j`/`k` walk; `m`/`s` toggle; `o` opens the original; **F5 mid-read reopens the same article**; back/forward walk the history exactly; prev/next disable at the TRUE first/last visible articles (verified after materializing all 1 607 rows).
- *Mark operations*: confirm dialog; mark-all-read ⇄ mark-all-unread direction flip; Undo restores exactly; badge tick covers every feed; slider live count + `aria-valuetext` + persistence + apply; zero-result toast with the data-boundary hint.
- *Scopes & deep links*: `#folder/<Name>` on click; slug (`#folder/japslop`) and case-forgiving forms resolve; unknown links clear the hash with an explanatory toast.
- *Server-side filter flags* (mock-injected in the real browser): `highlight` tints, `autoRead` is read from a cold profile, `keepUnread` survives open-to-read AND mark-all ("Marked 2 articles as read" — the guarded one skipped).
- *Search*: `feed:`/`title:`/`unread:`/`before:` operators; search is global across scopes; closing restores the scope.
- *Console*: **zero messages and zero page errors across every session of the entire walk.**

Two apparent walk "failures" were harness artifacts, both re-verified properly: Chromium's `pushState` rate throttle defeated a 4 200-event synthetic key burst (superhuman input; clamps proven via first/last deep links; jsdom pins also cover it), and synchronous badge reads raced the async confirm continuation (re-measured with a settle — flows land exactly as designed).

**Verify the whole pass:**
```sh
npm ci && npm test
```
then serve any `data/` (`npm run serve`) and walk `docs/GUI-CHECKLIST.md`.

---

## Media-zoo & month-start pass (user-requested; five atomic commits, each landing green)

Suite at the end of this pass: **902 assertions** — `test:ui` 593, `test:char` 34, `test:sec` 18, `test:static` 43, `test:chaos` 5, `test:e2e` 218 — `npm test` exits 0. Everything below was verified against live t.me markup first (fetched pages from all 19 configured channels), then pinned in fixtures that mirror the real DOM.

| Commit | Change | Verify |
|---|---|---|
| `6f32bbb` | **Link previews ride along again.** The parser still queried `tgme_widget_message_webpage`/`_site`/`_title`/`_description` — classes the current `t.me/s/` pages no longer emit. Every shared-article card (site, title, description, photo) was silently dropped. Live pages emit `.tgme_widget_message_link_preview` with `link_preview_*` children (plus a `link_preview_right_image` side-thumb variant); the parser now reads that markup, and the fixtures mirror it. | Live: gentoomemes + gooyban pages parse 1/20 and 5/17 previews (0 before); `npm run test:ui` (+2), `npm run test:e2e` → run 23 (+8) |
| `fa72188` | **A GIF's blurred backdrop stops double-embedding the video** (live case: vidyamemes/8998 — the article the user saw as two stacked players). t.me renders animation-GIF players with TWO `<video>` tags sharing one src: a decorative `blured js-message_video_blured` backdrop plus the real player; the parser collected both. The blured layer is skipped and videos dedupe by src; a blured-flagged player now marks its video `gif:true`, which renders as a silent autoplaying loop (`autoplay loop muted playsinline`) — how a GIF should behave. Sanitizer whitelists the four attrs. | Live 8998: 1 video, gif-flagged, title `GIF`; `npm run test:ui` (+5 incl. the reader keeping one loop through sanitize + fallback), `npm run test:e2e` (+4) |
| `3d0a655` | **The whole media zoo embeds.** Static stickers: the preview serves a shimmering svg placeholder but the real webp hides in `data-webp` on `js-sticker_image` (live: gentoomemes/185) — embeds as a linked image and doubles as the row thumbnail. Video (webm) stickers (`js-videosticker` wrap: `<video>` with an `<img data-webp>` fallback inside): autoplaying silent loop with poster. Lottie (tgs) stickers: nothing embeddable in static markup — the placeholder never leaks, the message degrades to plain form. Voice messages (`js-message_voice` audio, `src` or `data-ogg`): native `<audio>` player with a duration title; url-less players degrade to a duration link. Round video messages (`js-message_roundvideo`): embedded with controls (they carry audio, unlike gifs). Documents: the card renders name + size linked to the post (live: patt_channel_x/205 `PattN-windows-64.zip — 187.1 MB`). Reader: an expired telesco.pe audio token swaps to a `Listen on Telegram` link, same contract as the video poster fallback. | Live walks of gentoomemes/gooyban/patt_channel_x; `npm run test:ui` → the media-zoo section (+18), `npm run test:e2e` → run 23 (+6) |
| `c414e6c` | **A fresh instance starts with the whole latest month.** New telegram feeds used to inherit the steady-state rules on their first run (60-day cutoff + `maxPages` budget) — the "start" was wherever the budget ran out. Now a brand-new channel walks its whole latest month (31-day cutoff, `freshMaxPages` budget, default 200 pages ≈ 4000 messages, per-feed knob) and records the completed sync as `status.tgMonthDone` — that mark IS the start; later runs never walk below it. A month that outlives even the fresh budget leaves its tail as a tracked gap that heals over later runs — nothing lost, same as the flood guarantee. The healing note names the right knob (`freshMaxPages`) during initial sync. | `npm run test:e2e` → runs 24–28 (+27): exact 31-day boundary (11 pages of 3), the mark, incremental one-page walks, budget-stopped month healing `{0,489}`→`{0,483}`→`{0,477}`→`{0,471}`→gone, convergence at the same cutoff; run 15's cold-crawl expectations updated (a new channel covers its whole history — `maxPages` is a steady-state budget only); `CONFIGURATION.md` documents the knob |
| `ee60651` | **Oversized media fits.** A portrait GIF at column width stood 983px tall in a 737px pane; a 1080×2280 meme image towered ~1500px — both past the viewport. Reader videos (and the expired-token poster fallback) keep filling the column width but cap at `78vh` with `object-fit: contain` (landscape 16:9 videos never near the cap, so nothing visible changes for them); images cap both dimensions at the same height. | `npm run test:static` → the reader-layout contract (+3 pins) |

Also verified this pass (already true, now pinned so it stays true): an author editing a message that's still on the newest page updates that article **quietly in place** — same id, same link, new content; no new post (e2e run 16 since the follow-up pass).

**Reset note:** clearing gh-pages `data/` is the "new instance" trigger — the Action's next run re-fetches every feed with no previous state, so telegram channels perform the initial month sync and everything re-lands under the new parser (link previews, gifs, stickers, voice, documents). Non-telegram feeds just re-fetch their current windows as on any first run.

**Verify the whole pass:**
```sh
npm ci && npm test
```

---

## Telegram media refresh pass (user-requested)

**Problem, measured on live data:** every media URL Telegram bakes into `t.me/s/` embeds is a tokened `cdn*.telesco.pe` link that dies with age — 3 of 17 stored photo tokens were already 404 within **5.1 h** of scraping (while others from the same batch lived 20+ days; deaths are stochastic per file), and 5 of 14 channel avatars died within ~5–7 h. GitHub's hourly cron skips under load (real gaps: 4–10 h between scheduled runs), so old posts below the newest pages accumulated dead links, which the reader degrades to "Media unavailable — open the original post".

**The restore primitive, verified against production t.me:** `t.me/s/<channel>?before=<id+1>` serves the full message-list markup anchored at any historical id *including* the target message, parseable by the existing `tgParsePage` — and the tokens it serves are fresh (a message whose stored URL 404'd got a working replacement URL, confirmed HTTP 200). One request refreshes a ~20-message window. No new scraping infrastructure was needed — `tgFetchChannel` already speaks `startBefore` + `?before=`, and the e2e fake t.me server already serves `?before=` windows.

**The mechanism (`scripts/fetch.mjs`):** after a feed's normal walk, a **media sweep** re-walks stored history oldest-token-first through bounded anchored walks (one `?before=` page per walk) and re-derives those articles through the exact same pipeline (`tgMessageToArticle` with `prevDate`, word/config filters, sanitizer) — same message-keyed ids, original dates, read state, no new posts. Messages the current run already re-walked are excluded (no double work); a persistent per-feed `status.tgMediaCursor` parks at the lowest covered message so each run sweeps a fresh slice downward and wraps to the top when the corpus is covered; a transport error or deleted window just parks or wraps without failing the feed; gap bookkeeping is untouched.

- Budget: `GHRSS_TG_MEDIA_PAGES` anchored pages/run, **global across all 14 channels** (default 40 ≈ 800 messages ≈ 45 s of throttled walking on top of a run that costs ~15 s — the 2 213 media-bearing messages of the live corpus cycle in ~3 runs; `0` disables).
- Fresh-scrape guard: `GHRSS_TG_MEDIA_MIN_AGE_MS` (default 12 h) — tokens younger than that are never re-walked just for the sake of it.
- Observability: `status.tgMediaRefreshed` / `tgMediaPages` / `tgMediaCursor` in `data/index.json`, plus a `— refreshed N media message(s) via M sweep page(s)` log line.

**Verify:**
```sh
npm run test:e2e        # run 22b (+25): token generations re-stamped below the walk depth,
                        # one-page budget honesty, cursor persistence 604 → wrap, disabled knob,
                        # default budget sweeping the whole corpus; ids/dates/fetchedAt/gaps pinned
npm test                # whole suite green
```
Live rollout: push to main → the Action run's log shows `refreshed N media message(s)` per channel; dead `telesco.pe` links in old posts come back within a few hourly runs without touching t.me rate limits (the sweep shares the existing 1.1 s serialized chain).

---

## Self-hosted Telegram avatars (logo investigation outcome)

**Root cause, measured on live data:** "some feeds don't even have a logo" was exactly the Telegram feeds — their stored avatars are tokened `cdn*.telesco.pe` og:image URLs that die within hours (5 of 14 were already 404 while investigating, ~5–7 h after the last scrape). The reader then degrades to the generic s2 favicon / letter tile. The 59 non-TG feeds are fine: only `4chan-g` and `hackernews` carry no stored image, and both render their site favicon via the fallback chain — not broken.

**The fix:** every successful TG walk now downloads the channel og:image (one small CDN request per feed) into `data/avatars/<feedId>.<ext>` on gh-pages and publishes that **relative path** as the feed image. A local copy never expires, deploys with the rest of the data (`cp -r data _site/` + `git add -A` — no workflow change), and survives cron gaps of any length.

- The file is written only when the bytes change; a stale copy under another extension is cleaned; the published path is stable across runs.
- A dead avatar CDN keeps the previous self-hosted copy and the feed stays green; a failed crawl keeps the avatar from the last good run (`feedMetaFor` now preserves `data/avatars/...` values).
- Strictly scoped: only `telesco.pe`-hosted images are cached — RSS/4chan/YouTube icons are untouched (pinned).
- A feed removed from the config has its avatar copy purged with its feed data.
- `assets/app.js`: `faviconHtml` and the feed-info card accept the relative `data/` path (smoke +2).

**Verify:**
```sh
npm run test:e2e        # run 22c (+7): local JPEG stored, published path is self-hosted,
                        # one CDN fetch per feed, byte-identical runs don't rewrite, dead avatar
                        # CDN keeps the copy, failed crawl keeps it, config removal purges it
                        # (run 15's avatar pin updated to the new self-hosted value)
npm run test:ui         # reader renders the relative avatar path in sidebar + rows (+2)
npm test                # whole suite green
```
Live rollout: push to main → next Action run creates `data/avatars/` on gh-pages and every Telegram feed's logo becomes a permanent local copy.

---

## How to verify the whole thing in one command

```sh
npm ci && npm test
```

and serve any generated `data/` with `npm run serve` and walk `docs/GUI-CHECKLIST.md`.
