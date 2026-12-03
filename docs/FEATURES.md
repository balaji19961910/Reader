# Reader — features and changelog

> Feature reference for the reading side of the app. For setup see the [README](../README.md);
> for how the Study system works see the [EDD](EDD.md).

A privacy-first, cross-platform reader for **ebooks, audiobooks, and any text/code file**
— no ads, no tracking, no unnecessary data collection. Runs on **macOS, Windows, Android,
iPad/iOS, and the web** from a single codebase.

Built with **Tauri 2** (Rust shell) + **Vite** + **TypeScript**, using
[foliate-js](https://github.com/johnfactotum/foliate-js) for book rendering and
[CodeMirror 6](https://codemirror.net/) for the text/code viewer.

App identifier: `com.balaji.reader` · Current version: **1.2.0**

---

## Why this exists

Most readers either show ads, collect data, or only offer a paged view. This one is
local-first, open, and supports **continuous scroll** as well as classic pagination.

---

## Changelog

Versions follow `MAJOR.MINOR.PATCH` and are bumped automatically by
[`release/release.sh`](release/release.sh) — see *Updating* below. Full history lives in
[`release/version.json`](release/version.json) and shows on the in-app Help page.

- **1.2.0** — Selective Google Drive sync (opt-in per book, furthest-progress merge);
  server-side cloud moves (no re-upload when re-foldering); folder library with
  drag-and-drop and long-press move/copy; settings split into collapsible Display, Fonts
  and Margins groups; TTS + audiobook player with 0.25×–3× speed presets; offline eviction
  of unopened downloads.
- **1.1.0** — Reader enhancements: reading view, player and library refinements.
- **1.0.0 – 1.0.6** — Initial release, Android signing/APK build, layout fixes.

---

## Features

### Reading
- **Multi-format rendering** via foliate-js — **EPUB** (2 & 3), **MOBI / AZW3**,
  **FB2 / FBZ**, **CBZ**, **PDF** (experimental)
- **Universal text/code viewer** (CodeMirror) — **TXT, Markdown, HTML, XML, JSON** and source
  files for ~50 languages open with syntax highlighting; **Markdown/HTML** get a **Rendered ↔
  Source** toggle, and Source is **editable + saveable** (back into the library or a download)
- **Open once or add to library** — opening any file asks whether to keep it or just view it
- **Scroll view _and_ page view** — live toggle (no re-render)
- **Folder-structured library** — covers + progress bars, **folders** (create / rename / delete,
  breadcrumb navigation, move books between folders), **most recently opened first**,
  **multi-select import**
- **Resume** — reopens to the exact last position per book (survives refresh/close);
  **auto-restores the last book** on launch
- **Contents panel** — **Chapters** (jump to any, including chapters **nested inside parts**),
  **Bookmarks**, and **Highlights**
- **In-app Help & guide** — a built-in, platform-aware user guide covering every feature and
  tip, opened from the **?** button in the Library
- **Search** — find in the **current chapter** or the **whole book**, with highlighted
  excerpts; tap a result to jump
- **Go to** — jump by **percentage**, or by **page number** if the book has a page list
- **Bookmarks** — bookmark the current page; jump to / delete from the panel
- **Highlights & notes** — select text → colour highlight (yellow/green/blue/pink),
  add a note, or copy; highlights persist and redraw on reopen
- **Book details page** (ⓘ on each library book, or in the reader's Contents panel) — cover,
  metadata (format, size, language, publisher), **total words / characters / pages**, a chapter
  list (**including chapters nested inside parts**) with **per-chapter page ranges** (estimated
  for your current font size & margins), **editable title/author** (saved in-app, and written
  into the EPUB file), and **audiobook linking** (see below)

### Listening
- **Read aloud (TTS)** — play / pause / **stop**; starts from your **selection** (or the
  first word of the current view); auto-scroll; voice + speed.
  Uses **Web Speech** on desktop/iOS and the **native Android TextToSpeech** engine on Android
- **Configurable read-along highlight** — highlight the **current word**, the **current
  sentence**, or **both at once**. Each layer is **fully styleable** (Settings → Read aloud →
  ⚙): background & text colour with **opacity**, **underline** (solid / double / dotted /
  dashed / wavy) and thickness, **strike-through**, **font style** and **font weight
  (100–900)**. A live preview shows the result
- **Audiobook** — link audio (M4B/MP3/…) from the **book details page**; choose a **folder**
  *or* **individual files** (every platform). The **mapper** assigns files to chapters
  (incl. chapters **nested inside parts**): **reorder** with ▲▼, **pin** some manually, tick the
  target chapters and **Auto-fill** the rest in order. One file can span several chapters;
  several files can share one. Non-audio files are ignored
- **Audio queue** — a horizontal **queue strip** (current centred) + an expandable **track list**
  with durations; **per-file resume** (each file remembers where you left off, toggleable),
  **repeat off / one / all**, and a per-book **continuous mode** that plays straight through like
  a music player, ignoring the chapter map
- **Player bar** — **TTS** is one simple bar (**⏪10s · play/pause · stop · 10s⏩ · speed**);
  **audiobooks** use **⏪10s · play · 10s⏩ · ⋮** with a *more* sheet (repeat, prev/stop/next,
  speed, resume). The ▶ button chooses Text-to-speech or Audiobook
- **Speed** — a slider from **0.05× to 10×** (1× centred, exponential so slow speeds get fine
  control) plus presets **0.25× · 0.5× · 0.75× · 1× · 1.25× · 1.5× · 1.75× · 2× · 3×**
- **Auto-advance** — keep playback (TTS *and* audiobooks) flowing into the next chapter, or stop
  at each chapter's end (toggle in Settings → Reading aids)
- **Headphone / lock-screen controls** — hardware & Bluetooth media buttons (play / pause /
  skip) drive both TTS and the audiobook via the Media Session API

### Sync & backup (opt-in)
- **Google Drive sign-in** (Library → **⟳ Sync**) — OAuth per platform: token popup on web,
  loopback + PKCE on desktop, Custom Tab + custom-scheme on Android. Your data lives in **your
  own Drive**; nothing touches a server we run
- **Progress sync** — reading position, bookmarks/highlights and audio position merge with
  **furthest-progress-wins** (page 20 beats page 12). **Themes & settings stay per-device**
- **Whole-library sync, your choice** — per book, **Add to / Remove from cloud library** on its
  details page. Synced books are stored as their **original files in your folder structure**,
  mirrored inside the Drive `Reader` folder (browsable), with audiobooks under an opt-in toggle
- **Offline backup file** — Export/Import a portable JSON of your progress without the cloud
- See [`SYNC_SETUP`](src/cloud.ts) (the `SYNC_CONFIG` block) for the per-platform OAuth client ids

### Appearance
- **Themes** — Light, Paper, Sepia, Gray, Solarized light, Mint, Rose, Dark, Nord, Solarized Dark, Dusk, Midnight, Ocean, OLED Black — each with its
  own **multi-colour progress/slider gradient** and a sleek, slim **theme-specific scrollbar**
- **Typography** — font family, size, line spacing, **text alignment** (left/center/right/
  justify), **hyphenation**, and **4 independent margins** (top/right/bottom/left); trailing
  space in scroll mode so the end isn't glued to the edge
- **Bundled reading fonts** (OFL, inlined for offline use) — Literata, Bitter, Lora,
  Merriweather, Inter, Atkinson Hyperlegible, OpenDyslexic
- **Immersive view** — auto-hiding bars that float over the content (no reflow),
  with an "always show header" option
- **Keep screen awake** while reading (prevents the OS auto-dim / sleep)

### Platform & system
- **File associations** — "Open with Reader" for `.epub`, `.mobi`, `.azw3`, `.fb2`, `.cbz`,
  `.pdf` (macOS, Windows, Linux, Android; iOS Document Types)
- **Float over other apps** — always-on-top + focus-based opacity (desktop) /
  **Picture-in-Picture** (Android, YouTube-style) via the 📌 button
- **Hardware keys** — ◀◀/▶▶ media keys turn pages on macOS (no `fn`), arrow keys everywhere,
  and **volume-button paging** on Android (released automatically while reading aloud)
- **Platform-aware settings** — only the relevant options are shown per platform; everything
  is toggleable

### Notes / known limits
- **TTS read-along highlight** (word *and* sentence) needs the speech engine to report word
  boundaries — `onboundary` on desktop/iOS, `onRangeStart` (Android 8+) on Android. A few
  voices don't report them, in which case speech still works without the moving highlight.
- **Audiobook sync is chapter-level** — plain audio files carry no per-word timing, so there's
  no read-along word highlight for audiobooks (that needs an EPUB3 media-overlay book).
- **File associations** are configured once in
  [`tauri.conf.json`](src-tauri/tauri.conf.json) (`bundle.fileAssociations`); Tauri registers
  them per-platform at build time. Re-install the app after building for the OS to pick them up.
- **Picture-in-Picture is Android-only.** iOS restricts PiP to video playback, so the reader
  can't float over other apps on iPhone/iPad.
- Opening books from **Google Drive** (or any cloud) already works through the system file
  picker / "Open with" — the file is copied into the library on open.
- **Cloud sync needs your own OAuth client ids** (free) — create them in Google Cloud Console
  and paste them into `SYNC_CONFIG` in [`src/cloud.ts`](src/cloud.ts); see the comments there.
- **Unsupported (for now):** binary document formats like **DOCX, CBR (RAR comics), DjVu** —
  those need heavy converters/WASM. Plain-text and source formats are all covered by the viewer.

---

## Recommended IDE setup

- [VS Code](https://code.visualstudio.com/) + [Tauri extension](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

---

## Privacy

No analytics, no ads, no tracking. The network is used only for what you turn on: Google
Drive (book sync, Study audio) and the vault's GitHub repository (Study notes). All books,
reading positions, bookmarks, highlights, review schedules and settings stay on the device.

## Notes, fonts and folders (30 Nov 2026)

- **Fonts:** iA Writer Quattro, IBM Plex Sans/Serif, Source Serif 4, Crimson Pro, EB Garamond, Noto Serif (regular,
  italic, bold), plus JetBrains Mono, Fira Code and IBM Plex Mono for code; the text fonts are also in the book reader.
  All SIL Open Font License (`src/fonts/licenses/`).
- **Notes:** reading typography, six colour schemes (Auto, Paper, Sepia, Night, Nord, Solarized), syntax highlighting,
  Copy buttons, Outline.
- **Local folders:** add folders of books on the Mac or the phone; each book card shows where it is.


## Voices and versions while listening (30 Nov 2026)

- **Chapter page:** three rows of choices — *Listen to* (audiobook, spoken, exam focus, reversed, revision), *Voice*
  (★ = your preferred voice, ✓ = on this device) and *Version* of that voice (v1/v2, normal speed, old names). The chapter
  keeps its pick (per device), and the download rules fetch that pick.
- **Player:** the 🎙 button opens *Voice and version* for the part you are on. Pick another voice or version and the
  player carries on at the **same part** (matched by subtopic id such as `pol2-02`, else by title), at the same share of
  that part. A track not on the device downloads while you keep listening, then the switch happens.
- **PDFs on older phones:** pdf.js gets small fallbacks (`URL.parse`, `Map.getOrInsertComputed`,
  `Uint8Array.toBase64/fromBase64/toHex`, `Promise.try`) so PDFs open on WebView 124.
- Logic: `src/audioVariants.ts`; tests on the real media index: `node scripts/test-audio-variants.mts`.

## Every note, full player, tidy buttons (1 Dec 2026)

- **Every note:** the sync now fetches every `.md` in the vault (Home, README, `practice/`, `Progress/`, `tools/`), not only
  the areas' folders; the Notes tab shows them under *All*, like Obsidian. Folders starting with `.` stay hidden.
  `WANTED_RULES` in `src/vault.ts` forces one full pass when the filter changes.
- **Full player:** tap the mini player. Part title, voice, *This part* and *Whole track* scrubbers (part ticks; the exact
  time and part show while you drag), tap the time to type one (`1:02:33`, `62:33` or minutes `62`), ±5 s, ±30 s,
  previous/next part, speed, parts list. Back or ⌄ closes it.
- **Buttons:** Study tabs are one segmented bar (labels never spill), voice chips are one centred line, and the player's
  seek bars show their track again (`--pct`, not `--fill`).

## Git once, Wi-Fi for the rest (1 Dec 2026)

- **Connect your notes card:** a device without git that knows the repository (from `.reader/config.json` → `git`, or the
  Drive library's `vault` field) offers *Open GitHub* (a pre-filled fine-grained token form) and a field to paste the
  token. The ⚙ form is pre-filled with the repository too.
- **Token over Wi-Fi:** `GET /reader/git` gives a paired device the repository, branch and token, sealed with AES-GCM
  under a key made from the pair key (the LAN channel is plain HTTP with signed requests). Unpaired or forged requests
  get 401. So the token is typed on one device; every device paired with it connects itself.
- **Wi-Fi sync always on:** on start, every 10 minutes, when the app comes back and after pairing — not only without
  internet. Notes: the newer vault copy comes over, and a device with no copy may start from a paired one
  (`canStartFrom`: config present, ≥ 20 files). Progress: merged both ways.
- **Audio over Wi-Fi:** a download asks paired devices first (`/reader/audio-has`, then `/reader/audio` in 4 MB chunks);
  Drive is only the fallback, so a phone needs no Drive for audio when the Mac is around. A device sends tracks it has
  downloaded; the Mac app also sends tracks from Google Drive's folder on the Mac (`drive_audio`: found by name and size
  under `My Drive/<audioRoot>`). Android writes the chunks into the native player's files (`studyPart*`), so the car
  and the notification player work as before.
- Tested: two Node devices running `src/lan.ts` (token arrives, never in clear on the wire; 401 when unpaired or
  forged); a 97 MB track Node → emulator and back, byte-identical; `cargo test` finds a track in a fake Drive folder.

## Settings shared through Drive's hidden app folder (1 Dec 2026)

- `reader-shared.json` in Reader's **appDataFolder** (scope `drive.appdata`): not shown in Drive and not readable by
  other apps; every Reader client (Mac, Android debug/release, web) is in one Google Cloud project, so all devices
  share it. Sections: **git** (repository, branch, token), **runner** (Mac runner address + token), **listen**
  (preferred voice, speed), **picks** (each chapter's voice and version), **look** (note fonts, colour scheme).
  Device name, local folders, storage limits, text size and pairing keys stay on each device.
- Rules (`src/sharedSettings.ts`, tested in `scripts/test-shared-settings.mts`): newest change wins per section; a
  device that never synced a section takes Drive's value; an empty value (forgotten repository) never spreads.
- Runs on start, every 10 minutes, when the app comes back, after connecting Drive or git and after saving the runner.
  Devices signed in before 1 Dec need **Reconnect Drive** once (the Set up card asks).
- Together with Wi-Fi sync: the token reaches a new device through Drive anywhere with internet, and through Wi-Fi at
  home without internet.

## Download chips and per-subtopic audio files (1 Dec 2026)

- **Download state** on chapter rows, the chapter page and On phone: a blue chip that fills while it downloads
  (`⬇ 42 of 115 MB · 37%`) and a green one when the file is here (`✓ on this Mac` / `✓ on this phone`). The listening
  % stays on the right of the row.
- **Per-subtopic files:** a track may carry `sid` (its subtopic). The chapter's files of one kind, voice and version form
  a set (`setOf` in `src/audioVariants.ts`): it downloads and is removed as one, the Parts list and the full player run
  through every file (times add up), the next file starts when one ends, next/previous part cross files, and voice or
  version switches land in the file of the same subtopic. `build_library.py` sets `sid` from the file name
  (`12 pol1-07 … - spoken.m4b`) and calls the kind "… (per subtopic)". On Android the set plays as one native
  queue: StudyService queues the file and the next files of its set that are on the phone, so ExoPlayer goes on
  with no gap, also with the screen off and in the car; a file not yet downloaded ends the queue, and the app
  downloads it and goes on.

## New structure: five sections and one Settings (1 Dec 2026)

- **Sections** (`src/nav.ts`): Today · Library · Notes · Listen · Review, equal weight, as a bottom tab bar on phones and a
  left sidebar at ≥ 900 px (the Mac), plus Settings. The app opens on the last section (Today at first), not inside
  the last book; Today's *Continue reading* is one tap back into it.
- **Same frame everywhere:** a 56 px header (title left, ⚙ right), search, view tabs (underlined: Chapters | On this
  device; Cards | Practice | Plan), filter pills (All | UPSC | FAANG), then rows (title, one line under it, value or ›).
  16 px gutters; content limited to 980 px on wide windows. Detail screens slide in with a back arrow; tabs stay.
- **Design tokens:** one type scale, one 4-point spacing scale, set radii and colours that mean the same thing on every
  screen (green done, amber behind, red problem). Every button is at least 44 px tall to tap.
- **One main button per screen:** on Today, whatever you used last (book or audio) is on top with *Resume*; while
  setting up, *Connect* is the main button.
- **Sync pill** in the header: Synced · 5 min, Syncing, Sync problem (red) or Not connected. Tap it for the details.
- **Undo, not "Are you sure?":** removing a book, a folder or downloaded audio shows *Undo* for 6 seconds.
- **Keyboard (Mac):** ⌘1–5 sections, ⌘, Settings, ⌘F search (find in book while reading), Space play or pause.
- **Recent notes:** the notes you opened last, at the top of Notes and on Today.
- **Test (Review → Test):** about 8,000 questions read from the notes: true/false self-tests and fact traps, MCQs,
  Prelims and Mains PYQs, Mains questions with frames and model answers, why-questions, inference sets, one-word and
  match-the-following from "Words you will see". Choose kinds, PYQs only, 10/20/50 and not seen or missed; or one
  random question; or one subject; or *Test* on a note. Score at the end, *Retry missed*, and a link from every
  question to its place in the note. Keys: t/f, a–e, 1–3, Enter.
- **One Library (2 Dec 2026):** tabs are Today, Library, Review. Library opens on Recent, then Study (UPSC, FAANG), Books and More. A subject folder lists its **chapter bundles** first (each with its own play button), then folders, notes and pages. Opening a bundle shows the note with a **Listen bar** on top (Listen or Resume, voice and length, Voices and parts, the chapter's interactive pages). Notes and Listen are gone as tabs; audio files on this device moved to Settings → Storage.
- **Books on the Library screen (2 Dec 2026):** the books sit under the Study folders on Library's main screen (no separate Books screen), with **Grid** and **List** views (`books:view`, per device), ＋ New folder and ＋ Open book. The phone's back button goes up one folder at a time (Library › UPSC › subject), then to Today.
- **Editing notes (2 Dec 2026):** Settings → Sync → Editing notes. "Edit notes in Reader" is shared by all your devices (shared settings section `edit`); "This device only pulls" keeps one device read-only. A note gets an **Edit** chip: its Markdown in a text box, **Save and push** writes one commit (`Edit: <note> (<device>)`). The save goes through only if git still has the copy the edit started from; if another device changed it first, nothing is written and Reader asks "Keep mine" or "Take theirs". Unsaved text is kept as a draft (`note:draft:<path>`) and comes back on the next Edit. Only `.md` notes outside dot-folders can be written. Needs a token with Contents: read and write.
- **Read or Edit when a note opens (2 Dec 2026):** Settings → Sync → Editing notes has "Notes open in" (default **Read**) and "New notes open in" (default **Edit**), shared by all your devices. Each device remembers the mode last used for each note (`note:mode:<path>`: Edit when you start editing, Read after Done, Cancel or Save) and opens it that way next time; leaving a note with Back keeps its mode. A jump to a heading, subtopic or search hit always opens in Read.
- **Exam odds (3 Dec 2026):** Review → **Odds**. Reader reads the 📈 lines that the vault's `upsc_scores.py` writes in the UPSC notes (no extra file): per subtopic "Exam odds" and per chapter "Topic odds", each PYQ cycle · Prelims↔Mains · current affairs · overall, 0–100. Each row shows the odds bar beside a **You** bar (the share of that part's questions you got right the last time, from Test; questions carry the subtopic id) and has **Read** (opens the note at the subtopic) and **Test** (that part's questions). Show subtopics, chapters or subjects (a subject = ½ highest + ½ average of its chapters, rounded as Python does, so it matches `UPSC/00 Table of Contents.md`); sort by **Study next** (odds × (1 − known)) or by any one number; filter by subject and by the area chips. **Test the top 20** takes one question from each part at the top in turn, missed and untried first. Today shows the three parts most worth studying next. Code: `src/examOdds.ts`; test: `scripts/test-exam-odds.mts`.
- **New note:** "＋ New note" at the end of a Library folder (when editing is on) asks for a name and makes `<folder>/<name>.md` with a `# <name>` title as one commit (`New note: <name> (<device>)`). It refuses a name that is already in the folder or in git, so nothing is overwritten.
- **Book bundles:** one card for a book's copies, versions and volumes (EPUB and PDF, 2006 and 2013 editions, volume 1 and 2). The sheet opens any copy, Listen (audio from Drive, downloaded the first time), Add audio, Remove from bundle, Add a book. Bundles are made by hand: in the vault's `.reader/bundles.json` (the `book-bundles` skill keeps it up to date) or with "Bundle with…" on a book.
- **Accessibility and design pass (antislop audit 001, 2 Dec 2026):** every text passes WCAG AA in all 14 themes and every note scheme; 44 px touch targets; zoom allowed (Android follows the phone font size); keyboard cards and a clean Tab order; named icon buttons; reduced motion respected; no em dashes or emoji icons in app text; book covers in one of eight cloth colours; solid progress bars. Direction in `DESIGN.md`; audit and report in `anti-slop/`.
- **Drive libraries:** any Google Drive folder of books can be a library. The vault config adds `Books` (`"library": true`); **＋ Drive folder** in the Library adds more (shared with your other devices). Every book in the folder and its subfolders is listed under "In Google Drive"; tap one to download it, and it opens and joins the Library.
- **Web app (iPad, any browser):** https://reader-g09.pages.dev, built by Cloudflare Pages from `master` on every push. Safari → Share → Add to Home Screen opens it full screen; it works offline, shows "A new version of Reader is ready · Reload" after a deploy, and its build is in Settings → Help and about. Sync is the same as on the phone (git, Drive, shared settings, Test scores); Wi-Fi device copying is only in the Mac and Android apps.
- **Interactive pages work offline and keep their state:** the story, map and study pages bring their libraries and fonts with the app, remember where you were (theme, answers, progress), and their links to IDs (`obsidian://search?query=pol4-03`), notes and other pages open inside Reader.
- **Search by ID:** type `pol4-02` (or `POL4 2`) and press Enter to open the note at that subtopic; `pol4` lists the chapter's subtopics, `pol` every Polity ID, `pol-07` subtopic 7 of each Polity chapter, `C05` a FAANG topic.
- **Test scores and drafts on every device** (through Drive, like shared settings): answers on the phone and the
  Mac add up; a written draft follows you, newest edit first.
- **Library = books only.** Study, Sync and Help left its header (tabs and Settings now). No breadcrumb at the top.
- **Settings:** Sync (GitHub, progress, Drive, book sync, Wi-Fi devices) · Reading (opens the in-book panel) · Notes ·
  Listening · Storage · Code · Help and about — replacing the long Study ⚙ sheet.
- Layering fixed: sheets and menus come above every section; the dimming layer no longer covers the Library.
- Checked at 375 px and 1280 px: every section, view and Settings group, button text centred (measured), back from any
  section top goes to Today.

## Skip parts of notes (1 Dec 2026)

- **Skip** chip in a note's header (next to Outline). It opens a panel of toggles, and each shows how many parts of the open note it covers:
  - **Content:** Beyond the book (🔍 boxes and sections), More details (📚 further reading), Then → now.
  - **Orientation:** Introductions (the text under the note's title, under "Chapter N —" and under each "Part …"), What's in this chapter (Contents, layout and reading-order boxes, "… at a glance", mind maps, Article maps), Sources and resources.
  - **Exam:** Mains — how to write it, Prelims — what they ask, In short.
  - **Practice:** Questions and self-tests (✅ self-tests, PYQ lists, MCQs, practice and current-affairs questions, flashcards), and **Answers**, which are blurred, not removed: tap one to see it.
- **Presets:** Show everything · Book only (no beyond-the-book, more details, Then → now, sources) · Quick revision (only the essentials, Then → now, Mains, Prelims and In short) · Practice (answers hidden).
- **Markers:** a skipped part leaves one line, "⤼ Skipped · More details …". Tap it to read that part. The markers can be turned off.
- **Never skipped:** 📘 The essentials, subtopic headings (A6., B11. …) and their 🔖 ID lines, the breadcrumb.
  Going to a subtopic (ID search), a heading link or the audio's place opens the skipped part around it. Outline lists only what is shown.
- **Saved:** per device (`notes:skip`) and shared with your other devices through Drive (section `skips`).
- Parts are found by box titles and headings the vault already uses, so no note needs special marks. Logic: `src/noteSkip.ts`.
  Tests on the real vault: `node --experimental-strip-types scripts/test-note-skip.mts` (514 notes, 4,112 boxes, 4,921 headings: every known title lands in its kind, and no essentials box or subtopic heading is ever skipped).

## Earlier IDs (3 Dec 2026)

- UPSC chapters became syllabus topics, so subtopics got topic IDs (`polt3-06` = Polity topic 3, subtopic 6). Each 🔖 line keeps
  the old ID: "🔖 **ID `polt3-06`** · earlier `pol4-06` · …".
- **ID search** finds either name. A topic or subject query lists a subtopic once, under its current ID. Logic: `src/idIndex.ts`;
  tests: `node --experimental-strip-types scripts/test-id-index.mts` (aliases, a moved subtopic, loose typing of `polt3 2`).
- **Old audio still lands right:** the audiobooks' part marks use the earlier IDs. A part whose subtopic moved to another note
  (Anthropology units 1.2 and 1.3) opens that note, and Follow audio follows into it.

