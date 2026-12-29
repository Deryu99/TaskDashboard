# TaskDashboard — Agent & Developer Guide (AGENTS.md)

Welcome! This document gives AI coding agents (and human contributors) an end-to-end technical overview of **TaskDashboard**: its architecture, design patterns, conventions, API contracts, and operational guidelines.

---

## 1. Project Overview & Philosophy

**TaskDashboard** is a lightweight, local-first web application designed for university study and research project tracking. It lets users navigate course materials, practice exam questions step-by-step with progressive hints, take Markdown notes synchronized with an Obsidian vault, view wide/full-screen PDFs, and consult an offline, local AI course tutor powered by Ollama.

### Core Architectural Principles
1. **Zero External Dependencies:**
   - **Backend:** Pure Python 3.9+ standard library (`http.server`, `urllib`, `json`, `subprocess`, `threading`, `pathlib`, `re`). No Flask, FastAPI, or pip packages required.
   - **Frontend:** Pure vanilla modern JavaScript (ES6+), semantic HTML5, and CSS custom properties. No npm, webpack, vite, react, or build step.
2. **Offline-First & Privacy-Preserving:**
   - Runs locally on `127.0.0.1:8765`.
   - Never uploads user data to external cloud services or LLM providers.
   - AI assistant features communicate exclusively with a local [Ollama](https://ollama.com/) instance at `http://127.0.0.1:11434`.
   - Markdown parsing (`marked`), syntax highlighting (`highlight.js`), and math formula rendering (`KaTeX`) are loaded with fallback capability.
3. **Resilient Multi-PC Portability:**
   - Module roots, mounted folders (e.g. Google Drive/external SSD paths), and notes directories are configurable live via the `#/settings` view or `config.json`.
   - The server handles disconnected drives or missing paths gracefully without crashing on startup.
4. **Calm, High-Legibility Design:**
   - Adheres strictly to WCAG AA contrast ratios (see [`DESIGN.md`](./DESIGN.md)).
   - Light theme resembles ink on paper; dark theme resembles a chalkboard.
   - Layouts are responsive and resizable with persistent dimensions.

---

## 2. Repository Layout

```
TaskDashboard/
├── serve.py                 # Single-file backend HTTP server and REST API
├── config.json              # Local configuration (modules, mounts, ports; git-ignored)
├── config.example.json      # Template configuration file
├── DESIGN.md                # Design system brief, color tokens, contrast verification
├── README.md                # Human-facing user manual and feature overview
├── AGENTS.md                # This guide for coding agents
└── static/
    ├── index.html           # Shell HTML page (header, theme switch, settings button)
    ├── style.css            # Complete design system, layouts, CSS variables, themes
    └── app.js               # Client application: SPA router, views, Ollama AI client
```

---

## 3. Backend Architecture (`serve.py`)

`serve.py` implements a custom threaded HTTP server (`ThreadingHTTPServer`) with custom request dispatching in `Handler(SimpleHTTPRequestHandler)`.

### Key Backend Concepts

- **Module Resolution:**
  - Modules are loaded from `config.json` (or CLI flags).
  - URLs are prefixed by module ID: `/<module_id>/` loads the frontend for that module.
  - Subpaths `/<module_id>/api/<endpoint>` dispatch to API handlers with the active module in thread context (`cur()`).
  - Raw files are served safely via `/<module_id>/raw/<path>` using `safe_path()` to strictly prevent directory traversal.
- **Dynamic Settings & Live Reloading:**
  - `GET /api/settings` returns the current configuration and available module types.
  - `POST /api/settings` updates `config.json` and hot-reloads modules in-memory without needing to kill and restart the Python process.
  - `POST /api/settings/test_path` tests path existence, directory status, and item counts in real time.
- **Local Ollama Proxy, Streaming & Slide Excerpt RAG:**
  - `GET /<module_id>/api/assistant_status` queries Ollama's `http://127.0.0.1:11434/api/tags` to check model readiness and health.
  - `POST /<module_id>/api/assistant/chat` matches user queries against indexed slide decks, injects top matching excerpts into system prompts, and streams LLM responses via Server-Sent Events (SSE) with course slide grounding citations.
  - `GET /<module_id>/api/slide_context` returns top relevant slide excerpts for arbitrary search terms.
- **Pure Standard-Library PDF Text Indexing:**
  - `extract_pdf_pages()` parses binary PDF files (FlateDecode streams and Object Streams) in pure Python standard library without external dependencies.
  - Pages are cached in `CACHE` by file mtime and indexed in `api_search()` with deep-linking support (`#/materials/<path>?page=<n>`).
- **Obsidian Notes Synchronization:**
  - `POST /<module_id>/api/note` saves Markdown files to the configured `notes_dir`. It performs mtime collision detection so edits in Obsidian are not accidentally overwritten.
- **Security & CSRF Protection:**
  - `local_request_ok()` validates that requests originate from `127.0.0.1` / `localhost` and checks custom request headers (`X-Requested-With`) to block cross-site execution.

### Backend Endpoints Index

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/modules` | Lists all configured modules, types, descriptions, and statuses |
| `GET` | `/api/settings` | Returns raw `config.json` content and system details |
| `POST` | `/api/settings` | Updates `config.json` and hot-reloads modules in-memory |
| `POST` | `/api/settings/test_path` | Validates a filesystem path and reports file counts |
| `GET` | `/<id>/api/course` | Loads `course.json`, topics, materials list, and exam date |
| `GET` | `/<id>/api/exercises` | Parses topic exercises, hints, solutions, and exam traps |
| `GET` | `/<id>/api/overview` | Git commit log, recent notes, and README |
| `GET` | `/<id>/api/docs` | Discovers Markdown documentation files |
| `GET` | `/<id>/api/tree` | File browser directory tree listing |
| `GET` | `/<id>/api/file` | File content inspection (code, text, notebooks, tables) |
| `GET` | `/<id>/api/search` | Full-text search across documentation and code |
| `GET` | `/<id>/api/note` | Reads note Markdown for a specific source document |
| `POST` | `/<id>/api/note` | Writes note Markdown with Obsidian frontmatter |
| `GET` | `/<id>/api/notes` | Lists all files that have existing notes |
| `GET` | `/<id>/api/progress` | Reads solved exercises and spaced repetition review schedule |
| `POST` | `/<id>/api/progress` | Updates/merges solved exercises and confidence ratings with conflict resolution |
| `GET` | `/<id>/api/slide_context` | Retrieves BM25-ranked course slide excerpts with exact slide/page references |
| `GET` | `/<id>/api/assistant_status` | Checks Ollama service and available models |
| `POST` | `/<id>/api/assistant/chat` | Streaming chat proxy to local Ollama model with slide grounding SSE |
| `GET` | `/<id>/raw/<path>` | Serves raw media, images, and PDF documents |

---

## 4. Frontend Architecture (`static/app.js` & `static/style.css`)

The frontend is a single-page application (SPA) driven by URL hashes.

### Routing & Navigation
- Hash patterns:
  - `#/`: Study plan / Overview with Spaced Repetition queue and Study Tools strip
  - `#/practice`: Practice mode (or `#/practice/<topic_id>/<exercise_num>`)
  - `#/mock`: Timed Mock Exam Simulator with locked solutions and 1-click AI grading
  - `#/formulas`: Interactive Formula & Notation Hub with KaTeX formulas and Symbol Inspector
  - `#/playground`: Interactive 2D Decision Boundary Playground with live classifiers (k-NN, LDA, QDA, Linear SVM, Kernel RBF SVM)
  - `#/materials`: Materials library (or `#/materials/<path>`)
  - `#/docs`: Markdown notes and lesson docs
  - `#/files`: File explorer and viewer
  - `#/settings`: Interactive Multi-PC & Module settings
- Module switching: Handled by `<select id="modSel">` in the header.

### Layout & Resizers Engine
The interface uses CSS Grid layouts with dynamic CSS custom properties:
- `--rail-w`: Width of the Practice exercise list rail (default `272px`, collapsible to `48px`).
- `--side-w`: Width of the Materials / Docs sidebar (default `272px`, collapsible to `48px`).
- `--notes-w`: Width of the Notes & AI Tutor aside panel (default `380px`, collapsible to `0px`).
- `--pdf-wrap-max-w`: Max-width of the middle PDF reader container (presets: `Fit` = `1080px`, `Wide` = `1500px`, `Full` = `100%`, or custom dragged pixel width).

#### Pointer Capture & Iframe Safety
When resizing near PDF iframes, dragging handles (`.resizer`) sets `document.body.classList.add("is-resizing")`.
`static/style.css` enforces:
```css
body.is-resizing iframe {
  pointer-events: none !important;
}
```
This ensures the cursor never gets swallowed by the PDF iframe during continuous dragging.

### Local AI Course Tutor & Practice Reasoning
- Located in the side panel under `#tabAssistant` (alongside Obsidian `#tabNotes`).
- **Socratic System Prompt:** Configured to assist with math, machine learning, derivations, and exam traps without prematurely revealing solutions.
- **Practice Reasoning Integration:** In Practice exercises, students can type or speak their thought process in a `.reasoning-box`. The AI Tutor critiques their rationale, identifying conceptual errors or confirming valid reasoning.
- **Voice-to-Text & Speech Synthesis:** Implemented with the browser's native `webkitSpeechRecognition` for voice input and `speechSynthesis` (`🔊 Listen`) for audio readouts of AI tutor explanations.
- **1-Click Note Clipping (`📥 Clip to notes`):** Appends explanations and derivations directly into the active Obsidian note with timestamps.
- **Font Size Stepper:** User can adjust AI tutor text size dynamically (`A-` / `A+`, 12px–22px).

---

## 5. Agent Operational Guide

When executing commands or modifying this repository, follow these proven instructions:

### Starting the Server on Windows (PowerShell)
> [!IMPORTANT]
> Do **NOT** run synchronous `python serve.py` directly in command runner tools that keep standard I/O pipes attached, as the Python process will wait indefinitely for input.
> Instead, launch the process detached:
> ```powershell
> Start-Process python -ArgumentList "serve.py" -WorkingDirectory "C:\Users\<your-user>\Projects\TaskDashboard" -WindowStyle Hidden
> ```
> To verify it is listening:
> ```powershell
> Invoke-WebRequest -Uri "http://127.0.0.1:8765/api/modules" -UseBasicParsing
> ```

### Verifying UI Changes
Always verify frontend changes visually using the browser subagent:
- Open relevant views (e.g. `http://127.0.0.1:8765/ml1/#/practice`, `http://127.0.0.1:8765/ml1/#/materials/materials/lecture01.pdf`).
- Verify bounding boxes of resized elements.
- Verify toggle interactions (sidebar collapse `«`/`»`, notes collapse, width presets).
- Confirm dark and light themes render cleanly.

### Commit & Push Protocol
- Test JavaScript syntax before committing:
  ```powershell
  node -c "static/app.js"
  ```
- Commit with concise, descriptive commit messages.
- Push to `origin/main`.

---

## 6. Coding Rules for Collaborating Agents

1. **Do not add build tools:** Never introduce npm packages, Webpack, Babel, Vite, or package.json files. The app must run straight out of a clone.
2. **Preserve WCAG AA compliance:** Keep high-contrast text and border tokens as defined in `DESIGN.md`. Avoid low-contrast greys.
3. **Respect sentence case:** Use sentence case for headings and buttons (e.g. "Hide sidebar", "Continue practising", "Open in a new tab").
4. **Preserve offline capability:** Any new interactive feature must work offline without requiring third-party cloud API keys.
5. **Handle missing files safely:** When reading filesystem paths in `serve.py`, always validate with `safe_path()`, handle `FileNotFoundError` or permission issues gracefully, and return appropriate fallback JSON instead of HTTP 500 errors.
