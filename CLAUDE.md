# Reader: working rules

## UI work

For any change that adds or edits an interface (a screen, a component, a style, app text):

1. Read [DESIGN.md](DESIGN.md) first. It is the direction: identity, the dials (ENERGY 1 / RHYTHM 2 / MOTION 1),
   palette tokens, type, shape, icons and copy. Follow it; do not invent a new style.
2. Then apply antislop as the filter (the `antislop` skills, mode **after** for this project unless the user picks
   another): no em dashes in app text, one SVG icon set (`src/icons.ts`), no emoji icons, no decorative gradients.
3. Use the tokens in `src/styles.css`, never raw colours: `--accent` for fills, `--accent-text` for accent text,
   `--ok-text` / `--warn-text` / `--danger-text` for status words, and the muted text fade
   (`color: color-mix(in srgb, currentColor calc(var(--o-muted) * 100%), transparent)`), not `opacity`.
4. Keep every text pairing at WCAG AA in all 14 themes (4.5:1, large text 3:1), touch targets at 44 px (`--hit`),
   controls named (`aria-label` on icon-only buttons), clickable cards keyboard-operable (`makeOpenable` in `main.ts`).
5. Check before calling it done: run the web build at a phone width (384 px) and a desktop width, and scan contrast in
   every theme (the method is in `anti-slop/audit-001-2026-12-02-report.md`).

A change to the direction itself (a new colour, typeface or dial) goes into DESIGN.md first, with its reason.

## Other docs

- `docs/EDD.md`: how the system works. `docs/FEATURES.md`: features and changelog. `docs/RELEASE.md`: building and shipping.
- After a Mac build, install with `./release/install-mac.sh` (one copy in /Applications); never open the build folder's copy.
