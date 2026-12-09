# Measured checks

## Config

`visual.json` (written by QA from the spec and the frozen plan; `measure.mjs` refuses an invalid one; the base revision is measured with the same file and `--revision <sha>`, [OUTPUT.md](OUTPUT.md#base-measurement)):

```json
{
  "schema": "visual-proof.config/1",
  "class": "COMPLEX",
  "base_url": "file:///abs/path/app/  |  http://127.0.0.1:5173/",
  "viewports": [{ "name": "phone", "width": 360, "height": 740 }, { "name": "tablet", "width": 768, "height": 1024 }, { "name": "desktop", "width": 1280, "height": 800 }],
  "touch_target_min": 24,
  "screens": [{ "id": "orders", "path": "index.html", "states": [
    { "name": "success", "path": "index.html", "ready": "[data-state=success]" },
    { "name": "error", "path": "index.html?state=error", "ready": "[data-state=error]", "setup": "optional page script run before waiting" }
  ] }],
  "interactions": [{ "name": "empty-search", "check": "form_validation", "screen": "orders", "state": "success",
    "steps": [{ "fill": "#q", "text": "" }, { "click": "#search-btn" }],
    "expect": [{ "visible": "#search-error" }, { "text_contains": ["#search-error", "Enter a search term."] }] }],
  "criteria": [{ "id": "AC-1", "required": true, "checks": ["horizontal_scroll", "viewport_overflow"] }]
}
```

- `path` (screen and state): resolved against `base_url`; a `file:` page must stay under the `base_url`
  folder and an http(s) page on the `base_url` localhost origin (`measure.mjs` refuses anything else).
- `states`: one entry per spec state that applies, the default state first (STANDARD measures only it, plus
  states a criterion names in `criteria[].states`). `ready` is a selector visible only in that state; a
  state without one cannot be proven. A state the app reaches only through data (an API error) needs a
  `setup` script or a project fixture route that produces it; none available -> the cell is `not_measured`.
  A response that is not HTML (`robots.txt`, JSON) is `not_measured`, never measured. Content a `setup`
  script injects (an iframe, a note) must be registered with `mark(el)`, a function the setup receives as its
  argument (it is not a page global; a `data-vp-probe` attribute written by the page counts for nothing): a marked
  element is hidden while measuring and has no Tab stop. The setup runs as `eval` text inside that function, so
  `var` and function declarations stay local (assign to `window.x` for a global). Limit: the setup runs in the
  page's own JS world, so page code that intercepts the setup could still obtain `mark`; the gate guards
  against accident and convenience, not a page built to evade it. Overflow inside a closed `<details>`, `[hidden]` or `[inert]` is ignored while the page has no
  horizontal scroll.
- `interactions`: `check` is `form_validation`, `modal_interaction`, `dropdown_interaction` or `long_content`;
  steps `click`, `fill` (`text`, or `repeat` + `times` for long content), `press` (`Tab`, `Enter`, `Escape`,
  `ArrowDown`, `ArrowUp`, `" "`); expectations `visible`, `hidden`, `focus_within`, `no_horizontal_scroll`,
  `text_contains: [selector, text]`; optional `viewports` (default all). Value = failed expectations, `== 0`.
- `seo` (optional, A158): `{ "public_html": true|false, "pages": ["index.html", "de/index.html"], "site_url": "https://example.org", "analytics": { "hosts": ["stats.example.net"], "globals": ["myTracker"] } }`.
  Absent: the group is not requested. `public_html: false`: the project produces no public HTML pages; the group does not run
  ([Technical SEO](#technical-seo)). `pages`: paths under `base_url` (default: the `path` of every screen). `site_url`: the deployed
  address the canonical links use (default: the origin the pages' canonical links or the sitemap name). `analytics` (optional): `hosts` (a substring of a script or request URL) and `globals` (`window` names) of the project's own analytics service, added to the built-in generic list.
- `design` (optional, 0.0.27, A170): `{ "visitor_mode": "persuade|operate|read|experience", "screens": ["index.html"], "languages": [{ "path": "tr/index.html", "lang": "tr", "allow_text": ["brand name"] }], "image_ledger": "docs/design/IMAGES.md", "scenes": [{ "id": "story", "path": "index.html", "selector": "#story", "viewports": ["desktop", "phone"] }], "motion_min": { "load": 3, "scroll": 3 } }`. `motion_min` may be stricter; below 3/3 it is only `{ "load": 0, "scroll": 0 }` for a deliberate stillness: `validate-visual.mjs --ui <ui.json>` validates the UI spec and replays its deal (ui-design installed next to this skill) and requires 0/0 exactly when the deal was run for persuade or experience, the chosen motion is `stillness` and `craft.motion` is the stillness form, and refuses a lower minimum otherwise (A441).
  Absent: the group is not requested ([Design audit](#design-audit)). `visitor_mode` is required. `screens`: paths or screen ids (default: every screen path). `languages`: pages of another language
  (`allow_text`: strings that stay English). `image_ledger`: a path relative to the repo root (`--repo`, default the working directory); absent: the ledger check is not requested.
  `budget` (optional, A446): `{ "font_bytes": 120000, "image_bytes_first_screen": 300000 }`, copied from the UI spec's `craft.budget` (positive whole bytes; a budget the user sets, not a score). Each static page is opened once more at `wide` with the browser cache off and no scrolling, and the browser's Resource Timing (`encodedBodySize`) of the font files and of the images the first screen loaded is summed. The Resource Timing buffer is raised to 100000 entries before the navigation (the default keeps 250 and drops the rest); a buffer that still fills is `not_measured`. A page that is not http or https (file:, about:, data:, an error page), a counted resource whose `encodedBodySize` is 0 (a cross-origin request without `Timing-Allow-Origin`, an empty file), an inline `data:` font, and a font or image request the network guard blocked during the load (outside `base_url`: it leaves no size, so the page's own attempt would be invisible) are `not_measured` (INCONCLUSIVE), only for the kind concerned: serve the local build over http on localhost and self-host what it loads. An unmeasured budget item never takes a "nothing to measure" reason. `validate-visual.mjs --ui ui.json` also keeps the result from PASS when the spec sets a budget the report does not measure with that value or a stricter one.
- `page_kinds` (optional, A380): `[{ "kind": "legal", "paths": ["legal/*.html"], "text_only": true, "reason": "privacy and terms" }]`, copied from the UI spec's `page_kinds`.
  `visitor_mode` (optional, A440, `persuade|operate|read|experience`): the pages of the kind are judged in that mode instead of `design.visitor_mode` (mode-dependent checks,
  thresholds and the motion count); such a page's `design.pages[]` entry carries `mode`, and the validator judges each item by the mode its page's kind declares in the report. A kind in operate or read mode on a persuade or experience group may not have a wildcard-only glob (`**`, `*`, `**/*`, `**/*.html`): the config check and the validator refuse it.
  A kind id is lower case and listed once; a path glob is relative (`*` inside a segment, `**` across segments, `?` one character; no `..` segment, no leading `/`; at most 16 wildcards). A page is of
  the one kind whose glob matches its path (two matching kinds: none; the root page's path is `/`). `report.json` carries the list as given: the text-only profile ([Design audit](#design-audit)) and a
  standing waiver of a measured item kept per page kind read it.
- `criteria`: per criterion the checks that prove it (optionally `screens`, `states`); `required: true` for
  each id on the PLAN `visual_proof:` line. A measured item is tagged with every criterion whose checks,
  screens and states match.

## Checks

Every cell (screen x state x viewport) accounts for each core check: a measured item, or a cell-level
`not_measured` entry with the reason. The thresholds below are the documented ones: a report may use a
stricter value (a larger `touch_target_min`), never a weaker one, and `touch_target_min` below 24 is refused.
`not_applicable` is written only when the page has nothing of that kind (`no focusable element` for
`hidden_interactive`, `focus_order` and `focus_visible` together, `no visible interactive element`,
`no visible text`, `no non-exempt target`); every other gap is a `not_measured` entry. A failing check yields one item per offending element; a passing
check yields one item carrying the worst value found (so the pass is itself a measurement).

| Check | Measures | Value / threshold |
|---|---|---|
| `horizontal_scroll` | document `scrollWidth` against the viewport `clientWidth` (recorded as `client_width`: at most the viewport width, or 980 on a phone viewport whose page has no viewport meta tag) | `<= <clientWidth>` |
| `viewport_overflow` | outermost visible element extending past the left or right edge; elements inside a scroll or clip container other than `html`/`body` are exempt (an intended carousel), clipping by `body` is not (content cut off) | px beyond the edge, `<= 0` |
| `hidden_interactive` | a tab-reachable element that stays invisible when focused (zero size, clipped, transparent, off-page); a visually hidden element that appears on focus (a skip link) passes | visible px^2 when focused, `> 1` |
| `overlapping_interactive` | the element's centre, after scrolling it into view, hits another element | `1` covered, `== 0` |
| `contrast` | text colour against the composited ancestor background colours (WCAG 2.2 relative luminance, floored to 2 decimals); large text = 24px, or 18.66px bold | ratio, `>= 4.5`, or `>= 3` for large text; every contrast item carries `font_size_px` and `font_weight`, and the validator recomputes large text from them |
| `touch_target` | width and height of visible interactive elements, inline text links exempt; at the 24px minimum the WCAG 2.5.8 spacing exception is applied (a 24px circle on the target meets no other target) | smaller side px, `>= <touch_target_min>` |
| `state_rendered` | the state's `ready` selector visible within 5 s of load | `1`/`0`, `== 1` |
| `focus_order` | real Tab presses from the top: every tabbable element is reached; no positive `tabindex` | `1` per offender, `== 0` |
| `focus_visible` | pixels around each Tab stop (first 40) differ between focused and unfocused screenshots | `1` changed, `== 1` |
| `form_validation`, `modal_interaction`, `dropdown_interaction`, `long_content` | the configured steps and expectations | failed expectations, `== 0` |
| `a11y_scanner` | the project's installed scanner (`axe-core`), one item per rule violated | affected nodes, `== 0` |

## Technical SEO

Group `seo` (A158), outside the cells: measured once per page (first viewport, no interaction, so before any consent) and once per
site, written to `report.seo`. It runs only when the project produces public HTML pages and the page is not blocked by robots.

- No public HTML pages (library, CLI, API, backend only; config `seo.public_html: false`, or every page is a non-HTML response):
  `seo` is `{ "status": "not_applicable", "note": "seo not applicable: no public HTML pages" }`, the one fixed note the validator accepts. No item, no finding.
- A page that a `<meta name="robots">` noindex or an `X-Robots-Tag` noindex blocks is listed in `seo.pages`
  as `not_applicable` with reason `robots` and gets no item; it is not a published page for the site checks. A page that `robots.txt` blocks for EVERY tested bot is skipped the
  same way (`not_applicable`, reason `robots`, the detail names the bots). A page blocked for only some bots stays measured and
  `seo_robots` names the bot; a sitemap page blocked for a bot still fails `seo_robots` (A160).
- Each item has `id` `S-n`, `check`, `page` (the page path, or `site`), `selector`, `value` (the number of problems found), `threshold` `== 0`,
  `status` `pass`, `fail` or `not_measured`, `evidence` (the observed values; no screenshot) and, for a failure, a `note` naming each problem.
  A failure is a blocking row; `not_measured` (a fact that cannot be resolved or read) carries a `reason` and is an info row, never blocking.
  Items are not tied to criteria.

| Check | Page | Problem counted |
|---|---|---|
| `seo_title` | each | not exactly one non-empty `<title>` |
| `seo_description` | each | not exactly one non-empty `meta[name=description]` |
| `seo_canonical` | each | not exactly one `link[rel=canonical]`, or one that names neither the page itself nor an existing page of the site |
| `seo_hreflang` | only a page with `link[rel=alternate][hreflang]` | an invalid language tag, no self reference, no `x-default`, a target that does not exist or does not list the page back |
| `seo_h1` | each | not exactly one `<h1>` |
| `seo_open_graph` | each | `og:title` or `og:image` missing or empty, or an image that does not exist in the site |
| `seo_structured_data` | each | an `application/ld+json` block that is not valid JSON (no block is fine) |
| `seo_sitemap` | `site` | a published page not listed in `sitemap.xml`, or a listed page that does not exist |
| `seo_robots` | `site` | no `Sitemap:` line in `robots.txt`, or a published page or sitemap page that `robots.txt` disallows for Googlebot or Bingbot (the failure names the bot) |
| `seo_analytics_consent` | only a page with a measured analytics request before consent | a third-party request made before consent that belongs to an analytics candidate (its URL matches the generic words or `seo.analytics.hosts`, or its initiator does; the site's own deployed origin `seo.site_url` is first party, and a document URL is never an initiator) |

- Analytics (A160): "loaded" is behaviour, not a name. The page is loaded once, with no interaction (before any consent), and every
  request it makes is recorded (`{ url, third_party, phase: "before_consent", initiator }`; the guard that pauses requests marks the ones
  outside the page's own origin as third party, and a blocked third-party request is an attempted request). A candidate is a host or path
  word (`analytics`, `tracker`, `tracking`, `telemetry`, `metrics`, `stats`, `beacon`, `pixel`, `tag-manager`) in a script URL, a request
  URL or a `src` of the page source as served, the global `dataLayer`, or a host of the user list `seo.analytics` in `visual.json`; the
  report names the matched generic label, never a vendor. A candidate found only by name is listed in `analytics_detected` and shown as an
  info row, never blocking. `seo_analytics_consent` exists, and fails, only for a third-party request before consent that belongs to a
  candidate (its URL matches, or the URL of its initiator does); such URLs are in the page's `analytics_before_consent`. Any other
  third-party request is information (`third_party_requests`). A page that only defines `dataLayer`, a placeholder such as
  `<script type="text/plain" data-consent src=...>`, and a file such as `pixel-art.js` served from the page's own origin load nothing.
  The user may waive a failure that is a false positive; it is never an edit to hide.
- robots.txt (A160, RFC 9309): for each tested bot (`googlebot`, `bingbot`) the groups whose user-agent token equals the bot's token
  (case-insensitive) apply, several groups of that token combined; only when none matches does the `*` group apply. Consecutive
  `User-agent` lines share a group. Inside the applicable rules the longest matching path wins, `Allow` wins a tie, `*` and `$` are
  wildcards and an empty `Disallow` allows everything. `Sitemap:` lines are global. Every published page and every sitemap page is tested;
  a page blocked for a bot is one `seo_robots` problem naming the bot. Paths are compared in the percent-encoding normal form of RFC 9309
  (2.2.2): both the rule path and the page path are written as the UTF-8 octets of every non-ASCII or non-URI character in upper-case hex,
  a percent-encoded unreserved character (`%7E`, `%41`) is decoded, and a reserved character stays as written; so `Disallow: /caf%C3%A9/`
  blocks `café/index.html` and `/a%20b` blocks `a b`. A page file `dir/index.html` is tested under the URL form it is published under:
  the form its sitemap `<loc>` uses, else its canonical, else both (`/dir/` and `/dir/index.html`), and then it counts as blocked only
  when both forms are blocked, because a crawler can still reach it by the other. `Disallow: /dir/index.html` therefore does not fail a
  page published as `/dir/`. A bot token that is only a prefix of a group token
  (for example `googlebot-news`) is a different token and does not match.
- Canonical, hreflang, Open Graph and sitemap addresses are mapped to files under `base_url` by their path (the deployed origin is ignored);
  an address on another site is `not_measured`. A missing `sitemap.xml` or `robots.txt`, and a sitemap index, are `not_measured` (an info row, never blocking). This is a
  design decision (A161), not a gap: RFC 9309 defines a missing `robots.txt` as "everything may be crawled", so its absence is a valid
  state and not a defect; a sitemap is optional; and with a `file:` or localhost base the files of the deployed site cannot be proven
  absent (the folder measured is not the host), so a blocking finding would have no evidence. The report text for both says exactly that.
- Out of scope, never measured, judged or reported: content SEO (keywords, text quality, readability, length).
- Limits: an initiator is known only when the browser reports it (measured in Chrome: `fetch`, `sendBeacon` and a dynamically added
  `<script>` report the script that made them; an `<img>` load, such as `new Image().src = ...`, is reported with the document or nothing,
  so a pixel is attributed by its own URL only); a third-party request that matches no candidate is information
  even when it is a tracker the project never named (add its host to `seo.analytics.hosts`); only Googlebot and Bingbot are tested;
  reciprocity of a target outside the measured pages is read
  from its served HTML.

## Design audit

A364: when `agent.sh pipeline <ID>` prints `design_group=off` (the light profile: a content or docs task with no code, dependency, configuration, CI or data), the `design` block is not requested by instruction (nothing enforces it; a `design` block that is present is still validated) unless the task or the plan asks for it; the plain visual check stays. `optional` means the usual rule.


Group `design` (A170), outside the cells: measured per page at its own three viewports, **1440 (`wide`), 768 (`tablet`) and 390 (`phone390`)**
wide (independent of the class viewports), written to `report.design`. Before measuring, the page is scrolled once top to bottom (lazy and
scroll-revealed content exists) and photographed at each viewport; the hashed screenshots are listed in `design.screenshots` and attached to every
static item. `measure.mjs --print-design-probe` prints the in-page probe for a tool that drives the browser itself (`--assemble`, `raw.design`).

- Items: `id` `D-n`, `check`, `screen`, `viewport`, `selector`, `value`, `threshold`, `status` `pass|fail|not_applicable|not_measured`, `note` (a failure
  says what is wrong), `reason` (not_measured), `screenshot {path, sha256}`. A failing item is a blocking row; `not_measured` is an info row, never silent:
  every page accounts for each check below, as an item or a `design.not_measured[]` entry with a reason. `not_applicable` carries a fixed note
  (a mode that does not require the check, or an English page for `design_untranslated`). A report may use a stricter threshold, never a weaker one: every pass or fail item has a numeric `value` and a numeric `threshold` (`== 0`, `>= 3`, `45-75`) that the validator evaluates (motion count: `phase` load|scroll, `>=` at least `motion_min`, which is 3/3 or stricter except a replayed stillness deal's 0/0, A441; scene items: `scene`, `motion`, `>= 1` started or `== 0` hidden). A requested design check that is `not_measured` (item, `design.not_measured[]` or a page) makes the result INCONCLUSIVE, never PASS; the exceptions are a page with nothing of that kind to measure (no heading, no two-line paragraph, no surface) and a non-HTML page.
- `design.status` is `not_applicable` (fixed note `design not applicable: no HTML pages`) when every page is a non-HTML response. Pages: `design.pages[]`
  `{screen, path, static, language?, status measured|not_measured, reason?}`. A language-only page gets `design_untranslated` at `wide` only.

| Check | Measures | Value / threshold | Modes, viewports |
|---|---|---|---|
| `design_heading_lines` | rendered line count of every visible h1/h2 | worst count, `<= 2` | all; 3 viewports |
| `design_type_scale` | largest heading font size / body font size (sizes listed in `note`) | ratio, `>= 3` (persuade, experience), `>= 2` (read, operate) | all; 3 |
| `design_body_measure` | median characters per line of body paragraphs of 2 or more lines | `45-75`; on `phone390` `30-75` (a 390 px column cannot hold 45 characters at a readable size) | persuade, experience, read; 3 |
| `design_fonts_loaded` | the first family of every visible text element is loaded (`document.fonts`), installed, or generic; persuade and experience also need a loaded web font for the heading or body | problems, `== 0` | all (web-font rule: persuade, experience); `wide` |
| `design_edge_margins` | left and right outer margin of the main content (full-bleed elements ignored) | difference px, `<= 8` | all; 3 |
| `design_edge_text` | smallest distance of any visible text to the left or right viewport edge | px, `>= 12` | all; 3 |
| `design_vacuum` | largest empty vertical gap between consecutive visible content blocks | gap / viewport height, `<= 0.5` | all; 3 |
| `design_untitled_section` | `section`, `[role=region]` and `aside` taller than 200 px with no heading and no accessible name | count, `== 0` | all; 3 |
| `design_empty_hero` | the first viewport holds an h1, a primary action (outside `nav`) and a visual (img, svg, canvas, video, picture of at least 80 px, or a colour or image field covering 25% of the viewport) | missing parts, `== 0` | persuade, experience; 3 |
| `design_surfaces` | one item per surface present: `::selection` themed, scrollbar themed (`scrollbar-color` or `::-webkit-scrollbar`), `caret-color` of text fields, `text-underline-offset` of underlined links, tabular numerals in numeric table cells | unthemed count, `== 0` | all; `wide` |
| `design_ascii_turkish` (information, A172) | not a check and not in `expectedChecks`: on a `languages[]` page whose `lang` is Turkish, the visible text blocks are searched for words of `visual.ascii_turkish_words` (default list in `design-audit.mjs`, extended in `.agents/config.yaml`) minus `visual.ascii_turkish_allow`; hits go to `design.language_notes[]` `{screen, path, lang, kind: "ascii_turkish", words: [{word, count, selector}]}` and the validator prints one `info` row; it never changes the result | words, count | per `languages[]` entry; `wide` |
| `design_untranslated` | visible text blocks of 4 or more words, mostly English function words, on a page whose language is not English, minus `allow_text` (white space of an entry matches any white space run), `code`, `pre` and a block inside an element marked `lang="en"`; `lang="en"` and `allow_text` exempt only text that `--task TASK.md` holds (white space squeezed, case-sensitive); without `--task` nothing is exempt; an exempting text is at least 4 non-space characters on word boundaries; this exemption is a convenience at the trust level of every other agent-reported visual fact: nothing records or re-checks which file `--task` named, and the gate does not verify it (A352) | blocks, `== 0` | per `languages[]` entry; `wide` |
| `design_raw_markup` (A368) | visible text of a page that still holds raw Markdown: `**bold**`, `__x__`, a backtick span, a leading `# ` heading or `- ` list marker, a `[text](url)` link, an unrendered `{{ }}` placeholder (a pair must be closed around text; a lone `**` or `5 ** 2` is not markup). The probe reads the own text of visible elements outside `code`, `pre`, `kbd`, `samp`, `textarea` and `translate=no`. The item names the selector, the kind and a bounded snippet. A block is exempt only when `--task TASK.md` holds its whole text verbatim (white space squeezed, case-sensitive, 4 or more non-space characters), as for `design_untranslated` | count, `== 0` | all; `wide` |
| `design_motion_count`, `design_reduced_motion`, `design_no_script_visible`, `design_scene` | motion-audit.mjs: animated elements while loading and scrolling (`motion_min`), content visible and no animation under `prefers-reduced-motion: reduce` (the baseline emulates `no-preference` explicitly, never the host setting; if either emulation does not take effect the item is `not_measured`, A201), text visible with script disabled, pinned or scroll-linked scenes photographed at 0, 50, 100 % (`scenes[]`, `design.scenes[]`) | per item | motion count: persuade, experience |
| `design_ux_alt_text` | visible `img` without an `alt` attribute (empty `alt` and `role=presentation` are decorative and pass) | count, `== 0` | all; 3 |
| `design_ux_form_labels` | visible form fields with no `label` (for or wrapping), `aria-label`, `aria-labelledby` or `title`; a placeholder is not a label | count, `== 0` | all; 3 |
| `design_ux_control_names` | visible buttons, links, summaries and image inputs with no text, `aria-label`, `aria-labelledby`, `title` or named image inside | count, `== 0` | all; 3 |
| `design_ux_viewport_meta` | `meta[name=viewport]` present with `width=device-width`, and no `user-scalable=no` or `maximum-scale` below 2 | problems, `== 0` | all; `wide` |
| `design_ux_body_font_size` | median font size of body paragraphs on a 390 px page | px, `>= 16` | all; `phone390` |
| `design_image_ledger` | every raster image and self-hosted font has a ledger row with licence and credit (ledger.mjs) | missing, `== 0` | when `image_ledger` is set |
| `design_font_bytes`, `design_image_bytes_first_screen` (A446) | encoded bytes of the font files (`.woff2`, `.woff`, `.ttf`, `.otf`, `.eot`), and of the images (`img` requests and image files) a cold first screen at 1440 x 900 loads, from Resource Timing; `resources` lists the 10 largest | bytes, `<= <budget>` | when `budget` sets the key; once per static page at `wide` |

Text-only pages (A380): a page of a kind declared `text_only` in `page_kinds` gets `design.pages[].text_only` `{kind, media, images, fonts, motion, applied}` from what was
measured: `media` counts visual media anywhere on the page (img, svg, canvas, video, picture, iframe, object, embed, image input, or a background image, whose larger side is at least
80 px; a raster medium with a source but no box yet; a background image of body or html; a `::before`/`::after` image of an element of 80 px or more; a page past the probe's
6000-element cap) plus a hero visual, at all three viewports (the probe's `media` fact; shadow roots and iframe content are not seen); `images` and `fonts` are the ledger probe's raster images and self-hosted fonts (null without a
ledger); `motion` the animated elements of the measured motion-count phases (none in a mode that does not count motion; not measured is not none). Only when media, motion and,
with a ledger, images are 0, the page's `design_empty_hero` and `design_motion_count` items, and its `design_image_ledger` item when the ledger found no self-hosted font, are
`not_applicable` with the fixed note `not applicable: a text-only page (page_kinds text_only) with no visual, raster image or motion measured`. A declared page that shows a visual,
an image or motion is measured as before; the validator refuses the note wherever the report does not back it (it checks the report's own consistency; the probe is not rerun). No approval is asked or given for the profile.

The `design_ux_*` rows are the measurable high-severity UX rules; `ux-rules.json` maps every UX rule to a check here (touch target, contrast, focus visibility, focus order, reduced motion and horizontal scroll reuse the core or motion checks) or to `judged`. `design_contrast` is not a separate check: the core contrast check stays. Judged: `critique[]` (COMPLEX/CRITICAL when the design group runs; see JUDGED.md) never closes
the gate. `lint.json` beside `report.json` (lint-source.mjs): its blocking findings are FAIL reasons. `lint-source.mjs` also reads the text of template files (`.html`, `.htm`, `.vue`, `.svelte`, `.astro`) for the same raw Markdown (id `raw-markup-in-text`, A368): always blocking, a DESIGN.md rationale never lowers it, `--task TASK.md` exempts a text node it holds verbatim, and a `{{ }}` placeholder is not read in a source template. Lint the files the task changed, not the whole tree (A361): `agent.sh design-rationales <ID> --json --out reviews/visual-proof/approved-rationales.json` writes the approved-rationales file (rationales the user approved, in this task or kept earlier with `standing`) and prints `lint-paths:`; run `lint-source.mjs --root <repo> --approved-rationales <that file> --paths <lint-paths> --out <output>`. A finding in a committed page the task did not touch is not a finding of this change (the control plane's rerun at the visual `record` lints the whole tree and subtracts the base); never write the approved file by hand.

Limits: the first family of an element decides the font check (a later fallback is not inspected); `::selection` and scrollbar theming are read from same-origin style
sheets; a hero visual that is a CSS background on a small element is not counted; the vacuum check ignores `position: fixed` elements and elements taller than 1.5 viewports.

## Limits (record the ones that apply in REPORT.md)

- Contrast reads background colours only: text over a background image, a gradient, a non-ancestor
  positioned element or an unparsed colour (`color()`, `oklch()`) is an element-level `not_measured` entry;
  ancestor `opacity` is not composited. Placeholder and form-field value text are not measured.
- `focus_visible` counts any pixel change (a caret, a hover style that happens to apply); `focus_order`
  proves reachability and the absence of positive `tabindex`, not that the order matches the visual
  reading order (that is judged). The Tab run starts at the top of the page, or at an open modal dialog when
  one is open (the rest of the page is inert then; A417: a run that started mid-list reported every stop of a
  search dialog as not reached); a control the page's own script makes Tab skip still fails.
- Overlap is checked at the element's centre only; elements clipped by a scroll container are listed as
  element-level `not_measured`.
- Only same-document content is measured (no iframes, no shadow roots).


## Human checks (A368)

What QA cannot evaluate is listed, not claimed: for every measured page whose language is not English (a `design.languages[]` entry, or the `lang` of the page itself) `measure.mjs` writes one `design.human_checks[]` entry `{screen, path, lang, kind: "language_naturalness", blocks, chars, text}` from the page facts (text volume of the visible prose outside code). The validator requires an entry for every language page, the report table lists each as an info row, and `agent.sh report-facts` counts them from `reviews/visual-proof/report.json`: the completion report's Facts block prints `Human checks (not evaluated by QA): N` and one line per page. They are for you: language naturalness, tone, cultural fit and brand voice of the prose. Nothing blocks on them and there is no approval kind for them; answer in your own message (accept, or name what to change).
