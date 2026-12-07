# Landscape Backdrop Implementation Plan

> **For agentic workers:** this repo uses `ads`. Each task below is one GitHub issue with the `ads` label, worked by `ads work N`. Nobody implements these tasks by hand. The issue body is the task text under "Issue body".

**Goal:** Replace the Game of Life and photo backdrops of the Spec and Dark Factory panels with the kit's static pixel landscape.

**Architecture:** `Backdrop` (`packages/theia-extensions/src/browser/backdrop/backdrop.tsx`) stays the one slot both panels mount. It renders an `sl-art-horizon` element in a layer pinned to the visible bottom of the panel and runs the kit's `mountArt()` on it. Change 1 adds this and makes it the only backdrop. Change 2 deletes the dead Life and photo code.

**Tech Stack:** React (Theia `ReactWidget`), `@sondalab/ui-kit` 0.46 (`art.js`, `components.css`), vitest with jsdom (added in #136).

**Spec:** `docs/superpowers/specs/2026-12-07-landscape-backdrop-design.md`

## Global Constraints

- Scenes: Spec panel `sl-art-horizon` (default scene), Dark Factory panel `sl-art-horizon sl-art-horizon--dawn`.
- The scene is static: no animation, no per-frame work.
- High-contrast theme: no backdrop.
- The scene takes no clicks and stays under the panel content.
- Tests check behavior. No test reads source or CSS files as text.
- Never run `pnpm format` repo-wide.

## Review Focus

1. Panel resized narrower or wider: the scene is redrawn at the new width (`mountArt()` follows the width). Test: change the host width in jsdom and check `mountArt` stays mounted once; the kit owns the redraw.
2. Panel closed and reopened: the `mountArt` handle is stopped on unmount and a new one starts on mount. Test in task 1.
3. Long Dark Factory wall scrolled to the end: the last card sits fully above the scene. Check by bottom space on the scrolling node; test in task 1 asserts the class that carries it.
4. Theme switch light ↔ dark: the scene follows without a reload (kit paints from theme tokens). Manual check in the app after change 1.
5. A user with `spexr.backdrop.kind: "photo"` in settings: the landscape shows, nothing errors. Test in task 1.

---

### Task 1: Add the landscape backdrop and make it the only one

**Files:**
- Create: `packages/ui-kit/src/art.ts` (re-export `mountArt`, type `ArtHandle` from `@sondalab/ui-kit/art.js`)
- Modify: `packages/ui-kit/package.json` (subpath `./art`, same shape as `./halftone`)
- Modify: `vitest.shared.ts` (alias regex `(effects|halftone|motion)` → add `art`)
- Modify: `packages/theia-extensions/src/browser/backdrop/backdrop.tsx`
- Modify: `packages/theia-extensions/src/browser/views/spec-widget.tsx:309`, `packages/theia-extensions/src/browser/darkfactory/darkfactory-wall-widget.tsx:1456`
- Modify: `packages/theia-extensions/src/browser/style/spexr.css` (new `.spexr-landscape-bg` layer, bottom space on both scrolling nodes)
- Test: `packages/theia-extensions/src/browser/backdrop/landscape-backdrop.test.tsx` (jsdom)

**Interfaces:**
- Produces: `export function Backdrop(props: { readonly scene: "default" | "dawn" }): React.ReactElement` in `backdrop.tsx`. The `preferences` prop is gone.
- Produces: `@spexr/ui-kit/art` exporting `mountArt(root?: Document | Element): ArtHandle`.

#### Issue body

> **feat: the Spec and Dark Factory panels show the kit's pixel landscape**
>
> Why: the Game of Life animates all the time and freezes in low-power mode, and the photo option is no longer needed. The owner chose one static pixel picture: the kit's landscape (approved 2026-12-07).
>
> Replace what `Backdrop` draws with the kit's static landscape `sl-art-horizon`:
> - `Backdrop({ scene })` renders an `aria-hidden` element with `sl-art-horizon` (scene `"default"`) or `sl-art-horizon sl-art-horizon--dawn` (scene `"dawn"`), in a layer pinned to the bottom edge of the visible panel, under the content (content keeps `z-index` above it, as the Life layer did). It takes no clicks.
> - On mount it calls `mountArt(el)` from a new subpath `@spexr/ui-kit/art` (re-export of `@sondalab/ui-kit/art.js`, built like `./halftone`; add `art` to the alias list in `vitest.shared.ts`). On unmount it calls `handle.stop()`.
> - Spec panel mounts `<Backdrop scene="default" />`, Dark Factory `<Backdrop scene="dawn" />`. The Spec panel scrolls its widget node; the Dark Factory wall scrolls `.spexr-df-root`, and the backdrop is its sibling. Pin the scene to the visible bottom in both.
> - Give each panel's scrolling content enough bottom space that the last card scrolls fully above the scene (the kit recommends `12.5rem` for a section with a horizon).
> - High-contrast theme: no backdrop.
> - `Backdrop` no longer reads the `spexr.backdrop.*` preferences and never renders the Game of Life or the photo. Leave their files, preferences and CSS in place; a later change deletes them.
>
> Tests (jsdom, `mountArt` mocked; no test reads source or CSS as text):
> - `Backdrop scene="default"` renders one `aria-hidden` element with class `sl-art-horizon` and without `sl-art-horizon--dawn`.
> - `Backdrop scene="dawn"` renders `sl-art-horizon sl-art-horizon--dawn`.
> - `mountArt` is called once, with that element, on mount; its `stop` is called once on unmount; a remount calls `mountArt` again.
> - Rendering `Backdrop` never creates a `canvas` (no Life, no photo).
>
> Out of scope: deleting the Life and photo code, the preferences and their CSS.

**Verification after landing:** build and open SPEXR; both panels show their scene at the bottom in the dark and light themes, the last card scrolls clear, and resizing the panel redraws the scene.

### Task 2: Delete the Game of Life and photo backdrops

**Files:**
- Delete: `packages/theia-extensions/src/browser/backdrop/life-*.ts(x)`, `photo-*.ts(x)`, `photos/`, and their tests (`life-grid.test.ts`, `life-trail.test.ts`, `photo-*.test.ts`, `backdrop.test.ts` parts that cover `backdropChoice`)
- Modify: `packages/theia-extensions/src/browser/preferences/spexr-preferences.ts` (remove the six `SPEXR_BACKDROP_*` keys, their schema entries, `DEFAULT_BACKDROP_PHOTO_QUERIES`, `MIN_BACKDROP_PHOTO_INTERVAL_SECONDS`)
- Modify: `packages/theia-extensions/src/browser/style/spexr.css` (remove `.spexr-life-bg*`, `.spexr-photo-bg*`), `backdrop-style.test.ts`
- Delete: `docs/memory/drive-halftone-core-behind-glass.md` and its line in `docs/memory/MEMORY.md`
- `TODO.md` is not touched: the owner's working copy has local edits; the owner ticks "Remove game of life" and "static pixel-art bg".

**Interfaces:**
- Consumes: `Backdrop({ scene })` from task 1.

#### Issue body

> **chore: delete the Game of Life and photo backdrops**
>
> Do this after the landscape backdrop change (#159) has landed: `Backdrop` no longer uses this code.
>
> Delete:
> - the Game of Life: `backdrop/life-background.tsx`, `life-grid.ts`, `life-trail.ts` and their tests;
> - the photo backdrop: `backdrop/photo-*.ts(x)`, `photo-set.ts`, the bundled `backdrop/photos/` folder, and their tests;
> - the preferences `spexr.backdrop.kind`, `photos`, `photoSource`, `photoQueries`, `photoIntervalSeconds`, `unsplashAccessKey`, with `DEFAULT_BACKDROP_PHOTO_QUERIES` and `MIN_BACKDROP_PHOTO_INTERVAL_SECONDS`, and `backdropChoice`;
> - the CSS rules for `.spexr-life-bg*` and `.spexr-photo-bg*`, and the tests that check them;
> - `docs/memory/drive-halftone-core-behind-glass.md` and its line in `docs/memory/MEMORY.md`.
>
> Sweep every naming variant (`backdrop`, `Backdrop`, `life`, `Life`, `photo`, `Photo`, `halftone`) for other users before deleting. Keep `@spexr/ui-kit/halftone` (a kit surface) unless nothing else needs it and its removal is trivial.
>
> Tests: the full `theia-extensions` suite and typecheck pass with the files gone. No new test reads source or CSS as text.
