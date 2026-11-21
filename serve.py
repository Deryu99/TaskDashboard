#!/usr/bin/env python3
"""TaskDashboard: a local website to browse a project folder.

Run:  python3 serve.py --root /path/to/project     (then open http://127.0.0.1:8765)
      python3 serve.py                              (uses "root" from config.json)

Standard library only (Python 3.9+). The server reads the project files live,
so docs, labels and results are always current; nothing is copied or built.
It listens on 127.0.0.1 only and never serves secrets (.env, .git, identities).
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import mimetypes
import os
import re
import subprocess
import sys
import threading
import time
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

HERE = Path(__file__).resolve().parent
CONFIG = HERE / "config.json"
STATIC = HERE / "static"

SKIP_DIRS = {".git", ".venv", "venv", "__pycache__", "node_modules", ".idea", ".pytest_cache", ".auto-export"}
SECRET_NAMES = {".env", ".annotation-identity.json"}
TEXT_EXT = {".md", ".py", ".txt", ".json", ".jsonl", ".csv", ".xml", ".yml", ".yaml", ".toml", ".sh", ".html",
            ".sol", ".ipynb", ".cfg", ".ini", ".lock", ".gitignore", ".example"}
MAX_TEXT = 2_000_000          # bytes of a file shown as text
MAX_PAIR_FILE = 80_000_000    # pair datasets larger than this are not loaded
CLONE_ORDER = ["T1", "T2", "T3", "T4", "Not clones"]

ROOT: Path = Path.cwd()  # folder shown by the site, set in main()
REPO: Path = ROOT         # the git repo inside ROOT (docs, results, reports), set in main()


# ---------------------------------------------------------------- helpers
def is_secret(p: Path) -> bool:
    for part in p.parts:
        if part in SECRET_NAMES or (part.startswith(".env") and part != ".env.example"):
            return True
        if part in (".git",):
            return True
    return False


def safe_path(rel: str) -> Path | None:
    rel = unquote(rel or "").lstrip("/")
    p = (ROOT / rel).resolve()
    try:
        p.relative_to(ROOT)
    except ValueError:
        return None
    if is_secret(p.relative_to(ROOT)):
        return None
    return p


def rel(p: Path) -> str:
    return p.resolve().relative_to(ROOT).as_posix()


def walk(base: Path, exts: set[str] | None = None, max_size: int | None = None):
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for f in sorted(filenames):
            p = Path(dirpath) / f
            if is_secret(p.relative_to(ROOT)) or f == ".DS_Store":
                continue
            if exts and p.suffix.lower() not in exts:
                continue
            if max_size is not None:
                try:
                    if p.stat().st_size > max_size:
                        continue
                except OSError:
                    continue
            yield p


def md_title(p: Path) -> str:
    try:
        with p.open(encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.startswith("# "):
                    return line[2:].strip()
    except OSError:
        pass
    return p.stem


def first_paragraph(p: Path) -> str:
    try:
        text = p.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    for block in re.split(r"\n\s*\n", text):
        b = block.strip()
        if b and not b.startswith("#") and not b.startswith(("|", "```", "- ", "* ", "<")):
            return re.sub(r"\s+", " ", b)[:400]
    return ""


class Cache:
    """Keeps parsed files in memory until their mtime changes."""

    def __init__(self):
        self._d: dict = {}
        self._lock = threading.Lock()

    def get(self, key, paths, build):
        stamp = tuple((str(p), p.stat().st_mtime if p.exists() else 0) for p in paths)
        with self._lock:
            hit = self._d.get(key)
            if hit and hit[0] == stamp:
                return hit[1]
        value = build()
        with self._lock:
            self._d[key] = (stamp, value)
        return value


CACHE = Cache()


def read_csv(p: Path) -> list[dict]:
    with p.open(encoding="utf-8", errors="replace", newline="") as fh:
        return list(csv.DictReader(fh))


# ---------------------------------------------------------------- pair datasets
META_RE = re.compile(r"^(\w[\w ]*):\s*(.*)$")


def parse_meta(meta: str | None) -> dict:
    out = {}
    for line in (meta or "").splitlines():
        m = META_RE.match(line.strip())
        if m:
            out[m.group(1).strip().replace(" ", "_")] = m.group(2).strip()
    return out


def pair_id_of(rec: dict) -> str:
    if rec.get("pair_id"):
        return str(rec["pair_id"])
    m = re.search(r"pair_id:\s*([\w-]+)", rec.get("pair_info") or "")
    return m.group(1) if m else str(rec.get("id", ""))


def similarity_of(rec: dict):
    m = re.search(r"similarity:\s*([\d.]+)", rec.get("pair_info") or "")
    return float(m.group(1)) if m else None


def looks_like_pairs(p: Path) -> bool:
    try:
        with p.open("rb") as fh:
            head = fh.read(6000).decode("utf-8", "replace")
    except OSError:
        return False
    return head.lstrip().startswith("[") and "left_source" in head and "right_source" in head


def discover_datasets() -> list[Path]:
    def build():
        found = []
        for p in walk(ROOT, {".json"}, MAX_PAIR_FILE):
            if looks_like_pairs(p):
                found.append(p)
        return found
    # rediscover at most every 60 s
    now = int(time.time() // 60)
    return CACHE.get(("datasets", now), [], build)


def load_dataset(p: Path) -> list[dict]:
    def build():
        raw = json.loads(p.read_text(encoding="utf-8"))
        rows = []
        for i, rec in enumerate(raw):
            if isinstance(rec, dict) and isinstance(rec.get("data"), dict):
                merged = dict(rec["data"])
                for ann in rec.get("annotations") or []:
                    for r in ann.get("result") or []:
                        ch = (r.get("value") or {}).get("choices")
                        if ch:
                            merged[r.get("from_name", "label")] = ch[0]
                rec = merged
            if not isinstance(rec, dict):
                continue
            lm, rm = parse_meta(rec.get("left_meta")), parse_meta(rec.get("right_meta"))
            rows.append({
                "idx": i,
                "pair_id": pair_id_of(rec),
                "left_fn": lm.get("function", ""),
                "right_fn": rm.get("function", ""),
                "left_contract": lm.get("contract", ""),
                "right_contract": rm.get("contract", ""),
                "clone_type": rec.get("clone_type") or rec.get("manual_label") or "",
                "relationship": rec.get("relationship") or "",
                "label_source": rec.get("label_source") or "",
                "similarity": similarity_of(rec),
                "left_lines": (rec.get("left_source") or "").count("\n") + 1,
                "right_lines": (rec.get("right_source") or "").count("\n") + 1,
                "_rec": rec,
            })
        return rows
    return CACHE.get(("ds", str(p)), [p], build)


def corrections() -> dict[str, list[dict]]:
    p = REPO / "labelstudio" / "corrected" / "changes.csv"
    if not p.exists():
        return {}

    def build():
        out: dict[str, list[dict]] = {}
        for r in read_csv(p):
            out.setdefault(r.get("pair_id", ""), []).append(r)
        return out
    return CACHE.get("corrections", [p], build)


def run_dirs() -> list[Path]:
    base = REPO / "llm_labelling" / "results"
    return sorted((p.parent for p in base.glob("*/*/run.json")), reverse=True) if base.exists() else []


def llm_labels_for(pair_id: str) -> list[dict]:
    out = []
    for d in run_dirs():
        f = d / "pairs" / f"{pair_id}.json"
        if f.exists():
            try:
                j = json.loads(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            for setup, s in (j.get("setups") or {}).items():
                lab = s.get("label") or {}
                out.append({"run": rel(d), "setup": setup, "clone_type": lab.get("clone_type"),
                            "relationship": lab.get("relationship"),
                            "clone_type_reasoning": lab.get("clone_type_reasoning"),
                            "relationship_reasoning": lab.get("relationship_reasoning"),
                            "matches": s.get("matches"), "seconds": s.get("seconds"), "tokens": s.get("tokens")})
    return out


# ---------------------------------------------------------------- API handlers
def api_overview(q):
    git = []
    try:
        res = subprocess.run(["git", "-C", str(REPO), "log", "-15", "--date=short",
                              "--pretty=format:%h\t%ad\t%an\t%s"], capture_output=True, text=True, timeout=5)
        for line in res.stdout.splitlines():
            h, d, a, s = (line.split("\t", 3) + ["", "", "", ""])[:4]
            git.append({"hash": h, "date": d, "author": a, "subject": s})
    except Exception:
        pass

    areas = []
    for d in sorted(p for p in REPO.iterdir() if p.is_dir() and p.name not in SKIP_DIRS and not p.name.startswith(".")):
        readme = d / "README.md"
        areas.append({"name": d.name, "path": rel(d), "readme": rel(readme) if readme.exists() else None,
                      "title": md_title(readme) if readme.exists() else d.name,
                      "summary": first_paragraph(readme) if readme.exists() else ""})

    recent = sorted(walk(ROOT, {".md"}), key=lambda p: p.stat().st_mtime, reverse=True)[:10]
    meetings = sorted((REPO / "docs" / "meetings").glob("*.md"), reverse=True) if (REPO / "docs" / "meetings").exists() else []

    stats = {}
    for d in derived_stats():
        s = d["data"]
        if "unique_functions" in s:
            stats["unique_functions"] = s["unique_functions"]
            stats["functions_input"] = (s.get("counts") or {}).get("input")
            break
    datasets = discover_datasets()
    stats["pair_datasets"] = len(datasets)
    main = next((d for d in datasets if d.name == "annotations_2002.json"), None)
    if main:
        rows = load_dataset(main)
        stats["course_pairs"] = len(rows)
        stats["clone_types"] = count(rows, "clone_type")
    stats["corrections"] = sum(len(v) for v in corrections().values())
    stats["llm_runs"] = len(run_dirs())
    return {"project": md_title(REPO / "README.md"), "intro": first_paragraph(REPO / "README.md"),
            "root": str(ROOT), "repo": "" if REPO == ROOT else rel(REPO), "areas": areas, "git": git, "stats": stats,
            "recent": [{"path": rel(p), "title": md_title(p), "mtime": p.stat().st_mtime} for p in recent],
            "meetings": [{"path": rel(p), "title": md_title(p), "summary": first_paragraph(p)} for p in meetings]}


def count(rows, key):
    c: dict[str, int] = {}
    for r in rows:
        c[r[key] or "(empty)"] = c.get(r[key] or "(empty)", 0) + 1
    return c


def api_docs(q):
    out = []
    for p in walk(ROOT, {".md"}):
        r = rel(p)
        out.append({"path": r, "title": md_title(p), "mtime": p.stat().st_mtime, "size": p.stat().st_size})
    return {"docs": out}


def api_tree(q):
    p = safe_path(q.get("path", ""))
    if not p or not p.is_dir():
        return None
    entries = []
    for c in sorted(p.iterdir(), key=lambda c: (not c.is_dir(), c.name.lower())):
        if c.name in SKIP_DIRS or c.name == ".DS_Store" or (c.is_dir() and c.name.startswith(".")) \
                or is_secret(c.relative_to(ROOT)):
            continue
        try:
            st = c.stat()
        except OSError:
            continue
        entries.append({"name": c.name, "path": rel(c), "dir": c.is_dir(), "size": st.st_size if c.is_file() else None,
                        "mtime": st.st_mtime,
                        "children": sum(1 for _ in c.iterdir()) if c.is_dir() else None})
    readme = p / "README.md"
    return {"path": rel(p) if p != ROOT else "", "entries": entries,
            "readme": readme.read_text(encoding="utf-8", errors="replace") if readme.exists() else None,
            "readme_path": rel(readme) if readme.exists() else None}


def api_file(q):
    p = safe_path(q.get("path", ""))
    if not p or not p.is_file():
        return None
    size = p.stat().st_size
    out = {"path": rel(p), "size": size, "mtime": p.stat().st_mtime, "ext": p.suffix.lower(), "truncated": False}
    with p.open("rb") as fh:
        data = fh.read(MAX_TEXT + 1)
    if b"\x00" in data[:4000]:
        out["binary"] = True
        return out
    if len(data) > MAX_TEXT:
        data, out["truncated"] = data[:MAX_TEXT], True
    out["text"] = data.decode("utf-8", errors="replace")
    if p.suffix.lower() == ".csv" and not out["truncated"]:
        rows = list(csv.reader(io.StringIO(out["text"])))
        out["csv"] = {"header": rows[0] if rows else [], "rows": rows[1:]}
    if p.suffix.lower() == ".ipynb" and not out["truncated"]:
        try:
            nb = json.loads(out["text"])
            out["notebook"] = [{"type": c.get("cell_type"), "source": "".join(c.get("source", [])),
                                "outputs": [o.get("text") if isinstance(o.get("text"), str) else "".join(o.get("text") or (o.get("data") or {}).get("text/plain") or [])
                                            for o in c.get("outputs", [])],
                                "images": [(o.get("data") or {}).get("image/png") for o in c.get("outputs", []) if (o.get("data") or {}).get("image/png")]}
                               for c in nb.get("cells", [])]
        except Exception:
            pass
    return out


def api_search(q):
    term = (q.get("q") or "").strip()
    if len(term) < 2:
        return {"results": []}
    rx = re.compile(re.escape(term), re.I)
    exts = {".md"} if q.get("scope") != "all" else {".md", ".py", ".txt", ".csv", ".xml", ".sh", ".toml"}
    results = []
    for p in walk(ROOT, exts, 3_000_000):
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        hits = []
        for i, line in enumerate(text.splitlines(), 1):
            if rx.search(line):
                hits.append({"line": i, "text": line.strip()[:240]})
                if len(hits) >= 5:
                    break
        if hits or rx.search(p.name):
            results.append({"path": rel(p), "title": md_title(p) if p.suffix == ".md" else p.name,
                            "hits": hits, "count": len(rx.findall(text))})
        if len(results) >= 80:
            break
    results.sort(key=lambda r: -r["count"])
    return {"results": results}


def api_datasets(q):
    out = []
    for p in discover_datasets():
        try:
            rows = load_dataset(p)
        except Exception as e:  # noqa: BLE001
            out.append({"path": rel(p), "error": str(e)})
            continue
        out.append({"path": rel(p), "size": p.stat().st_size, "pairs": len(rows), "mtime": p.stat().st_mtime,
                    "clone_types": count(rows, "clone_type"), "labelled": any(r["clone_type"] for r in rows)})
    out.sort(key=lambda d: (not d.get("labelled"), d["path"]))
    return {"datasets": out}


def api_pairs(q):
    p = safe_path(q.get("ds", ""))
    if not p or not p.is_file():
        return None
    rows = load_dataset(p)
    corr = corrections()
    term = (q.get("q") or "").strip().lower()
    ct, rl, src = q.get("clone_type"), q.get("relationship"), q.get("label_source")
    only_corr = q.get("corrected") == "1"
    code = q.get("code") == "1"

    def keep(r):
        if ct and (r["clone_type"] or "(empty)") != ct:
            return False
        if rl and (r["relationship"] or "(empty)") != rl:
            return False
        if src and (r["label_source"] or "(empty)") != src:
            return False
        if only_corr and r["pair_id"] not in corr:
            return False
        if term:
            hay = f'{r["pair_id"]} {r["left_fn"]} {r["right_fn"]} {r["left_contract"]} {r["right_contract"]}'.lower()
            if term not in hay:
                if not code:
                    return False
                rec = r["_rec"]
                if term not in (rec.get("left_source") or "").lower() and term not in (rec.get("right_source") or "").lower():
                    return False
        return True

    filtered = [r for r in rows if keep(r)]
    sort = q.get("sort") or ""
    if sort:
        rev = sort.startswith("-")
        k = sort.lstrip("-")
        filtered.sort(key=lambda r: (r.get(k) is None, r.get(k) if r.get(k) is not None else 0), reverse=rev)
    off, lim = int(q.get("offset") or 0), min(int(q.get("limit") or 50), 500)
    page = [{k: v for k, v in r.items() if k != "_rec"} | {"corrected": r["pair_id"] in corr}
            for r in filtered[off:off + lim]]
    return {"total": len(rows), "matched": len(filtered), "offset": off, "rows": page,
            "facets": {"clone_type": count(filtered, "clone_type"), "relationship": count(filtered, "relationship"),
                       "label_source": count(filtered, "label_source")},
            "all_facets": {"clone_type": count(rows, "clone_type"), "relationship": count(rows, "relationship"),
                           "label_source": count(rows, "label_source")}}


def api_pair(q):
    p = safe_path(q.get("ds", ""))
    if not p or not p.is_file():
        return None
    rows = load_dataset(p)
    pid = q.get("id")
    r = next((r for r in rows if r["pair_id"] == pid), None)
    if r is None and (q.get("idx") or "").isdigit():
        i = int(q["idx"])
        r = rows[i] if i < len(rows) else None
    if r is None:
        return None
    rec = r["_rec"]
    pos = rows.index(r)
    others = []
    for d in discover_datasets():
        if d == p:
            continue
        try:
            o = next((x for x in load_dataset(d) if x["pair_id"] == r["pair_id"]), None)
        except Exception:
            o = None
        if o:
            others.append({"ds": rel(d), "clone_type": o["clone_type"], "relationship": o["relationship"],
                           "label_source": o["label_source"]})
    extra = {k: v for k, v in rec.items() if k not in ("left_source", "right_source", "left_meta", "right_meta", "pair_info")
             and isinstance(v, (str, int, float, bool)) and v not in ("", None)}
    return {"pair_id": r["pair_id"], "index": pos, "count": len(rows),
            "prev": rows[pos - 1]["pair_id"] if pos > 0 else None,
            "next": rows[pos + 1]["pair_id"] if pos + 1 < len(rows) else None,
            "left": {"source": rec.get("left_source") or "", "meta": parse_meta(rec.get("left_meta"))},
            "right": {"source": rec.get("right_source") or "", "meta": parse_meta(rec.get("right_meta"))},
            "clone_type": r["clone_type"], "relationship": r["relationship"], "label_source": r["label_source"],
            "similarity": r["similarity"], "fields": extra,
            "corrections": corrections().get(r["pair_id"], []), "other_datasets": others,
            "llm": llm_labels_for(r["pair_id"])}


def api_runs(q):
    runs = []
    for d in run_dirs():
        try:
            j = json.loads((d / "run.json").read_text(encoding="utf-8"))
        except Exception:
            continue
        runs.append({"path": rel(d), "model": j.get("model"), "started": j.get("started"),
                     "finished": j.get("finished"), "setup": j.get("setup"), "prompts": j.get("prompts"),
                     "pair_list": j.get("pair_list"), "pairs": len(j.get("pair_ids") or []),
                     "scores": j.get("scores") or [], "status": j.get("status"),
                     "readme": rel(d / "README.md") if (d / "README.md").exists() else None,
                     "has_pairs": (d / "pairs").exists(),
                     "settings": j.get("settings")})
    exp = REPO / "docs" / "experiments"
    reports = [{"path": rel(p), "title": md_title(p)} for p in sorted(exp.glob("*.md"), reverse=True)] if exp.exists() else []
    return {"runs": runs, "reports": reports}


def api_run_pairs(q):
    d = safe_path(q.get("path", ""))
    if not d or not (d / "pairs").is_dir():
        return {"rows": []}
    pd = d / "pairs"

    def build():
        rows = []
        for f in sorted(pd.glob("*.json")):
            try:
                j = json.loads(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            row = {"pair_id": j.get("pair_id"), "functions": j.get("functions"), "human": j.get("human") or {}, "setups": {}}
            for s, v in (j.get("setups") or {}).items():
                lab = v.get("label") or {}
                row["setups"][s] = {"clone_type": lab.get("clone_type"), "relationship": lab.get("relationship"),
                                    "matches": v.get("matches") or {}, "seconds": v.get("seconds"), "tokens": v.get("tokens")}
            rows.append(row)
        return rows
    return {"rows": CACHE.get(("runpairs", str(pd)), [pd], build)}


def api_pairing(q):
    base = REPO / "reports"
    out = {"registry": None, "batches": [], "dashboards": [], "policies": []}
    for reg in base.glob("*/batch_registry.json"):
        try:
            j = json.loads(reg.read_text())
            out["registry"] = {"path": rel(reg), "summary": {k: (v if not isinstance(v, (list, dict)) else f"{len(v)} entries") for k, v in j.items()}}
        except Exception:
            pass
    for b in sorted(base.glob("*/batches/*")):
        if not b.is_dir():
            continue
        item = {"name": b.name, "path": rel(b), "files": sorted(c.name for c in b.iterdir())}
        for k in ("selection_summary", "verification", "sampling_policy"):
            f = b / f"{k}.json"
            if f.exists():
                try:
                    item[k] = json.loads(f.read_text())
                except Exception:
                    pass
        out["batches"].append(item)
    for d in sorted(base.glob("*/dashboards/*/index.html")):
        out["dashboards"].append({"name": d.parent.name, "path": rel(d)})
    for f in sorted(base.glob("*/policies/*.json")):
        out["policies"].append({"name": f.stem, "path": rel(f)})
    out["derived_stats"] = derived_stats()
    return out


def derived_stats() -> list[dict]:
    """stats.json files inside any `derived/` folder (candidate generation output)."""
    def build():
        out = []
        for f in walk(ROOT, {".json"}, 5_000_000):
            if f.name == "stats.json" and "derived" in f.relative_to(ROOT).parts:
                try:
                    out.append({"path": rel(f), "data": json.loads(f.read_text())})
                except Exception:
                    pass
        return out
    return CACHE.get(("derived", int(time.time() // 60)), [], build)


API = {"overview": api_overview, "docs": api_docs, "tree": api_tree, "file": api_file, "search": api_search,
       "datasets": api_datasets, "pairs": api_pairs, "pair": api_pair, "runs": api_runs,
       "run_pairs": api_run_pairs, "pairing": api_pairing}


# ---------------------------------------------------------------- HTTP
class Handler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if os.environ.get("SITE_VERBOSE"):
            super().log_message(fmt, *args)

    def send_json(self, obj, status=200):
        body = json.dumps(obj, default=str).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, p: Path):
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/json", "application/javascript"):
            ctype += "; charset=utf-8"
        data = p.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            if u.path.startswith("/api/"):
                fn = API.get(u.path[5:])
                if not fn:
                    return self.send_json({"error": "unknown endpoint"}, 404)
                res = fn(q)
                return self.send_json(res) if res is not None else self.send_json({"error": "not found"}, 404)
            if u.path.startswith("/raw/"):
                p = safe_path(u.path[5:])
                if not p or not p.is_file():
                    return self.send_error(HTTPStatus.NOT_FOUND)
                return self.send_file(p)
            name = u.path.lstrip("/") or "index.html"
            p = (STATIC / name).resolve()
            if p.is_file() and STATIC in p.parents:
                return self.send_file(p)
            return self.send_file(STATIC / "index.html")
        except BrokenPipeError:
            pass
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            self.send_json({"error": str(e)}, 500)


def find_repo(root: Path) -> Path:
    """The git repo that holds the project's docs: root itself, or the first child repo with a README."""
    if (root / ".git").exists():
        return root
    kids = sorted(c for c in root.iterdir() if c.is_dir() and (c / ".git").exists())
    return next((c for c in kids if (c / "README.md").exists()), kids[0] if kids else root)


def main():
    global ROOT, REPO
    cfg = {}
    if CONFIG.exists():
        try:
            cfg = json.loads(CONFIG.read_text())
        except Exception as e:  # noqa: BLE001
            print(f"config.json ignored: {e}", file=sys.stderr)
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=int(os.environ.get("SITE_PORT", cfg.get("port", 8765))))
    ap.add_argument("--root", default=cfg.get("root"), help="project folder to show (default: config.json, else the current folder)")
    ap.add_argument("--repo", default=cfg.get("repo"), help="git repo inside the root (default: found automatically)")
    a = ap.parse_args()
    ROOT = Path(os.path.expanduser(a.root)).resolve() if a.root else Path.cwd().resolve()
    if not ROOT.is_dir():
        sys.exit(f"Root folder not found: {ROOT}")
    REPO = Path(os.path.expanduser(a.repo)).resolve() if a.repo else find_repo(ROOT)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(f"TaskDashboard: http://127.0.0.1:{a.port}  (root: {ROOT}, repo: {REPO})", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    sys.exit(main())
