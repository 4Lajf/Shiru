---
title: "Design Canvas"
chapter: "03 - Design System"
status: active
updated: "2026-12-30"
---

> [[Shiro Wiki]] › **Design System** › Design Canvas

# Shiro Shared Design Canvas

**Read before creating or editing any `.svelte` component, modal, menu, overlay, or stylesheet under `common/`.**

Single visual reference across Desktop, Android Phone (`:root.phone`), and Android TV (`:root.tv`), in **Dark** and **AMOLED** (`:root[data-theme='default-amoled']`).
Live preview: **UI Kit → Design canvas** (`common/routes/showcase/scenes/DesignCanvasScene.svelte`).
Automated enforcement: `scripts/design-canvas-selftest.mjs`, `scripts/android-guards-selftest.mjs`, and cross-repo token parity check `scripts/ui-parity-check.mjs` (against `lycoris-cafe-v2`).

---

## 1. Non-Negotiable Visual Rules

1. **No default blue & always use `.ui-btn*` primitives:** `common/base.css` + `common/styles/` (`tokens.css`, `themes.css`, `primitives.css`, `platforms.css`) is the single source of truth. Never use `btn-primary`, `badge-primary`, `bg-primary`, `text-primary`, or `--primary-color`.
   - Use `.ui-btn.ui-btn-primary` (solid white CTA; auto-quiet `0.07` fill inside `.ui-quiet-scope` Settings), `.ui-btn.ui-btn-quiet` (Cancel/Close/secondary), `.ui-btn.ui-btn-ghost`, `.ui-btn.ui-btn-danger` (solid confirm), `.ui-btn.ui-btn-danger-quiet` (soft remove), and `.ui-btn.ui-btn-icon`. **Trap:** legacy `.btn-secondary` renders solid white outside `.ui-quiet-scope`.
2. **Borderless controls & level-tinted quiet toasts (`border: 0`):** Buttons, icon buttons, tabs, segmented options, filter chips, note badges, Settings inputs/selects (`.form-control`, `.menu-main.menu-control`, `.time-main`, `.ui-input`), and Sonner toasts (`--normal-border: none`, quiet dark action buttons, subtle level-tinted `--surface-card` fill + semantic icon tint + high-contrast `--ink-strong`/`--ink-control` ink for `success`/`info`/`warning`/`error`, AMOLED subtle hairline shadow only in `:root[data-theme='default-amoled']`) stay borderless at rest (recessed `var(--dark-color)` inside `var(--dark-color-light)` cards provides separation; use subtle inset focus shadow only on `:focus`). Reserve `1px` hairlines strictly for floating menus/tooltips, modal frames, and section dividers.
3. **Sharp editorial media (`--media-radius: 0px`) vs rounded UI controls (`0.4rem`), never pill buttons:** Posters, cover art, episode rows, and thumbnails use `var(--media-radius, 0px)`. Interactive controls, inputs, and selects use `var(--base-border-radius, 0.4rem)` (`0.5rem` in larger modal footers). Reserve `999px` / `50%` strictly for progress tracks, toggle switches, status dots, avatars, drag handles, and circular D-pad keys.
4. **Plain highlights only (`R12`):** Active/selected/hovered states get a plain lighter fill (`var(--gray-color-light)` or `var(--surface-subtle-hover)`), never coloured bars, underlines, rings, or new glows (leave the original author's 4 glows alone). Never add `:focus` outlines on desktop without `:focus-visible`.
5. **Theme tokens only & strict Dark/AMOLED isolation — zero hardcoded dark hex/rgb surfaces:** Hardcoding `#12151c` or `rgba(20, 23, 30, ...)` breaks AMOLED true black (`--dark-color` = `0%`). Layer with `--dark-color*` / `--surface-*` tokens. **AMOLED contrast fixes belong strictly inside `:root[data-theme='default-amoled']` in `common/styles/themes.css`** — never change Dark theme's global dropdown/border tokens (`--dm-dropdown-menu-bg-color`, `--tip-border`, `--dm-{card,sidebar,navbar}-border-color`) in `common/styles/tokens.css`.
6. **Plain, general copy & zero em dashes (`R12`, enforced by CI):** Keep all UI copy, placeholders, labels, descriptions, tooltips, toasts, dialogs, and exports plain and general — never expose technical/internal terms (protocols like HTTP/HTTPS/P2P, URL routes like `/f/`, tokens) or personal server/domain names (use generic examples like `example.com`). Never use `—` or `&mdash;` in user-facing text (use periods, commas, colons, parentheses, `·`, or hyphens).
7. **Consistent left-aligned modal & card headers (`R12`):** Match `DialogShell.svelte`, `ConfirmDialog.svelte`, `AnimeNoteModal.svelte`, and `WatchPlanModal.svelte`. Never center a large standalone boxed icon above a centered modal/card heading (if using an icon, keep it `1.7rem`-`1.8rem` inline on the left).
8. **Poster & artwork overlay badges match the dark frosted language (`R12`):** Badges, chips, and corner buttons over posters/thumbnails (`MediaSourceBadge.svelte`, `.behind-badge`, `.handoff-badge`, `.handoff-dismiss`) use `hsla(var(--dark-color-hsl), 0.84)` + `backdrop-filter: blur(4px)` on Desktop/Phone (solid `var(--dark-color)` with `backdrop-filter: none` on `:root.tv`), `0.45rem` inset, `2.2rem` (`22px` Phone) height, `0.4rem` corners, and white ink (`hsla(var(--white-color-hsl), 0.94)`).
   - Tint only semantic icons, timestamps, and progress bars (`var(--current-color)` watching/remote, `var(--completed-color)` offline, `var(--warning-color)` local/private). Never float loud solid-white sticker pills over poster artwork (reserve solid `var(--white-color)` for primary CTAs outside poster overlays).
9. **Audit discipline (`R21` — find real divergences only; never invent changes):** Before editing any component or stylesheet during a UI audit, check `git log`/`git diff` and live computed styles first. Only fix concrete violations of Rules 1-8 above — never add resting borders to inputs/selects/toasts, never turn quiet toast buttons into bright white blocks, and never modify Dark theme tokens in `common/styles/tokens.css` to solve an AMOLED contrast issue.

---

## 2. Core Tokens (`common/styles/tokens.css` & `themes.css`)

### Surfaces & Ink

| Token | Role | Dark / AMOLED |
| --- | --- | --- |
| `var(--dark-color)` / `var(--surface-canvas)` | Page canvas, recessed wells | `hsl(220,10%,10%)` (phone `7%`) / `hsl(220,5%,0%)` |
| `var(--dark-color-dim)` / `var(--surface-rail)` | Sidebar / rail | `hsl(220,10%,8%)` (phone `5%`) / `hsl(220,5%,0%)` |
| `var(--dark-color-light)` / `var(--surface-card)` | Cards, modals, sheets, banners | `hsl(220,10%,14%)` (phone `11%`) / `hsl(220,5%,5%)` |
| `var(--dark-color-very-light)` / `var(--surface-control)` | Quiet buttons, elevated controls | `hsl(220,10%,16%)` / `hsl(220,5%,8%)` (phone `11%`) |
| `var(--gray-color-light)` / `var(--surface-hover)` | Active tabs, selected toggles, hover fill | `hsl(216,10%,28%)` / `hsl(216,5%,20%)` |
| `var(--surface-subtle)` / `var(--surface-subtle-hover)` / `var(--surface-scrim)` | Quiet `0.07` / `0.12` fills, `0.72` modal scrim | theme-derived |
| `var(--tip-bg)` / `var(--tip-border)` / `var(--tip-shadow)` | Dropdowns, context menus, hover tooltips | Dark: `var(--dark-color)` + `1px solid var(--dm-dropdown-divider-bg-color)` / AMOLED: `var(--dark-color-light)` + `1px solid var(--hairline-control)` |
| `var(--hairline-subtle)` / `var(--hairline-control)` / `var(--hairline-focus)` | `0.08` / `0.14` / `0.38` white hairlines | theme-derived |
| `var(--ink-strong)` / `var(--ink-control)` / `var(--ink-body)` / `var(--ink-muted)` / `var(--ink-placeholder)` | `100%` / `90%` / `80%` / `60%` / `42%` white ink ladder (placeholder/disabled only for `42%`) | theme-derived |
| `var(--ink-on-light)` / `var(--danger-ink)` | `#0e1015` ink on white CTAs / `hsl(352,90%,76%)` destructive text | theme-derived |
| `var(--cta-bg)` / `var(--cta-bg-hover)` / `var(--cta-ink)` | Primary CTA fill, hover fill, and ink (routes `.ui-btn-primary`; white CTA in Shiro, shared token contract with `lycoris-cafe-v2`) | `var(--ink-strong)` / `86%` white / `#0e1015` |
| `var(--nav-inactive-color)` | Inactive sidebar/rail icon & label ink (~7:1 contrast) | `var(--dm-muted-text-color)` |
| `var(--overlay-border)` / `var(--overlay-radius)` / `var(--overlay-shadow)` | Modal & sheet frame hairline, radius (`0.75rem`), and elevation shadow | theme-derived |
| `var(--sheet-radius-top)` / `var(--sheet-handle-bg)` / `var(--touch-target)` | Phone sheet top radius (`14px`), drag handle tint, and `44px` invisible hit-area floor | theme-derived |

### Geometry & Semantic Accents

- **Geometry:** `var(--media-radius)` (`0px` media), `var(--base-border-radius, 0.4rem)` (controls), `0.6rem`-`0.75rem` (modals), `var(--ctx-menu-radius)` (`0.8rem`) / `var(--ctx-menu-item-radius)` (`0.5rem`), `var(--button-height)` & `var(--input-height)` (`3.2rem` desktop, `4.2rem` coarse/TV, `36px` phone), `var(--titlebar-clearance)`, and `font-variant-numeric: tabular-nums` on all counters/clocks/episode numbers.
- **Accents:** `var(--accent-color)` (`#e5204c` in Dark & AMOLED — brand/active icon only, never full buttons), `var(--tertiary-color)` (`hsl(217,77%,54%)` — checkboxes/switches), `var(--current-color)` (`#3DB4F2`), `var(--completed-color)` / `var(--success-ink)` (`hsl(110,60%,58%)`), `var(--success-fill)` (`hsl(110,60%,27%)`), `var(--planning-color)` (`#F79A63`), `var(--paused-color)` (`#FA7A7A`), `var(--dropped-color)` (`#E85D75`), `var(--warning-color)` (`hsl(48,80%,46%)`), `var(--notify-color)` (`#Af68FA`), and `var(--danger-fill)` / `var(--danger-fill-soft)` / `var(--danger-surface*)`.

### Anime Note Palette (`NOTE_HUES` in `common/modules/animeNotesCore.js`)

| Name | Hex | Tone |
| --- | --- | --- |
| `violet` | `#9d8be0` | Muted lavender-violet |
| `rose` | `#d67a90` | Soft rose-coral |
| `sky` | `#5ea9d6` | Calm slate-sky |
| `amber` | `#d99a6c` | Warm muted amber-peach |
| `sage` | `#7ab38a` | Muted sage green |
| `slate` | `#919eb0` | Neutral cool slate |

---

## 3. Shared Primitives & Focus Rules (`primitives.css` & `platforms.css`)

- **Buttons:** `.ui-btn` + variant (`.ui-btn-primary`, `.ui-btn-quiet`, `.ui-btn-ghost`, `.ui-btn-danger`, `.ui-btn-danger-quiet`) + optional size (`.ui-btn-sm`, `.ui-btn-lg`, `.ui-btn-icon`, `.ui-btn-stack`) + optional `.ui-btn-loading` (hides label in-place with centered `.ui-btn-busy` overlay so width never jumps) and `aria-disabled="true"` soft-disabled state. Customize geometry only via `--ui-btn-{height,px,min-width,gap,font-size,font-weight,radius}` — never override variant colors/hover/disabled in component `<style>`. Wrap icon+text labels in `<span>`, put `.position-absolute` on positioned children, use Svelte `{#if}` (not `d-none`), and never mix `gap-*` or `.text-dark` onto `.ui-btn`.
- **Tabs, chips, sheets & dialogs:** `.ui-tab`, `.ui-seg` / `.ui-seg-btn`, `.ui-chip` / `.ui-chip-tinted` (`--chip-hue`), `.ui-note-chip` (`--note-hue`), `.ui-input`, `.ui-textarea`, `.ui-modal-layer`, `.ui-scrim`, `.ui-dialog`, `.ui-dialog-head`, `.ui-dialog-foot`, `.ui-quiet-scope` (Settings). Scrollable phone sheets (`BottomSheet.svelte`, `Bottombar.svelte` More sheet) use `use:scrollFade` (`common/modules/lib/scrollFade.js`) for top/bottom overflow edge fades, and `DialogShell.svelte` / `dialogActions.js` track pointer-vs-keyboard modality (`installInputModality`) so mouse/touch opens land silently on the dialog panel instead of flashing a button focus ring.
- **Cut text moves (`R13`, `use:cutText` from `common/modules/lib/cutText.js`):** put the action on the element that cuts its text (`text-truncate`, `text-overflow` or `line-clamp`) when the cut part is information: titles, episode and file names, group and device names, status lines, notifications. One line glides to its end and back, several lines go up one whole line at a time, and only when the text is really cut. Phone and PC: while it is whole on the screen. TV: only in the focused card; when the focus sits on a button beside the text, name the row (`use:cutText={'.remote-dl-row'}`).
  - **Never scroll text on:** the Home hero title (`FullBanner`), any poster card (`SmallCard`, `EpisodeCard`, `FullCard`, `MissedPosterCard`, `TodayTimelineRow`), Schedule show cards (`WeekEntry`, `CalendarEntry`), Search result posters, or Library show rows / mobile cards / details panel / episode rows (`LibraryShowCard`, `LibraryMobileCard`, `LibraryDetailsPanel`, `LibraryEpisodeCard`, `PlacedFiles`). Mark those card/row roots with `data-no-cut-text` so nested `AnimeNoteBadge` stays still while page-level status banners and tight controls (such as `RemoteStatusBanner`, `SelectMenu`, `CustomDropdown`, and `NoteFilterChips`) still scroll when truncated; portaled context menus (`ShowContextMenu` / `EpisodeContextMenu`) set `data-cut-text`. Also not on synopses, text a tap opens in full, inputs, code, counters, dates, or fixed labels of buttons and chips (one that is cut is a layout fault).
  - Only on `div`, `span`, `p` and headings (it uses a shadow root). Inside a `button`, `strong` or `li` put a `<span class='d-block text-truncate' use:cutText>`. Never write a second marquee.
- **Focus-tier authoring rules:**
  1. New fill-only row `<button>`s must wear `data-focus-tier="row"` so Tier 1a never paints dark ink onto `0.20` row fills.
  2. Any `<button>` (including `.ui-btn`) with a direct colored text `<span class="badge">` child must wear `data-focus-tier="pill"` or `"flat"` (or wrap the badge).
  3. Never tag legacy `.btn` elements with `data-focus-tier="pill"|"flat"|"cta"` (or non-square `.btn*` with `data-focus-tier="danger"`).
- **Android TV (`:root.tv`):** Primary CTAs rest translucent (`var(--tv-primary-rest-bg)`) and invert to `var(--white-color)` + `var(--tv-ink-focus)` + `var(--tv-shadow-pill)` on `:focus`; quiet buttons invert to `var(--tv-surface-focus)` (`var(--white-color)` in AMOLED) + `var(--tv-ink-focus)`; danger buttons invert to `var(--tv-danger-focus)` + `var(--white-color)`. Reuse `.tv-focus-pill`, `.tv-focus-flat`, `.tv-focus-cta`, `.tv-focus-danger`, `.tv-focus-input`, `.hover-fill`, `.hover-fill-soft`, and shared `.card-menu` / `.card-menu-item` with `common/modules/lib/contextMenu.js`.
- **Android Phone (`:root.phone`):** Use `--phone-surface-1`, `--phone-surface-2`, `--phone-gutter` (`14px`), `36px` visual button/input floor (`--phone-touch-min`) backed by systematic `44px` invisible `::after` hit areas (`--touch-target`) on `.ui-btn`, and safe-area tokens (`--safe-area-top`, `--safe-area-bottom`, `--safe-area-navigation-bottom`, `--safe-area-gesture-bottom`).
- **WebView 80-110 safety (CI-enforced):**
  - Never put `:focus-visible` inside `:root.tv` (use `:focus`), and never mix `:focus-visible` with `:focus`/`:active`/base selectors in one comma list.
  - Guard `:has()` with `@supports selector(:has(*))`; never use unguarded `:is()`/`:where()` or `:not(a, b)` comma lists in Android/TV rules (chain `:not(a):not(b)`).
  - Avoid `inset: 0` and standalone `translate:`/`rotate:`/`scale:` in Android/TV rules; place `vh` before `dvh`/`svh`/`lvh` and a fallback color before `color-mix()`; disable `backdrop-filter` over video on `:root.tv`.
  - Utility traps: `common/base.css` only defines `p-0..20`/`m-0..20` in steps of 5, `w-25..w-600` in steps of 25/50, and `.font-size-10..24`. Never invent `px-8`, `py-40`, `mw-260`, or use legacy `py-6px` (which sets horizontal padding).

---

## 4. Canonical Reference Components (Copy Patterns From Here)

| Pattern | Canonical File |
| --- | --- |
| Modal / sheet with form + notes | `common/routes/seasonal/components/WatchPlanModal.svelte`, `common/components/AnimeNoteModal.svelte` |
| Inline editor / segmented controls / note chips | `common/components/Scoring.svelte` |
| Confirmation dialog | `common/components/ConfirmDialog.svelte`, `common/routes/library/components/DeleteFilesDialog.svelte` |
| Context menu | `common/components/ShowContextMenu.svelte` |
| Settings card & choice chips | `common/routes/settings/components/SettingCard.svelte`, `common/routes/settings/components/ChoiceChips.svelte` |
| Selects / steppers / date & time pickers | `common/components/SelectMenu.svelte`, `common/components/NumberStepper.svelte`, `common/components/CalendarPicker.svelte`, `common/components/TimePicker.svelte` |
| Status & note filter bars | `common/components/NoteFilterChips.svelte`, `common/routes/seasonal/components/CalendarEntry.svelte` |
| Poster overlay badges & highlighted Continue Watching card | `common/components/MediaSourceBadge.svelte`, `common/routes/seasonal/components/MissedPosterCard.svelte` |
| Live interactive token & primitive showcase | `common/routes/showcase/scenes/DesignCanvasScene.svelte` |

---

## 5. Pre-Finish Verification

```bash
node --experimental-default-type=module scripts/svelte-compile-selftest.mjs
node --experimental-default-type=module scripts/design-canvas-selftest.mjs
node --experimental-default-type=module scripts/android-guards-selftest.mjs
node --experimental-default-type=module scripts/ui-parity-check.mjs --optional
```

---

| ← [[Release Ranking & Playback]] | [[Shiro Wiki\|Wiki Index]] | [[Daytona & Foundation Tooling]] → |
| :--- | :---: | ---: |
