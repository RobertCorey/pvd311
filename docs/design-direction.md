# FixMyPVD — Design Direction: "Ember & Harbor"

> Owner: design lead (2026-08-22). Supersedes `product-spec.md` §2 (brand) wherever they differ. Decided, not optioned. Product name: **FixMyPVD** (spec §1).
> Constraint set (unchanged): AA / Lighthouse 100 a11y, perf ≥ 90 (target 99), ≤ 2 font families, en/es strings in `src/i18n`, category-first flow, < 45 s happy path, no AI category guessing.

## Screenprint pass (2026-12-28, live look; wins over everything below where they differ)

Rob liked the storm event's art and asked for it across the app. All public screens now look cut and printed by hand: uneven ink outlines, flat color slightly off its outline, speckled paper. Reporting stays as quick as before: same layout, same words, and labels, buttons and body text keep the plain faces.

- **Where it lives:** `app/src/print.css` (the skin, loaded after `index.css`, every rule under `:root`), `app/src/print-frames.css` (generated 9-slice SVG frames `--f-*`, discs `--d-*`, `--rule`, `--speck`), pictures in `app/public/art/`. Screens' own CSS still sets layout.
- **Palette:** ink `#1C1838`, paper `#F4EAD3`, surface `#FFFAEE`, orange `#FF5B1F` (still the only action color, always with ink text), plus picture and tile colors teal `#25B3A0`, mustard `#F3B61F`, pink `#FF7F9C`, hot pink `#E8336D`, sky `#A9DDD6`, lilac `#8C7BD0`. Those six are never used for text or status.
- **Frames:** a component takes its frame from `--frame`; the fill is painted by `border-image`, so `background-color` is transparent. A selected or disabled state must set `--frame`, not `background`, or its text can vanish.
- **Headings** use "PVD Cut" (`app/public/fonts/pvd-cut-800-latin.woff2`), Bricolage Grotesque 800 with roughened outlines, under the same OFL license and renamed as that license asks.
- **/admin** keeps plain boxes. It takes the colors only. **/storm** prints its own frames (`app/src/storm/StormPrint.css`), so the skin leaves it alone.
- **The bird is a male turkey, never a seagull** (Rob, 2026-12-28: a gull is more coastal Rhode Island).

## The idea in one line

**A two-ink Providence screen print.** Harbor navy + WaterFire ember on cream paper (dark mode: the same two inks on harbor night). Providence is an art-school town with a poster-board culture — AS220, RISD, WaterFire braziers on black water, Benefit Street clapboard. That's the feel: *community-printed*, warm, a little hand-set. Not a SaaS dashboard, not a city seal.

## Palette (2 inks + paper; status colors are functional only)

| Token | Light | Dark | Role |
|---|---|---|---|
| `--bg` (paper) | `#F7F1E6` | `#0C1222` | app ground |
| `--surface` | `#FFFCF7` | `#161E33` | cards, sheets |
| `--ink` (harbor) | `#16213A` | `#F3ECE0` | text, strokes, the wordmark |
| `--ember` | `#F4652A` | `#FF7A3A` | **the** action color: Take photo / Send, selected tile, map pins, current tracking step. Text on it is always `--ember-ink` (`#16213A` / `#0C1222`) — never white. |
| `--ember-text` | `#BD3F12` | `#FF8A4F` | ember as *text* (labels, links inside ember cards) |
| `--link` (river) | `#1D5C99` | `#8FC3FF` | inline links only |
| `--muted` | `#5A6275` | `#A3ABBE` | secondary text |
| `--line` | `#E3DACB` | `#273050` | borders |
| `--success / --warn / --danger` | `#1B6B45 / #9A4B00 / #B42318` | `#4ADE96 / #F5B65B / #FF7B70` | status only |

All pairings above verified ≥ 4.5:1 (lowest: ember-text on paper 4.81, ink on ember 5.14). Light and dark are the *same two inks swapped onto different paper* — so the brand reads identically in both.

**Paper grain:** a 2–3 % opacity SVG noise overlay on `body` (one inline `feTurbulence` data-URI, no image request). Misregistration: duotone icons offset the ember plate 1.5 px down-right from the navy plate — the riso tell.

## Type

- **Display:** **Bricolage Grotesque** 700/800 (Google Fonts, optical sizes) — wordmark, tile labels, headlines, buttons. Tight tracking (`-0.02em`), large sizes. Characterful without being a novelty face.
- **Body:** **Inter** 400/500/600 — unchanged (legibility, already cached).
- **Mono moment:** the PVD case number is set in `ui-monospace` as a stamped ticket slug — the one place the "official" system pokes through.

## Motion (all gated by `prefers-reduced-motion`)

- Tile press: scale 0.97 + ember flood 120 ms; the chosen tile *becomes* the chip (shared-position feel via the chip fading in at top).
- Phase A → B: content slides up 16 px / fades 180 ms.
- Tracking rail: current step has a 2 s ember pulse ring; steps fill left-to-right on load (stagger 60 ms).
- Map: pins drop in with a 240 ms ease-out bounce, staggered 30 ms; open pins carry a slow pulse halo; list rows fade-up on load.
- Nothing loops except the pulse halos; no parallax, no spinners (skeletons only).

## Component language

- **Shell:** slim top bar (mark + wordmark, "Not the city" microtag). **Bottom tab bar** on phones — Report (ember button, center), Map, Mine — thumb-reachable; hidden while a report is in progress (the sticky Send bar takes the bottom). Footer keeps disclaimer + About/Privacy/portal/language.
- **Category tiles** are the product: 2-col grid, 120 px tall, surface card with a 2 px ink border, a 44 px *duotone* icon (navy line + ember plate offset), label in Bricolage 1.05 rem. Selected/pressed = ember fill + ink text. "Other / something else" is a wide dashed tile. Seasonal snow tiles get a small "Winter" tag.
- **Photo card:** the Take-photo button is the biggest ember element on screen (64 px). Preview gets ember corner brackets — "this spot".
- **Tracking = package tracking:** a ticket card (status headline, case slug, ETA line) over a 4-step rail **Received → Sent to city → City working → Resolved** (Cancelled/Needs attention render as a warn branch on the rail). Timeline below keeps the exact timestamps. Details card = photo with bracket frame + category + address.
- **Map page: CUT** (Rob, 2026-08-22 — "looks half baked… let's keep focused"). No /map route, no map tab; do not re-add feed/map features, river line or neighborhood chips on a map page. The only maps left are the compose mini-map (pin drag) and tracking — CARTO Voyager/Dark tiles + the two-ink pin stay there.
- **My street is a map (2026-10-25)** — supersedes the 2026-08 "Map page: CUT" lines above for `/street` only: a map-first page of the **city's public 311 cases** (never a feed of our reports; the old `/map` of our reports stays cut). Full-bleed OSM stage under the header, floating search pill + one scrolling chip rail, a three-detent bottom sheet (peek / half / full) on phones and a 440 px panel on desktop; the list is the page, the canvas is a convenience (every marker is `aria-hidden`). Pin rules: the **× pin** (our mark) means *the spot you picked* on both of the app's maps, with a dashed ember 300 m ring = what the weekly email covers; a **plain two-ink teardrop** is a city case — ember fill = open (pulse halo only at z ≥ 16, first 60 in view), muted fill = closed, smaller, no halo; category is carried by the CategoryIcon in chips, rows and the card, never by the pin. Clusters are surface discs with the count in Bricolage ink and a 5 px **conic two-ink ring** (ember = open share, muted = closed) — the only place colour encodes status at city scale, always redundant to the count and the list. Same-coordinate stacks stay one disc at every zoom.
- **Illustrations / empty states:** one SVG street scene in the two-ink style (triple-decker, street light, pothole, crow on a wire) reused with masks: My reports empty, 404, map empty, offline-queued. Flat paths, no gradients, < 4 KB each.
- **Logo / mark:** harbor-ink map pin carrying an **×** — X marks the spot to fix — over an ember circle printed off-register. No camera pun anywhere (the name is FixMyPVD, decided 2026-08-22). Wordmark "FixMyPVD" in Bricolage 800, "FixMy" in ink, "PVD" in ember. App tile: cream ground, mark centered (maskable-safe), favicon = mark on ember.

## Providence identity (second pass, 2026-08-22 — "more PVD vibe")

Chosen because they're *ownable* (no seal, no trademarks), cheap to render, and they add information, not just decoration:

- **Neighborhoods are first-class.** The city's 25 official neighborhoods (City GIS rings, simplified to 8 KB, lazy-loaded, point-in-polygon in `lib/neighborhoods.ts`). The tracking page's location card gets a hood tag. (The `/map` page with hood chips was cut by Rob on 2026-08-22.) This is how residents actually talk about where things are.
- **The WaterFire line** (rivers in ember on the map) — built for /map, which is now cut; `lib/rivers.data.ts` + the `rivers` prop on MapView remain available for the compose mini-map only.
- **Skyline signature** in the footer on every page: triple-decker · Industrial Trust "Superman" tower · the pedestrian bridge with braziers · State House dome (no figure, no seal) · a steeple. Line art in ink, flames in ember. Plus the line "Made in Providence · the Creative Capital".
- Kept out on purpose: the Big Blue Bug (trademark), Del's yellow (breaks the two-ink system), dialect microcopy ("wicked") — reads as costume.

## Sign-in gate (accounts required, 2026-08-22; guests too since 2026-12-28)

**Now:** Google first, then the email code, then "Send as a guest" as a full-width button. No Google button inside other apps' browsers (`lib/inApp.ts`), where Google refuses. `storm="claim"` is the same card offered to a guest after a report. The rest of this section is the original brief.

Lives at the **Send** step, not at the tile tap: the composed report stays above, the card replaces the submit bar and reads as *one more step* — "One more step · Pothole" strip, "Sign in to send it", one why-line (the city can reach you; one person can't flood 311), email + ember CTA, what-happens-next hint, OR + Google, fine print with the not-the-city line, ghost "Not yet — back to my report". Returning users never see it (session persists) so the ≤45 s path holds. `components/SignInGate.tsx` + `.css`, strings `gate.*`.

## Three before → after notes

1. **Home.** Before: "What's the problem?" over eight identical white cards with a small teal glyph in a box — reads like a settings page. After: the grid is the hero; big two-ink icons, display-type labels, ember press state, tab bar with the Report button under your thumb — it reads like a poster of Providence street problems you tap.
2. **Tracking.** Before: a status card + a generic dot timeline. After: a ticket with a stamped case number, a parcel-style progress rail with the current step pulsing, an ETA line — you know *where your report is* at a glance.
3. **Map.** Cut on 2026-08-22 (Rob). The before/after that remains is the compose mini-map: default OSM → themed CARTO tiles + the two-ink × pin.

## Rollout (small commits on `main`)

1. Tokens + fonts + grain + buttons (`tokens.css`, `index.css`, `index.html`).  2. Mark + wordmark + icons (`BrandMark`, `public/icons/*`, `og-image`).  3. Duotone category icon set + tiles (`CategoryIcon`, `Report.css`).  4. Shell: tab bar (`Layout.tsx`, strings).  5. Tracking rail (`Track.tsx/.css`).  6. Map tiles + pins + stat strip (`MapView`, `Feed`).  7. Illustrations + empty states.  8. Spec §2 updated to point here.

## Walk (2027-01-01)

`/walk` (`app/src/walk/`): the storm crew, all year. The way in is the crew card on home (`WalkCard.tsx`). It is not in the bottom bar: a fourth tab pushed Report off center and wrapped the labels on small phones.
- Patrol picks one route at a time, over the streets with the oldest paint; Freestyle has no route.
- **Paint** is the reward: streets walked are hot pink with an ink outline, and lose the outline, then break into dashes, then specks, a week each. It lives in `localStorage` (`fixmypvd.walk.v1`), by block number of `public/storm/walk.json`: a rebuilt graph with another number of blocks starts everyone's paint over.
- **The line** comes from the page's own location while it is open (`line.ts`). When the phone slept, the shortest way is drawn dashed; faster than walking draws nothing.
- **The storm's look is Walk's look** (Rob, 2027-01-01): the crew's poster until someone has been out, three picture cards before the first walk (`HowTo`), the crew's five-second clip once a day for each mode, rays and the pinned photo for a find, the bonus spin for a drain, a patch landing on the screen, ranks on the scoreboard, and lost things turning up at the end of a walk. It reuses `src/storm/` files; don't delete that folder after the event.
- **Ranks** are the storm's at twice the points, then three more (`WALK_LEVELS`). **Patches** are `WALK_PATCHES`; those shared with the storm are the same patch. Miles, days out, shown patches and the lost and found live on the phone.
- On a storm day (`WEATHER`) the map goes dark, it rains, and points double. Every other day it is the clear print.
- On a short phone the two buttons come before the score, above the bottom bar. Look at 320 by 568 in Spanish before changing the first screen.
- Nothing reported in the last day is on the map, and there is no count of other walkers: with few people out either would show where somebody walks.
