# Reader

One app for reading and studying. It reads books (EPUB, MOBI, PDF, CBZ, text and code). It also opens the
**Study** library: the notes of the `whatnext` Obsidian vault, their audiobooks, interactive pages,
Mermaid diagrams, Dataview tables, flashcards, the study plan, and the coding problems of the practice app, which
you can run: Python and JavaScript on the device, Java and Rust on the Mac. It works on Android (with Android Auto), macOS and the web — the web app at **https://reader-g09.pages.dev** is how it runs on the iPad.

- **Text lives in git:** notes, pages and config come from the vault's GitHub repository.
- **Big files live in Google Drive:** audio and PDFs are found by name through an index file in git.
- **Obsidian stays the editor:** on the iPad and the Mac you write in Obsidian. Reader never edits a note. It
  writes its own progress file (`Progress/<device>.md`) when you turn that on, and a note you edit when you turn
  editing on (Settings → Sync → Editing notes; a device set to "only pulls" never writes a note).

| Document | What it covers |
|---|---|
| [docs/EDD.md](docs/EDD.md) | How the system works: architecture, data, flows, decisions |
| [docs/RELEASE.md](docs/RELEASE.md) | Versioning, building, signing and shipping |
| [docs/ENHANCEMENTS.md](docs/ENHANCEMENTS.md) | Planned work and ideas (not built yet) |
| [docs/FEATURES.md](docs/FEATURES.md) | Reader feature list and changelog |
| [DESIGN.md](DESIGN.md) | Design direction: identity, dials, palette, type, shape, icons, copy. Every UI change follows it |
| [anti-slop/](anti-slop/) | antislop audits and their follow-up reports |

---

## Quick start

```bash
git clone <this repo> Reader && cd Reader
npm install
npm run dev            # web build at http://localhost:1420
```

The app has three sections — **Today**, **Library**, **Review** — as a tab bar on
phones and a sidebar on the Mac, plus **Settings** (the ⚙ in each header, or the sidebar). Today shows what to do next:
continue reading, continue listening, today's plan and cards due. Library holds everything: the vault's folders (UPSC, FAANG …) with chapter bundles (note, audio, book pages,
interactive pages, tests), and Books (with book bundles: copies, versions, volumes and their audio). Review has cards, practice problems
and the full plan. Reading a book is full screen; the tabs come back when you close it.

Open **Settings → Sync**:

1. **Notes from git:** enter `owner/repository` of the vault, the branch (`main`) and a GitHub token.
   Make the token at GitHub → Settings → Developer settings → **Fine-grained tokens**:
   - **Repository access:** only the vault repository.
   - **Permissions:** Contents → **Read-only** to read notes. Choose **Read and write** if this device should
     save its progress to git (step 4) or edit notes. Reader writes `Progress/<device>.md`, the notes you edit, and the new notes you make.
2. **Save and sync.** The first sync downloads about 300 files. After that, a sync downloads only changed files.
3. **Connect Google Drive** (for audio and PDFs). The app asks for read access to your Drive files, because the
   audio is uploaded by Drive for desktop, not by Reader.
4. **Progress** is saved to git automatically (turned off by itself if the token can only read). Each device gets a
   short name (`phone`, `mac`; change it in ⚙).
   Plan ticks, listening positions and card reviews then reach your other devices on their next sync, and the
   vault's `Progress/00 Progress.md` shows them in Obsidian.

Everything else comes from the vault's `.reader/` folder (like Obsidian's `.obsidian/`): the Drive folders for audio,
PDFs, books (`Reader/Books`) and APKs, the plan, the practice problems. A **Set up** card in Study lists anything still
missing (on Today). Devices on the same Wi-Fi can pair (Settings → Sync → Devices on this Wi-Fi) to copy books and, without internet, sync notes
and progress ([docs/SYNC-DESIGN.md](docs/SYNC-DESIGN.md)).

In the Library, **＋ Add folder** shows the books in a folder on this Mac or phone (they stay where they are; each
card says where a book is). Notes read like Obsidian: pick the text and code fonts, the size and a colour scheme in
Settings → Notes; code is syntax-highlighted with a Copy button, and **Outline** jumps between headings.

**Review → Plan** (and Today) shows today's reading from the vault's Reading Plan: the next chapter of each book and the pages
a day that finish the month's block on time.

**Practice:** a DSA topic note shows a **💻 N problems** chip. A problem shows its statement, examples and
solutions, and an editor. **Run** runs Python and JavaScript on the device (offline, time limit in ⚙). For Java and
Rust, start the practice app on the Mac with a token and enter its address in ⚙ → Running code:

```bash
cd ../whatnext/practice && PRACTICE_REMOTE_TOKEN=<24+ random characters> python3 server.py
```

**Test (Review → Test):** about 8,000 questions read from the notes (true/false, MCQ, recall, one word, match,
answer writing), scored per device and added up across devices through Drive. **ID search:** type `pol4-02` (or
`POL4 2`, `pol4`, `pol-07`, `C05`) and press Enter to open that subtopic. **Interactive pages** (the vault's HTML
maps and stories) open offline with their libraries bundled in `public/page-assets/` and keep their own saved state.

## Web app (iPad and any browser)

**https://reader-g09.pages.dev** — Cloudflare Pages project `reader`, connected to this repository. Every push to
`master` builds (`npm run build` → `dist`, `NODE_VERSION=22`) and deploys in a minute or two.

- **Install on the iPad:** open the address in Safari → Share → **Add to Home Screen**, open it from that icon, then
  **Connect Google Drive** once. The git settings arrive from your other devices through Drive.
- **Updates:** the app keeps an offline copy of itself (`public/sw.js`). When a new build is out it shows
  "A new version of Reader is ready · Reload". Settings → Help and about shows the build (`<commit>-<time>`).
- **Sync** is the same as on the phone (git notes and progress, Drive audio, shared settings, Test scores and drafts).
  Wi-Fi device copying needs the Mac or Android app.
- **Limits:** iPad Safari may stop audio when the screen locks, and may clear downloads when space runs very low.
- **Google sign-in** uses the web client; its authorised JavaScript origins in Google Cloud list the site. A new
  address (a custom domain) must be added there too.
- **No secrets in the bundle:** Cloudflare builds without `.env.local`, so client secrets never reach the site.
- **A page that loads a new internet library:** run `node scripts/fetch-page-assets.mjs` and commit
  `public/page-assets/`, so it works offline.

---

## Running

| Target | Command | Notes |
|---|---|---|
| Web | `npm run dev` | Fastest loop. No native file dialogs, no native player. |
| Web, as deployed | `npm run build && npx vite preview --port 4173` | The built web app with its offline copy and update bar (the dev server has neither). |
| macOS | `npm run tauri dev` | Native window. |
| Android | `npm run tauri android dev` | Device or emulator. The first build compiles Rust per ABI (5–10 min). |
| Android APK | `npm run tauri android build -- --apk --debug --target aarch64` | Debug build for your own phone. |

Every APK you build is also copied to Google Drive → My Drive → ReaderApp (`Reader-debug.apk`, or
`Reader-<version>.apk` for a signed release). Release builds and signing: [docs/RELEASE.md](docs/RELEASE.md).

### Prerequisites

- `npm run dev` and `npm run build` first copy the Pyodide runtime (12 MB) into `public/pyodide/` (git-ignored).
- Node 20+ and npm; Rust (stable) with the Android targets (`rustup target add aarch64-linux-android`).
- Android: SDK 35, NDK, **Java 17**, and these variables:
  ```bash
  export ANDROID_HOME="$HOME/Library/Android/sdk"
  export NDK_HOME="$ANDROID_HOME/ndk/<version>"
  export JAVA_HOME="<path to JDK 17>"
  ```
- Behind an HTTP proxy, Gradle (Java) ignores `HTTPS_PROXY`. Pass the proxy to Java:
  ```bash
  export JAVA_TOOL_OPTIONS="-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=3128 -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=3128"
  ```

---

## The vault side (whatnext)

Reader reads two files that live in the vault repository:

| File | Written by | Purpose |
|---|---|---|
| `.reader/config.json` | you (by hand) | Areas, folders, which files are text and which are binary, Drive folder names, audio kinds, player defaults |
| `.reader/media.json` | `tools/reader-library/build_library.py` | Chapters with their audio (Drive file ids, voices, chapter marks), and other Drive files such as PDFs |
| `UPSC/zz Guide/Plan and Method/Reading Plan.md` | you (first copy imported by `tools/learntrack-import/import.mjs`) | 12 monthly blocks, one `- [ ]` per book chapter with its pages; `plan-start` and `plan-block-days` set the dates |
| `Progress/<device>.md` | Reader, one file per device | Plan ticks, audio finished and positions, card schedules (summary + a `json` block) |

After you add audio or PDFs, run the builder on the Mac (Drive for desktop must be running), then commit and push:

```bash
python3 tools/reader-library/build_library.py --dry-run   # summary only
python3 tools/reader-library/build_library.py             # writes .reader/media.json
git add .reader/media.json && git commit -m "Media index" && git push
```

Notes need no build step: push them, and Reader picks them up on the next sync.

---

## Project layout

```
.
├── index.html                 # all screens: the section tabs, Library, Reader, Study screens, Settings
├── src/
│   ├── main.ts                # app shell: library, reader, settings, back handling
│   ├── study.ts               # Study: library model, screens, player, download rules
│   ├── vault.ts               # git sync (GitHub API → IndexedDB)
│   ├── mermaidView.ts         # Mermaid drawing + full-screen viewer
│   ├── dataview.ts            # Dataview query engine (read-only)
│   ├── flashcards.ts          # card parser + review schedule
│   ├── plan.ts                # plan notes → blocks, today's reading, pages a day
│   ├── progress.ts            # per-device progress file: format, ticks, merge
│   ├── practice.ts            # practice problems from the vault, linked to topic notes
│   ├── runner.ts              # runs tests: Python/JS workers here, Java/Rust on the Mac runner
│   ├── pyWorker.ts · jsWorker.ts · practiceEditor.ts
│   ├── gdrive.ts              # Google Drive auth and file access
│   └── styles.css
├── src-tauri/
│   ├── src/lib.rs             # Rust shell (OAuth helpers, file access)
│   └── gen/android/…/reader/  # MainActivity (JS bridge), StudyService (player + Android Auto), StudyStore
├── release/                   # release.sh + versioning
└── docs/                      # EDD, RELEASE, ENHANCEMENTS, FEATURES
```

## Testing locally without GitHub

In dev builds, `?ghApi=<url>` points the git sync at a stand-in for `api.github.com`. Any server that answers
`/repos/{o}/{r}/branches/{b}`, `/git/trees/{sha}` and `/git/blobs/{sha}` works. To test saving progress, it must
also answer `GET` and `PUT /repos/{o}/{r}/contents/{path}`.
See [docs/EDD.md § Testing](docs/EDD.md#testing).

> When you test the player, keep the audio muted (`el.muted = true` in the browser,
> `adb shell cmd audio set-volume 3 0` on Android).
