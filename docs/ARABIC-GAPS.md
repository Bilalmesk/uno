# Uno in Arabic — what a person meets in their first ten minutes

Audit date: 22 December 2026. Source: `main` at `30f71032`, read from `web/static/app.js`
(the interface and its Arabic tables), `web/static/index.html`, `web/static/app.css`,
`web/static/window-close.js`, `shell/src/main.rs`, `internal/store/store.go`, and the
`test/ui` harnesses. No Windows runner was used, so nothing here is a screenshot.

**How to read the labels.** *Measured* means the number or the result was produced while
writing this list: a count over the tree, or a query run against the app's own schema and
query builder. *Inferred* means it was read from the code and not observed. Nothing is
labelled measured on the strength of reading alone.

Every item says where it lives, what a person sees today, and how a fix would be proved.
The list is ordered by how likely a person is to hit it, not by how easy it is.

---

## 1. Search in Arabic mostly misses — measured

- **Where:** `internal/store/store.go` — the index is `messages_fts` (FTS5, `tokenize='unicode61'`, line 215), the query builder is `ftsQuery`, the reader is `SearchPeer`. The interface's default scope is `local` (`web/static/app.js:11854`), so this is the common path.
- **Today:** the index stores the message text as sent and matches each typed word from its start. Arabic writes one word several ways, and a tokenizer counts those as different words:

  | typed | sent | found before |
  | --- | --- | --- |
  | `كتاب` | `الكتاب على الطاولة` | no |
  | `احمد` | `أحمد وصل` | no |
  | `محمد` | `مُحَمَّد كتب` | no |
  | `مدرسه` | `مدرسة كبيرة` | no |
  | `كتاب` | `كتـــاب جديد` | no |

  Telegram's own search matches inside the text, so it finds `الكتاب` when someone types `كتاب`. Uno answers "no messages".
- **Measured how:** the app's own DDL and `ftsQuery` shape were run in SQLite against the same rows; each pair above returned only the spelling that matched exactly.
- **Fix:** fold both sides the same way (tatweel, harakat, the alef forms, ta marbuta, alef maqsura, Arabic-Indic digits), keeping the fold in the index only so the message text stays as it was sent; and search inside the text as well as from the start of a word, because Arabic prefixes are productive and a prefix index will keep missing forms. The answer is the **union** of the two, not the word index's answer when it has one: returning only the index's hits made the result set shrink when a message arrived, which is worse than an incomplete search. The scan always runs, including when the word index already fills the page: the page is the newest hits of the union, so a full page of index hits plus one newer message only the scan finds means the scan's hit belongs on the page and the oldest index hit does not. Skipping the scan there loses exactly that row. Do not solve it by changing the default scope to `everywhere`: that trades a local bug for a network round trip on every keystroke and a privacy change.
- **Proof:** the five pairs above as fixtures, one word glued to a prefix (`وبالكتاب` found by `كتاب`), the two-message case where a hit used to disappear, and a rebuild test for a cache written before the fold existed. `internal/store/search_arabic_test.go`.
- **Cost, measured:** on a 100k-message cache the word index answers in 0.2 ms, the scan takes about 50 ms when nothing matches and about 110 ms when many rows do. The search box waits 180 ms after the last keystroke before asking, so this is paid once per pause rather than once per letter. The one-time reindex on open reads 2,000 messages at a time: on a 50,000-message cache it takes 1.8 s and peaks at 3.7 MB of heap, against 1.5 s and 18.9 MB when the whole corpus was read into memory first.
- **Status:** the fold, the union, the batched reindex and those tests are in the same pull request as this document.

## 2. A tail of interface text stays English — measured

- **Where:** the Arabic tables in `web/static/app.js` (`const AR = {}` at line 98 plus several `Object.assign(AR, {...})` blocks, which is why counting the first block alone says 550 strings when the real total is 1,063), `web/static/index.html`, and `applyLocale()` at `app.js:885`.
- **Today:** against 1,063 Arabic strings there are 4 `t()` literals, 33 static text nodes in `index.html` and 8 attributes with no Arabic. The ones a person actually meets:
  - the two long Telegram-terms paragraphs in Privacy extras and the Premium-badge explanation
  - the sign-out sentence, "Sign out and clear this profile's cached chats and media on this device? …"
  - "That channel's join requests are not available."
  - the pinned-message labels and tooltip: `Unpin`, `Unpin the pinned message`, `Jump to the pinned message`
  - search: `What to search`, `Filter results by date`, `Filter results by sender`
  - `Uno updates`, `32 characters`
- **Not gaps, so nobody should chase them:** `Close Uno?` and the tray prompt in `index.html` are translated by `window-close.js`'s own two-language table; key names (`Ctrl`, `Esc`, `F10`), `English` and `Uno` are deliberately left as they are.
- **Measured how:** every `'english': 'arabic'` pair in `app.js` was collected (1,091 pairs, 1,063 distinct keys), then `t()` literals, `index.html` text nodes and `placeholder`/`title`/`aria-label` attributes were compared against that set.
- **Fix:** add the missing strings to the tables. Nothing structural.
- **Proof:** a harness that opens each panel in Arabic and fails on an untranslated text node is possible but noisy; the smaller step is a check that every `t('…')` literal and every `index.html` text node has an entry, run as a Go or Node test.

## 3. The tray menu and the native close dialog are English — measured

- **Where:** `shell/src/main.rs` — `MenuItem::new("Open Uno" …)`, `"Ask me each time"`, `"Keep running in the tray"`, `"Quit when I close the window"`, `"Quit Uno"`, `close_label()`, and `native_close_dialog()`'s `"Close Uno"` / `"Keep Uno running in the tray so messages still arrive? You can change this later from the tray menu."`
- **Today:** an Arabic session right-clicks the tray icon and gets English, and if the in-page prompt cannot be drawn the native fallback asks in English. The in-page prompt itself is Arabic (`window-close.js`), so the app speaks Arabic until the moment it asks to be trusted.
- **Measured how:** read from the source; the strings are literals in the shell.
- **Fix:** the shell has to know the language, which it does not today — it renders the page and nothing else. The smallest honest version is for the page to tell the shell the chosen language once at startup, and for the shell to hold the few strings it needs (tray labels, the close dialog). That is a shell change with a language table, not a page change.
- **Proof:** a unit test on the shell's table (each label has both languages) plus the existing close-probe run with the language set.

## 4. Two physical CSS values in a layout that is otherwise logical — measured

- **Where:** `web/static/app.css`.
- **Today:** the mirror is built rather than patched — 130 inline-logical declarations (`inset-inline-*`, `margin-inline-*`, `padding-inline-*`, `border-inline-*`) against four physical ones that matter, and only 14 `[dir="rtl"]` rules in the whole stylesheet. Two of those four are wrong in Arabic:
  - `.pinned-jump { text-align: left }` (line 2243) — the pinned banner's text hugs the left instead of the start.
  - `#vault-index-toggle::after` draws its chevron from `border-right` + `border-bottom` (lines 2324-2325), so in RTL it points away from the text instead of along it.
  - `.titlebar { left: 0; right: 0 }` is symmetric and fine, and the RTL block that pins `.bubble .meta` is deliberate.
- **Today, mirrored by hand:** the archive chevrons, the media viewer nav, the story nav (`scaleX(-1)`), the story segment origin, and the bubble time.
- **Not mirrored, and wrong:** `#chat-back` (`index.html:226`, the chevron drawn by `m15 5-7 7 7 7`) points left in the narrow window, where "back to chats" means going right, and `#btn-sidebar-collapse` (`index.html:129-132`, the `‹|` glyph) points left in a rail that sits at the right edge of the window, where it should read `|›`. Both are the same omission: the archive and viewer chevrons have a `[dir="rtl"] … svg { transform: scaleX(-1) }` rule and these two do not. Seen in the packaged window's Arabic pictures on 22 December, not inferred.
- **Not mirrored, and a design call:** the send and voice paper planes (`#btn-send`, `#voice-send`), and `#btn-shared-media`'s icon, which draws its panel on the right of the frame while the panel opens on the left in Arabic. Recorded here so the next person does not "fix" them by accident.
- **Measured how:** counted declarations in the four stylesheets; listed every rule carrying a physical property.
- **Fix:** `text-align: start`, and a chevron built from `border-inline-end` + `border-block-end`, which mirrors with the document.
- **Proof:** the existing `test/ui/rtl.js` can assert the banner's text edge and the chevron's rotation origin.

## 5. The composer's side order is untested — measured as a gap

- **Where:** `web/static/index.html` (the composer's DOM order: attach, emoji, input, mic, send) and `test/ui`.
- **Today:** no test asserts which side attach, emoji and send land on in RTL. `test/ui/rtl.js` checks the composer's placeholder; `test/ui/shell-layout.js` checks the sidebar, the chat list and the divider's edge. The order follows from DOM order plus `dir=rtl`, so it should mirror, but nothing says so.
- **Measured how:** searched every harness for an assertion on `#btn-send` or the composer's geometry in Arabic; there is none.
- **Fix:** an assertion in `rtl.js` that the send button's right edge is the pane's start edge in Arabic and its left edge is the end edge in English.
- **Proof:** that assertion, plus the packaged-window pictures.

## 6. Fonts — inferred

- **Where:** `--font` in `app.css` (line 36): a Segoe UI-first stack with no Arabic family.
- **Today:** Arabic glyphs come from whatever Windows falls back to, so the weight and line height of Arabic text may not match the Latin text around it. This is inferred from the stack, not measured: it needs a picture of the packaged window to judge.
- **Fix, if the pictures show it:** name an Arabic family in the stack (`"Segoe UI", "Noto Naskh Arabic", …`) and check the line heights in both languages.

## 7. Numbers and dates are a choice — measured

- **Where:** `MONTH_LOCALE` in `app.js:691` — `ar: ['ar-u-nu-latn']`.
- **Today:** Arabic dates keep Latin digits. For Morocco that is the right call, and it is worth knowing it was chosen rather than defaulted, so nobody "fixes" it into Eastern Arabic numerals by accident.

---

## What the harness already proves

- `test/ui/rtl.js`: bubble sides both ways, the time at the bubble's end, the chat list on the right and the conversation on the left, the titlebar staying left to right, Arabic text direction, and the placeholder switching language across a reload.
- `test/ui/shell-layout.js`: the sidebar sits at the right edge in Arabic, and the divider's right edge equals the chat list's.
- 88 of the 176 harness files run in Arabic at least once.

So the mirror is the most-tested part of the Arabic experience. The gaps above are text, search, and the two host surfaces the page cannot reach.

## Two captures a screenshot cannot make

- `#chat-list-divider` is transparent until it is hovered or focused, so a picture with the pointer moved away shows the seam between the panes and not the handle. Proving the handle's position needs a capture with the pointer on it.
- A drag cannot be photographed at all: it needs a before and an after of the same window, with the width changed by the drag, and the assertion is the width, not the picture.
