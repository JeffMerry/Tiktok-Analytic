# TikTok Analytic — creator workspace

## Dark direction (current)

The user requested a dark palette after the initial light redesign. Keep the channel identity, portrait clips, shared metrics and navigation structure; shift the workspace to slate surfaces suited to reviewing video content.

Core palette: canvas `#121923`, panel `#1B2532`, raised surface `#263445`, text `#E9EEF5`, periwinkle `#A6B8FF`, muted text `#A5B2C5`. Supporting chart colors distinguish views, followers and likes. IBM Plex Sans Thai remains the reading face and Manrope carries numbers.

Layout alternatives: A, black panels with neon accents, would overpower the clips. B, layered slate surfaces with restrained periwinkle controls, preserves the video covers as the strongest visual element. Choose B, keeping content left aligned:

```text
rail | channel / period
     | shared metric strip
     | growth chart      | changes
     | portrait clips    | interactions
```

Review: avoid making every line or card glow. Use surface contrast for hierarchy, one strong action color, readable muted text and a sequential heatmap that gets lighter as values increase. Distinguish light accent text from filled action buttons so both retain contrast. Apply the same palette to SVG labels, chart grids, tooltips, dialogs, focus rings and native form controls.

Dark review completed: inspected live screenshots of Overview, Analytics, its heatmap, Calendar and the video library, plus Overview at a narrower window size. Repaired malformed Calendar labels found during visual inspection. Body text, muted text, accent links, filled buttons and status text have measured contrast ratios of at least 6.2:1 on their defined solid surfaces. Native controls use the dark color scheme. Phone-sized screenshot verification has not been performed.

The audience is a Thai creator deciding what content is working and when to publish again. The interface should feel like a working content studio: readable in daylight, precise about measurements, and close to the creator's actual videos.

## Tokens

| Role | Value |
| --- | --- |
| Canvas | `#F3F6FA` |
| Surface | `#FFFFFF` |
| Ink | `#18243B` |
| Primary / views | `#3657D6` |
| Berry / likes | `#B8466F` |
| Teal / engagement | `#0B7C74` |

IBM Plex Sans Thai carries Thai navigation, headings and explanatory copy. Manrope is reserved for large numerical values and Latin data. Use tabular numbers. Headings are left aligned, copy stays short, and selected values retain enough space for full numbers.

## Layout exploration

Option A: a uniform grid of metric cards followed by matching panels. This repeats the existing generic dashboard hierarchy and overemphasizes containers.

Option B, selected: a quiet navigation rail, a channel identity/control header, a shared metric strip, a broad growth plot, and video content with a smaller interaction summary. Containers vary with their purpose.

```text
Desktop
┌────────────┬────────────────────────────────────────────────┐
│ TikTok     │ Page title                         Channel link │
│ Analytic   ├────────────────────────────────────────────────┤
│            │ Channel identity            Period / update    │
│ Overview   │ Views        Followers       Likes       ER    │
│ Calendar   ├───────────────────────────────┬────────────────┤
│ Analytics  │ Growth plot                   │ Period changes │
│ Videos     ├───────────────────────────────┼────────────────┤
│            │ Ranked videos + real covers   │ Interactions   │
│ Timezone   │                               │ Per-video avg  │
└────────────┴───────────────────────────────┴────────────────┘

Mobile
┌─────────────────────────┐
│ Brand / page title      │
│ Channel + period        │
│ Views     Followers     │
│ Likes     ER            │
│ Growth                  │
│ Changes / videos        │
│ Fixed 4-route nav       │
└─────────────────────────┘
```

## Review and revision

The first direction could have become another white SaaS card grid. Revise it by using one metric strip instead of floating identical cards, real portrait video covers as the content anchor, and a restrained channel identity area instead of a decorative hero. Avoid gradients and glow in interface chrome. Quantitative chart fills and heatmap scales still encode data.

Keep the actual product name, account data and analytics semantics. No invented metrics, audience insights, decorative status indicators or dead controls. Hide unfinished navigation rather than offer nonfunctional destinations. Translate navigation and actions into consistent Thai. Motion is limited to user feedback and active progress, with reduced-motion support. Verify all four routes on desktop and mobile, including empty/error states and keyboard focus.

## Implementation review

- Replaced the dark shell with a light creator workspace, Thai typography, a persistent desktop rail and four-item mobile navigation.
- Kept the overview metrics in one strip and integrated the growth chart with its period summary. Portrait covers anchor the ranked video list and the full video gallery.
- Removed placeholder navigation, the inert custom-period control and the calendar's sample-only weekly grid. The calendar retains its data-backed month and year views.
- Heatmap color follows the selected metric; each time slot supports keyboard focus and touch selection. Admin authorization keeps its existing request flow and now traps focus, closes on Escape and restores focus when dismissed.
- Removed stock-photo fallbacks and invented default statistics in the redesigned components.
- Verification: ESLint, TypeScript and the production build passed. All four local routes returned HTTP 200.
- Visual screenshot review remains pending: the browser tab service was unavailable and the authorized Dashboard window was minimized. Desktop/mobile appearance and interactive behavior still need a live visual pass.

## UI audit fixes — 15 December 2026

The current approved direction is dark. Retain the canvas, card and chart palette; use the darker action token for white button labels. Keep the channel identity and period controls mounted while a report loads. Reserve the metric and chart space, retain the selected chart view, and label the actual displayed dates when a new period fails.

Read failures offer a retry without starting a TikTok sync. Video pagination advances only after success, preserves loaded clips on failure, and retries the failed page. The heatmap description now matches its light-to-high scale.

Reduce decoration around the data: remove duplicate video-page headings, ornamental metric icons, sparkle icons, static pill labels and the styled recommendation banner. Show the best observed posting slot with its sample size and averages in plain text. Preserve the cumulative follower line and daily net bars, including gaps for missing observations.

Verification: ESLint, TypeScript and a production build passed. Browser checks confirmed the persistent report shell during period changes, retained chart selection, explicit old-period messaging on failure, admin button colors, and video recovery from 20 to 40 clips after a failed next-page request. Desktop and 375 px mobile analytics layouts were inspected; charts render and the page has no horizontal overflow (the heatmap scrolls within its own container). No admin sync was submitted during testing.

## Taste Skill refinement — working plan

Kind: software; an existing Thai analytics application for the creator's team.
Palette and type: retain the approved dark navy surfaces, blue action, chart colors, IBM Plex Sans Thai and Manrope. These are the user's existing system. No palette or layout deal replaces them.
Voice: technical and plain Thai; use ผู้ติดตาม, คลิป, ยอดวิว and เวลาไทย consistently. Dates, counts, covers and rankings come from the API. Missing data stays missing.

- Shared shell: align header and content edges; use a plain wordmark, opaque mobile navigation and a keyboard skip link.
- Overview: retain period loading/retry behavior, cumulative follower line and daily net bars. Remove the extra view-width bars under video counts and avoid coloring every ER as a positive result.
- Calendar: one calendar grid plus a shared video list. Remove repeated platform marks, inner cards, colored count pills, metric boxes and explanatory repetition. Show Thai Buddhist years and 24-hour Bangkok times; preserve the selected date, including an empty today, instead of switching to another date after a fetch.
- Analytics: keep the observed best slot, its sample size and real charts. Existing copy and scale explanation remain factual.
- Videos: keep pagination and recovery; use Thai dates and actual clip links. Never substitute today's date for a missing publication date.

Application exception: this is the actual dashboard, not a software marketing page. Full-screen heroes, forced section heights, stock photographs, promotional footer sections, animated moments, shader effects and a copied marketing kit would obstruct the reporting task, so they are not added. Chart explanations and video captions remain because they are the report's content. The skill's gate is run honestly; marketing-only findings are reported separately from application defects.

Final review: ESLint, TypeScript and the production build passed. Taste Skill screenshots were inspected for all four routes at 1440/390 and for Calendar at 768/1024. A second mobile library capture confirmed that compact rows replace the oversized unavailable-image panels. Functional browser checks confirmed a selected date's two clips and two real links, a month change to 28 clips, an empty today staying selected, and Overview retaining daily bars through a period change. Profile, chart, ranking, hourly metric and sync-detail controls now have larger touch targets. The dark tokens and data calculations are unchanged.

The stock marketing gate recorded `GATE: FAIL 33 (round 1 of 3)`, with no waivers. Copy lint reported 0 FAIL and 2 retained source-data warnings. Development-server performance results are not a production score. Full findings and their application context are recorded in `UI-REVIEW.md`; the screenshot and gate runtime files under `.taste-skill/` are ignored by Git. No admin sync, commit, push or deployment was performed.

## Application follow-up

Keep captions compact until the actual text overflows, then offer an inline expand/collapse control. Preserve source text, its line breaks and its TikTok destination. Use the same component for the library, calendar and both Overview ranking modes. Keep the control focused while toggling and expose its expanded state and target to assistive technology.

Page titles use 22/24 px, channel names 18/20 px and report sections 16 px. Group the reporting period and metrics; separate the sync footer with a rule and 24 px padding. Use consistent tablet gutters. Preserve the approved palette, KPI emphasis and follower chart semantics.

Production verification passed: lint, TypeScript, build, keyboard skip navigation, caption expansion/collapse across the three list surfaces, a 320 px overflow check, chart/period keyboard controls, and admin dialog Tab containment and Escape focus restoration. Fixed the dialog's competing input autofocus, which had captured the wrong focus-return target. No upstream sync was requested; production-preview configuration was process-local and deployment environment files were untouched.

## Approved typography update

Use Anuphan as the global text and heading family, including the sidebar wordmark, with its variable font loaded through next/font. Keep Manrope on KPI values and numeric display elements. Preserve the current dark palette and spacing. ESLint, TypeScript and production build passed; browser checks confirmed the two font families, unchanged dark canvas, and readable expanded captions without horizontal overflow at 390 px.

## Navigation and header — 25 December 2026

The channel applies to every page, so it is chosen in the sidebar, above the menu; phones, which have no sidebar, show the same portraits at the left of the header. Portraits sit in honeycomb cells and a honey rim marks the chosen one.

The header is one 64 px row that stays in view. It holds the page title and the page's own control (period or platform filter) and never wraps: phones shorten the period to its length and the filter to its logos. Sidebar and header share the canvas colour; controls are filled surfaces (`.header-control`), without outlines. The active menu item is a filled surface with a honey icon.

The collection status at the foot of the sidebar stays small while all platforms are collected and turns amber only when one was missed.
