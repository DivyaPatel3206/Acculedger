# Design system: Swiss editorial × golden ratio (Day 10)

AccuLedger now reads like a financial publication turned into an accounting instrument: Swiss typographic order for
identity, the golden ratio (1 : 1.618) for composition. The ratio governs proportion, never colour, and it is a guide,
not a rule: equal halves are kept where a side-by-side comparison is the task, and usability always wins.

## Proportion

| Where | Split | Class / component |
|---|---|---|
| Main canvas and context column (dashboard, sales and purchases registers, payments, insights, audit, calendar) | 61.8 / 38.2 | `.gr-split`, `GoldenSplit` (`components/page-layout.tsx`) |
| Bank statement ↔ books (passbook check) | equal halves from 1536 px, stacked below | `.gr-even`, `Even` |
| Assistant: conversations · analysis · evidence | 23.6 / 47.2 / 29.2 from 1280 px | `.gr-trio` |
| Sign-in: editorial cover and form | 61.8 / 38.2 from 1024 px | `(auth)/layout.tsx` |

Every split collapses to one column below 1024 px, main canvas first. The context column carries a hairline rule on
its left (`.gr-margin`), like an editorial margin. The permanent numbered rail (01 Overview, 02 Financial calendar, …)
sits outside the ratio and collapses to its numbers.

Spacing follows a golden scale on a 4 px base: 4 · 8 · 13 · 21 · 34 · 55 (`p-gr-1` … `p-gr-6`, `gap-gr-4`, …).

## Type

| Role | Font (all free, OFL, self-hosted by `next/font`) | Use |
|---|---|---|
| Interface | Inter Tight (`--font-ui`) | everything by default; stands in for Neue Haas Grotesk / Helvetica Now, which are paid and cannot be bundled without a licence |
| Editorial | Newsreader (`--font-editorial`, `.editorial`) | a few headlines only: the home greeting, the calendar month, the sign-in cover, an insight's headline sentence |
| Figures | IBM Plex Mono (`--font-figures`, `.figure`, `.ref`, `td.num`) | money, counts, dates in columns, references (bill numbers, GSTINs) |
| Metadata | Inter (`--font-meta`, `.kicker`, `.micro`) | kickers ("INVOICES & BILLS / SALES"), table heads, state labels |

Scale (rounded, not forced): display 42, headline 26, section 16, body 16 (15 in dense tables), meta 11–12,
micro 9. Hindi and Gujarati keep Noto Sans Devanagari / Gujarati and a taller line height.

## Colour

Light ("newsprint") is the default; dark is built from the same palette and chosen in the account menu
(System / Light / Dark, stored per browser, applied before paint).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | #F6F3EC newsprint | #121413 | page |
| `--surface-0` / `--surface-1` | #FBFAF6 / #EFEBE1 | #1A1D1B / #222624 | sheets, inputs / table heads, hover |
| `--line` / `--line-strong` | #D5CFC2 hairline / #B9B1A1 | #2E3431 / #434A46 | dividers, inputs |
| `--ink` / `--ink-2` / `--muted` | #141413 / #3D3B36 / #665F55 | #F2EEE4 / #D3CDBF / #A39C8E | text |
| `--brand` | #123D3A deep teal | #8CCFC2 | primary actions, links |
| `--danger` | #B8292F editorial crimson | #EF7A7E | overdue, errors |
| `--warn`, `--warn-bg`, `--highlight` | #7A5400, #FBF0BE, #F7E379 | #F2D96A, #2B2614 | upcoming, the `.hl` highlighter |
| `--ok` | #1E6B3C | #86CF9C | paid, matched |
| `--chart-1` / `--chart-2` | #00826F / #B5651B | #2E9E8F / #C97A2E | chart series |

Every text pair is AA (measured: muted on newsprint 5.69:1, danger 5.58:1, ink on highlight 14.2:1; dark muted 6.79:1).
The two chart colours pass the dataviz validator in both themes (lightness band, chroma floor, colour-blind ΔE ≥ 9.5).

## Shape

Sharp corners everywhere: every `rounded-*` utility resolves to 0 (`--radius-*` in `globals.css`); only dots stay
round. No shadows on cards, no gradients. Sections open with a 2 px ink rule (`.rule`), rows are divided by hairlines,
figures stand in ruled strips (`Numbers`) instead of boxes. Status pills are square and always carry a word.

## The signature

`components/golden-spiral.tsx`: a 89 × 55 golden rectangle divided into Fibonacci squares, with the spiral drawn
through them. Used only on the sign-in cover, loading skeletons and empty states (drawn once, off under reduced
motion). Never behind financial data. The A/L logo is unchanged.

## How it was checked

The redesigned pages (sign-in, home, sales with the bill drawer, payments, passbook check, transactions, audit,
assistant, and the calendar in all four views, with a task open and empty) were rendered from the real components with
sample data and opened in Chrome at 1440 px, 1600 px and 390 px, light and dark: 0 text elements below 4.5:1 (about
2,270 checked), no sideways scrolling, calendar event links at least 44 px tall on phones. Inter Tight, Newsreader
and IBM Plex Mono were not installed where the screenshots were taken, so the shots use Inter, Georgia and DejaVu
Sans Mono; the real fonts load from the build. Not yet done: a real `next build` and a screen-reader pass.

---

# Earlier: design system (Phase 1: Foundation)


This is the reference for how AccuLedger looks. It follows the redesign spec
("AccuLedger Frontend Redesign · Design Spec"). Two token values differ from the
spec's first draft because the drafts fell just short of 4.5:1 contrast:
`--ok` is **#147A3A** (was #15803D) and `--muted` is **#616B67** (was #66706C).

## Rules

- **Colours come from tokens only.** `pnpm lint:tokens` (`scripts/check-tokens.mjs`,
  also run in CI) fails on raw hex, `rgb()`, or Tailwind palette colours in any
  `.tsx`. The allowlist is `app/layout.tsx` (theme-color meta), `brand-mark.tsx`
  and `intro-splash.tsx` (the logo's own colours).
- **Light is the default.** Dark comes from `html[data-theme="dark"]`, or from the
  system setting when no choice is saved. The choice is stored as `al-theme` and
  applied before paint by `SHELL_HEAD_SCRIPT` (`src/components/theme.ts`).
- **Every screen has three layers:** where do I stand (numbers), what needs me
  (at most 3 cards, otherwise "Nothing needs you today"), then details.
- **Money:** headline figures in whole rupees (`inrWhole`, ₹6,42,850); tables and
  bills keep paise (`inr`); sentences spell out lakh and crore (`inrWords`, ₹1.18 lakh).
- **Status is never colour alone:** `StatusPill` always shows an icon and a word.
- **Tap targets:** at least 44 px on phones (`min-h-11`), 40 px from `sm` up.

## Tokens (`src/app/globals.css`)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | #F7F5F0 | #0E1312 | page |
| `--surface-0` | #FFFFFF | #161C1B | cards |
| `--surface-1` | #F1EEE7 | #1D2523 | wells, tabs, hover |
| `--line` / `--line-strong` | #E4DFD5 / #D3CCBF | dark steps | borders, inputs |
| `--ink` / `--ink-2` / `--muted` | #18211F / #46524E / #616B67 | light steps | text |
| `--brand` | #0F766E | #2DD4BF | links, primary buttons |
| `--on-brand` | #FFFFFF | #0E1312 | text on brand |
| `--deep` | #01373C | — | logo tile |
| `--ok`, `--warn`, `--danger` | #147A3A, #A44A06, #B42318 | lighter steps | each has `-bg` and `-line` |
| `--on-danger` | #FFFFFF | #0E1312 | alert count badge |
| `--chart-1` / `--chart-2` | #0D9488 / #C2410C | #1AA293 / #D95926 | chart series |

Older names (`--card`, `--accent`, `--surface`, …) are kept as aliases so pages
not yet redone in Phase 2 still render correctly.

Type: Inter (via `next/font`), tabular figures everywhere. Scale: display 32/40,
h1 24/32, h2 18/26, body 15/22, small 13/18, caption 12/16.

## Components

| Component | File | Notes |
|---|---|---|
| App shell | `components/app-shell.tsx` | sidebar (collapsible, remembered), top bar with alerts and account menu, bottom bar + More sheet below `lg` |
| Button | `components/ui/button.tsx` | primary, secondary, ghost, quiet, danger; sm/md/lg |
| StatusPill, `statusOf` | `components/ui/status.tsx` | maps bill, payment and bank-line states to tone and plain word |
| Card, SummaryCard, AttentionItem | `components/ui/card.tsx` | AttentionItem: left rule, one sentence, one action |
| EmptyState, ErrorState, AllClear | `components/states.tsx` | |
| Entity chips | `components/entity/chips.tsx` | bill, payment, party, bank entry, product: each links to its record |

## Charts

Two series at most, from `--chart-1` and `--chart-2` (validated for colour-blind
separation in both themes). Thin marks, one axis, a legend, and a table view.

## How Phase 1 was checked

Home (busy and all-clear), Bills, the bill review screen and sign-in were
rendered from the real components with sample data and opened in Chrome at
1440 px and 390 px, in light and dark.

- Contrast was measured on every text element as rendered (567 elements): 0 below 4.5:1 (3:1 for large text).
- No sideways scrolling at 360 px or 390 px.
- No tap target under 40 px on a phone, apart from the hidden file input (its large label is the target) and a checkbox inside a full-width label.

Not yet done: a real `next build`, a screen-reader pass, and testing with shop owners (Phase 3).

## Phase 2: Connection

| Piece | Where | What it does |
|---|---|---|
| Search everywhere | `components/search-everywhere.tsx`, `app/api/search/route.ts`, `server/search/*` | Top bar box, or press `/` (also Ctrl/Cmd+K). Finds bills (by number, party or amount such as "1,18,000"), parties (name or GSTIN prefix), products, payments, HSN codes and pages. Each group is checked against the person's permissions and runs under row-level security; the text is only ever a bound parameter with LIKE wildcards escaped. Arrows move, Enter opens, Esc closes. |
| Money story | `lib/money-story.ts` (pure), `components/money-story.tsx`, bill page `app/(app)/passport/[id]` | Uploaded or created → Confirmed → Shared with buyer → Paid → Matched with bank → In the GST return draft. Problems are red, the current step teal; a step that needs the person shows one action (record payment, send to buyer, check the bank entry). It never says "filed": AccuLedger does not file. |
| Done for you | `server/dashboards/done-for-you.service.ts`, `lib/done-for-you.ts`, `components/dashboard/done-for-you.tsx` | Home feed of what automation did in 7 days (auto-confirmed bills, automatic bank matches with Undo, reminders sent, shared bills accepted, bank fetches). Each kind is shown only to roles that may see it. |
| Three layers | `components/page-layout.tsx` | `PageHeader`, `Numbers`, `Needs` (max 3, then "See N more", else all clear), `FilterRow`, `MoreDetails`. |
| Bill lists | `server/services/bills.service.ts`, `components/bill-list.tsx` | Sales and Purchases list bills as chips with filters in one row (All, Unpaid, Overdue, Paid, This month), 30 a page. |
| Party page | `server/services/parties.service.ts`, `lib/party-habit.ts` | `/parties?gstin=` or `?q=` shows the party's bills and payment habit ("They paid 5 of 7 bills on time…"). |

Pages re-laid in three layers: Sales, Purchases, Payments, Passbook check, GST (opens on the month being filed),
Parties, Products (search first), Insights (one-sentence headline, `lib/headline.ts`), Audit ("worth a look",
never "fraud"), Settings (automation as plain sentences, `lib/automation-sentences.ts`) and the Assistant (suggested
questions from the business's own situation, `lib/assistant-ideas.ts`). Every earlier figure, chart and control is
kept, folded under "All figures" or "More" where it is not the first thing a person needs.

### How Phase 2 was checked

- Unit tests: 391 pass (new: money story, done-for-you lines, search parsing, party habit, headline, automation
  sentences, assistant ideas, money formats, GST rate).
- SQL: every suite passes in both owner modes; the new `search_parties` suite checks that search and balances never
  show another business's rows and that `%` and `_` are matched literally. Every raw query PREPAREs; schema drift 0.
- Rendered from the real components with sample data in Chrome at 1440 px and 390 px, light and dark: 2,887 text
  elements measured, 0 below the contrast minimum; no sideways scrolling at 360 or 390 px; no tap target under 40 px
  on a phone apart from checkboxes and radios inside full-width labels.
- Search driven in Chrome with a stand-in for the API: `/` opens and focuses, typing waits before asking (one request
  for "asha"), arrows and Enter open the right bill, Esc closes.

Not checked: a real `next build`, the search API against a live database through Prisma, and a screen reader.

## Phase 3: Attraction

| Piece | Where | What it does |
|---|---|---|
| Phone sign-in | `server/auth/auth.ts` (Better Auth phone-number plugin), `server/notifications/sms.ts`, `components/forms/phone-sign-in.tsx`, migration `0015_phone_sign_in` | A mobile number and a 6-digit code (5 minutes, 3 tries, 5 codes an hour). A first sign-in creates a least-privilege account with a reserved `.invalid` email that nothing is ever sent to. Email and password stay as the other way in. Hidden unless `SMS_PROVIDER` is set. |
| First minute | `app/(setup)/onboarding`, `server/onboarding/actions.ts`, `components/onboarding/*`, `lib/gstin-guess.ts` | GSTIN fills state, PAN and a business-type guess (and the name when a GSTIN provider is set) → snap a bill, read in front of you with fields appearing one by one (`/api/documents/:id/progress`) → connect the bank (skippable) → Home with `?welcome=1`. |
| Buyer's bill page | `app/b/[token]`, `server/billing/*`, `lib/bill-snapshot.ts`, migration `0016_bill_links` | A link a seller sends (WhatsApp or copy). No account needed. Total first, two answers ("This is right", "Something's wrong" with a note), "Try AccuLedger free" (fills the buyer's GSTIN at set-up). Only the token's SHA-256 is stored; the bill is a frozen snapshot without PAN or bank details; no-referrer, no-store, noindex. Answers notify the seller and are logged; they change no bill, payment or books. |
| Moments | `lib/moments.ts`, `server/dashboards/moments.service.ts`, `components/dashboard/moments.tsx` | Start checklist (add a customer, send a first bill, invite your accountant) until done. "November is all clear" when every bank entry of the month matches and no bill needs a GST check, with a tick that draws itself once (400 ms; none with reduced motion) and a one-line share to the accountant. The monthly summary on the 1st is three plain sentences. |
| Languages | `i18n/*`, `components/language-switch.tsx` | English (default), हिन्दी, ગુજરાતી: a cookie the switch sets (sign-in, set-up, Settings, the buyer page). Noto Sans Devanagari and Gujarati are declared with `next/font`; their files carry a unicode-range, so a browser downloads them only when that script is on screen. Translated so far: menus, sign-in, set-up, Home and the buyer page. The Hindi and Gujarati are AI first drafts, marked as unreviewed in each file. |

`next-intl` could not be installed here (no network), so `i18n/translate.ts` is a small stand-in over the same
nested-JSON files; moving to next-intl later means changing the two helpers, not the messages.

### How Phase 3 was checked

- Unit tests: 405 pass (new: phone helpers, GSTIN guess, bill snapshot, moments, money story with links, message files:
  every English key present in Hindi and Gujarati with the same placeholders).
- SQL: every suite passes in both owner modes; the new `bill_links` suite covers token-hash-only storage, a 1-year cap,
  members unable to write views or answers or extend a link, revoking, the public functions (unknown, malformed,
  revoked and expired links show nothing), one answer only, a note required for a problem, the seller notified and
  logged, the bill unchanged, and nothing visible to another business. Schema drift 0.
- Rendered from the real components in Chrome (390 px and 1440 px, light and dark, English, Hindi and Gujarati):
  1,653 text elements measured, 0 below the contrast minimum, no sideways scrolling.
- Driven in Chrome with stand-ins for the server: the phone sign-in (number → code, a wrong code explained, retry), the
  first bill (reading → five fields appearing → "Check and confirm" goes to the review with `next=onboarding`) and the
  buyer's answer in Hindi (a problem cannot be sent without a note).

Not checked: a real `next build`; real SMS delivery; Better Auth's phone plugin against a live database (it is
configured from its documentation); the Noto fonts (the preview had no network, so Indian scripts rendered in a
fallback font); testing with shop owners (docs/testing-with-shop-owners.md).

## Brand: final logo and opening intro (Dec 2026)

- **Logo:** the A/L monogram, white on deep teal `#01373C`, traced from the final artwork to a vector path
  (`src/components/brand-path.ts`). Use `BrandMark` (takes `currentColor`), `BrandTile` (white on teal) or `Logo`
  (tile + wordmark, optional tagline) from `src/components/brand-mark.tsx`. Never redraw or recolour the mark itself.
- **Brand line:** "Beyond numbers. Built on trust."
- **Files:** `public/brand/logo-mark-white.svg`, `logo-mark-teal.svg`, `logo-tile.svg`, `icon-192.png`, `icon-512.png`;
  `src/app/icon.svg`, `apple-icon.png`, `favicon.ico` (16 and 32 px use a bolder cut so the stripes stay readable);
  `src/app/manifest.ts` (installable app, theme colour `#01373C`).
- **Opening intro:** `src/components/intro-splash.tsx`, mounted in `src/app/layout.tsx`. The logo reveal
  (`public/intro/intro-v2-720.mp4` for screens up to 900 px wide, 0.2 MB; `intro-v2-1080.mp4` otherwise, 0.7 MB; H.264,
  no audio, 6.1 s: the source cut before its last 1.7 s, which showed a garbled app screen, and faded into the teal)
  plays for everyone once per browser session (a new tab or window plays it again), muted, on the same deep-teal
  background. A script in `<head>` decides before the first paint, so the page never flashes. People who ask for reduced
  motion see the still logo for 1.6 s instead of the animation. It is skipped only for a second load in the session, a
  buyer's bill link (`/b/…`) and without JavaScript; Skip, a tap or Esc ends it; if the video cannot play within 2.5 s the
  static logo shows for 1.4 s instead; it never runs longer than 10 s. To replace the video, add `intro-v3-…` files and
  change the names in the component (the old names are cached for a year).
- **Note:** the source video carries the "Veo" mark of the tool that generated it, in the bottom-right corner.
