# TaskDashboard

A local website for your projects and uni courses. Each **module** shows one folder with the views of its type:

- **project** (e.g. PITS): docs and meeting notes, labelled pair datasets (side-by-side diff, corrections, LLM labels), LLM labelling runs, pairing batches with their score dashboards, and every file in the folder.
- **course** (e.g. ML1): a study plan with topic progress, lecture slides, exercise sheets, solutions and past exams in a built-in PDF viewer, and Markdown notes with formulas (`$…$`, `$$…$$`) rendered by KaTeX.

It lives outside the module folders and only reads them; it never writes there.

```bash
python3 serve.py
```

Then open <http://127.0.0.1:8765>. The start page lists all modules; each one has its own address (`/pits/`, `/ml1/`) and the switcher in the header moves between them. Python 3.9+ standard library only, nothing to install. Markdown rendering, code highlighting and formulas load from cdnjs; without internet, docs show as plain text.

## Choosing the modules

`config.json` lists the modules. It is local and not tracked by git; start from the example:

```bash
cp config.example.json config.json
```

```json
{
  "port": 8765,
  "modules": [
    { "id": "pits", "name": "PITS", "type": "project", "root": "~/Projects/PITS" },
    { "id": "ml1", "name": "ML1", "type": "course", "root": "~/Projects/ML1",
      "mounts": { "materials": "G:/My Drive/05_Uni/ML1" },
      "description": "Machine Learning 1: slides, sheets, exams and notes." }
  ]
}
```

| Key | What |
|---|---|
| `id` | Used in the address (`/ml1/`): lowercase letters, digits, `-`, `_` |
| `name` | Shown in the header and on the start page |
| `type` | `project` or `course` |
| `root` | The folder the module shows |
| `repo` | Project only, optional: the git repo inside the root that holds `README.md`, `docs/`, results and reports; by default the root if it is a repo, else the first child folder that is a git repo with a README |
| `mounts` | Optional: more folders shown inside the module under a name, e.g. course PDFs in a synced drive next to notes in the root. A mount whose folder is missing (drive not running) is skipped with a warning |
| `description` | Optional: text for the start page card |
| `notes_dir` | Optional: folder for notes taken next to files (Materials tab, and PDFs, notebooks, code and CSV files in Files), e.g. a folder in an Obsidian vault. Created on the first save; its parent folder must exist |

To add a subject, add an entry and restart the server. An older config with a single `"root"` still works and becomes one project module. Or show just one folder from the command line, which wins over the config:

```bash
python3 serve.py --root ~/Projects/SomeOtherProject --port 8766
python3 serve.py --root ~/Projects/Course2 --type course --id course2
```

## Course modules

The views fill themselves from the folder:

- **Materials:** every PDF in the root and its mounts, sorted by file name into lectures (`lecture03.pdf`), exercise sheets (`sheet03.pdf`), solutions (`sheet03-sol.pdf`), exams (`…exam…`) and other. The overview lines up lecture, sheet and solution by number.
- **Notes:** every Markdown file. Links to PDFs open in the viewer, `file.pdf#page=5` at that page.
- **Overview:** the study plan from an optional `course.json` in the module root:

```json
{
  "title": "Machine Learning 1",
  "subtitle": "TU Berlin",
  "exam_date": "2027-02-20",
  "topics": [
    {
      "id": "1", "title": "Bayes Decision Theory", "status": "active",
      "goal": "Classify with priors $P(\\omega)$ and likelihoods.",
      "focus": ["Likelihood ratio → linear boundary"],
      "lecture": "materials/lecture01.pdf",
      "tasks": [{ "label": "Exam WS14/15, Task 3", "path": "materials/exam.pdf", "page": 5 }],
      "notes": ["notes/01_bayes.md"],
      "exercises": "exercises/01_bayes.md"
    }
  ],
  "materials": { "materials/exam.pdf": { "title": "Exam WS14/15", "kind": "exam" } }
}
```

- **Practice:** one exercise at a time from the Markdown file a topic lists under `"exercises"`. Each exercise lists related material (its `Related:` links plus the topic's lesson and slides). Hints open one by one; after the last one, "I'm still stuck" first asks for one more try with that material. The solution only appears after a click on "Show solution" (or "Check my answer"): links and reloads restore the open hints, never the solution, and search and the Files view never show exercise solutions. "Mark as solved" is remembered in this browser (local storage), per module. The study plan's **Continue practising** opens the next unsolved exercise. The topic list folds per topic and can be hidden.
- **Notes on files:** with `notes_dir` set, every PDF opens with a notes panel. Notes save as you type (Ctrl+S saves at once) into one Markdown file per source file, e.g. `TaskboardNotes/lecture01.md`, with `source`, `module` and `updated` front matter and an "Open in Obsidian" link. If the note was changed in Obsidian meanwhile, the page says so instead of overwriting it.

Exercise file format (the server splits it into cards; `### ` lines inside code blocks are ignored):

```markdown
# Topic 1 exercises: Bayes decision theory

Optional intro.

## 1.1 Short title

Source: [Exam WS14/15 (2), Task 3](../materials/ML1ExamWS1415_2.pdf#page=5)
Type: exam
Level: exam
Points: 20
Related: [Lecture 1, page 19: taking the log](../materials/lecture01.pdf#page=19); [Lesson: the recipe](../notes/01_bayes.md#recipe); [Warm-up 1.1](#1.1)

The task, with $maths$.

### Hint 1
### Hint 2
### Solution
### Exam trap
```

`Type` is `sheet`, `exam` or `new`; `Level` is `warm-up`, `exam` or `challenge`; `Source` is a link relative to the file (with `#page=N` to open the PDF at that page) or plain text such as "New exercise". Hints are revealed in order; the solution and any other `###` section (such as "Exam trap") come last.

`status` is `todo`, `active` or `done`. Paths are relative to the module, with mounts by their name (`materials/…`). `exam_date` (optional) shows a countdown. `materials` (optional) renames a PDF or fixes its kind. Linked files that do not exist are marked "missing".

## Notes

- The server reads files live: reload the page to see changes.
- It listens on `127.0.0.1` only, serves nothing outside a module's root and mounts, and never serves `.env` files, `.git` or `.annotation-identity.json`.
- The only write is `POST /<id>/api/note`, into the module's `notes_dir`. It accepts requests only from this site (Host and Origin must be the local server, plus a custom header and a JSON body, which other websites cannot send without a CORS preflight that is never granted).
- Project sections fill themselves from what they find and stay empty otherwise: pair datasets are any JSON list up to 80 MB whose records have `left_source` and `right_source`; experiments come from `<repo>/llm_labelling/results/*/*/run.json`; pairing from `<repo>/reports/*/batches|dashboards|policies` and any `derived/**/stats.json`; corrections from `<repo>/labelstudio/corrected/changes.csv`; meetings from `<repo>/docs/meetings/`.
- A new module type needs an entry in `MODULE_TYPES` (`serve.py`) and in `TYPES` (`static/app.js`) with its menu and views.

| File | What |
|---|---|
| `serve.py` | HTTP server and JSON API. `/api/modules` lists the modules; per module `/<id>/api/…` (`overview`, `docs`, `tree`, `file`, `search`, `datasets`, `pairs`, `pair`, `runs`, `run_pairs`, `pairing`, `course`, `exercises`) and `/<id>/raw/<path>` |
| `DESIGN.md` | Design brief, tokens with contrast checks, review rounds; read before changing the look |
| `config.example.json` | Template for the local `config.json` (modules and port; not tracked) |
| `static/index.html`, `app.js`, `style.css` | Single-page front end (vanilla JS, one path per module, hash routing inside it, light and dark mode) |
