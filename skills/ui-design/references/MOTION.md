# Motion

Load for persuade and experience surfaces, and for any spec that adds animation.

## Motion thesis first

Write four lines before any tokens: the focal moment (the one motion a visitor remembers), continuity (what moves between states so the eye can follow), feedback (what answers a touch or hover), and the budget (what is allowed to move at once, and what never moves).

## Tokens

Duration and easing per interaction kind: hover, press, scroll entrance, list stagger, page transition, loading. Keep them as tokens in `DESIGN.md` (for example fast 120 ms, base 220 ms, slow 600 ms; one ease-out curve for entrances, one ease-in-out for moves). Do not scatter literal durations.

## Recipes (CSS, Web Animations API, view transitions)

- load sequence: about 1.2 s in total, headline then subline then action then visual, each starting before the last ends;
- masked line reveal: a heading line slides up from a clipped box;
- once-only scroll entrance: an element enters once and stays; it never replays on scroll up;
- press and hover feedback on every control: a small change in scale, offset or colour that is visible;
- pinned story: one section stays while its content advances with scroll;
- view transitions between pages or states where the platform supports them;
- scroll-linked progress: a bar, line or counter tied to scroll position.

## Three kinds of motion (A441)

- **Functional motion** explains a change of state (a row inserted, a panel opened, a press answered). Every mode has it; operate surfaces have only this.
- **Deliberate stillness** is a choice, not a missing layer: the page is simply there. It is the motion `stillness`, which `scripts/deal.mjs` gives the calm standard option (and a direction whose own motion it is). No load animation, no scroll reveals; feedback on every control stays.
- **Decorative motion** carries the persuade or experience surface: a signature motion and a moving visual. It needs a reason (no decorative motion without state meaning, [CREATIVE-DIRECTION.md](CREATIVE-DIRECTION.md)).

## Persuade requires a motion layer, unless the chosen direction is still

One signature motion, in-section staggers of 60-90 ms, feedback on every control, and at least one moving visual. Record `craft.motion: {thesis, signature, stagger_ms, feedback_all_controls, moving_visual, reduced_motion}`.

When the alternative the user chose was dealt `stillness` (the validator replays the deal to know), record `craft.motion` without `stagger_ms` and with `moving_visual: "none: stillness"`; thesis, signature (the feedback that stays), `feedback_all_controls: true` and the reduced-motion rule remain. A half form (`"none: stillness"` with a stagger, a moving visual without a stagger) is refused, and a spec that claims stillness the deal did not give is refused. A spec recorded before A441 that kept the full motion layer (stagger 60-90 ms and a moving visual) for a stillness choice stays valid, and so does that layer on a read or operate spec whose deal gives every option stillness; such a spec is measured with the moving thresholds. QA measures a page with `design.motion_min` `{ "load": 0, "scroll": 0 }` only for the stillness form of a valid spec whose deal was run for persuade or experience (visual-proof `validate-visual.mjs --ui <ui.json>` validates the spec and replays the deal; without that, 0/0 is refused).

## Rules that always hold

- Content is visible by default. Nothing disappears without script: the hidden starting state is applied by script, never by the base stylesheet.
- Every motion has a `prefers-reduced-motion` counterpart (a static end state, or a fade of at most 150 ms). Essential feedback stays; decoration stops.
- No animation library the project does not already have. Use CSS, the Web Animations API and view transitions; the new-dependency rule applies unchanged.
- Animate transform and opacity; avoid animating layout properties.
- Operate surfaces: motion explains state (a row inserted, a panel opened) in 120-200 ms, nothing else.
