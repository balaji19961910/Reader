# Enhancements

Planned and candidate work for the Study system. None of this is built. For what exists today, see [EDD.md](EDD.md).

Each item has a **size** (S ≈ a day, M ≈ a few days, L ≈ a week or more) and a **status**:
*planned* (agreed, next in line) or *candidate* (worth doing, not yet agreed).

## 1. Roadmap phases

| Phase | Scope | Status |
|---|---|---|
| 1 | Vault config, media index, git sync | Done |
| 2 | Area hierarchy, Mermaid, Dataview, flashcards | Done |
| 3 | Study-tracker materials, plan, progress in git | Done |
| 4 | Practice problems into git | Done |
| 5 | Running code in the app | Done |

### After Phase 3 (candidates)

Phase 3 is built (see EDD §5.4, §6.7, §6.8). What it left out:

| Item | Size | Notes |
|---|---|---|
| Weekly timetable | M | The tracker had a weekly template (time slots per weekday, holiday capacity). Reader shows only today's reading and the blocks. A `## Timetable` table in a vault note could drive it. |
| Pace from the app | S | Pace is the Reading Plan's `plan-block-days` property (30 / 45 / 22). A picker in the Plan tab would need to edit a note, which Reader does not do; it could store an override in the progress file instead. |
| Car resumes from other devices | S | The Android player resumes from its own positions. Passing merged positions to `StudyStore` would let the car continue where the Mac stopped. |
| Ticks back into the note | — | Not planned: Reader never edits notes. In Obsidian, ticks made in Reader are listed in `Progress/<device>.md`. |
| Study pages offline | S | The 13 imported pages load Tailwind and AOS from a CDN. Offline they show their content without styles. Building their CSS once with the Tailwind CLI would make them work fully offline. |
| Other tracker presets | — | Not imported: the "UPSC Papers" preset repeats the vault's syllabus files; the MBA and book presets are outside both areas. |

### After Phases 4–5 (candidates)

| Item | Size | Notes |
|---|---|---|
| Device test of the Mac runner | S | Start the server with a token, use `http://<name>.local:8778` from the phone on the same Wi-Fi. Android release builds allow plain HTTP only to `.local` names; if the phone cannot resolve the name, the IP address works only in a debug build. |
| Save code from the phone into git | M | Drafts stay on the device. Writing `code.<ext>` would need the write token and a per-file commit, like the progress file. |
| Large tests on the phone | S | Download `tests-large.json.gz` from Drive by id (add the practice folder to the media index) to run speed tests offline. |
| Memory limit for local runs | S | Only the time limit is enforced. A watchdog on `performance.measureUserAgentSpecificMemory` (where it exists) could end a worker that grows too much. |
| Stepper pages next to problems | S | Link `visual-learning/` stepper pages by problem title. |
| Visual tab (traces) on the phone | M | `viz.py` / `viz.js` already run; set `SCRATCH_TRACE` in the worker and draw the steps. |

## 2. Gaps in what is built

| Item | Size | Status | Notes |
|---|---|---|---|
| Embedded images and PDFs | M | Planned | `![[file.png]]` / `![[file.pdf#page=3]]` show a label today. Plan: images from git (add image globs to `text`, store them as blobs); PDFs from Drive by name through `media.json`, opened in the built-in PDF reader at the page. |
| PDF ids in `media.json` | S | Planned | The 5 NCERT PDFs are in Drive → Study Files, waiting for Drive to upload. Run the builder again and commit. |
| `file.mtime` / `file.ctime` in Dataview | S | Candidate | The git tree has no times. One commits-API call per changed file during sync would add them. |
| Wikilinks to headings with `^block` ids | S | Candidate | Block references are not resolved yet; the link opens the note at the top. |
| Background sync | S | Candidate | Sync is done when Study opens. A periodic sync on Android (WorkManager) would keep the car catalog fresh. |
| Device test of the progress save | S | Planned | Make a fine-grained token with Contents read and write, turn on saving on the phone, tick a chapter, and check that `Progress/phone.md` appears on GitHub and in Obsidian on the iPad. |
| Device test of Android Auto | S | Planned | Install the APK and check the browse tree, resume, and subtopic skip in the Desktop Head Unit (muted). |
| Tauri WebView abort on a starved start | S | Candidate | Seen twice on the emulator: `wry 0.55.1 android/main_pipe.rs:394` unwraps a failed channel send when Android tears the activity down during a slow start, and the app aborts. Upgrade Tauri/wry and check, or report upstream. |
| Start-up ANR under heavy load | S | Candidate | On the overloaded emulator the release build once showed "Reader isn't responding" (5 s without window focus at start); at low load, 0 of 2 cold starts. Check on the phone; if it happens there, move the first library read off the start path. |
| Battery during playback | S | Planned | On the emulator the page process used much CPU while playing, but its JavaScript was 91% idle (software drawing on the emulator). Check Settings → Battery on the phone after an hour of listening. |
| Release signing | S | Planned | `keystore.properties` must be recreated before a signed release (see RELEASE.md). |

## 3. Plugin system (candidate, L)

### 3.1 A plugin API for Reader

The three Phase 2 features already have the shape of plugins. Each one adds a code-block renderer, a DOM pass
over a rendered note, or a screen. A small internal API would make them real plugins:

```ts
interface ReaderPlugin {
  id: string;
  onload(ctx: PluginContext): void | Promise<void>;
  onunload?(): void;
}
interface PluginContext {
  vault: { list(): string[]; read(path: string): string; config: VaultConfig };
  registerCodeBlock(lang: string, render: (src: string, el: HTMLElement, notePath: string) => void): void;
  registerPostProcessor(fn: (root: HTMLElement, notePath: string) => void): void;
  registerTab(id: string, title: string, render: (el: HTMLElement) => void): void;
  registerCommand(id: string, name: string, run: () => void): void;
  settings<T>(defaults: T): T;          // stored per plugin, per device
}
```

The names follow Obsidian's (`registerMarkdownCodeBlockProcessor`, `registerMarkdownPostProcessor`,
`addCommand`), so porting the read side of a plugin is mostly copying its render code.
Plugins are enabled in `.reader/config.json` (`"plugins": ["mermaid", "dataview", "flashcards"]`), so the
choice syncs to every device the same way Obsidian's `community-plugins.json` does.

### 3.2 Can Obsidian's own plugins be reused?

Mostly **no, not as they are**. Every installed plugin is a CommonJS bundle that starts with `require("obsidian")`
and builds on Obsidian's app objects: `App`, `Vault`, `MetadataCache`, `Workspace`, leaves and views, and the
CodeMirror editor. These are typed (`obsidian.d.ts`) but are not a library anyone can run outside Obsidian.
A compatibility layer that fakes `require("obsidian")` can run only plugins that use a small, read-only part of
the API.

| Installed plugin | Reuse outlook | Reader's approach |
|---|---|---|
| Dataview 0.5.68 | Hard (relies on `MetadataCache`, `MarkdownRenderChild`, events) | Own engine (built) |
| Spaced Repetition 1.15.4 | Hard (review modal, editor writes) | Own parser and scheduler (built) |
| Mermaid (core, not a plugin) | — | Bundled Mermaid (built) |
| HTML plugin 1.0.20 | Not needed | Pages open in a sandboxed frame (built) |
| Obsidian Git 2.44.0 | No (Node `fs` on desktop, editor UI) | REST sync (built) |
| Calendar 1.5.10 | Medium with a shim (a Svelte view and daily-note paths) | Rewrite as a Reader tab if wanted |
| Excalidraw 2.29.0 | No (5 MB, full editor), and the vault has 0 drawings | Render `.excalidraw.md` with the Excalidraw library as read-only SVG if drawings appear |
| Table Editor, Style Settings | Editing and theming only | Not needed |

**Recommendation:** build the Reader plugin API (3.1) and port the read side of each plugin. Try an
`obsidian`-module shim only for a plugin that just registers code-block or post processors; those are the
only ones with a fair chance of running unchanged.

## 4. Galaxy Watch Ultra (Wear OS) — candidate

The watch runs Wear OS 5. Three levels, cheapest first:

1. **Controls from the phone (S, maybe free).** Wear OS mirrors the phone's media session. Because Study plays
   through a Media3 session, play/pause, skip subtopic and the subtopic title should already show on the watch.
   It needs a device check only.
2. **Flashcards and "due today" on the wrist (M).** A small Compose for Wear app: a tile and a complication with
   the due count, and a review screen (question, tap, then Again/Good). Schedules sync with the phone through the
   Wear **Data Layer** API.
3. **Standalone listening without the phone (L).** The watch downloads chosen chapters and plays them to Bluetooth
   earbuds.

**Hurdles**

- **No WebView on Wear OS.** The Tauri UI cannot run there. The watch app is native Kotlin (Compose for Wear).
  It can share `StudyStore` logic as a Gradle module in the same Android project.
- **Same package name and signing key** as the phone app. Without them, the Data Layer will not pair the two apps.
- **Network and auth on the watch.** Big downloads need an explicit high-bandwidth network request (Wi-Fi or LTE),
  or the phone sends the files over the Data Layer channel. Google sign-in on a watch is awkward, so the phone
  should hand over a short-lived token or the files.
- **Audio output:** Bluetooth only for long listening. Battery cost is real; downloads should run only while
  charging.
- **Install:** adb over Wi-Fi with watch developer options on. No store listing is needed.

## 5. TV app — candidate

**Android/Google TV (M).** The same APK can run on TV with:

- a `LEANBACK_LAUNCHER` intent filter and a TV banner;
- `uses-feature android.hardware.touchscreen required="false"`;
- a 10-foot layout: larger type, safe-area margins.

**Samsung TV (Tizen, L).** The web build can be packaged as a Tizen web app (`.wgt`) and installed in
developer mode. Same layout and navigation rules, but a separate package and no native player.

**D-pad navigation is the main risk.** These problems are common with web UIs on a remote:

| Problem | Cause | Fix |
|---|---|---|
| Focus disappears after a list refreshes | The list is rebuilt with `innerHTML`; the focused element is destroyed and focus falls to `<body>` | Give each row a stable key; after a render, focus the element with the same key (or the nearest one) |
| Arrow keys jump to odd places | Browser focus order is DOM order, not screen position | A spatial-navigation layer: choose the nearest focusable element in the arrow's direction by bounding boxes, inside the current zone |
| Can't leave a slider or text field | Range inputs and inputs consume left/right | Enter starts editing and Back ends it; otherwise arrows move focus |
| Can't scroll long notes | Scroll containers don't move with D-pad when nothing inside is focusable | Up/down scroll the note by a page fraction when no focusable item is in that direction |
| Focus can't be seen | Default outlines are thin or removed | A thick `:focus-visible` ring (Study already has one) and scale-up on focus |
| Dialogs leak focus | Focus can move behind a sheet | Trap focus in the open sheet; Back closes it (Study's back stack already does this) |
| Hover-only and long-press actions | No hover or long-press on a remote | Every action reachable as a focusable button or the Menu key |

Most Study screens use real `<button>` elements, and the back stack and the review keys (space, 1–4) already
exist. That covers about half of this list. The TV work is mainly the spatial-navigation layer, focus
restoration after renders, and remote media keys, which ExoPlayer's session already handles.

## 6. Other candidates

- **Search across audio:** search a subtopic ID or a phrase, then play from that mark (marks are already indexed).
- **Sleep timer** and "stop at end of subtopic" for the player and Android Auto.
- **Offline maps of the vault:** a graph view of notes and links (read-only).
- **iPad:** a Shortcuts or URL-scheme bridge so that tapping 🎧 in Obsidian opens the subtopic in Reader on the phone.
