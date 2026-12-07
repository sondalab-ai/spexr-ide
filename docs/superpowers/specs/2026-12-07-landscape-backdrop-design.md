# Landscape backdrop for the Spec and Dark Factory panels

Date: 2026-12-07 · Status: approved by the owner (2026-12-07) · Size: small change

## Intent

The Spec and Dark Factory panels draw a background behind their content: the Game of Life (default) or a halftone photo (`spexr.backdrop.kind`). The owner wants one static, artistic pixel picture instead:

- The Game of Life freezes in low-power mode and animates all the time (`TODO.md`: "Remove game of life", "static pixel-art bg").
- The photo option is no longer needed (owner, 2026-12-07).

The new background is the kit's pixel landscape (`sl-art-horizon`, `@sondalab/ui-kit` 0.46) along the bottom of each panel.

## Goals

- Each panel shows a still pixel landscape, pinned to the bottom edge of the visible panel. The content scrolls over it, and the glass cards bend what shows through, as today.
- The two panels show different scenes: Spec the default horizon scene, Dark Factory `sl-art-horizon--dawn`.
- The scene follows the theme and the panel width (the kit's `mountArt()`).
- The last card of each panel can scroll clear of the scene (bottom space, as the kit recommends `12.5rem` for a section with a horizon).

## Non-goals

- No new kit art, no tint or strength tuning beyond what the kit exposes.
- No other panel gets the landscape.
- No setting to choose or turn off the background.

## Anti-goals

- No animation and no work per frame: the scene is drawn once and redrawn only when the width or theme changes.
- The scene must not lower the text contrast of the panel content, and it must not take clicks.

## Constraints

- High-contrast theme: no background (the kit art paints nothing there; today's rule hides the backdrop too).
- The panels mount the backdrop in different places: Dark Factory as a sibling of the scrolling `.spexr-df-root` (inside `.spexr-df-shell`'s parent), Spec as the first child of its scrolling node. "Pinned to the visible bottom" must hold in both.
- Tests render behavior; no test reads source or CSS files as text (owner rule, 2026-12-06).

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **Chosen** | **A. The kit's own horizon.** `Backdrop` renders an `sl-art-horizon` element in a pinned layer and calls `mountArt()` on it, stopping it on unmount. | About 30 lines of ours; themes, high contrast and kit updates come free; matches the welcome screen (#134). Strength and tint are the kit's. |
| Rejected | B. Draw the scene on our own canvas with `art-core.js`, as Life and the photo do. | Full control of strength and tint, but about 150 lines that repeat `mountArt()`, and breaks when the kit's drawing API changes. |
| Rejected | C. A fixed image file. | Does not follow the theme or the panel width, which is why the kit art was picked. |

Owner picked A (2026-12-07).

## Decided

- Delete the Game of Life: `backdrop/life-background.tsx`, `life-grid.ts`, `life-trail.ts` and their tests.
- Delete the photo backdrop: `backdrop/photo-*.ts(x)`, `photo-set.ts`, the bundled `backdrop/photos/` folder, and their tests.
- Delete the six `spexr.backdrop.*` preferences (`kind`, `photos`, `photoSource`, `photoQueries`, `photoIntervalSeconds`, `unsplashAccessKey`), `DEFAULT_BACKDROP_PHOTO_QUERIES` and `MIN_BACKDROP_PHOTO_INTERVAL_SECONDS`. A stale value in a user's settings is ignored.
- Delete the `.spexr-life-bg*` and `.spexr-photo-bg*` CSS; the new layer keeps the content above it (`z-index`) as today.
- `Backdrop` takes the scene as a prop (or the panel passes a class), no longer `preferences`.

## Left to the builder

- How the layer pins to the visible bottom in each panel (sticky strip with a measured offset, as the photo did, or a non-scrolling parent with `position: absolute; bottom: 0`).
- The exact bottom space per panel, if `12.5rem` looks wrong in the Dark Factory wall.
- Whether any other code reads the removed preferences (sweep all naming variants).

## Delivery

Two `ads` changes, each landing on `main` alone:

1. Add the landscape backdrop and make it the only one (new layer, scene per panel, `mountArt()` lifecycle, bottom space, behavior tests).
2. Delete the Game of Life and photo code, preferences, CSS and assets.

Follow-up outside this design: the owner ticks the `TODO.md` items "Remove game of life" and "static pixel-art bg" after change 2 (the working copy has local edits, so `ads` does not touch `TODO.md`); the repo memory note `drive-halftone-core-behind-glass.md` becomes obsolete and is removed in change 2.
