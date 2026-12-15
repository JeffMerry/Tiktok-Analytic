# Taste Skill UI review — 15 December 2026

GATE: FAIL 33 (round 1 of 3)

## Scope and outcome

Existing Thai analytics application; the approved dark palette and reporting semantics are retained. No marketing kit, photographs, effects, hero, or invented data was added. Calendar and video layouts were simplified; a shared video list replaces nested metric cards. The library uses compact covers so unavailable old images do not occupy most of the screen. Period, view and calendar controls have larger touch targets. Thai dates, 24-hour Bangkok times, actual video links, a keyboard skip link and image dimensions were added.

## Validation

### Application follow-up: captions, headings, spacing and keyboard

The 33-item gate result above is the earlier marketing-gate run, not a fresh count after this follow-up.

- Added a shared inline caption disclosure to Overview rankings, Calendar and the video library. It appears only when the actual two-line text slot overflows, supports Enter/Space, preserves whitespace, wraps long hashtags and retains the external TikTok link. Expanded text and its collapse control stay in the same list item.
- Standardized page headings at 22/24 px, the channel name at 18/20 px, and report headings at 16 px. KPI figures retain their emphasis. Grouped the period heading with its metric strip at a 16 px gap; added separation and top padding to the sync footer. Video-page tablet gutters now match its header.
- Made each main content target programmatically focusable and added scroll padding for keyboard navigation. Found and fixed an additional admin-dialog bug: React input autofocus captured the input as the prior focus target. The dialog's existing effect now owns initial focus and restores the actual trigger on close.
- Tested the compiled production app against the existing local API. Skip link is the first Tab stop, becomes visible, focuses main on Enter, and the next Tab enters the report. A walk from the update control to the end of Overview found no invisible interactive stops. The development-only Next portal was absent.
- Enter/Space expanded and collapsed real captions in Overview, Calendar and the library. At 320 px, expanded text was fully visible without horizontal overflow; the focused collapse button stayed above mobile navigation. Short desktop captions that fit had no extra control.
- Admin dialog kept Tab/Shift+Tab inside it, focused its input on open and returned focus to the update button on Escape. No sync was submitted. Keyboard period switching retained the daily follower bar view.
- ESLint, TypeScript and production build passed. The preview used a process-only local API override; deployment environment files and dark color tokens were not changed.

- Final ESLint and production build (including TypeScript) passed. Functional browser tests confirmed two clips and two links for 4 December, 28 clips for November, today's empty 15 December remaining selected, and the daily follower bar view staying selected when changing to a 7-day report.
- ESLint, TypeScript and production builds passed during implementation; final checks are recorded in DESIGN.md.
- Taste Skill screenshots cover the four routes at 1440 and 390 pixels; the final compact library was captured again at 390. Calendar tablet checks use 768 and 1024 pixels.
- Copy lint on the rendered Overview: 0 FAIL, 2 WARN. Kept exclamation marks in actual video captions and numerical statistics: these are source data, not invented marketing copy.
- Performance was sampled on the Next.js development server with one run at each width, not a production benchmark. Both samples reported zero layout shift and no broken Overview requests. The original report flagged development JS, font file count, and missing image dimension attributes. Image dimensions were subsequently added. Development JS and Next dev-tools font results are not production measurements.
- Clip covers supplied by the API can expire or refuse loading. The compact fallback remains explicit; no replacement image is invented.

## Gate interpretation

No findings were waived and the skill files were not modified. The stock gate is designed for promotional company pages and does not pass this application. Full-screen heroes, sales CTAs, promotional navigation, motion moments, section-height rules and fixed marketing grids do not apply to this reporting interface. Large KPI figures, captions, a sidebar, chart content and intentionally truncated video titles also trigger its marketing checks. A Next.js dev-tools focus warning refers to development tooling. Touch-target findings from the report were addressed after this run. The line-clamp overlap finding was inspected visually; titles remain within their two-line slot and the full caption remains the link text. No claim of GATE: PASS is made.

## All open findings from the recorded gate run

1. **hero-fill** (1440) — the next section shows on the first screen: it starts at 286px on a 900px screen (the hero ends at 203px)
   Target: `main#main-content > div.space-y-6 > div.space-y-6 > div.flex.flex-wrap "ผลงาน 15 พ.ย. 2569 – 14 ธ.ค. 2569"`

2. **flush** (1440, 390) — its last line sits -1px above the rule on top of div.metric-strip
   Target: `div.space-y-6 > div.flex.flex-wrap > div > p.mt-1.text-xs "เทียบ 16 ต.ค. 2569 – 14 พ.ย. 2569 • ไม่ร"`

3. **flush** (1440) — its first line sits -2px under the top edge of section.text-xs.text-muted-foreground, where the ground changes
   Target: `div.space-y-6 > section.text-xs.text-muted-foreground > div.flex.flex-wrap > p.font-medium.text-success "อัปเดตชุดข้อมูลสำเร็จ"`

4. **nav** (1440, 390) — no nav bar across the top of the first screen (a header with the brand, the section links and the main action)
   Target: `(the first screen)`

5. **no-visual** (1440, 390) — no picture, effect or mock in this section; a feature section needs a visual
   Target: `div.space-y-6 > div.grid.items-start > div.min-w-0.space-y-3 > section.min-w-0.border "คลิปใหม่ที่ได้ยอดวิวสูงสุด"`

6. **cta** (1440, 390) — the last section before the footer ends with no button
   Target: `main#main-content > div.space-y-6 > section.text-xs.text-muted-foreground "อัปเดตชุดข้อมูลสำเร็จ สำเร็จล่าสุด: 15 ธ"`

7. **copy-headline** (1440) — "ภาพรวมช่อง" does not name what is sold (tiktok channel analytics dashboard, tiktok, channel, analytics, from flags)
   Target: `header.flex.flex-wrap > div.flex.min-w-0 > div > h1.text-xl.font-semibold "ภาพรวมช่อง"`

8. **heading-scale** (1440, 390) — an h2 at 24px, as large as the h1 (20px) or larger
   Target: `div.flex.min-w-0 > div.min-w-0 > div.flex.items-center > h2.truncate.text-xl "เจออเดย์"`

9. **heading-scale** (1440, 390) — the figure "12,742" is set at 32px, larger than the h1 (20px) (and 1 more like it: "31")
   Target: `div.metric-strip > div.metric-cell.flex:nth-of-type(1) > div.relative.mt-3 > span "12,742"`

10. **off-grid** (1440, 390) — left edge at 268.5px, 12.5px off the page margin at 256px (9 elements, like p.font-medium.text-success)
   Target: `div.space-y-6 > section.text-xs.text-muted-foreground > details.mt-2 > summary.w-fit.text-muted-foreground "รายละเอียดการอัปเดต"`

11. **section-gaps** (1440) — 520px between these sections, +478% against the median 90px of gaps at a change of ground
   Target: `div.space-y-6 > div.space-y-6 > div.grid.items-start > section.border.border-border / main#main-content > div.space-y-6 > section.text-xs.text-muted-foreground`

12. **focus-visible** (1440) — Tab stop 24, nextjs-portal "": the focus lands on something you cannot see
   Target: `script:nth-of-type(5) > nextjs-portal`

13. **moment-none** (1440) — a software page (--type) deals no moment: every kind carries one, two on a long page (moments.md)
   Target: `(the page)`

14. **hero-screen** (1440) — the hero ends at 2046px on a 900px screen, 1146px below the fold: it ends at the fold, 1px either way (SR-1)
   Target: `main#main-content > div.space-y-6 "เจออเดย์@jjayallday947 คลิปในช่อง7 วัน30"`

15. **section-height** (1440) — the section starts at 105px, 105px below the screen grid (0 x 900px): sections start on whole screens (SR-2)
   Target: `main#main-content > div.space-y-6 "เจออเดย์@jjayallday947 คลิปในช่อง7 วัน30"`

16. **one-section** (1440) — a <div> sits directly in <main>: every part of <main> is a <section> (SR-4)
   Target: `main#main-content > div.space-y-6 "เจออเดย์@jjayallday947 คลิปในช่อง7 วัน30"`

17. **one-heading** (1440) — the hero holds an h2 (5): its heading is the h1, and an h2 opens the next section (SR-5)
   Target: `div.flex.min-w-0 > div.min-w-0 > div.flex.items-center > h2.truncate.text-xl "เจออเดย์"`

18. **container-edges** (1440) — the nav's content runs 256px from the left and 1084px from the right (read from its outermost blocks: no .wrap): 256 and 1084px are not one margin; the margin is 64-120px at 1440px (one container, equal margins, 2px either way) (SR-6)
   Target: `div.flex.min-h-svh > div.flex.min-w-0 > header.flex.flex-wrap "ภาพรวมช่อง"`

19. **container-edges** (1440) — the content of section 1 runs 256px from the left and 40px from the right (read from its outermost blocks: no .wrap): 256 and 40px are not one margin; the margin is 64-120px at 1440px (one container, equal margins, 2px either way) (SR-6)
   Target: `main#main-content > div.space-y-6 "เจออเดย์@jjayallday947 คลิปในช่อง7 วัน30"`

20. **container-edges** (1440) — a <a> at the top of the page, outside header.nav, main, footer.closing and nav.actionbar (SR-6)
   Target: `a.skip-link "ข้ามไปยังเนื้อหา"`

21. **container-edges** (1440) — a <div> at the top of the page, outside header.nav, main, footer.closing and nav.actionbar (SR-6)
   Target: `div.flex.min-h-svh "TikTokAnalyticภาพรวมปฏิทินวิเคราะห์วิดีโ"`

22. **container-edges** (1440) — a <span> at the top of the page, outside header.nav, main, footer.closing and nav.actionbar (and 1 more like it: "เจออเดย์@jjayallday947 ค") (SR-6)
   Target: `span#recharts_measurement_span "567K"`

23. **container-edges** (1440) — the h2 starts 804px right of the container's left: every h1 and h2 starts on it, 2px either way (SR-6)
   Target: `div.space-y-6 > div.grid.items-start > section.border.border-border > h2.font-semibold "ผลตอบรับของคลิปใหม่"`

24. **container-edges** (1440) — 5 text blocks start on a left line at x 393, 137px from the container's left: text starts on the container's left, or on one split line (x 743, 840, 937) (also "แชร์ต่อ 1,000 วิว: 1.87", "แชร์ต่อ 1,000 วิว: 2.38", "แชร์ต่อ 1,000 วิว: 4.40") (SR-6)
   Target: `div.divide-y.divide-border > article.flex.min-w-0:nth-of-type(1) > div.min-w-0.flex-1 > p.mt-2.text-xs "แชร์ต่อ 1,000 วิว: 0.27"`

25. **container-edges** (1440) — the h2 starts 96px right of the container's left: every h1 and h2 starts on it, 2px either way (and 3 more like it: x 281, "การเติบโตของผู้ติดตาม", "คลิปใหม่ที่ได้ยอดวิวสูงส") (SR-6)
   Target: `div.flex.min-w-0 > div.min-w-0 > div.flex.items-center > h2.truncate.text-xl "เจออเดย์"`

26. **split-pair** (1440) — the split's left column starts with a picture or a box, not text: text left, the visual right, on every split (SR-8)
   Target: `main#main-content > div.space-y-6 > div.space-y-6 > div.grid.items-start "คลิปที่เผยแพร่ในช่วงนี้คลิปที่ยอดวิวเพิ่"`

27. **hero-fill** (390) — the next section shows on the first screen: it starts at 289px on a 844px screen (the hero ends at 267px)
   Target: `main#main-content > div.space-y-6 > div.space-y-6 > section.flex.flex-wrap "ยอดสะสมล่าสุดของช่อง ผู้ติดตาม 579,344 ไ"`

28. **overlap-text** (390) — lies over the text "น้ำแข็งไม่มีลองวิธีนี้ดู!!! #เจออเดย์ #ว" (h3.line-clamp-2.text-sm > a) (and 4 more like it: "4 ธ.ค. 2569 เวลา 19:11", "6 ธ.ค. 2569 เวลา 18:19", "18 พ.ย. 2569 เวลา 15:53", "26 พ.ย. 2569 เวลา 18:26")
   Target: `div.divide-y.divide-border > article.flex.min-w-0:nth-of-type(1) > div.min-w-0.flex-1 > p.mt-1.text-xs "26 พ.ย. 2569 เวลา 14:03"`

29. **cut-text** (390) — 1 of 4 lines hidden by the overflow of div.divide-y.divide-border > article.flex.min-w-0:nth-of-type(1) > div.min-w-0.flex-1 > h3.line-clamp-2.text-sm (and 4 more like it: "ท้าป๊ากินเผ็ด3เลเวล @ปะป", "ลองอดข้าว 24 ชั่วโมงไปกิ", "ลูกชิ้น120จะหมดมั้ย??? @", "เมนูเด็กVSเมนูเด็ด!!! #เ")
   Target: `article.flex.min-w-0:nth-of-type(1) > div.min-w-0.flex-1 > h3.line-clamp-2.text-sm > a "น้ำแข็งไม่มีลองวิธีนี้ดู!!! #เจออเดย์ #ว"`

30. **no-visual** (390) — no picture, effect or mock in this section; a feature section needs a visual
   Target: `main#main-content > div.space-y-6 > div.space-y-6 > div.metric-strip "ผู้ติดตามเพิ่มสุทธิ 12,742 -2.99% ช่วงก่"`

31. **no-visual** (390) — no picture, effect or mock in this section; a feature section needs a visual
   Target: `div.space-y-6 > div.space-y-6 > div.grid.items-start > section.border.border-border "ผลตอบรับของคลิปใหม่"`

32. **section-gaps** (390) — 111px between these sections, +76% against the median 63px
   Target: `main#main-content > div.space-y-6 > div.space-y-6 > section.border.border-border / div.space-y-6 > div.grid.items-start > div.min-w-0.space-y-3 > section.min-w-0.border`

33. **container** (1440, 390) — no .wrap
   Target: `page`
