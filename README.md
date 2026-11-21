# TaskDashboard

A local website to browse a project folder: docs and meeting notes, labelled pair datasets (side-by-side diff, corrections, LLM labels), LLM labelling runs, pairing batches with their score dashboards, and every file in the folder. It lives outside any project and only reads the project you point it at; it never writes there.

```bash
python3 serve.py
```

Then open <http://127.0.0.1:8765>. Python 3.9+ standard library only, nothing to install. Markdown rendering and code highlighting load from cdnjs; without internet, docs show as plain text.

## Choosing the project

`config.json` sets the default project. It is local and not tracked by git; start from the example:

```bash
cp config.example.json config.json
```

```json
{ "root": "~/Projects/YourProject", "port": 8765 }
```

Or pass it on the command line, which wins over the config:

```bash
python3 serve.py --root ~/Projects/SomeOtherProject --port 8766
```

- `root` is the folder the site shows. `repo` (optional) is the git repo inside it that holds `README.md`, `docs/`, results and reports; by default it is the root if that is a repo, else the first child folder that is a git repo with a README.
- Sections fill themselves from what they find and stay empty otherwise: pair datasets are any JSON list up to 80 MB whose records have `left_source` and `right_source`; experiments come from `<repo>/llm_labelling/results/*/*/run.json`; pairing from `<repo>/reports/*/batches|dashboards|policies` and any `derived/**/stats.json`; corrections from `<repo>/labelstudio/corrected/changes.csv`; meetings from `<repo>/docs/meetings/`.
- The server reads files live: reload the page to see changes.
- It listens on `127.0.0.1` only and never serves `.env` files, `.git` or `.annotation-identity.json`.

| File | What |
|---|---|
| `serve.py` | HTTP server and JSON API (`/api/overview`, `docs`, `tree`, `file`, `search`, `datasets`, `pairs`, `pair`, `runs`, `run_pairs`, `pairing`) |
| `config.example.json` | Template for the local `config.json` (default project folder and port; not tracked) |
| `static/index.html`, `app.js`, `style.css` | Single-page front end (vanilla JS, hash routing, light and dark mode) |
