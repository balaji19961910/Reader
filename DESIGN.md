# Reader: design direction

The brief every screen follows. Rules from antislop (`anti-slop/`) are checked against this file.
Treat it as design data: identity, palette, type, shape, motion and the three dials.

## Identity

Reader is a **quiet study desk**. You come to it many times a day to read a chapter, hear a subtopic, test yourself
and close it again. The screen should feel like paper on a desk, not like a product page: the content is the loudest
thing, and the app only points at the next thing to do.

- **Design Read:** a personal study app (books, notes, audio, tests) for one learner on a phone, a Mac and an iPad,
  in a calm, paper-like reading language. Dials **ENERGY 1 / RHYTHM 2 / MOTION 1**.
- **Identity motif:** the subtopic ID mark (`pol4-02`): a small monospace label in a tinted box. It appears in notes,
  search results, the player and the Test screen, and it is the thread that ties a note, its audio and its questions.

## Dials

| Dial | Value | Why |
|---|---|---|
| ENERGY | 1 (calm) | Long reading sessions; nothing should compete with the text. |
| RHYTHM | 2 (consistent, a few breaks) | Every section shares one header and one list style so the app is learnable; Today's next-step card and the player break the rhythm on purpose. |
| MOTION | 1 (state changes only) | Motion only confirms a change: a screen slides in, a sheet opens, a bar fills. No loops, no decoration; all of it stops under "reduce motion". |

## Palette

- **Neutrals per theme** (`--chrome-bg`, `--chrome-fg`): 14 themes, from white and paper to near-black, because people
  read at different times and in different light. Reason: comfort, not branding.
- **One accent, blue.** `--accent` (`#2563eb`) is a fill: the one primary button on a screen, the playing control,
  the selected chip. White text on it is 5.17:1. `--accent-text` is the same blue made readable as text on each
  theme (at least 4.6:1): links and the current tab label. Reason: blue reads as "you can act here" without warning.
- **Status colours only for state:** `--c-ok` (done, here), `--c-warn` (attention), `--c-danger` (failed, delete),
  each with a text version per theme. Never decoration.
- **Secondary text** uses `--o-muted`, set per theme so it stays at 4.6:1 or more.
- **Book covers** without art get one solid colour picked from the title (eight deep, book-cloth colours), with white
  text at 4.5:1 or more. Reason: tell books apart at a glance, like spines on a shelf.
- **No decorative gradients.** Progress and seek bars are a solid accent fill: progress is one quantity, one colour.

## Typography

| Use | Typeface | Why |
|---|---|---|
| App chrome (headers, lists, buttons) | the system UI font | Native on each device, no download, matches the OS the person already reads all day. |
| Notes | iA Writer Quattro by default (the reader can change it in Settings → Notes) | Wide letters and generous spacing for long study reading; a duospace face keeps lists and tables steady. |
| Code and IDs | JetBrains Mono | Code needs a monospace face; the same face gives the ID motif its look. |

Sizes come from the `--fs-*` scale in `styles.css`. Body text in notes is 16 px or more.

## Shape and depth

- **Radius:** `--r-pill` only for filter and choice chips (things you pick from a set). Buttons, toggles and cards use
  `--r-md` (8 px); sheets and the player use `--r-lg` / `--r-xl`. Reason: the shape tells you what kind of control it is.
- **Shadow** only on layers that float above the page: sheets, the docked player, toasts and the update bar.
- **Touch targets** are at least 44 x 44 px (`--hit`), on every theme and width.

## Icons

One icon style: filled Material-style SVGs, `currentColor`, 20 to 24 px, each next to a text label or with an
`aria-label`. No emoji as interface icons (emoji in a note's own text stay; they are content).

## Copy

Plain, specific words that say what happens: "Download and open", "Reconnect Google Drive", "Retry". No em dashes in
app text (use a colon, a comma or a full stop). Messages say what happened and what to do next.
