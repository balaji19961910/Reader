# EDD — Reader Study system

| | |
|---|---|
| **Status** | Built: phases 1–5 (git sync, media index, Obsidian rendering, flashcards, study plan, progress files in git, practice problems in git, running code). Android player, Android Auto and the Mac-runner connection from a phone are built but not yet tested on a device. |
| **Repositories** | `Reader` (this app) · `whatnext` (Obsidian vault: notes, config, media index, builder) |
| **Last updated** | 30 Nov 2026 |

## 1. Context

Study material is spread over four places: an Obsidian vault in git (about 256 notes, 39 interactive pages),
about 150 audiobooks in Google Drive, PDFs on one Mac, and a separate study-tracker web app (LearnTrack).
The tracker's materials (the 12-month UPSC book plan, holidays, 13 study pages) now live in the vault as plain
files; the tracker itself, with its accounts and database, is not used.
Listening happened in a generic audiobook app with an unordered library and no useful Android Auto support.
On the iPad, the only editor that works is Obsidian.

This document describes how Reader reads all of it as one library, without becoming a second source of truth.

Since phases 4–5 the vault also holds the code-practice app and its 228 problems (`practice/`), and Reader shows
and runs them.

## 2. Goals and non-goals

**Goals**

- One library ordered as **Area → Subject → Chapter → Subtopic**, with notes, pages, audio and cards side by side.
- **Text in git, big files in Drive.** A note links a file by name, so a file can move between git and Drive
  without any note changing.
- **Same configuration on every device.** It lives in the vault (`.reader/config.json`), not in app settings.
- **Obsidian parity for reading:** callouts, wikilinks, embeds, Mermaid, Dataview, Spaced Repetition cards.
- **Offline first.** After a sync, notes, diagrams, queries and cards work with no network. Audio plays only
  from local files, under fixed download rules.
- **Hands-free listening:** a native player, lock-screen controls and Android Auto, with subtopic titles as tracks.

**Non-goals**

- Editing notes. Obsidian is the only writer of notes. Reader writes one file only: its own progress file
  (§5.4), which no other device or person writes, so git never has to merge.
- Running Obsidian plugins. Reader re-implements the read side of the few that the vault uses.
- Streaming audio in the car. Only downloaded files are listed in Android Auto.

## 3. Architecture

```mermaid
flowchart LR
  subgraph Mac["Mac (author)"]
    OB["Obsidian"] -->|edit| VAULT["whatnext vault"]
    BUILD["build_library.py"] -->|reads| CFG[".reader/config.json"]
    BUILD -->|ffprobe + Drive ids| DRV
    BUILD -->|writes| MEDIA[".reader/media.json"]
  end
  subgraph iPad
    OBI["Obsidian + Obsidian Git"]
  end
  VAULT -->|git push| GH[("GitHub repo")]
  OBI <-->|pull| GH
  DRV[("Google Drive<br/>UPSC Audio · Study Files")]
  subgraph Reader["Reader app (Android · macOS · web)"]
    SYNC["vault.ts<br/>git sync"] --> IDB[("IndexedDB<br/>vault copy")]
    IDB --> LIB["study.ts<br/>library model"]
    LIB --> UI["Study screens"]
    UI --> R["Renderers<br/>marked · mermaid · dataview · flashcards"]
    LIB --> RULES["Download rules"]
    RULES --> STORE["Audio files<br/>(native dir / IDB)"]
    STORE --> PLAYER["Player<br/>ExoPlayer / &lt;audio&gt;"]
    PLAYER --> AA["Android Auto<br/>lock screen · Bluetooth"]
  end
  GH -->|"REST: branch → tree → blobs"| SYNC
  UI -->|"Contents API: PUT Progress/&lt;device&gt;.md"| GH
  DRV -->|"files/{id}?alt=media"| RULES
  subgraph MacRun["Mac: practice app"]
    SRV["server.py + store.py<br/>files.db = local index"] <-->|"disk.py: write-through,<br/>read back on change"| PF["practice/problems/"]
    RL["remote listener :8778<br/>token only"] --> SRV
  end
  PF -->|git push| GH
  UI -->|"Python: Pyodide worker<br/>JS: sandboxed worker"| RUN["Run tests on the device"]
  UI -->|"Java · Rust: POST /api/remote/run"| RL
```

Two stores, one direction each:

- **git** holds every text file. Reader reads it through the GitHub REST API. With a read-and-write token it
  also writes its own progress file there, and nothing else.
- **Drive** holds the binaries. Reader downloads them by **file id**. The ids come from `.reader/media.json`,
  so nothing is uploaded twice and Reader never searches the whole Drive.

## 4. Components

| Component | Where | Responsibility |
|---|---|---|
| Vault config | `whatnext/.reader/config.json` | Areas and their folders, skipped folders, text and binary globs, Drive folder names, audio kinds and play order, player defaults |
| Media builder | `whatnext/tools/reader-library/build_library.py` | Copies git-ignored binaries to Drive → `Study Files/<same path>`. Reads Drive ids (xattr, then the DriveFS database). Probes duration and chapter marks (cached). Parses the chapter table. Writes `.reader/media.json` only when its content changes. |
| Git sync | `src/vault.ts` | Branch head → recursive tree → raw blobs for changed shas only; 6 in parallel, 30 s timeout per request; stored as one IndexedDB record |
| Library model | `src/study.ts` | Builds notes, pages and chapters from the vault copy and the media index. Indexes tracks, notes by name and cards. Falls back to the older single Drive file when no repository is set up. |
| Markdown renderer | `src/study.ts` | Obsidian syntax → Markdown (fences protected first), `marked`, then DOM passes: callouts, heading keys, subtopic-ID anchors, note links |
| Diagrams | `src/mermaidView.ts` | Mermaid loaded on first use (separate chunk); drawn when near the screen; one at a time; full-screen pan and zoom |
| Queries | `src/dataview.ts` | DQL parser and evaluator over the vault copy (read-only) |
| Cards | `src/flashcards.ts` | Spaced Repetition card parser; SM-2 style schedule kept on the device |
| Plan | `src/plan.ts` | Parses plan notes: `## Month N` blocks dated from the note's `plan-start` and `plan-block-days`, `###` sections, `- [ ]` items with page ranges. Computes today's block, the next chapter and pages a day per book, "behind" pages, catch-up blocks. Pure functions |
| Progress | `src/progress.ts` | Plan ticks on the device, the progress file format (properties + readable lists + a `json` block), merge rules |
| Progress writer | `src/vault.ts` `putProgressFile` | One commit per save through the Contents API. Refuses any path outside `<progress folder>/*.md`. Updates the local copy so the next sync does not download the file again |
| Practice files | `whatnext/practice/disk.py` + `store.py` | One folder per problem. Every write in the store also rewrites that folder (unchanged files untouched). On first use and when files change on disk (checked at most every 10 s), changed folders are read back through the store's own checks; deleted folders remove the file (not more than 20 at once). |
| Practice model | `src/practice.ts` | Problems from the synced folders; links a folder to a note by its leading number (`04-prefix-sums` → `dsa-topics/04-*.md`) |
| Runner | `src/runner.ts`, `src/pyWorker.ts`, `src/jsWorker.ts` | Builds the same files as `server.py prepare()` with the practice app's own `driver.py` / `driver.js` from git; runs them in a worker with a hard time limit; parses the driver protocol; compares like `server.py compare()`. Java and Rust go to the Mac runner. |
| Editor | `src/practiceEditor.ts` | Its own CodeMirror view; drafts are kept per problem and language on the device |
| Mac runner | `whatnext/practice/server.py` (`RemoteHandler`) | Opt-in second listener (port 8778) when `PRACTICE_REMOTE_TOKEN` is set: only `GET /api/remote/info` and `POST /api/remote/run`, Bearer token compared in constant time, never saves code or history |
| Sources and setup | `src/study.ts` `applySources`, `setupCard` | Reads `.reader/config.json` `sources`; points book sync at `Reader/Books`; one **Set up** card for what is missing |
| Device file lists | `src/devices.ts` | `.reader/devices/<name>.json` (ids, names, sizes; no paths); location marks in the Library |
| Local folders | `src/localSources.ts` + native pickers | Folders of books on this device (kept on the device, never in git); listed in the Library, read on demand |
| Note look | `src/noteLook.ts`, `src/fonts.ts` | Note and code fonts, text size, six colour schemes, highlight.js (loaded on demand, 18 languages), Copy on code blocks, Outline of headings |
| Navigation | `src/nav.ts` | Five sections of equal weight (Today, Library, Notes, Listen, Review) and Settings: a tab bar on phones, a sidebar at ≥ 900 px. One level of navigation; detail screens slide in with a back arrow and keep the tabs; reading a book is full screen (`body.reading`). Back at a section top goes to Today, from Today it closes the app. main.ts (Library, reader) and study.ts (the other sections, Settings) register hooks |
| Design tokens | `src/styles.css` (`:root`) | One type scale (`--fs-xs` 11 … `--fs-3xl` 28, `--fs-read` 16 for note text), weights (`--fw-*`), a 4-point spacing scale (`--sp-1` 4 … `--sp-8` 32), radii (`--r-*`), semantic colours (`--c-ok`, `--c-warn`, `--c-danger`, `--tint-1…4`), secondary text `--o-muted` and the touch size `--hit` (44 px). New CSS uses tokens, not raw values. Every tap target is at least `--hit` tall; small icons on book cards keep their size and get a larger invisible hit area (`::after`) |
| Sync indicator | `study.ts` → `syncState`, `paintSync` | One pill in each section header: Syncing (blue, pulses), Sync problem (red), Synced · time (green), Not connected (grey). Derived from the last sync message; tapping it opens Settings → Sync, which shows the full message. The message is no longer printed on every screen |
| Undo | `src/undo.ts` | Deletes happen at once with an Undo bar for 6 s instead of a confirm box. Books and folders are restored from a copy kept in memory; downloaded audio is only hidden until the bar goes (getting it back costs a download). A pending delete finishes when the next one starts or the app goes to the background |
| Shortcuts and Recent | `study.ts` → `onShortcut`, `pushRecent` | ⌘1–5 (Ctrl on other systems) sections, ⌘, Settings, ⌘F search (in a book: find in book), Space play or pause when not typing. The last 12 opened notes (`study:recentNotes`): five at the top of Notes, three on Today. Today's most recent item (book or audio) comes first with the one filled Resume button; while setting up, Connect is the primary button |
| Design direction and accessibility | `DESIGN.md`, `src/styles.css` (per-theme `--o-muted`, `--accent-text`, `--ok/warn/danger-text`), `src/icons.ts`, `anti-slop/` | Secondary text fades the text colour (`color-mix(currentColor …)`), not opacity, so children with their own colour keep it. `--accent` is the fill (white text 5.17:1), `--accent-text` the readable accent per theme. The book reader is `inert` while a section covers it. Card parts that open things get `role="button"`, Tab and Enter (`makeOpenable`). Checked with a live contrast scanner (see the audit report) |
| Library and bundles | `src/study.ts` (`renderNotesTree`, `bundleRow`, `paintBundleBar`), `src/nav.ts` (`openBooks`), `src/bundles.ts`, `main.ts` (`bundleCard`, `openBundleSheet`, `pickBundleMate`) | Tabs: Today, Library, Review (old saved tabs "notes"/"listen" map to Library). Library is the vault tree with chapter bundles (a chapter belongs to the folder of its note); Books is the book library overlay, opened from Library with a back arrow (`body[data-books]`). Book bundles: `.reader/bundles.json` (git; the Drive library carries it and `config` for a device without git) plus the app's own `books:bundles` (shared settings section `bundles`, wins by id). Members are file names; bundled books are hidden from the grid. Drive audio is downloaded into the first copy (`storeAudio`) on Listen |
| Drive libraries | `src/driveShelf.ts`, `gdrive.ts` → `driveListTree`, `main.ts` → `renderShelf` | Folders of My Drive whose books you add yourself: `.reader/config.json` sources with `"library": true`, plus folders added with ＋ Drive folder (localStorage `sources:drive-user`, shared settings section `shelves`). The folder tree is listed (6 levels, book extensions only) at start and when the Library opens, at most every 10 minutes, cached in `sources:drive-scan`. A book id is `<file name>-<bytes>`, so a book once opened is listed only in the Library. Reads only: nothing is uploaded, moved or deleted in Drive |
| Web app | `src/webApp.ts`, `public/sw.js`, `public/manifest.webmanifest`, `vite.config.ts` (serviceWorker plugin) | Cloudflare Pages project `reader` (reader-g09.pages.dev) builds `npm run build` → `dist` from `master` (NODE_VERSION 22; no `.env.local`, so no client secrets in the bundle). The service worker is registered only in a plain browser and not in `npm run dev`: the core files are saved on install (unchanged ones copied from the old cache), the rest on first use, the page network-first; each build has its own BUILD id, so a deploy shows the update bar and Reload switches. Google sign-in uses the web client (token flow); its authorised JavaScript origins list the site |
| Interactive pages | `src/pageView.ts` (tested in `scripts/test-page-view.mts`), `scripts/fetch-page-assets.mjs`, `public/page-assets/` | Vault HTML pages open in a sandboxed iframe (scripts, forms, dialogs; no origin of its own). Before a page opens, the libraries it loads from the internet (Tailwind, AOS, Tabler icons, Google Fonts, CodeMirror) are put inline from `public/page-assets/` (fonts as data: URLs: woff2, Latin only, 3.3 MB in all), so pages work offline. A first script gives the page its own localStorage (kept by Reader as `page:<path>`), a sessionStorage, and safe `history.pushState`; it hands links back: `obsidian://search?query=<ID>` opens that ID, links to notes and pages open them, web links open in the browser. Script and image errors are reported to the console. Rerun `node scripts/fetch-page-assets.mjs` when pages use a new library |
| ID search | `src/idIndex.ts` (pure, tested in `scripts/test-id-index.mts`) | Every ID in the notes: the subtopic IDs on the 🔖 lines (`pol4-02`, under the subtopic heading) and FAANG topic IDs from note titles (`C05`). Built on the first search (about 20 ms for 300 IDs), reset when the library changes. The search box reads IDs loosely (`POL4 2`, `pol4-2`); `pol4` lists a chapter, `pol` a subject, `pol-07` subtopic 7 of each chapter; Enter on one exact ID opens the note at that subtopic |
| Questions and tests | `src/questions.ts` (pure), `src/testView.ts`, `scripts/extract-questions.mts` | The questions already in the notes, read by box title: self-tests and fact traps (true/false), MCQ boxes with their answer box, Prelims PYQ tables (recall), Mains and optional PYQs, twisted Mains questions, hinted questions, "Mains — how to write it" frames and model answers (writing), "why" tables, dimension wheels and inference sets (recall), and "Words you will see" tables (one word; match sets of four). Parsed in the app from the note text on first use, so git and Drive libraries both work. Review → Test picks a test (kinds, PYQs only, 10/20/50, any / not seen / missed), spread over notes. True/false, MCQ, one word (case, accents and one typo forgiven) and match are marked by the app; recall and writing are self-marked after the answer shows; writing has a timer (about 0.75 min a mark) and a draft kept per question. Scores and drafts reach every device through `reader-tests.json` in Drive's hidden app folder (`src/testSync.ts`, tested in `scripts/test-test-sync.mts`): each device writes only its own scores (by device id), and the scores you see add all devices together; a draft takes the newest edit, and a deleted draft is deleted everywhere. Local keys: `study:qres` (this device), `study:qres:others`, `study:qdraft:<id>` + `study:qdraft-at`. The script writes `.reader/questions.json` for other tools and checks every question |
| Voices and versions | `src/audioVariants.ts` | Kind, voice and version of a chapter's tracks; the per-chapter pick (`study:chosen`); moving to another track at the same part (subtopic id, then title, then share of the track) |
| Same-Wi-Fi sync | `src/lan.ts`, `src-tauri/src/lan.rs`, `LanServer.kt` | Pairing, signed requests, chunked book copy, offline vault and progress from paired devices ([SYNC-DESIGN.md](SYNC-DESIGN.md) §7) |
| Tracker import | `whatnext/tools/learntrack-import/import.mjs` | One-way copy of the study-tracker materials into the vault: Reading Plan note, Holidays note, study pages with their pictures inside them |
| Native audio | `StudyStore.kt`, `StudyService.kt`, `MainActivity.kt` | Downloads with a Bearer token; Media3 ExoPlayer in a `MediaLibraryService`; Android Auto browse tree; positions in SharedPreferences. A per-subtopic file carries `set` (its set's track ids); `StudyStore.queueFrom` queues it with the next files on the phone, one item per part, and positions and seeks use the part number in the media id (`tr:<id>#<part>`), not the queue index |

## 5. Data model

### 5.1 `.reader/config.json` (excerpt)

```json
{
  "areas": [
    { "id": "UPSC", "folder": "UPSC", "home": "UPSC/00 Start Here.md", "chapterTable": "UPSC/00 Start Here.md" },
    { "id": "FAANG", "folder": "faang-staff-engineer-prep", "home": "faang-staff-engineer-prep/dashboard.md" }
  ],
  "text":  ["*.md", "*.html", "*.css", "*.svg", "*.json"],
  "media": { "index": ".reader/media.json", "audioRoot": "UPSC Audio", "files": "Study Files",
             "binary": ["*.pdf", "*.m4b", "*.mp3", "*.m4a", "*.mp4", "*.epub"] },
  "audio": { "preferredKinds": [12, 1, 3, 13, 2, 4] },
  "player": { "voice": "Ava", "keepAhead": 2, "capMB": 2048, "evictDays": 7, "wifiOnly": true },
  "plan": { "notes": ["UPSC/zz Guide/Plan and Method/Reading Plan.md", "UPSC/zz Guide/Plan and Method/Study Plan.md"],
            "holidays": "UPSC/zz Guide/Plan and Method/Holidays.md" },
  "progress": { "folder": "Progress" }
}
```

The config holds no machine paths. Drive folders are named from *My Drive*, vault folders from the vault root.

### 5.2 `.reader/media.json`

```text
{ version, built,
  chapters: [ { key, subject, title, note, heading, idPrefix, pages[], order,
                tracks: [ { id (Drive), name, voice, version (v1/v2), code, kind, size, duration,
                            marks: [ { t, title, id (pol2-06) } ] } ] } ],
  files: { "<vault path>": { id (Drive), size, name } } }
```

A chapter comes from a row of the area's chapter table (the 🎧 rows of `00 Start Here.md`), or from an audio
folder that the table does not list. A mark's `id` links a point in the audio to the subtopic line
`🔖 \`pol2-06\`` in the note.

### 5.3 Device state

| Key | Store | Content |
|---|---|---|
| `vault:conf` | localStorage | repository, branch, token |
| `vault:data` | IndexedDB | `{ commit, synced, files: { path: { sha, text } } }` |
| `study:settings` / `study:state` | localStorage | player settings; current chapter, up-next queue |
| `study:pos` | localStorage (+ native prefs) | position per track: `t`, `dur`, `updated`, `finished` |
| `study:dl` | localStorage | downloaded tracks: size, time, manual flag, last played |
| `study:cards` | localStorage | schedule per card id: `due`, `interval`, `ease`, `reps`, `at` (last review) |
| `study:plan` | localStorage | plan ticks made in Reader: `{ key: { done, at } }` |
| `progress:device` · `progress:write` | localStorage | device name (the file name) · saving to git on or off |
| `progress:last` · `progress:savedAt` | localStorage | fingerprint of the last saved data (no change → no commit) · time of the last save |
| `studyBlob:<id>` | IndexedDB (web/desktop) | audio bytes; on Android the bytes are files in the app's private folder |

### 5.4a Practice problem folder — `practice/problems/<folder>/<id>/`

| File | In git | Content |
|---|---|---|
| `problem.json` | yes | id, title, folder, kind, function (signature), compare, examples, difficulty, tags, env, options, times, `sortOrder`, `largeTests` (indexes of the cases kept out of git) |
| `README.md` | yes | the notes (statement), exactly as typed in the app |
| `tests.json` | yes | `[{args, expected, note}]`, one case per line |
| `tests-large.json.gz` | **no** | cases larger than 20 kB (276 speed tests, 27 MB); copied to Drive → Study Files by `build_library.py`; `--restore-practice` copies them back |
| `code.<ext>` · `starter.<ext>` | yes | your code and the starter, one file per language |
| `solutions/` | yes | `NN-<name>.<ext>` + `solutions.json` (name, lang, notes, reference) |

`files.db` adds a `disk_state` table (file id → hash of its folder) so that start-up reads back only the folders that
changed. Run history (`submissions.db`) stays on the Mac.

### 5.4 Progress file — `Progress/<device>.md`

~~~~text
---
device: phone            updated: 2026-11-30T08:10:46Z
plan_done: 12            chapters_finished: 3            cards_reviewed: 340      ← read by Dataview on the iPad
---
# Progress — phone
## Plan chapters ticked in Reader · ## Audio finished · ## Listening now · ## Flashcards   ← for people
## Data
```json
{ "v": 1, "device": "phone", "updated": <ms>,
  "plan":  { "<item key>": { "done": true, "at": <ms> } },
  "audio": { "<Drive id>": { "t": 600, "dur": 1800, "updated": <ms>, "finished": <ms>? } },
  "cards": { "<card id>": { "due", "interval", "ease", "reps", "at" } } }
```                                                        ← read by Reader; one entry per line
~~~~

- An **item key** is a hash of the plan note path, the block heading, the section heading and the item text.
  Editing an item's text starts it again as not done.
- The folder is outside the dot-folder `.reader/` on purpose: Obsidian hides dot-folders, and the vault's
  `Progress/00 Progress.md` dashboard lists every device with Dataview.

## 6. Flows

### 6.1 Publishing (author side)

```mermaid
flowchart TD
  A["Write or edit notes in Obsidian"] --> B{"New audio or PDFs?"}
  B -- no --> P["git commit + push"]
  B -- yes --> C["Put audio in Drive → UPSC Audio/&lt;chapter&gt;/&lt;voice&gt;/"]
  C --> D["Run build_library.py"]
  D --> E["PDFs ignored by git → copied to Drive → Study Files/"]
  D --> F["Drive ids · ffprobe marks · chapter table"]
  F --> G[".reader/media.json (written only if changed)"]
  G --> P
  E -.->|"ids appear after Drive uploads;<br/>run again later"| D
```

### 6.2 Sync (app side)

```mermaid
flowchart TD
  S["Open Study / pull to sync"] --> H["GET branches/main → commit sha"]
  H --> U{"Same as stored commit?"}
  U -- yes --> DONE["'Notes up to date' — no more requests"]
  U -- no --> T["GET git/trees/{tree}?recursive=1"]
  T --> C["Fetch .reader/config.json (if its sha changed)"]
  C --> W["Pick wanted paths:<br/>inside an area · text glob · not binary · not skipped"]
  W --> X["Reuse files whose sha is unchanged"]
  X --> Y["Fetch changed blobs (raw), 6 at a time"]
  Y --> Z["Save one IndexedDB record; drop deleted files"]
  Z --> L["Rebuild library: notes · pages · chapters · cards"]
  L --> N["Push Android Auto catalog"]
```

Cost: an unchanged vault costs **1 request**. A one-note change costs **3** (branch, tree, blob). The first sync
of the current vault fetches about 300 blobs, well inside the 5,000 requests per hour that a token allows.

### 6.3 Rendering a note

```mermaid
flowchart LR
  MD["note text"] --> F1["strip properties"]
  F1 --> F2["protect code fences<br/>(also fences inside callouts)"]
  F2 --> F3["strip %% comments %%<br/>==highlight== · embeds · [[links]]"]
  F3 --> M["marked (GFM)"]
  M --> D1["callouts"]
  D1 --> D2["heading keys · 🔖 subtopic anchors"]
  D2 --> D3["Mermaid boxes (lazy)"]
  D3 --> D4["Dataview blocks → tables / lists / tasks"]
  D4 --> D5["relative .md links → in-app links"]
```

Fenced blocks are protected **before** comments are removed. Mermaid's `%%{init: …}%%` directives look like
Obsidian comments; without this order they would be deleted.

### 6.4 Download rules

```mermaid
flowchart TD
  R["Rules run: app open, chapter played, settings change"] --> W["Wanted = current chapter + up-next + following chapters, up to keepAhead"]
  W --> P["Per chapter pick one track: preferred voice, then preferred kind, newest version"]
  P --> E["Remove: finished > evictDays ago, or automatic and untouched > evictDays"]
  E --> C{"Over the size cap?"}
  C -- yes --> L["Remove least-recently-played automatic files"]
  C -- no --> D
  L --> D["Download wanted files that fit under the cap"]
  D --> G{"Wi-Fi only and on mobile data?"}
  G -- yes --> Wait["Wait for Wi-Fi"]
  G -- no --> Go["Download (native thread or streamed fetch)"]
```

Files you download yourself are never removed by the cap. They go only after you finish them and
`evictDays` pass. `planDownloads()` is a pure function, so it is tested without devices or network.

### 6.5 Playback and Android Auto

```mermaid
sequenceDiagram
  participant UI as Study UI (WebView)
  participant MA as MainActivity (bridge)
  participant SV as StudyService (Media3)
  participant Car as Android Auto
  UI->>MA: studyPlay(track meta, start)
  MA->>SV: MediaController.setMediaItem("tr:id@sec")
  SV->>SV: resolve → one clipped MediaItem per subtopic
  SV-->>Car: now playing "Ch 2 · 6 — …"
  Car->>SV: browse root → Continue · subjects → chapters → editions
  Car->>SV: play "tr:id"
  SV->>SV: resume at the saved position
  loop every 5 s and on pause
    SV->>SV: save position (SharedPreferences)
  end
  UI->>MA: studyPositions() on resume → merge newest
```

Each subtopic is its own clipped `MediaItem` (same file, start and end set), so the car and the lock screen show
the subtopic as the track title, and next/previous jump between subtopics. The car shows titles only, never
note text, because driver-distraction rules forbid it.

### 6.6 Flashcards

```mermaid
flowchart LR
  N["Note tagged flashcards/gs2"] --> P["Parse: q::a · q:::a · ? / ?? blocks<br/>skip code, tables, callouts, Dataview fields"]
  P --> ID["Card id = hash(note path + question)"]
  ID --> S{"Schedule on device?"}
  S -- yes --> Q
  S -- no --> SR{"Plugin review mark<br/>in the note?"}
  SR -- yes --> Seed["Start from the plugin's due date and ease"] --> Q
  SR -- no --> New["New card"] --> Q
  Q["Queue: due (oldest first), then up to 20 new"] --> RV["Review: Show → Again · Hard · Good · Easy"]
  RV --> Save["Save schedule (SM-2 style, ease 130–350)"]
```

A card's id comes from its question text. Editing an answer keeps its schedule. Editing the question starts the
card again as new.

### 6.7 Plan tab

```mermaid
flowchart TD
  N["Plan notes from config<br/>Reading Plan · Study Plan"] --> P["plan.ts: blocks · sections · items · pages"]
  T["Ticks: [x] in the note<br/>OR done in study:plan"] --> D{"done?"}
  P --> TD["today(): block that holds today<br/>(plan-start + (N−1) × plan-block-days)"]
  D --> TD
  TD --> C["Per book: next chapter · pages a day = pages left ÷ days left<br/>behind = expected pages by today − pages done"]
  TD --> CU["Catch up: earlier blocks with items left"]
  H["Holidays note (table)"] --> HL["Today / next 14 days"]
  C --> UI["Plan tab"]
  CU --> UI
  HL --> UI
  UI -->|"tick"| TK["setTick(key) → study:plan<br/>save to git in 2 min (a burst = one commit)"]
```

- An item ticked in the note can be unticked only in the note (Obsidian), so Reader never contradicts a note.
- Before the first block, the tab shows Month 1 as a preview with its pages a day.
- After a redraw the focus returns to the element at the same position (keyboard and TV remote).

### 6.8 Saving and merging progress

```mermaid
sequenceDiagram
  participant R as Reader (phone)
  participant G as GitHub
  participant O as Other device
  Note over R: tick · card graded · audio position
  R->>R: mark changed (save in 10 min, 2 min after a tick)
  Note over R: app hidden · Study closed · after a sync · timer
  R->>R: data unchanged since last save? → stop
  R->>G: GET contents/Progress/phone.md (current sha)
  R->>G: PUT contents/Progress/phone.md (base64, sha) = 1 commit
  G-->>R: 200 (409/422: sha moved → read again, retry once)
  R->>R: store the new blob sha in the vault copy
  O->>G: sync: tree changed → downloads Progress/phone.md only
  O->>O: merge per key: plan by at · audio by updated · cards by at (newest wins)
```

- A read-only token gets the message "The GitHub token can only read…" and the data stays on the device.
- Positions merged from other devices are used when you press play in Reader. The Android player in the car
  resumes from its own last position.

### 6.9 Practice: editing on the Mac, running anywhere

```mermaid
sequenceDiagram
  participant A as Practice app (Mac)
  participant S as store.py + disk.py
  participant G as git / GitHub
  participant R as Reader (phone)
  participant M as Mac remote listener
  A->>S: save code · edit tests · add solution
  S->>S: SQLite write, then rewrite that folder (changed files only)
  S->>G: (you) commit + push practice/problems
  G->>R: sync: only changed blobs
  R->>R: Python / JS: worker with driver.py / driver.js, time limit, compare
  R->>M: Java / Rust: POST /api/remote/run (token)
  M->>A: do_run(keepCode) — same runner as the app, nothing saved
  M-->>R: results per case
  G->>S: (you) git pull → folders changed → read back within 10 s
```

## 7. Key decisions

| Decision | Choice | Why |
|---|---|---|
| How notes reach the app | GitHub REST (tree + blobs), not a Drive bundle | Changes reach the phone on the next sync, with no Mac build step and no full re-download. The API sends CORS headers, so the same code runs in the WebView and the browser. |
| Git client | Plain REST, not isomorphic-git | Read-only access needs three endpoints. No pack files, no extra library. |
| Binary lookup | Drive file id in `.reader/media.json` | Reader never needs to list or search Drive. Files keep their place, and links work by name. |
| Who writes notes | Only Obsidian | No merge conflicts, and the phone's Obsidian Git stays pull-only. |
| Review and progress state | One file per device in git, newest change wins per key | No device edits another's file, so git never merges. Dataview on the iPad can read the summary. |
| Where progress goes | `Progress/` at the vault root, Markdown with a `json` block | Obsidian hides dot-folders; Markdown properties are what Dataview reads. |
| When progress is saved | On hide/close, after a sync, 2 min after a tick, else every 10 min; only if the data changed | Each save is a commit. This keeps the history readable (a few commits a day). |
| Tracker materials | Imported once as vault files; the tracker app is not run | One source of truth (the vault), no second database or account. |
| Practice storage | Folders in git are the source of truth; SQLite stays as an index | The server's search, tags and paging need no change. The store's own `normalize` checks every folder it reads. |
| Large test cases | Out of git, in Drive | 276 cases are 107 MB raw / 27 MB gzip; git and phone syncs stay small (2.9 MB). |
| Code on the phone | The practice app's own drivers, from git | Same calling rules and output protocol as the Mac, so a pass on the phone means a pass on the Mac. |
| Java and Rust | Sent to the Mac, opt-in, token-only listener | No JDK or rustc on a phone. The main app stays on 127.0.0.1 with its host and origin checks. |
| Obsidian plugins | Re-implement the read side | Obsidian plugins depend on Obsidian's private app API and cannot run outside it. |
| Mermaid | Bundled 11.17.2, loaded on demand | Works offline. It costs nothing until a note has a diagram. |

## 8. Security and privacy

- **GitHub token:** fine-grained, one repository. Contents **read-only** is enough to read. Saving progress needs
  Contents **read and write**. GitHub cannot limit a token to one folder, so the app enforces it: `putProgressFile`
  refuses every path except `<progress folder>/<name>.md`. The token is stored in the app's localStorage and is
  never logged or sent anywhere except `api.github.com`.
- **Mac runner token** is the only key to a service that runs code on the Mac. It is off by default, must be at least
  24 characters, is compared in constant time, and the listener answers only two paths. Anyone on the network with
  the token can run code: use it only on a trusted network. On Android release builds, plain HTTP is allowed only to
  `*.local` names (`network_security_config.xml`), so use the Mac's Bonjour name (`http://<name>.local:8778`).
- **Code run on the device** runs in a worker with no page access. The JavaScript worker has `fetch`,
  `XMLHttpRequest`, `WebSocket`, `importScripts`, `indexedDB`, `caches` removed. Python runs inside WebAssembly.
  The time limit is enforced by ending the worker; there is no separate memory limit beyond the browser's own.
- **Same-Wi-Fi sync** listens only while the app runs, answers only paired devices (signed requests, 2-minute window),
  and closes pairing after 5 wrong codes. Traffic is plain HTTP on the local network; see SYNC-DESIGN.md §8b.
- **Device name** is the progress file's name. Use a plain label ("phone", "mac"), not a host name.
- **Google scopes:** `drive.file` (book sync) and `drive.readonly`. The second is needed because Drive for desktop,
  not Reader, uploaded the audio. Reader reads only ids listed in the media index.
- **What goes in git:** `media.json` holds Drive ids, titles and durations; no paths or account data.
  Copyrighted PDFs stay out of git (the `.gitignore` rule) and go to the user's own Drive.
- **Mermaid** runs with `securityLevel: "strict"`. Dataview output may contain HTML (for example `<progress>`)
  written by the vault owner. The vault is trusted content.
- **No analytics.** The only network traffic is GitHub and Google Drive, and only after you set them up.

### 8.1 Live data: what can change it

GitHub and Drive hold live data. Every path that writes or deletes, and its guard:

| Store | Writer | Can delete? | Guard |
|---|---|---|---|
| GitHub (vault) | Reader `putProgressFile` | No | One `PUT` of `<progress folder>/<device>.md`; every other path is refused in code; Reader has no delete call. Sync and "Forget repository" only touch the device's copy. |
| GitHub (vault) | You (commit, push) | Yes | Commits only when you run them; check origin for phone/iPad "vault backup" commits before a push. |
| Drive: audio, PDFs, large tests | Reader | No | OAuth scopes are `drive.file` (only files Reader created) and `drive.readonly` (no writes). Drive refuses the rest. |
| Drive: book sync folder | Reader "Remove book from cloud" | Yes, its own files | Only after that explicit action, and only files Reader uploaded. |
| Drive (Study Files) | `build_library.py` | No | Copies to Drive, never deletes; replaces a Drive file only when the vault's copy is strictly newer, and says so when it keeps a newer Drive copy. Drive keeps earlier versions of a replaced file. |
| Vault `practice/problems/` | Practice app (`disk.py`) | Yes, a deleted problem's folder | Mirrors what you do in the app. A `git pull` that removes folders removes those files from the app, never more than 20 at once. Committed content stays in git history. |
| Vault Reading Plan | `import.mjs` | Overwrites | Only when you run it again (warned in the script and the note). |
| `~/.code-scratch/files.db` | Practice app | — | Local index, rebuildable from the folders. Backup from 30 Nov 2026: `files.db.bak-2026-11-30`. |

Tests never use live data: they run against a local stand-in for the GitHub API, scratch copies of the practice
database and folders, and a scratch Mac-runner instance.

## 9. Failure modes

| Failure | Behaviour |
|---|---|
| Token wrong or expired | "GitHub token not accepted" message; the last synced copy stays usable |
| Rate limit | Clear message; retry after the reset |
| Network stalls | Each request aborts after 30 s; nothing is saved half-way (the record is written once at the end) |
| Tree listing truncated (very large repo) | Warning in the console; files outside the listing are kept from the last sync |
| Audio not yet uploaded by Drive | Left out of the media index and listed by the builder; included on the next run |
| A diagram fails to parse | Error line plus the source text in place of the diagram; the rest of the note renders |
| Unsupported Dataview function | The block shows the error message; other blocks still render |
| Token can only read, and saving is on | Message in the Plan tab and ⚙; progress stays on the device; the next save tries again |
| Progress file changed between read and write | GitHub answers 409/422; Reader reads the sha again and retries once |
| A progress file is damaged or hand-edited | Its `json` block does not parse; that file is skipped, the others merge |
| A problem folder cannot be read (broken JSON) | Named in the server output; that file keeps its database copy; the others are read |
| Many problem folders disappear at once (more than 20) | Nothing is removed; a message says so (probably a moved or deleted folder) |
| A fresh clone has no `tests-large.json.gz` | The record of the large cases stays in `problem.json`; an edit does not drop them |
| Code never ends | The worker is ended at the time limit (5, 10 or 30 s); the next Python run starts a fresh one (about 1 s) |
| Mac runner unreachable or wrong token | A clear message; Python and JavaScript still run on the device |
| A study page touches `localStorage` | The imported pages use a stand-in store, so the sandboxed frame does not stop their scripts |

## 10. Testing

| What | How | Result (30 Nov 2026) |
|---|---|---|
| Git sync | A local stand-in API that serves the vault working tree (branches, trees, raw blobs) with `?ghApi=` in dev | First sync 297 files; unchanged → 1 request; one changed note → 1 blob; a deleted note removed; bad token → message, data kept |
| Dataview | Every Dataview block in the vault through `runQuery` (tsx script) | 14 / 14 queries run; `file.mtime` shows "—" (git has no per-file edit time in the tree) |
| Mermaid | Every diagram in the vault drawn in the browser | 254 / 254 drawn, including diagrams inside callouts and with `%%{init}%%` |
| Flashcards | Parser over the vault; scheduler intervals | 1,913 cards in 6 decks, ids unique; keyboard review in the browser |
| Download rules | `planDownloads()` with mock state | Keeps current + next 2 in the preferred voice; removes old finished files; respects the cap |
| Plan parser | `plan.ts` on the real Reading Plan and Study Plan (tsx script, 20 checks) | 12 blocks, 209 chapters, unique keys; Month 1 = 1–30 Dec 2026; 10 pages a day before the start; day 11 with nothing done = 100 pages behind; catch-up and "ended" states; Study Plan 37 items = 37 checkbox lines; 27 holidays |
| Progress save and merge | Stand-in API with `PUT /contents` (in memory) and a read-only switch; the app in the browser | Read-only token gives the message; a save writes one file; an unchanged save is skipped; a second sync downloads only the other device's file; a newer untick from another device wins, an older one loses; audio position and card schedule merge |
| Progress dashboard | The vault's `Progress/00 Progress.md` query through `runQuery` over a written file | One row per device with the summary fields |
| Practice export | All 228 files → folders, then a fresh `files.db` built only from the folders, compared with the original | Equal for all 228 (tests, large tests, solutions, code, order, times). Two data fixes in the original: one problem had 2 reference solutions (the one matching its reference code is kept), and 178 files had an older copy of their reference code (the rebuilt value is the reference solution's current code, which compiles and passes, checked on 8 problems) |
| Practice write-through | Scratch copies; every store write checked for exactly which files change | `set_code` → only `code.py`; title → only `problem.json`; solutions add/rename/delete; folder move; id rename; duplicate; delete; README and tests edited on disk read back; folder removed on disk; broken JSON reported; mass-delete guard; large-case record kept without the file. Also through the running app's HTTP API |
| Running code | The app in the browser on synced problems | Python 13/13 (first run 6.7 s with start-up, then 0.6 s); a wrong answer shows 8 failing cases; endless loops (Python, JS) stop at 5.0 s; printed output per case; JavaScript 13/13; `fetch` is not available in the JS worker; Java and Rust 15/15 through the remote listener; compile errors and a wrong token give messages |
| Android emulator (30 Nov 2026) | Debug and release builds on an Android 15 emulator, driven through the WebView's DevTools port; stand-in GitHub and scratch Mac runner through `adb reverse` | Sync 1,920 files; Plan, Dataview (12 blocks, 0 errors), Mermaid (3/3), Review; progress file written; Python 12/12 and 13/13, JavaScript 13/13, endless loop stopped at the limit, Java 14/14 and 15/15 via the Mac; native player PLAYING with the subtopic as the lock-screen title, media "next" moves to the next subtopic, a media "play" key with the app stopped resumes the last subtopic. Found and fixed: Run during an editor rebuild sent empty code; Python started only on Run (now when the problem opens); no `MediaButtonReceiver` (resume was refused); start-up read 28 MB (large pages now stored apart: 15 s → about 3 s) |
| Remote listener | A second server instance on scratch data | No or wrong token 401; other paths 404; the main app still refuses non-local Host headers (403) |
| Study pages in the frame | Each page loaded in Reader's sandboxed frame with an error probe | No script errors; dark mode button works; animations run; with the animation script missing, nothing stays hidden |
| Skip parts of notes (1 Dec 2026) | `scripts/test-note-skip.mts` on the real vault; the app in the browser with a stand-in API serving the vault's git HEAD | 514 notes classified, 0 essentials or subtopic headings skipped; Polity Ch 4: Quick revision hides 115 blocks behind 68 markers, a marker tap shows its part, answers blur and show on tap, a skipped "at a glance" heading opens when reached, the choice survives a reload, the panel fits a 375 px screen |
| Android | `aapt2` manifest dump of the debug APK | Service, permissions and Android Auto metadata present; device test pending |

Audio tests always run muted (`el.muted = true`, or media volume 0 on Android).
