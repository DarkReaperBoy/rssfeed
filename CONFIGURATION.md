# Configuration reference

Everything is configured in **`config.json`** at the repo root. Optionally, a **`feeds.opml`** file (standard OPML export from any other reader) sits next to it and is merged in at fetch time. All of it is static — no server, no admin panel.

```json
{
  "settings": { "siteName": "My RSSFeed" },
  "folders": [{ "id": "tech-news", "name": "Tech News" }],
  "feeds": [ /* one object per source, see below */ ],
  "filters": [ /* global rules, see below */ ]
}
```

Changes take effect on the next workflow run (push to `main` or the scheduled run) or the next local `npm run fetch`.

---

## `settings`

| Option | Default | What it does |
|---|---|---|
| `siteName` | `"My RSSFeed"` | The site header and browser-tab title. |
| `theme` | `"auto"` | `"auto"` follows the system preference; `"light"` and `"dark"` force one for every visitor. The site follows the OS setting when `"auto"` — there is no in-app switcher. |
| `retentionDays` | `60` | How many days of articles to keep. Older articles are dropped from the data files on every fetch. |
| `refreshMinutes` | `5` | How often the browser app polls for new data while you're reading. The CI fetch itself runs on its own schedule. |
| `fullTextDefault` | `false` | When `true`, the fetcher visits each article's page and extracts the full text instead of keeping the feed's teaser. Per-feed override: `fullText` on the feed. |
| `dropShorts` | `true` | When `true`, YouTube Shorts are dropped from YouTube feeds. Per-feed override: `dropShorts` on the feed. |

The `settings` block also accepts appearance keys that used to live in the removed settings modal — every one of them is read once at load:

| Option | Default | What it does |
|---|---|---|
| `density` | `"comfort"` | Row height in the article list: `"comfort"`, `"compact"`, or `"ultra"`. |
| `showFavicons` | `true` | Show favicons beside feed names in the article list. |
| `absoluteDates` | `false` | Show full dates and times instead of relative ages. |
| `fontSize` | `"14.5px"` | Article-title font size in the list (any CSS length). |
| `sideFavicons` | `true` | Show favicons in the sidebar. |
| `compactSidebar` | `false` | Collapse the sidebar to a narrow icon rail. |
| `countersClickable` | `true` | Sidebar unread badges act as one-click mark-as-read ticks. |
| `titleCounter` | `true` | The browser-tab title carries the `(N)` unread prefix. |
| `updatedOnly` | `false` | The sidebar lists only feeds (and folders) with unread articles. |
| `dimRead` | `false` | Dim caught-up feeds and folders in the sidebar. |
| `sortAZ` | `false` | Sort sidebar folders and feeds alphabetically. |
| `autoScroll` | `true` | Opening an article scrolls the reader pane to the top. |

Two things are intentionally **not** configurable anymore:

- **Marking articles read when you open them** — always on; it's the app's core behavior.
- **The list layout** — there is exactly one view (list).

---

## `folders`

```json
{ "id": "tech-news", "name": "Tech News" }
```

- `id` — slug, used by feeds and filters to reference the folder. Never change it casually: filters and shared `#folder/` links key off the name, the id is the fallback.
- `name` — shown in the sidebar and used in shareable links (`/#folder/Tech News`).

Feeds that reference a folder that doesn't exist still render — they appear as loose feeds below the folders.

---

## `feeds`

Every feed is an object in the `feeds` array. Five kinds are supported. **Only the URL and the folder are ever required** — everything else the fetcher can derive, it derives.

### RSS / Atom / YouTube

The minimal form — this is all most feeds need:

```json
{
  "url": "https://www.youtube.com/feeds/videos.xml?channel_id=…",
  "folder": "tech-news"
}
```

The fetcher derives a stable id from the URL (YouTube feeds become `yt-<channel id>`), and pulls the display title, website link, and channel image straight from the feed. Anything you set in the config wins over what the feed says:

```json
{
  "id": "the-verge",
  "title": "The Verge",
  "url": "https://www.theverge.com/rss/index.xml",
  "site": "https://www.theverge.com",
  "folder": "tech-news",
  "enabled": true
}
```

| Option | Required | What it does |
|---|---|---|
| `url` | ✔ | The feed URL. For **YouTube channels**, use `https://www.youtube.com/feeds/videos.xml?channel_id=…` (the channel's RSS). |
| `id` | — | Stable slug, derived from the URL when omitted (`yt-<channel id>` for YouTube, host+path otherwise). The feed's data file and article identity are derived from it — changing it later resets read state for that feed's articles. |
| `title` | — | Display name. Falls back to the feed's own `<title>`. When your title differs from the source's, the feed card shows the source's name as "Original title". |
| `site` | — | The human website, used for the favicon and links. Falls back to the feed's own channel link. |
| `image` | — | Feed icon override. Falls back to the channel image in the feed XML, else (YouTube feeds) the newest video's `media:thumbnail`, else the favicon service — the site's host, or the xml host for feeds that never fetched — and finally the initial-letter tile. |
| `folder` | — | One folder id. For multiple folders, use `folders: ["a", "b"]` instead. |
| `enabled` | — | `false` pauses the feed: nothing is fetched, existing articles are kept until retention ages them out, and the sidebar shows it as disabled. |
| `fullText` | — | Per-feed override of `settings.fullTextDefault`. |
| `dropShorts` | — | Per-feed override of `settings.dropShorts` (YouTube only). |
| `resolveGoogleNews` | — | Google News feeds only. Resolves each `news.google.com/rss/articles/…` redirect to the publisher's direct URL at fetch time. Resolved links are cached by article id, so only new articles pay the lookup; if a lookup fails, that article keeps the Google redirect link. Publisher-agnostic — it follows whatever URL Google encoded. |
| `filter` | — | Per-feed word filter, applied **at fetch time** so junk never reaches the data files. See [Filter syntax](#filter-syntax); only `include`/`exclude` apply (no actions). |

Removing a feed from the config deletes its data file on the next run — including stale files left behind by earlier ids or crashed runs.

### Hacker News

```json
{
  "type": "hackernews",
  "folder": "tech-news",
  "minPoints": 150,
  "minComments": 100
}
```

| Option | What it does |
|---|---|
| `type` | `"hackernews"` or `"hn"`. |
| `minPoints` | Only stories with at least this many points. |
| `minComments` | Only stories with at least this many comments. |

With neither cap set, it follows the HN front page. With one or both set, it pulls everything within the retention window that clears the bar(s), paging past Algolia's response cap. The caps also apply to the **stored** set every run: raise a cap and stories already saved under the old one drop on the next fetch; a story that gets re-received with a new score/comment count has its stored copy refreshed in place (same id); and a story that fell below the bar vanishes from a **fully covered** window, which purges its stored copy too. If a run's window is only partially covered (request cap hit or a failed range), absent stories are **never** purged — the next complete run heals the set instead. Running **several** Hacker News feeds with different caps requires explicit `id`s to tell them apart.

### 4chan boards

```json
{
  "type": "4chan",
  "board": "g",
  "folder": "tech-news",
  "minReplies": 70
}
```

| Option | What it does |
|---|---|
| `type` | `"4chan"`. |
| `board` | Board name without slashes, e.g. `"g"`. Validated against 4chan's board list — a typo keeps the old threads and flags the feed in the sidebar. |
| `minReplies` / `maxReplies` | Keep threads with at least / at most this many replies. The shipped `/g/` feed uses `70` (threads at 70+ replies count as news). |
| `minImages` / `maxImages` | Same window on the thread's image count. |
| `maxThreads` | Cap the number of stored threads (newest first). Omit for no cap. |
| `site` | Optional override for the feed's Website link (the info modal's "Website" row). The shipped `/g/` feed pins `https://boards.4channel.org/g/#catalog/reply-count` — the catalog sorted by reply count. |
| `filter` | Per-feed word filter, with 4chan-specific fields: `subject` (the real OP subject — subjectless threads never match it) and `capcode` (staff posts, e.g. `/^Mod$/`). See [Filter syntax](#filter-syntax). |

Two rules are baked in and not configurable: **sticky threads are always skipped** (they're the pinned rules/announcement posts, not content) and **closed threads are always included** (an archived thread that made the cut is still worth reading — it's finished, not junk).

Threads are live: what's on the board is what you get, retention trims the rest.

### Telegram channels

```json
{
  "url": "https://t.me/IRRadar",
  "folder": "telegram-channels"
}
```

That's the whole entry. A `t.me/`, `telegram.me/`, or `telegram.dog` channel URL is recognized automatically (the same zero-maintenance deal as YouTube feeds) — or be explicit with `"type": "telegram"` plus a `"channel": "<name>"` field and no URL at all.

The fetcher scrapes the channel's **public web preview** (`t.me/s/<channel>`, no account, no bot token). Every public message becomes an article:

- **Text** — the message text with its links and emoji; the first line is the title. Media-only messages title themselves (`Photo`, `Photo album (3)`, `Video (0:21)`).
- **Photos and albums** — every photo is embedded in the article body and carried as an enclosure (the first is the row thumbnail, the rest appear in the attachment strip).
- **Videos** — embedded in the article body in the native browser player (`<video controls>` with the poster frame; the tokened download urls expire within hours — when one does, the reader swaps the dead player for the linked poster).
- **Link previews, forwards, author signatures** — rendered into the body; `View on Telegram` links to the post's `t.me/s/<channel>/<id>` web-preview page (the full channel feed anchored at the message, not the bare interstitial).
- **The whole media zoo** — photos, videos, animation GIFs (silent autoplaying loops), stickers (static webp and video/webm ones), voice messages (native audio player), round video messages, and document cards (name + size) all embed; paid/restricted media degrade to a poster or a plain link.
- **Channel avatar** — the channel's og:image becomes the feed icon in the sidebar and article rows (any feed with an image gets this — see `image` in the feed options above for the full fallback chain). Telegram avatars are tokened CDN links that expire within hours, so the fetcher keeps a local copy under `data/avatars/` and publishes that instead — the logo never rots, and it rides along with the rest of the data on GitHub Pages. A feed removed from the config loses its avatar copy with the rest of its data.

| Option | What it does |
|---|---|
| `url` | The channel link — `https://t.me/<channel>`, `https://t.me/s/<channel>`, or a message link; the channel name is extracted from it. |
| `type` / `channel` | Explicit form when there's no URL: `"type": "telegram"` + `"channel": "<name>"`. |
| `maxPages` | How many preview pages (≈20 messages each) one run may walk back per channel. Default `12` (≈240 messages/hour) — raise it if a channel bursts harder than that between runs. |
| `freshMaxPages` | The page budget for the **first-ever sync** only (default `200`, ≈4000 messages): a brand-new channel walks its whole latest month regardless of `maxPages`, then `maxPages` takes over. If even that budget can't cover the month in one run, the unfetched tail is tracked as a gap and healed over the next runs — nothing is lost. |

How the walk stays complete without hammering Telegram: a **brand-new instance first syncs the whole latest month** (31 days) and marks that as the start — every later run pages backwards (`?before=`) only until it **catches up with already-stored messages**, never below the start. Burst coverage, gap healing, and everything below apply on top of that start. Each steady-state run stops at the catch-up point, the retention horizon, or the `maxPages` budget — so a channel posting a hundred times a day still lands every message (the next run picks up where the burst left off), while an idle channel costs a single request. Requests are throttled to ~1/second across all channels, and a failure mid-walk keeps the fresh first page rather than throwing it away. Deleted messages stay in your reader until retention ages them out; a private, missing, or preview-disabled channel flags the feed in the sidebar like any failed source. Article ids are message-keyed, so read state and deep links survive edits, renames, and id migrations — and an author editing a message that's still on the newest page updates that article quietly in place (no new post).

**Media refresh (why old posts keep their pictures).** The file links Telegram bakes into post embeds are tokened and expire with age, so history would silently rot into "media unavailable" cards. Every run therefore also sweeps a bounded slice of stored history through anchored re-walks (one `?before=` page per walk, oldest tokens first) and hands those messages fresh tokens — same article ids, same dates, read state untouched. The newest page is always fresh anyway; the sweep covers everything below it. The budget is `GHRSS_TG_MEDIA_PAGES` anchored pages per run across all channels (default `40`, ≈800 messages ≈45 s of throttled walking — the full corpus cycles in a few runs; `0` disables). Messages scraped less than `GHRSS_TG_MEDIA_MIN_AGE_MS` ago (default 12 h) are skipped, so freshly fetched tokens are never re-walked just for the sake of it. The sweep never touches gap bookkeeping and never fails a feed — a transport error just leaves the rest of the slice for the next run.

---

## `filters` (global rules)

Applied **at fetch time in CI** (`scripts/fetch.mjs`) — never in the browser. Hidden articles are dropped from the published data entirely; the other actions are baked into each article as flags the web app honors. Filters re-apply to retained data on every run (including 304 and failure paths), so a new rule sweeps what was already stored and nothing slips through.

```json
{
  "id": "no-ai-hype",
  "name": "No AI hype",
  "feeds": ["tech-news"],
  "enabled": true,
  "exclude": { "title": ["AI", "/^(chat)?gpt/i"] },
  "actions": { "hide": true }
}
```

| Option | What it does |
|---|---|
| `id` | Stable identifier. |
| `name` | For your own reference. |
| `feeds` | Scope: a list of feed ids, folder ids, or `["*"]` for everything. Omit for all feeds. |
| `enabled` | `false` disables the rule without deleting it. |
| `include` | Keep/match only articles matching this block (see syntax below). Omit to match everything. |
| `exclude` | Drop (or exempt) articles matching this block. |
| `actions` | What happens on a match. **Omit it entirely and matching articles are hidden** (a bare filter is a hide rule). If you provide `actions` at all, unset actions default to `false`. |

`actions`:

| Action | Effect |
|---|---|
| `hide` | The article never reaches the browser — it is dropped from the data files, the counts, and `all-feeds.json`. |
| `markRead` | The article ships with an `autoRead` flag; every visitor (including a fresh private window) sees it as already read. |
| `keepUnread` | The article ships with a `keepUnread` flag; it is never auto-marked and is protected from mass mark operations. |
| `highlight` | The article ships with a `highlight` flag; the row renders with a tinted background. |

Matching logic: **within one field, any matcher hit counts (OR); across fields, every field must hit (AND)**. An article is a match when it passes `include` (or no include is set) and doesn't hit `exclude`. Removing a rule clears its flags on the next fetch.

### Filter syntax

```json
"exclude": {
  "title": [" sponsored", "/^AD:/i" ],
  "content": ["crypto airdrop"],
  "authors": ["Content Farm"],
  "links": ["track.example.com"]
}
```

- Each key takes an array of matchers, applied to that field (`content` also covers the summary and extracted text; `links` covers enclosure URLs).
- A matcher is either a **plain substring** (case-insensitive) or a **regex** written as a string starting and ending with `/` plus optional flags: `"/\\biphone\\s?1[0-9]\\b/i"`. Regexes are case-insensitive by default.
- `include` blocks accept the same shape; a field that lists matchers **requires** that field to match, so use only what you need.
- Global filters use `authors`/`links`; per-feed `filter` accepts `author`/`link` too.
- Per-feed `filter` (4chan feeds especially) additionally supports `subject` — the OP's real subject, so subject-scoped rules cannot false-positive on subjectless threads whose title comes from the first comment line — and `capcode` — matches staff posts (`"Mod"`, `"Admin"`, …).
- `include`/`exclude` also accept an **array of blocks** — the article matches when ANY block matches (OR across blocks). This is how 4chan X's `type:subject,comment` rules transfer: one block on `subject`, one on `content`.

### Per-feed `filter` vs global `filters`

Both run server-side at fetch time; neither touches the browser. Use the per-feed `filter` for pure word bans (the 4chan X-style hide rules — the shipped `/g/` feed carries a 38-block ban list this way). Use global `filters` when you want the other actions (highlight, auto-read, keep-unread), feed/folder scoping, or an `enabled` toggle — remembering that both take effect on the next CI run.

---

## `feeds.opml` (optional)

Drop a standard OPML export in the repo root and it's merged with `config.json` at fetch time: OPML feeds that share an id or URL with a configured feed inherit the config's settings (folders, filters); everything else is added as-is with OPML folder nesting preserved. Feeds that exist only in `config.json` are kept. Delete the file to stop importing.

---

## URL deep links

For sharing and bookmarking — matching is case-insensitive and ignores spacing/punctuation differences:

| URL | Resolves to |
|---|---|
| `/#folder/Japslop` | The folder — `#folder/japslop` and `#folder/japslop` (any spacing) work too. |
| `/#feed/Abroad in Japan` | The feed — `#feed/abroad-in-japan` and `#feed/abroadinjapan` both work. |
| `/#article/fd9b015ffd545e20` | One article with the reader open. |

An unrecognized `#folder/…` or `#feed/…` name clears itself and tells you it didn't match; the reader still opens normally.

---

## What's generated, what's yours

| Path | Role |
|---|---|
| `config.json`, `feeds.opml`, `README.md`, this file | Yours. Edit freely. |
| `index.html`, `assets/`, `scripts/` | The app. |
| `data/` | Generated by the fetcher — committed by CI, never edited by hand. |
| `gh-pages` branch | The published site — rebuilt by the workflow, never touched directly. |
