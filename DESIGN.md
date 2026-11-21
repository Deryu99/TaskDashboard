# TaskDashboard design notes

Decisions and checks from the design pass of November 2026. Read before changing the look.

## 1. Brief

| | |
|---|---|
| Audience | One university student revising alone at a desk, often late, anxious about maths; the same person checking a research project. |
| Kind | Product screens (a study tool), so calm, not a marketing page. |
| Job | Show what to study next and let me practise it: try an exercise, reveal hints one at a time, compare with the solution, mark it solved. |
| Primary action | Study plan: **Continue practising** (opens the next unsolved exercise). Practice: the one progressive button **Show hint 1 → Show hint 2 → Show solution → Mark solved**. |

## 2. Structure in grey

Practice, desktop. One exercise at a time; the topic rail lists every exercise with its state.

```
┌ header: module switch · Study plan  Practice  Notes  Materials  Files · search ┐
│ rail (topics, exercises ✓)  │  Topic 1 Bayes decision theory        3 of 9 solved │
│                             │  1.4  Title                    exam · from Sheet 1  │
│                             │  task text (reading column, max 68 characters)      │
│                             │  [revealed hint 1]                                  │
│                             │  [■ Show hint 2]   Show solution   ← Previous Next →│
└─────────────────────────────┴───────────────────────────────────────────────────┘
```

Mobile: the rail becomes a topic select above the exercise; the primary button is full width and stays pinned to the bottom edge.

States: no exercise file yet (say which file to add), file missing (path shown, how to fix), all solved (offer the next topic), loading.

Study plan: a heading with one sentence of status, the **Continue practising** button, then the six topics as an ordered list (they are a real sequence, so numbers carry meaning) with status, solved count and links to lesson, slides and practice. Materials and recent notes sit below, quietly.

Blur test (screenshot at 20 % scale): the filled button must be the strongest element left.

## 3. Type and colour tokens

Type: **Atkinson Hyperlegible Next** for the interface (made for legibility, fits a tired reader), **Source Serif 4** for lesson and exercise text so it sits with KaTeX's serif maths. System monospace only for code. Modular scale 1.2 from 16 px: 13.33, 16, 19.2, 23.04, 27.65, 33.18. Reading line length ≤ 68 characters, serif body line height 1.7.

Colour: light theme is paper and ink, dark theme is a chalkboard. Colour only carries meaning: blue ink for the one action and links, highlighter yellow only behind revealed hints, red pen only for exam traps and errors, green for solved.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--paper` | `#f5f6f8` | `#1b2521` | page |
| `--surface` | `#ffffff` | `#222d29` | panels |
| `--surface-2` | `#eef0f4` | `#2a3631` | subtle fills |
| `--line` / `--line-strong` | `#d9dde5` / `#8a93a3` | `#3a4842` / `#76857d` | dividers / inputs |
| `--ink` / `--muted` | `#18212f` / `#566072` | `#e7ece8` / `#a5b2aa` | text |
| `--accent` / `--on-accent` / `--accent-soft` | `#1f4aa8` / `#ffffff` / `#e6ecf8` | `#a9c1ff` / `#14213f` / `#2d3b55` | action, links, selection |
| `--marker` | `#fff1a6` | `#4b4521` | revealed hints |
| `--red` / `--red-soft` | `#b42318` / `#fdecea` | `#ffa196` / `#3f2724` | exam traps, errors |
| `--green` / `--green-soft` | `#1b7341` / `#e2f3e8` | `#93d9aa` / `#21392b` | solved |

Every text/background pair above (and the PITS clone-type badge colours) passes WCAG AA: text ≥ 4.5:1, borders and focus ring ≥ 3:1. Lowest: green on green-soft in light mode, 5.10:1.

## 4. Build plan

- Colours as above; no gradients, no drop shadows, borders only where they separate things.
- Type does the hierarchy: weight and size from the scale, sentence case everywhere, no all-caps labels.
- The memorable part is the practice flow: hints appear as highlighter marks, traps as red-pen notes, solved exercises get a pen tick. Everything else stays quiet.
- Motion only where it answers an action (a hint opening), and none under `prefers-reduced-motion`.
- Avoided defaults: indigo SaaS accent, gradient logo, card grids with soft shadows, uppercase eyebrows, middle-dot meta strings, arrows appended to links.

## Second pass (November 2026)

- **Headings carry the identity.** Page titles are Source Serif in navy ink (`--title` `#17306e` / `#d7e2ff`, 12.47:1 and 10.99:1), subtitles serif italic, section headings bold in the same ink.
- **One colour per topic** (`--c1`…`--c6`: violet, teal, amber, magenta, blue, olive, each with a tint). It marks the topic number, its title in the study plan, the exercise numbers and the current item in the list, so the colour tells you where you are. Every topic colour passes AA on all surfaces and on its own tint (lowest 5.14:1).
- **Solutions never appear on their own.** Links and reloads restore hints only; the solution needs a click on "Show solution" or "Check my answer".
- **Friction against giving up.** Related material sits under every task ("Stuck? Look here before the hints"). After the last hint the primary button is "I'm still stuck", which opens a pause with the time spent, three steps to try and the related links; "Try once more" is the filled button there, "Show solution" the plain one.
- **Topic list folds** per topic (also the current one) and the whole list collapses to a 48 px strip; both remembered per browser.
- **Notes next to files** in a sticky panel beside the PDF, saved to the Obsidian vault; a dot marks files that have notes.

## 5. Review rounds

What worked from the first build: one filled action per screen, the calm paper-and-ink palette, serif text that sits with the maths, the study plan as an ordered list, the topic picker on mobile. Three changes, one per round, each checked on desktop and mobile, light and dark:

1. **Mobile action bar.** Before: three stacked rows (button, skip link, pager) pinned to the bottom, about a quarter of a phone screen. After: the button on its own row, skip link and Previous/Next together on a second row.
2. **Hints read as alert boxes.** Before: full yellow panels (muddy olive in dark mode) as heavy as the task itself. After: every revealed block uses the same system, a coloured left edge plus a light tint: yellow for hints, green for the solution, red for exam traps. Text contrast on the tints: 14.97:1 light, 10.89:1 dark.
3. **Truncated exercise titles in the rail.** Before: one line cut off with an ellipsis and no way to read it. After: up to two lines, the full title as a tooltip.

## 6. Final check

Fresh look at every screen (start page, study plan, practice, notes, materials, PITS) on desktop and at 375 px, light and dark. Found and fixed: wide display formulas pushed the mobile layout past the screen edge (the grid column needed `minmax(0, 1fr)`).

Web Interface Guidelines (Vercel, pinned commit 434b7f9) applied to `static/`:

- Fixed: labels on all filter and search fields; the Files table opens entries through real links (keyboard and middle-click work), its emoji are hidden from screen readers; the solved tick is announced as text; skip link; visible `:focus-visible` ring; `prefers-reduced-motion` respected; no `transition: all`; `color-scheme` and `theme-color` set; native selects get explicit colours; tabular numbers in counts; `text-wrap: balance` on headings; `scroll-margin-top` on Markdown headings.
- Deliberate deviation: buttons and headings use sentence case, not Title Case (house style and the frontend-design skill).
- Left as is (project views, outside this pass): PITS tables still open rows by click handler only; the PITS pair diff keeps its own colours.
- Exercise content: all formulas of the exercise files render in KaTeX strict mode with no errors, and no raw `$` or LaTeX command is left in the rendered text.
