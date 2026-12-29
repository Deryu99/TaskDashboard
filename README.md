# TaskDashboard

![Python 3.9+](https://img.shields.io/badge/Python-3.9%2B-3776AB?logo=python&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero%20(stdlib%20only)-2EA44F)
![Local AI](https://img.shields.io/badge/Local%20AI-Ollama%20%2B%20RAG-1B365D)
![Offline First](https://img.shields.io/badge/Mode-Offline--First-6B7280)

A fast, zero-dependency local web hub for technical courses and AI/software research projects. Each **module** renders a workspace tailored to its type:

- **Course modules** (e.g. `ML1`): Study plan with topic progress, mock exam simulator, spaced repetition (SM-2), Pyodide in-browser Python runner, resizable PDF viewer with indexed search, interactive math glossary, an offline **Local AI Course Tutor** (via Ollama + PDF slide RAG), voice-to-text dictation (Web Speech / Whisper), and live Markdown notes synced directly with an Obsidian vault.
- **Project modules** (e.g. `PITS`): Documentation & meeting notes browser, labelled pair dataset inspector (side-by-side diffs, corrections, LLM labels), LLM labelling experiment comparisons, pairing pipeline story & batch dashboards, and a live file explorer.

It lives outside your module folders and treats them as read-only sources (saving notes and settings only to configured local paths).

### Quick Start

```bash
cp config.example.json config.json
python3 serve.py
```

Open <http://127.0.0.1:8765>. The start page lists all configured modules (`/pits/`, `/ml1/`, etc.) with a fast header switcher and interactive `#/settings` UI. Built with the **Python 3.9+ standard library only** — zero `pip` dependencies, zero `npm` packages, and zero build steps.

> **Architecture & Dev Guide:** See [`AGENTS.md`](./AGENTS.md) and [`DESIGN.md`](./DESIGN.md) for API endpoints, data schemas, and operational notes.

---

## Key Features

### 1. Offline AI Course Tutor & Socratic Assistant
- Powered by a local [Ollama](https://ollama.com/) instance (`http://127.0.0.1:11434`, e.g. `qwen2.5:7b-instruct` or `qwen2.5:3b-instruct`). Completely offline and private — no API keys or cloud dependencies.
- Integrated into the right-hand side panel alongside Obsidian notes (`#tabAssistant` / `#tabNotes`).
- **Socratic Guidance:** Guides you through derivations, likelihood ratios, KKT conditions, PCA, and exam traps without prematurely spoiling answers.
- **Practice Reasoning Reflection:** In the Practice view, explain your thought process using text or **voice dictation**. The AI tutor evaluates your reasoning, confirms correct intuition, or points out conceptual flaws.
- **Adjustable Font Size:** Dedicated `A-` / `A+` controls to adjust tutor text size dynamically.

### 2. Wide, Resizable PDF Viewer & Collapsible Sidebars
- **Full Viewport Utilization:** No artificial width caps. The PDF viewer expands across the full screen width.
- **Collapsible Materials Sidebar:** Click `«` / `»` on the sidebar or `Hide sidebar` in the header to collapse the navigation list down to a slim 48px strip.
- **Middle Content Width Controls:** Quick presets (`Fit` = 1080px, `Wide` = 1500px, `Full` = 100%) and continuous drag resizers (`--side-w`, `--rail-w`, `--notes-w`, and PDF right-edge resizer) with persistent sizes and double-click reset.
- **Smooth Dragging:** Custom pointer capture prevents iframes from swallowing mouse events during resize.

### 3. Multi-PC Portability & Live Settings (`#/settings`)
- Move easily between desktop and laptop without manual config file edits.
- Interactive Settings UI (`#/settings` or click **⚙ Settings** in the top navigation):
  - Add, edit, or remove modules.
  - Test paths live with the **Test** button to check directory existence and item counts.
  - Automatically detects common subfolders (`materials/`, `notes/`, `exercises/`).
  - Graceful degradation: The server starts without errors even if external drives (e.g. Google Drive) are disconnected.
  - Export and import configuration JSON directly in the browser.
  - Live module reloading: Saving settings reloads in-memory modules immediately without restarting the server.

### 4. Course Study Plan & Practice Mode
- **Overview:** Displays the sequence of topics from `course.json` with status indicators, focus checklists, and exam countdown.
- **Practice:** Solves exercises one by one. Hints reveal progressively; the solution only opens after explicit confirmation.
- **Glossary & Term Lookups:** Subtle dotted highlights on key terms; clicking opens an instant inline definition popover.
- **Step Formatting:** Multiple-choice options with styled selection chips; multi-part problems formatted with uniform `(a)`, `(b)`, `(c)` indicators.
- **Voice-to-Text Dictation:** Click the microphone button to dictate notes or explain practice reasoning directly via the browser's native Web Speech API.

### 5. Spaced Repetition & Confidence Ratings (SM-2 / Leitner Inspired)
- **Confidence Ratings:** Rate solved exercises as `🔴 Hard (1d)`, `🟡 Medium (3d)`, or `🟢 Easy (7d)` with automatic interval doubling on consecutive easy ratings.
- **Due Queue Banner:** Smart queue card on the Study Plan highlights exercises due for spaced repetition review today with a 1-click launcher.
- **Visual Status Badges:** Visual `⏰` due badges in the practice exercise rail and top header meta to ensure active review.

### 6. Cross-PC Progress Sync (`progress.json`) & Keyboard Navigation
- **Lightweight Portable Sync:** Solved exercises and spaced repetition schedules are saved to a portable `progress.json` stored in the module root (or notes vault), synchronized via conflict-free merge across desktop, laptop, or synced cloud drives.
- **Keyboard Shortcuts:** Full keyboard-driven navigation (`j`/`k` for prev/next exercise, `h` for next hint, `s` for solution/check answer, `m` for solved toggle, `1`/`2`/`3` for spaced repetition ratings, `r` for reasoning box, `f` for PDF full/fit toggle, `/` for search, `?` for shortcuts modal, and `Esc` to close). Click `⌨️ Shortcuts` in the header or press `?` anytime for the complete cheat sheet.

---

## Configuration (`config.json`)

`config.json` defines your modules and server port. Start from the template:

```bash
cp config.example.json config.json
```

```json
{
  "port": 8765,
  "modules": [
    {
      "id": "pits",
      "name": "PITS",
      "type": "project",
      "root": "~/Projects/PITS"
    },
    {
      "id": "ml1",
      "name": "ML1",
      "type": "course",
      "root": "~/Projects/ML1",
      "mounts": {
        "materials": "~/Google Drive/Uni/Course1"
      },
      "notes_dir": "~/Google Drive/Obsidian/Vault/Course1",
      "description": "Machine Learning 1: slides, sheets, past exams and notes."
    }
  ]
}
```

| Key | Description |
|---|---|
| `id` | Identifier used in the URL path (`/ml1/`) |
| `name` | Human-friendly display name |
| `type` | `course` or `project` |
| `root` | Root folder path for the module |
| `mounts` | Optional mounted directories (e.g. cloud drives for PDFs) |
| `notes_dir` | Optional directory for Obsidian Markdown notes |
| `description` | Text displayed on the hub start page |

You can also override settings via CLI:
```bash
python3 serve.py --root ~/Projects/SomeProject --port 8766
python3 serve.py --root ~/Projects/Course2 --type course --id course2
```

---

## Course Module Formats

### 1. `course.json` (Study Plan Specification)
Placed in the module root to configure topics, materials, and exam date:

```json
{
  "title": "Machine Learning 1",
  "subtitle": "TU Berlin",
  "exam_date": "2027-02-20",
  "topics": [
    {
      "id": "1",
      "title": "Bayes Decision Theory",
      "status": "active",
      "goal": "Classify with priors $P(\\omega)$ and likelihoods.",
      "focus": ["Likelihood ratio → linear boundary"],
      "lecture": "materials/lecture01.pdf",
      "tasks": [{ "label": "Exam WS14/15, Task 3", "path": "materials/exam.pdf", "page": 5 }],
      "notes": ["notes/01_bayes.md"],
      "exercises": "exercises/01_bayes.md"
    }
  ],
  "materials": {
    "materials/exam.pdf": { "title": "Exam WS14/15", "kind": "exam" }
  }
}
```

### 2. Exercise Markdown Format
The server automatically parses exercise Markdown files into interactive practice cards:

```markdown
# Topic 1 exercises: Bayes decision theory

Optional introduction.

## 1.1 Short title

Source: [Exam WS14/15 (2), Task 3](../materials/ML1ExamWS1415_2.pdf#page=5)
Type: exam
Level: exam
Points: 20
Related: [Lecture 1, page 19: taking the log](../materials/lecture01.pdf#page=19); [Lesson: the recipe](../notes/01_bayes.md#recipe); [Warm-up 1.1](#1.1)

The task question goes here, with $maths$ rendered by KaTeX.

### Hint 1
First hint text.

### Hint 2
Second hint text.

### Solution
Full worked solution (only shown upon clicking "Show solution").

### Exam trap
Common pitfalls and misconceptions to avoid.
```

- `Type`: `sheet`, `exam`, or `new`.
- `Level`: `warm-up`, `exam`, or `challenge`.
- `Hints`: Revealed one by one in progressive order.

---

## Architecture Overview

| File | Role |
|---|---|
| [`serve.py`](./serve.py) | Python HTTP server, API endpoints, Ollama streaming proxy, notes persistence, and settings manager |
| [`AGENTS.md`](./AGENTS.md) | In-depth technical architecture, API schema, and guidelines for AI coding agents |
| [`DESIGN.md`](./DESIGN.md) | Visual design tokens, WCAG AA contrast verification, typography, and styling notes |
| [`config.example.json`](./config.example.json) | Template configuration file |
| [`static/app.js`](./static/app.js) | Frontend SPA client: hash routing, views, Markdown/KaTeX renderer, Ollama client, layout resizers |
| [`static/style.css`](./static/style.css) | Complete responsive design system, color tokens, CSS grid layouts, and themes |
| [`static/index.html`](./static/index.html) | Shell HTML page with header controls and theme switcher |

---

## License & Privacy

TaskDashboard runs strictly locally on `127.0.0.1`. It sends no telemetry and keeps all project documents, notes, and AI conversations private on your machine.
