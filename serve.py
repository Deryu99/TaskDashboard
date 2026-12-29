#!/usr/bin/env python3
"""TaskDashboard: a local website for your projects and uni courses, one module per folder.

Run:  python3 serve.py                              (modules from config.json, then open http://127.0.0.1:8765)
      python3 serve.py --root /path/to/project     (just that folder)

Standard library only (Python 3.9+). The server reads the module files live,
so docs, notes, labels and results are always current; nothing is copied or built.
It listens on 127.0.0.1 only and never serves secrets (.env, .git, identities).
"""
from __future__ import annotations

import argparse
import csv
import io
import json
import mimetypes
import os
import posixpath
import re
import subprocess
import sys
import threading
import time
import zlib
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

HERE = Path(__file__).resolve().parent
CONFIG = HERE / "config.json"
STATIC = HERE / "static"

SKIP_DIRS = {".git", ".venv", "venv", "__pycache__", "node_modules", ".idea", ".pytest_cache", ".auto-export"}
SECRET_NAMES = {".env", ".annotation-identity.json"}
TEXT_EXT = {".md", ".py", ".txt", ".json", ".jsonl", ".csv", ".xml", ".yml", ".yaml", ".toml", ".sh", ".html",
            ".sol", ".ipynb", ".cfg", ".ini", ".lock", ".gitignore", ".example"}
BINARY_EXT = {".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".zip", ".gz", ".docx", ".xlsx", ".pptx", ".mp4", ".mp3"}
MAX_TEXT = 2_000_000         # bytes of a file shown as text
MAX_PAIR_FILE = 80_000_000    # pair datasets larger than this are not loaded
CLONE_ORDER = ["T1", "T2", "T3", "T4", "Not clones"]

MODULE_TYPES = ("project", "course")
MODULE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
RESERVED_IDS = {"api", "raw", "static", "index.html", "app.js", "style.css"}


# ---------------------------------------------------------------- modules
class Module:
    """One entry of the site: a folder shown with the views of its type.

    type "project": research project views (docs, pair datasets, experiments, pairing, files).
    type "course":  uni course views (topics from course.json, PDF materials, notes, files).
    mounts: extra folders shown inside the module under a name, e.g. {"materials": "~/Google Drive/Uni/Course1"},
            so course PDFs can stay in a synced drive while notes live in the module root.
    """

    def __init__(self, id: str, name: str, type: str, root: Path, repo: Path | None = None,
                 mounts: dict[str, Path] | None = None, description: str = "", notes_dir: Path | None = None):
        self.id, self.name, self.type, self.root = id, name, type, root
        self.repo = repo or (find_repo(root) if type == "project" else root)
        self.mounts = mounts or {}
        self.description = description
        self.notes_dir = notes_dir  # where notes on files are written (e.g. a folder in an Obsidian vault)

    def bases(self) -> list[tuple[str, Path]]:
        """(prefix, folder) pairs, mounts first so the more specific match wins."""
        return [(k + "/", v) for k, v in self.mounts.items()] + [("", self.root)]

    def info(self) -> dict:
        root_exists = self.root.is_dir()
        mounts_exist = {k: v.is_dir() for k, v in self.mounts.items()}
        notes_exists = bool(self.notes_dir and self.notes_dir.parent.is_dir())
        return {"id": self.id, "name": self.name, "type": self.type, "root": str(self.root),
                "root_exists": root_exists, "mounts": {k: str(v) for k, v in self.mounts.items()},
                "mounts_exist": mounts_exist, "description": self.description,
                "notes": bool(self.notes_dir), "notes_dir": str(self.notes_dir) if self.notes_dir else None,
                "notes_dir_exists": notes_exists, "exists": root_exists}


MODULES: dict[str, Module] = {}
_ctx = threading.local()


def cur() -> Module | None:
    """The module of the request being handled (set per request thread in Handler.do_GET)."""
    return getattr(_ctx, "module", None)


def expand(p: str) -> Path:
    return Path(os.path.expanduser(p)).resolve()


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
    m = cur()
    if not m or not m.root.is_dir():
        return None
    head, _, tail = rel.partition("/")
    base = m.mounts.get(head)
    if base is None:
        base, tail = m.root, rel
    p = (base / tail).resolve()
    try:
        inner = p.relative_to(base)
    except ValueError:
        return None
    if is_secret(inner):
        return None
    return p


def rel(p: Path) -> str:
    p = p.resolve()
    for prefix, base in cur().bases():
        try:
            r = p.relative_to(base).as_posix()
        except ValueError:
            continue
        return (prefix + r).rstrip("/") if r != "." else prefix.rstrip("/")
    raise ValueError(f"{p} is outside module {cur().id}")


def walk_all(exts: set[str] | None = None, max_size: int | None = None):
    """walk() over the module root and every mount."""
    for _, base in cur().bases():
        if base.is_dir():
            yield from walk(base, exts, max_size)


def walk(base: Path, exts: set[str] | None = None, max_size: int | None = None):
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith("."))
        for f in sorted(filenames):
            p = Path(dirpath) / f
            if is_secret(p.relative_to(base)) or f == ".DS_Store":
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
        key = (cur().id, key)  # modules never share entries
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
        for p in walk_all({".json"}, MAX_PAIR_FILE):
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
    p = cur().repo / "labelstudio" / "corrected" / "changes.csv"
    if not p.exists():
        return {}

    def build():
        out: dict[str, list[dict]] = {}
        for r in read_csv(p):
            out.setdefault(r.get("pair_id", ""), []).append(r)
        return out
    return CACHE.get("corrections", [p], build)


def run_dirs() -> list[Path]:
    base = cur().repo / "llm_labelling" / "results"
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
        res = subprocess.run(["git", "-C", str(cur().repo), "log", "-15", "--date=short",
                              "--pretty=format:%h\t%ad\t%an\t%s"], capture_output=True, text=True, timeout=5)
        for line in res.stdout.splitlines():
            h, d, a, s = (line.split("\t", 3) + ["", "", "", ""])[:4]
            git.append({"hash": h, "date": d, "author": a, "subject": s})
    except Exception:
        pass

    areas = []
    for d in sorted(p for p in cur().repo.iterdir() if p.is_dir() and p.name not in SKIP_DIRS and not p.name.startswith(".")):
        readme = d / "README.md"
        areas.append({"name": d.name, "path": rel(d), "readme": rel(readme) if readme.exists() else None,
                      "title": md_title(readme) if readme.exists() else d.name,
                      "summary": first_paragraph(readme) if readme.exists() else ""})

    recent = sorted(walk_all({".md"}), key=lambda p: p.stat().st_mtime, reverse=True)[:10]
    meetings = sorted((cur().repo / "docs" / "meetings").glob("*.md"), reverse=True) if (cur().repo / "docs" / "meetings").exists() else []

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
    ml_sum = ml_dataset_summary()
    if ml_sum:
        for k in ("total_labelled", "t3_relationships", "t3_equivalent_total", "batch_breakdown"):
            if k in ml_sum:
                stats[k] = ml_sum[k]
        if "clone_types" in ml_sum:
            stats["all_clone_types"] = ml_sum["clone_types"]
        if "split" in ml_sum:
            stats["ml_split"] = ml_sum["split"]
    ml_res_dir = cur().repo / "docs" / "ml" / "results"
    ml_results = ([{"path": rel(p), "title": md_title(p)}
                   for p in sorted(ml_res_dir.glob("*.md"), reverse=True) if p.name != "README.md"]
                  if ml_res_dir.exists() else [])
    return {"project": md_title(cur().repo / "README.md"), "intro": first_paragraph(cur().repo / "README.md"),
            "root": str(cur().root), "repo": "" if cur().repo == cur().root else rel(cur().repo), "areas": areas, "git": git, "stats": stats,
            "recent": [{"path": rel(p), "title": md_title(p), "mtime": p.stat().st_mtime} for p in recent],
            "meetings": [{"path": rel(p), "title": md_title(p), "summary": first_paragraph(p)} for p in meetings],
            "ml_results": ml_results}


def count(rows, key):
    c: dict[str, int] = {}
    for r in rows:
        c[r[key] or "(empty)"] = c.get(r[key] or "(empty)", 0) + 1
    return c


def api_docs(q):
    out = []
    for p in walk_all({".md"}):
        r = rel(p)
        out.append({"path": r, "title": md_title(p), "mtime": p.stat().st_mtime, "size": p.stat().st_size})
    return {"docs": out}


def api_tree(q):
    p = safe_path(q.get("path", ""))
    if not p or not p.is_dir():
        return None
    at_root = p == cur().root
    entries = []
    if at_root:  # mounted folders show up as top-level folders
        for name, base in cur().mounts.items():
            if base.is_dir():
                entries.append({"name": name, "path": name, "dir": True, "size": None, "mtime": base.stat().st_mtime,
                                "children": sum(1 for _ in base.iterdir()), "mount": str(base)})
    for c in sorted(p.iterdir(), key=lambda c: (not c.is_dir(), c.name.lower())):
        if c.name in SKIP_DIRS or c.name == ".DS_Store" or (c.is_dir() and c.name.startswith(".")) \
                or is_secret(Path(c.name)) or (at_root and c.name in cur().mounts):
            continue
        try:
            st = c.stat()
        except OSError:
            continue
        entries.append({"name": c.name, "path": rel(c), "dir": c.is_dir(), "size": st.st_size if c.is_file() else None,
                        "mtime": st.st_mtime,
                        "children": sum(1 for _ in c.iterdir()) if c.is_dir() else None})
    readme = p / "README.md"
    return {"path": "" if at_root else rel(p), "entries": entries,
            "readme": readme.read_text(encoding="utf-8", errors="replace") if readme.exists() else None,
            "readme_path": rel(readme) if readme.exists() else None}


def api_file(q):
    p = safe_path(q.get("path", ""))
    if not p or not p.is_file():
        return None
    size = p.stat().st_size
    out = {"path": rel(p), "size": size, "mtime": p.stat().st_mtime, "ext": p.suffix.lower(), "truncated": False}
    if p.suffix.lower() in BINARY_EXT:  # no need to read big PDFs just to find out
        out["binary"] = True
        return out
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


# ---------------------------------------------------------------- PDF extraction & slide RAG
def clean_pdf_string(raw_bytes: bytes) -> str:
    """Unescape PDF literal strings, octal escapes, and common TeX ligatures."""
    def oct_repl(m):
        try:
            return chr(int(m.group(1), 8)).encode("latin1", "ignore")
        except Exception:
            return b""
    b = re.sub(rb"\\([0-7]{1,3})", oct_repl, raw_bytes)
    b = b.replace(rb"\(", b"(").replace(rb"\)", b")").replace(rb"\\", b"\\")
    s = b.decode("latin1", errors="replace")
    return s.replace("\x0c", "fi").replace("\x0e", "ffi").replace("\x0f", "fl").replace("\x10", "ff")


def extract_pdf_pages(pdf_path: Path) -> list[dict]:
    """Pure standard-library PDF page text extractor supporting direct objects, ObjStm, and Flate streams."""
    try:
        data = pdf_path.read_bytes()
    except Exception:
        return []

    n = len(data)
    content_streams: dict[int, bytes] = {}
    obj_streams: list[bytes] = []

    idx = 0
    while True:
        s_idx = data.find(b"stream", idx)
        if s_idx == -1:
            break
        nl = s_idx + 6
        if nl < n and data[nl:nl+1] == b"\r":
            nl += 1
        if nl < n and data[nl:nl+1] == b"\n":
            nl += 1
        e_idx = data.find(b"endstream", nl)
        if e_idx == -1:
            break

        stream_bytes = data[nl:e_idx]
        if stream_bytes.endswith(b"\r\n"):
            stream_bytes = stream_bytes[:-2]
        elif stream_bytes.endswith(b"\n") or stream_bytes.endswith(b"\r"):
            stream_bytes = stream_bytes[:-1]

        look_back = max(0, s_idx - 300)
        chunk = data[look_back:s_idx]
        m = re.findall(rb"(\d+)\s+\d+\s+obj", chunk)
        obj_id = int(m[-1]) if m else 0

        if b"/ObjStm" in chunk:
            try:
                obj_streams.append(zlib.decompress(stream_bytes))
            except Exception:
                pass
        else:
            try:
                decomp = zlib.decompress(stream_bytes)
            except Exception:
                decomp = stream_bytes
            if obj_id:
                content_streams[obj_id] = decomp

        idx = e_idx + 9

    page_dicts: list[bytes] = []

    def find_pages_in_bytes(buf: bytes):
        pos = 0
        while True:
            p_idx = buf.find(b"/Type", pos)
            if p_idx == -1:
                break
            sub = buf[p_idx:p_idx+20]
            if (b"/Type/Page" in sub or b"/Type /Page" in sub) and not re.match(rb"/Type\s*/Pages\b", sub):
                start = buf.rfind(b"<<", max(0, p_idx - 500), p_idx)
                end = buf.find(b">>", p_idx, p_idx + 600)
                if start != -1 and end != -1:
                    page_dicts.append(buf[start:end+2])
            pos = p_idx + 5

    for decomp in obj_streams:
        find_pages_in_bytes(decomp)
    if not page_dicts:
        find_pages_in_bytes(data)

    pages_text: list[dict] = []
    for i, pdict in enumerate(page_dicts, 1):
        cm = re.search(rb"/Contents\s+(\d+)\s+0\s+R", pdict)
        c_ids: list[int] = []
        if cm:
            c_ids.append(int(cm.group(1)))
        else:
            arr_m = re.search(rb"/Contents\s*\[(.*?)\]", pdict)
            if arr_m:
                c_ids.extend([int(x) for x in re.findall(rb"(\d+)\s+0\s+R", arr_m.group(1))])

        page_chunks: list[str] = []
        for cid in c_ids:
            st = content_streams.get(cid, b"")
            for tj in re.finditer(rb"\((.*?)\)\s*Tj", st):
                page_chunks.append(clean_pdf_string(tj.group(1)))
            for tj_arr in re.finditer(rb"\[(.*?)\]\s*TJ", st):
                inner_strs = re.findall(rb"\((.*?)\)", tj_arr.group(1))
                page_chunks.append("".join(clean_pdf_string(s) for s in inner_strs))

        full_page = " ".join(page_chunks).strip()
        full_page = re.sub(r"\s+", " ", full_page)
        if full_page:
            pages_text.append({"page": i, "text": full_page})

    return pages_text


def get_pdf_pages(pdf_path: Path) -> list[dict]:
    """Retrieve extracted PDF pages, cached by file mtime."""
    if not pdf_path.is_file():
        return []
    return CACHE.get(("pdf_pages", str(pdf_path)), [pdf_path], lambda: extract_pdf_pages(pdf_path))


def find_relevant_slide_excerpts(query: str, context: dict | None = None, limit: int = 3) -> list[dict]:
    """Find top matching course slide excerpts based on user question and exercise context."""
    if cur().type != "course":
        return []

    query_text = (query or "").lower()
    task_text = ((context or {}).get("task_text") or "").lower()
    task_title = ((context or {}).get("task_title") or "").lower()
    topic_title = ((context or {}).get("topic_title") or "").lower()
    user_reasoning = ((context or {}).get("user_reasoning") or "").lower()
    combined_query = f"{query_text} {task_title} {task_text[:200]} {topic_title} {user_reasoning[:150]}"

    stopwords = {"the", "is", "at", "which", "on", "and", "a", "an", "in", "to", "for", "with", "that", "this", "it",
                 "as", "by", "from", "or", "what", "how", "why", "can", "you", "my", "me", "we", "be", "are", "do", "does", "if"}
    words = re.findall(r"\b[a-zA-Z]{3,}\b", combined_query)
    keywords = [w for w in set(words) if w not in stopwords]
    if not keywords:
        return []

    target_lecture = None
    if context and context.get("source_path"):
        target_lecture = Path(context["source_path"]).name.lower()

    candidates = []
    for p in walk_all({".pdf"}, 100_000_000):
        p_name_lower = p.name.lower()
        is_lecture = "lecture" in p_name_lower or "slide" in p_name_lower
        is_sheet = "sheet" in p_name_lower or "sol" in p_name_lower

        file_weight = 2.0 if is_lecture else (1.2 if is_sheet else 1.0)
        if target_lecture and target_lecture in p_name_lower:
            file_weight *= 3.0

        pages = get_pdf_pages(p)
        for item in pages:
            page_num = item["page"]
            txt = item["text"]
            txt_lower = txt.lower()

            matched_words = [kw for kw in keywords if kw in txt_lower]
            if matched_words:
                score = sum(1.0 + min(3, txt_lower.count(kw)) * 0.5 for kw in matched_words) * file_weight
                if len(matched_words) >= 2:
                    score *= 1.5
                if task_title and task_title in txt_lower:
                    score += 5.0

                if score >= 2.0:
                    best_kw = matched_words[0]
                    m_pos = txt_lower.find(best_kw)
                    s_start = max(0, m_pos - 80)
                    s_end = min(len(txt), m_pos + 200)
                    snippet = ("..." if s_start > 0 else "") + txt[s_start:s_end].strip() + ("..." if s_end < len(txt) else "")
                    candidates.append({
                        "file": p.name,
                        "path": rel(p),
                        "page": page_num,
                        "score": score,
                        "snippet": snippet,
                        "matched_keywords": matched_words[:4]
                    })

    candidates.sort(key=lambda x: -x["score"])
    unique_results = []
    seen_per_file: dict[str, int] = {}
    for c in candidates:
        fn = c["file"]
        if seen_per_file.get(fn, 0) < 2:
            seen_per_file[fn] = seen_per_file.get(fn, 0) + 1
            unique_results.append(c)
        if len(unique_results) >= limit:
            break

    return unique_results


def api_slide_context(q: dict) -> dict:
    """API endpoint to query relevant course slide excerpts."""
    query = q.get("q") or ""
    context = {"task_id": q.get("task_id") or "", "task_title": q.get("task_title") or ""}
    excerpts = find_relevant_slide_excerpts(query, context, limit=5)
    return {"grounding": excerpts}


def api_search(q):
    term = (q.get("q") or "").strip()
    if len(term) < 2:
        return {"results": []}
    rx = re.compile(re.escape(term), re.I)
    scope = q.get("scope") or "docs"
    exts = {".md"} if scope != "all" else {".md", ".py", ".txt", ".csv", ".xml", ".sh", ".toml"}
    results = []

    # 1. Search markdown docs and exercises (unless scope is 'slides')
    if scope != "slides":
        ex_files = exercise_topics() if cur().type == "course" else {}
        for p in walk_all(exts, 3_000_000):
            r = rel(p)
            if r in ex_files:  # search the tasks only, so a search never shows a hint or a solution
                for ex in (exercise_file(r) or {}).get("exercises", []):
                    hay = f"{ex['title']}\n{ex['task']}"
                    n = len(rx.findall(hay))
                    if n:
                        line = next((l for l in hay.splitlines() if rx.search(l)), ex["title"])
                        results.append({"path": r, "title": f"Exercise {ex['num']}: {ex['title']}", "count": n,
                                        "practice": {"topic": ex_files[r], "num": ex["num"]},
                                        "hits": [{"line": ex["num"], "text": line.strip()[:240]}]})
                continue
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

    # 2. Search PDF slides and materials (for course modules, or when scope is docs, slides, or all)
    if scope in ("docs", "slides", "all", "materials"):
        for p in walk_all({".pdf"}, 100_000_000):
            r = rel(p)
            pages = get_pdf_pages(p)
            for item in pages:
                page_num = item["page"]
                txt = item["text"]
                n = len(rx.findall(txt))
                if n:
                    m = rx.search(txt)
                    start = max(0, m.start() - 50)
                    end = min(len(txt), m.end() + 100)
                    snippet = ("..." if start > 0 else "") + txt[start:end].strip() + ("..." if end < len(txt) else "")
                    results.append({
                        "path": r,
                        "title": f"{p.name} (page {page_num})",
                        "page": page_num,
                        "kind": "pdf",
                        "count": n,
                        "hits": [{"line": f"p. {page_num}", "text": snippet[:240]}]
                    })
                    if len(results) >= 120:
                        break
            if len(results) >= 120:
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
    exp = cur().repo / "docs" / "experiments"
    reports = [{"path": rel(p), "title": md_title(p)} for p in sorted(exp.glob("*.md"), reverse=True)] if exp.exists() else []
    ml_docs = []
    ml_res_dir = cur().repo / "docs" / "ml" / "results"
    if ml_res_dir.exists():
        for p in sorted(ml_res_dir.glob("*.md"), reverse=True):
            ml_docs.append({"path": rel(p), "title": md_title(p), "group": "results"})
    for sub, grp in (("docs/ml.md", "overview"), ("docs/ml/ideas.md", "notes"),
                     ("docs/ml/models_research.md", "notes"), ("ml/README.md", "code")):
        p = cur().repo / sub
        if p.exists():
            ml_docs.append({"path": rel(p), "title": md_title(p), "group": grp})
    ml_sum = ml_dataset_summary()
    return {"runs": runs, "reports": reports, "ml_docs": ml_docs,
            "ml_split": ml_sum.get("split"), "ml_total": ml_sum.get("total_labelled")}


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
    base = cur().repo / "reports"
    out = {"registry": None, "batches": [], "dashboards": [], "policies": [], "t3_roles": []}
    for reg in sorted(base.glob("*/batch_registry.json")):
        try:
            j = json.loads(reg.read_text(encoding="utf-8"))
            out["registry"] = {"path": rel(reg), "summary": {k: (v if not isinstance(v, (list, dict)) else f"{len(v)} entries") for k, v in j.items()}}
        except Exception:
            pass
    for kind, pattern in (("batch", "*/batches/*"), ("proposal", "*/proposals/*")):
        for b in sorted(base.glob(pattern)):
            if not b.is_dir():
                continue
            item = {
                "name": b.name,
                "kind": kind,
                "pipeline": b.parent.parent.name,
                "superseded": ".superseded" in b.name,
                "path": rel(b),
                "files": sorted(c.name for c in b.iterdir()),
            }
            for k in ("selection_summary", "verification", "sampling_policy"):
                f = b / f"{k}.json"
                if f.exists():
                    try:
                        item[k] = json.loads(f.read_text(encoding="utf-8"))
                    except Exception:
                        pass
            out["batches"].append(item)
    for f in sorted(base.glob("*/t3_roles*/summary.json")):
        try:
            out["t3_roles"].append({
                "pipeline": f.parent.parent.name,
                "name": f.parent.name,
                "path": rel(f),
                "superseded": "superseded" in f.parent.name,
                "data": json.loads(f.read_text(encoding="utf-8")),
            })
        except Exception:
            pass
    for d in sorted(base.glob("*/dashboards/*/index.html")):
        out["dashboards"].append({"name": d.parent.name, "path": rel(d)})
    for f in sorted(base.glob("*/policies/*.json")):
        out["policies"].append({"name": f.stem, "path": rel(f)})
    out["derived_stats"] = derived_stats()
    out["ml_summary"] = ml_dataset_summary()
    story_candidates = {
        "design": "docs/pairing/design.md",
        "history": "docs/pairing/research_history.md",
        "workflow": "docs/pairing/workflow.md",
        "batch_t3_001": "docs/experiments/2026-11-19_batch_t3_001_report.md",
        "batch_t3_002": "docs/experiments/2026-11-19_batch_t3_002_report.md",
        "batch_t3_003": "docs/experiments/2026-11-24_t3_equivalent_roles.md",
        "batch_1_1_0": "docs/experiments/2026-11-25_batch_1.1.0_report.md",
        "batch_1_2_0": "docs/experiments/2026-11-27_batch_1.2.0_report.md",
        "behaviour_pilot": "docs/experiments/2026-11-20_behaviour_pilot.md",
        "ml_results": "docs/ml/results/README.md",
        "ml_dataset": "labelstudio/ml_dataset/README.md",
    }
    story_docs = {}
    for k, sub in story_candidates.items():
        p = cur().repo / sub
        if p.exists():
            story_docs[k] = rel(p)
    meetings_dir = cur().repo / "docs" / "meetings"
    if meetings_dir.exists():
        weekly = sorted(meetings_dir.glob("*_weekly.md"), reverse=True)
        if weekly:
            story_docs["latest_weekly"] = rel(weekly[0])
    out["story_docs"] = story_docs
    return out


def ml_dataset_summary() -> dict:
    """Aggregate labelled-pair counts, batch progression, and ML split metadata if present."""
    repo = cur().repo
    ml_dir = repo / "labelstudio" / "ml_dataset"
    split_file = ml_dir / "split.json"
    all_file = ml_dir / "all_labelled.json"
    corr_dir = repo / "labelstudio" / "corrected"
    fallback_2002 = repo / "labelstudio" / "data" / "annotations_2002.json"

    watch_paths = [p for p in (split_file, all_file, fallback_2002) if p.exists()]
    if not all_file.exists() and corr_dir.exists():
        watch_paths.extend(sorted(corr_dir.glob("annotations_*.json")))
    if not watch_paths:
        return {}

    def build():
        out: dict = {}
        if split_file.exists():
            try:
                out["split"] = json.loads(split_file.read_text(encoding="utf-8"))
            except Exception:
                pass

        rows_with_set: list[tuple[str, dict]] = []
        if all_file.exists():
            try:
                for r in load_dataset(all_file):
                    rows_with_set.append((str(r["_rec"].get("set") or "unknown"), r))
            except Exception:
                pass
        else:
            files = sorted(corr_dir.glob("annotations_*.json")) if corr_dir.exists() else []
            if not files and fallback_2002.exists():
                files = [fallback_2002]
            seen_ids: set[str] = set()
            # Load newer/specific batches before 2002 baseline if deduplicating
            ordered = [f for f in files if "2002" not in f.name] + [f for f in files if "2002" in f.name]
            for f in ordered:
                try:
                    for r in load_dataset(f):
                        pid = r["pair_id"]
                        if pid and pid in seen_ids:
                            continue
                        if pid:
                            seen_ids.add(pid)
                        rows_with_set.append((f.stem, r))
                except Exception:
                    pass

        if not rows_with_set:
            return out

        rows = [r for _, r in rows_with_set]
        t3_rows = [r for r in rows if r["clone_type"] == "T3"]
        t3_eq_total = sum(1 for r in t3_rows if r["relationship"] == "Functionally Equivalent")

        grouped: dict[str, list[dict]] = {}
        for sname, r in rows_with_set:
            grouped.setdefault(sname, []).append(r)

        chrono = [
            "annotations_2002",
            "annotations_2002_corrected",
            "annotations_1000_batch_t3_001",
            "annotations_300_batch_1.1.0",
            "annotations_1000_batch_1.2.0",
        ]
        order_keys = [k for k in chrono if k in grouped] + sorted(k for k in grouped if k not in chrono)
        breakdown = []
        for sname in order_keys:
            items = grouped[sname]
            n_total = len(items)
            n_t3 = sum(1 for r in items if r["clone_type"] == "T3")
            n_eq = sum(1 for r in items if r["clone_type"] == "T3" and r["relationship"] == "Functionally Equivalent")
            breakdown.append({
                "set": sname,
                "total": n_total,
                "t3": n_t3,
                "t3_eq": n_eq,
                "t3_eq_of_total": round(n_eq / n_total, 4) if n_total else 0.0,
                "t3_eq_of_t3": round(n_eq / n_t3, 4) if n_t3 else 0.0,
            })

        out.update({
            "total_labelled": len(rows),
            "clone_types": count(rows, "clone_type"),
            "t3_relationships": count(t3_rows, "relationship"),
            "t3_equivalent_total": t3_eq_total,
            "batch_breakdown": breakdown,
        })
        return out

    return CACHE.get("ml_dataset_summary", watch_paths, build)


def derived_stats() -> list[dict]:
    """stats.json files inside any `derived/` folder (candidate generation output)."""
    def build():
        out = []
        for f in walk_all({".json"}, 5_000_000):
            if f.name == "stats.json" and "derived" in rel(f).split("/"):
                try:
                    out.append({"path": rel(f), "data": json.loads(f.read_text())})
                except Exception:
                    pass
        return out
    return CACHE.get(("derived", int(time.time() // 60)), [], build)


# ---------------------------------------------------------------- course modules
COURSE_FILE = "course.json"
TOPIC_STATUS = ("todo", "active", "done")
KIND_ORDER = ["lecture", "sheet", "solution", "tutorial", "exam", "other"]
KIND_RULES = [
    ("solution", re.compile(r"(^|[_\-\s])(sol|solution|solutions|loesung|lösung)([_\-\s.]|$)", re.I)),
    ("exam", re.compile(r"exam|klausur|pr(ü|ue)fung", re.I)),
    ("lecture", re.compile(r"lecture|vorlesung|slides|folien", re.I)),
    ("tutorial", re.compile(r"tutorial|tutorium|session", re.I)),
    ("sheet", re.compile(r"sheet|blatt|exercise|[uü]e?bung", re.I)),
]

# Exercise files: "## 1.2 Title", meta lines ("Source:", "Type:", "Level:", "Points:"), the task,
# then "### Hint 1", "### Hint 2", "### Solution" and optional "### Exam trap" (see README).
EX_META_RE = re.compile(r"^(Source|Type|Level|Points|Time|Related):\s*(.+?)\s*$", re.I)
MD_LINKS_RE = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
EX_REF_RE = re.compile(r"^#(\d+(?:\.\d+)+)$")
MD_LINK_RE = re.compile(r"^\[([^\]]+)\]\(([^)\s]+)\)$")
EX_HEAD_RE = re.compile(r"^(\d+(?:\.\d+)*)\s+(.*)$")


def classify_material(p: Path) -> tuple[str, int | None, str]:
    """Kind, number and title of a course PDF, guessed from its file name (lecture03.pdf → lecture 3)."""
    stem = p.stem
    kind = next((k for k, rx in KIND_RULES if rx.search(stem)), "other")
    m = re.search(r"\d+", stem)
    num = int(m.group()) if m and kind in ("lecture", "sheet", "solution") else None
    if kind == "lecture" and num is not None:
        title = f"Lecture {num}"
    elif kind == "sheet" and num is not None:
        title = f"Sheet {num}"
    elif kind == "solution" and num is not None:
        title = f"Sheet {num} solution"
    else:
        title = re.sub(r"[_]+", " ", stem).strip()
    return kind, num, title


def course_config() -> tuple[dict, str | None]:
    """course.json of the current module (optional): title, topics, material overrides."""
    p = cur().root / COURSE_FILE
    if not p.exists():
        return {}, None

    def build():
        try:
            j = json.loads(p.read_text(encoding="utf-8"))
            return (j, None) if isinstance(j, dict) else ({}, f"{COURSE_FILE} must hold a JSON object")
        except Exception as e:  # noqa: BLE001
            return {}, f"{COURSE_FILE} could not be read: {e}"
    return CACHE.get("course.json", [p], build)


def course_progress(topics: list[dict]) -> dict:
    c = {s: 0 for s in TOPIC_STATUS}
    for t in topics:
        c[t.get("status") if t.get("status") in TOPIC_STATUS else "todo"] += 1
    return c | {"total": len(topics)}


def link_info(path: str | None) -> dict | None:
    if not path:
        return None
    p = safe_path(path)
    return {"path": path, "exists": bool(p and p.is_file())}


def note_link(path: str) -> dict:
    p = safe_path(path)
    ok = bool(p and p.is_file())
    return {"path": path, "exists": ok, "title": md_title(p) if ok else Path(path).stem}


def resolve_link(href: str, from_file: str) -> dict:
    """A Markdown link target relative to `from_file`, as a module path plus optional PDF page."""
    target, _, frag = href.partition("#")
    if re.match(r"^[a-z]+:", target):
        return {"url": href}
    path = posixpath.normpath(posixpath.join(posixpath.dirname(from_file), unquote(target)))
    page = re.match(r"^page=(\d+)$", frag or "")
    return {"path": path, "page": int(page.group(1)) if page else None, "anchor": None if page or not frag else frag,
            "exists": bool((p := safe_path(path)) and p.is_file())}


def related_link(label: str, href: str, from_file: str) -> dict:
    """A "Related:" link: another exercise (#2.1), a note or a PDF page."""
    m = EX_REF_RE.match(href)
    if m:
        return {"label": label, "exercise": m.group(1), "topic": m.group(1).split(".")[0]}
    return {"label": label, **resolve_link(href, from_file)}


def parse_exercises(text: str, path: str) -> dict:
    """Split an exercise file into intro and exercises with meta, task text and hint/solution sections."""
    lines = text.splitlines()
    title, intro, exercises, cur_ex, cur_sec = "", [], [], None, None
    in_code = False
    for line in lines:
        if line.lstrip().startswith(("```", "~~~")):
            in_code = not in_code
        if in_code or line.lstrip().startswith(("```", "~~~")):  # headings inside code blocks are code
            (cur_sec["md"] if cur_sec is not None else cur_ex["task"] if cur_ex is not None else intro).append(line)
            continue
        if line.startswith("# ") and not title and cur_ex is None:
            title = line[2:].strip()
        elif line.startswith("## "):
            head = line[3:].strip()
            m = EX_HEAD_RE.match(head)
            cur_ex = {"num": m.group(1) if m else str(len(exercises) + 1), "title": m.group(2) if m else head,
                      "meta": {}, "task": [], "sections": []}
            cur_sec = None
            exercises.append(cur_ex)
        elif cur_ex is None:
            intro.append(line)
        elif line.startswith("### "):
            name = line[4:].strip()
            low = name.lower()
            kind = "hint" if low.startswith("hint") else "solution" if low.startswith("solution") else "extra"
            cur_sec = {"kind": kind, "title": name, "md": []}
            cur_ex["sections"].append(cur_sec)
        elif cur_sec is not None:
            cur_sec["md"].append(line)
        else:
            m = EX_META_RE.match(line)
            if m and not any(l.strip() for l in cur_ex["task"]):
                key, val = m.group(1).lower(), m.group(2)
                if key == "source":
                    lm = MD_LINK_RE.match(val)
                    cur_ex["meta"]["source"] = {"label": lm.group(1), **resolve_link(lm.group(2), path)} if lm else {"label": val}
                elif key == "related":
                    cur_ex.setdefault("related", []).extend(related_link(lbl, href, path) for lbl, href in MD_LINKS_RE.findall(val))
                else:
                    cur_ex["meta"][key] = val
            else:
                cur_ex["task"].append(line)
    for ex in exercises:
        ex.setdefault("related", [])
        ex["task"] = "\n".join(ex["task"]).strip()
        for s in ex["sections"]:
            s["md"] = "\n".join(s["md"]).strip()
        ex["has_solution"] = any(s["kind"] == "solution" for s in ex["sections"])
    return {"title": title, "intro": "\n".join(intro).strip(), "exercises": exercises}


def exercise_file(path: str) -> dict | None:
    p = safe_path(path)
    if not p or not p.is_file():
        return None
    return CACHE.get(("exercises", path), [p], lambda: parse_exercises(p.read_text(encoding="utf-8", errors="replace"), path))


def exercise_topics() -> dict[str, str]:
    """Exercise file path -> topic id, from course.json."""
    cfg, _ = course_config()
    return {t["exercises"]: str(t.get("id") or i) for i, t in enumerate(cfg.get("topics") or [], 1)
            if isinstance(t, dict) and isinstance(t.get("exercises"), str)}


def exercise_summary(path) -> dict | None:
    if not isinstance(path, str) or not path:
        return None
    parsed = exercise_file(path)
    if parsed is None:
        return {"path": path, "exists": False, "count": 0, "items": []}
    return {"path": path, "exists": True, "count": len(parsed["exercises"]),
            "items": [{"num": e["num"], "title": e["title"]} for e in parsed["exercises"]]}


def api_exercises(q):
    """The exercises of one topic (?topic=<id>) as parsed cards."""
    cfg, error = course_config()
    topic = next((t for i, t in enumerate(cfg.get("topics") or [], 1)
                  if isinstance(t, dict) and str(t.get("id") or i) == q.get("topic")), None)
    if topic is None:
        return None
    path = topic.get("exercises")
    out = {"topic": q.get("topic"), "path": path, "exists": False, "title": "", "intro": "", "exercises": []}
    if path:
        parsed = exercise_file(path)
        if parsed is not None:
            out |= parsed | {"exists": True}
    return out


def api_course(q):
    m = cur()
    cfg, error = course_config()
    overrides = cfg.get("materials") if isinstance(cfg.get("materials"), dict) else {}

    materials = []
    for p in walk_all({".pdf"}):
        r = rel(p)
        kind, num, title = classify_material(p)
        o = overrides.get(r) or overrides.get(p.name) or {}
        kind = o.get("kind", kind) if o.get("kind") in KIND_ORDER else kind
        st = p.stat()
        materials.append({"path": r, "name": p.name, "kind": kind, "num": o.get("num", num),
                          "title": o.get("title", title), "size": st.st_size, "mtime": st.st_mtime})
    materials.sort(key=lambda x: (KIND_ORDER.index(x["kind"]), x["num"] if x["num"] is not None else 9999, x["name"].lower()))

    topics = []
    for i, t in enumerate(cfg.get("topics") or [], 1):
        if not isinstance(t, dict):
            continue
        topics.append({
            "id": str(t.get("id") or i), "title": t.get("title") or f"Topic {i}",
            "status": t.get("status") if t.get("status") in TOPIC_STATUS else "todo",
            "goal": t.get("goal") or "", "focus": [str(x) for x in t.get("focus") or []],
            "lecture": link_info(t.get("lecture")),
            "tasks": [{"label": x.get("label") or x.get("path"), "page": x.get("page"), **(link_info(x.get("path")) or {})}
                      for x in t.get("tasks") or [] if isinstance(x, dict)],
            "notes": [note_link(n) for n in t.get("notes") or [] if isinstance(n, str)],
            "exercises": exercise_summary(t.get("exercises")),
        })

    notes = sorted(({"path": rel(p), "title": md_title(p), "mtime": p.stat().st_mtime} for p in walk_all({".md"})),
                   key=lambda n: n["path"])
    return {"module": m.info(), "title": cfg.get("title") or m.name, "subtitle": cfg.get("subtitle") or "",
            "exam_date": cfg.get("exam_date"), "course_file": COURSE_FILE if (m.root / COURSE_FILE).exists() else None,
            "error": error, "topics": topics, "progress": course_progress(topics),
            "materials": materials, "kinds": KIND_ORDER, "notes": notes}


def module_summary(m: Module) -> dict:
    """Short card text for the start page, cheap to compute for every module."""
    _ctx.module = m
    out = m.info()
    if not m.root.is_dir():
        out["error"] = f"Folder not found on this PC: {m.root}"
        out["missing"] = True
        return out
    try:
        if m.type == "course":
            cfg, _ = course_config()
            topics = [t for t in cfg.get("topics") or [] if isinstance(t, dict)]
            out |= {"title": cfg.get("title") or m.name, "subtitle": cfg.get("subtitle") or "",
                    "progress": course_progress(topics), "exam_date": cfg.get("exam_date")}
        else:
            readme = m.repo / "README.md"
            out |= {"title": md_title(readme) if readme.exists() else m.name,
                    "subtitle": first_paragraph(readme) if readme.exists() else ""}
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)
    return out


# ---------------------------------------------------------------- notes on files (the only thing the server writes)
NOTE_MAX = 500_000
FRONT_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n?", re.S)
BAD_NAME_CHARS = re.compile(r'[<>:"/\\|?*#^\[\]\x00-\x1f]')


def split_front(text: str) -> tuple[dict, str]:
    """YAML-ish front matter (key: value lines) and the body of a note."""
    m = FRONT_RE.match(text)
    if not m:
        return {}, text
    meta = {}
    for line in m.group(1).splitlines():
        k, _, v = line.partition(":")
        v = v.strip()
        if v.startswith('"'):
            try:
                v = json.loads(v)
            except ValueError:
                pass
        meta[k.strip()] = v
    return meta, text[m.end():]


def vault_of(folder: Path) -> Path | None:
    """The Obsidian vault (folder with a .obsidian directory) that contains `folder`."""
    for p in [folder, *folder.parents]:
        if (p / ".obsidian").is_dir():
            return p
    return None


def note_path(source: str) -> Path:
    """The note file for a module path: materials/lecture01.pdf -> <notes_dir>/lecture01.md.
    The mount name is dropped and sub folders are joined with " - "; if that name already belongs to
    another source, the file extension is added: "lecture01 (pdf).md"."""
    m = cur()
    parts = source.split("/")
    if parts[0] in m.mounts and len(parts) > 1:
        parts = parts[1:]
    stem = " - ".join(parts[:-1] + [Path(parts[-1]).stem])
    stem = BAD_NAME_CHARS.sub("-", stem).strip(" .") or "note"
    for name in (stem, f"{stem} ({Path(parts[-1]).suffix.lstrip('.') or 'file'})"):
        p = m.notes_dir / f"{name}.md"
        if not p.exists() or split_front(p.read_text(encoding="utf-8", errors="replace"))[0].get("source") == source:
            return p
    return m.notes_dir / f"{stem} ({abs(hash(source)) % 10000}).md"


def note_info(source: str, p: Path) -> dict:
    vault = vault_of(cur().notes_dir)
    out = {"enabled": True, "path": source, "file": str(p), "exists": p.exists(), "text": "", "mtime": None,
           "folder": str(cur().notes_dir), "vault": vault.name if vault else None, "obsidian": None}
    if vault:
        inner = p.relative_to(vault).with_suffix("").as_posix()
        out["obsidian"] = f"obsidian://open?vault={quote(vault.name, safe='')}&file={quote(inner, safe='')}"
    if p.exists():
        out["text"] = split_front(p.read_text(encoding="utf-8", errors="replace"))[1].lstrip("\n")
        out["mtime"] = p.stat().st_mtime
    return out


VIRTUAL_NOTE_SOURCES = {
    "study_notes.md": "Study Plan",
    "mock_exam_notes.md": "Mock Exam",
    "flashcards_notes.md": "Flashcards",
    "formulas_notes.md": "Formulas & Notation",
    "playground_notes.md": "Visual Playground",
    "practice_notes.md": "Practice",
}


def resolve_note_source(raw_path: str) -> str | None:
    p_str = (raw_path or "").strip()
    if p_str in VIRTUAL_NOTE_SOURCES:
        return p_str
    src = safe_path(p_str)
    if src and src.is_file():
        return rel(src)
    return None


def api_note(q):
    """The note for one file (?path=...)."""
    if not cur().notes_dir:
        return {"enabled": False}
    source = resolve_note_source(q.get("path", ""))
    if not source:
        return None
    return note_info(source, note_path(source))


def api_notes(q):
    """Module paths that have a note, for the little marks in file lists."""
    d = cur().notes_dir
    if not d or not d.is_dir():
        return {"enabled": bool(d), "sources": []}
    sources = []
    for p in sorted(d.glob("*.md")):
        meta, body = split_front(p.read_text(encoding="utf-8", errors="replace"))
        body = re.sub(r"\A\s*# Notes:[^\n]*\n?", "", body)  # the header alone is not a note
        if meta.get("source") and meta.get("module") == cur().id and body.strip():
            sources.append(meta["source"])
    return {"enabled": True, "sources": sources}


def get_progress_file() -> Path | None:
    m = cur()
    if m.root and m.root.is_dir():
        return m.root / "progress.json"
    if m.notes_dir and m.notes_dir.is_dir():
        return m.notes_dir / "progress.json"
    return None


def api_progress(q) -> dict:
    """Read progress and spaced repetition schedule."""
    pf = get_progress_file()
    if not pf or not pf.is_file():
        return {"solved": [], "reviews": {}, "flashcards": {}, "mistakes": {}, "mock_exams": [], "updated_at": None}
    try:
        data = json.loads(pf.read_text(encoding="utf-8"))
        return {
            "solved": data.get("solved") or [],
            "reviews": data.get("reviews") or {},
            "flashcards": data.get("flashcards") or {},
            "mistakes": data.get("mistakes") or {},
            "mock_exams": data.get("mock_exams") or [],
            "updated_at": data.get("updated_at")
        }
    except Exception:
        return {"solved": [], "reviews": {}, "flashcards": {}, "mistakes": {}, "mock_exams": [], "updated_at": None}


def save_progress(data: dict) -> tuple[int, dict]:
    """Save progress and spaced repetition reviews to progress.json with merge."""
    pf = get_progress_file()
    if not pf:
        m = cur()
        if m.root:
            pf = m.root / "progress.json"
        else:
            return 400, {"error": "No valid root directory for progress storage."}

    existing = {}
    if pf.is_file():
        try:
            existing = json.loads(pf.read_text(encoding="utf-8"))
        except Exception:
            existing = {}

    action = data.get("action", "save")
    unsolve_key = data.get("unsolve_key")

    merged_solved = set(existing.get("solved") or [])
    if action == "unsolve" and unsolve_key:
        merged_solved.discard(unsolve_key)
    else:
        merged_solved.update(data.get("solved") or [])

    merged_reviews = dict(existing.get("reviews") or {})
    incoming_reviews = data.get("reviews") or {}
    for k, v in incoming_reviews.items():
        if action == "unsolve" and k == unsolve_key:
            continue
        if action == "review" or k not in merged_reviews:
            merged_reviews[k] = v
        else:
            old_time = merged_reviews[k].get("last_reviewed") or ""
            new_time = v.get("last_reviewed") or ""
            if new_time >= old_time:
                merged_reviews[k] = v

    merged_flashcards = dict(existing.get("flashcards") or {})
    incoming_flashcards = data.get("flashcards") or {}
    for k, v in incoming_flashcards.items():
        merged_flashcards[k] = v

    merged_mistakes = dict(existing.get("mistakes") or {})
    incoming_mistakes = data.get("mistakes") or {}
    for k, v in incoming_mistakes.items():
        if v is None:
            merged_mistakes.pop(k, None)
        else:
            merged_mistakes[k] = v

    exams_by_id = {}
    for item in (existing.get("mock_exams") or []):
        if isinstance(item, dict) and item.get("id"):
            exams_by_id[item["id"]] = item
    for item in (data.get("mock_exams") or []):
        if isinstance(item, dict) and item.get("id"):
            eid = item["id"]
            old_item = exams_by_id.get(eid)
            if not old_item or (item.get("updated_at") or "") >= (old_item.get("updated_at") or ""):
                exams_by_id[eid] = item
    merged_exams = sorted(
        exams_by_id.values(),
        key=lambda x: x.get("submitted_at") or x.get("started_at") or "",
        reverse=True,
    )[:50]

    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    payload = {
        "version": 1,
        "module": cur().id,
        "updated_at": now_iso,
        "solved": sorted(list(merged_solved)),
        "reviews": merged_reviews,
        "flashcards": merged_flashcards,
        "mistakes": merged_mistakes,
        "mock_exams": merged_exams,
    }

    try:
        tmp = pf.with_name(pf.name + ".tmp")
        tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp.replace(pf)
        return 200, {"ok": True, **payload}
    except Exception as e:
        return 500, {"error": f"Failed to write progress.json: {e}"}


def save_note(data: dict) -> tuple[int, dict]:
    m = cur()
    if not m.notes_dir:
        return 400, {"error": "Notes are off for this module. Add \"notes_dir\" to it in config.json."}
    source = resolve_note_source(str(data.get("path") or ""))
    text = data.get("text")
    if not source or not isinstance(text, str):
        return 400, {"error": "The note needs the path of an existing file and its text."}
    if len(text) > NOTE_MAX:
        return 413, {"error": "The note is too long."}
    p = note_path(source)
    if p.resolve().parent != m.notes_dir.resolve():
        return 400, {"error": "Invalid note name."}
    base = data.get("base_mtime")
    if p.exists() and base is not None and abs(p.stat().st_mtime - float(base)) > 0.001:
        return 409, {"error": "This note was changed somewhere else (for example in Obsidian).", **note_info(source, p)}
    if not p.exists() and not text.strip():
        return 200, note_info(source, p)
    if not m.notes_dir.parent.is_dir():
        return 400, {"error": f"The folder {m.notes_dir.parent} does not exist. Check \"notes_dir\" in config.json."}
    m.notes_dir.mkdir(exist_ok=True)
    title = md_title_text(source)
    front = (f"---\nsource: {json.dumps(source)}\nmodule: {m.id}\n"
             f"updated: {time.strftime('%Y-%m-%dT%H:%M')}\ntags: [taskboard]\n---\n")
    body = text.strip("\n")
    content = front + (body if body.startswith("# ") else f"# Notes: {title}\n\n{body}" if body else f"# Notes: {title}\n") + "\n"
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(content, encoding="utf-8", newline="\n")
    os.replace(tmp, p)
    return 200, note_info(source, p)


def md_title_text(source: str) -> str:
    """A readable title for a note header: the material title from course.json, else the file name."""
    if source in VIRTUAL_NOTE_SOURCES:
        return VIRTUAL_NOTE_SOURCES[source]
    cfg, _ = course_config() if cur().type == "course" else ({}, None)
    o = (cfg.get("materials") or {}).get(source) if isinstance(cfg.get("materials"), dict) else None
    if isinstance(o, dict) and o.get("title"):
        return o["title"]
    if cur().type == "course":
        for i, t in enumerate(cfg.get("topics") or [], 1):
            if isinstance(t, dict):
                tid = str(t.get("id") or i)
                title = t.get("title") or f"Topic {i}"
                if t.get("exercises") == source:
                    return f"Topic {tid}: {title} (Practice)"
                if source in (t.get("notes") or []):
                    return f"Topic {tid}: {title}"
    return classify_material(Path(source))[2] if source.lower().endswith(".pdf") else Path(source).name


# ---------------------------------------------------------------- AI Assistant (Ollama Local)
def get_ollama_path() -> Path | None:
    appdata = os.environ.get("LOCALAPPDATA", "")
    if appdata:
        p = Path(appdata) / "Programs" / "Ollama" / "ollama.exe"
        if p.is_file():
            return p
    from shutil import which
    w = which("ollama")
    return Path(w) if w else None


def is_ollama_alive() -> bool:
    import urllib.request
    try:
        req = urllib.request.Request("http://127.0.0.1:11434/api/tags", headers={"User-Agent": "TaskDashboard"})
        with urllib.request.urlopen(req, timeout=1.0) as resp:
            return resp.status == 200
    except Exception:
        return False


def ensure_ollama_running() -> bool:
    if is_ollama_alive():
        return True
    exe = get_ollama_path()
    if not exe:
        return False
    try:
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        subprocess.Popen([str(exe), "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
        for _ in range(8):
            time.sleep(0.5)
            if is_ollama_alive():
                return True
    except Exception:
        pass
    return is_ollama_alive()


def api_assistant_status(q: dict) -> dict:
    import urllib.request
    alive = is_ollama_alive()
    if not alive and q.get("start") == "1":
        alive = ensure_ollama_running()
    models = []
    if alive:
        try:
            req = urllib.request.Request("http://127.0.0.1:11434/api/tags", headers={"User-Agent": "TaskDashboard"})
            with urllib.request.urlopen(req, timeout=2.0) as resp:
                data = json.loads(resp.read().decode())
                models = [m.get("name") for m in data.get("models", [])]
        except Exception:
            alive = False
    return {
        "available": alive,
        "models": models,
        "active_model": "qwen2.5:7b" if "qwen2.5:7b" in models else (models[0] if models else "qwen2.5:7b")
    }


def get_assistant_grounding(messages: list, context: dict | None) -> list[dict]:
    """Extract query and retrieve top matching course slide excerpts."""
    last_query = ""
    for m in reversed(messages):
        if m.get("role") == "user":
            last_query = m.get("content", "")
            break
    return find_relevant_slide_excerpts(last_query, context, limit=3)


def build_assistant_messages(messages: list, context: dict | None, grounding: list[dict] | None = None) -> list:
    sys_prompt = (
        "You are an encouraging, expert AI tutor for the university Machine Learning 1 (ML1) course.\n"
        "The student has little or no formal mathematical background. Follow these critical principles:\n"
        "1. Intuitive first: Explain the high-level intuition, analogy, and 'why it works' in plain English before giving mathematical formulas.\n"
        "2. Demystify symbols: Whenever presenting a formula, define what every symbol, matrix, vector, and index represents in simple terms.\n"
        "3. Explain key terms: Never assume terms like 'convex', 'concave', 'intractable', 'Lagrangian', 'KKT conditions', 'Bayes error', 'covariance', or 'loss function' are obvious—explain them intuitively.\n"
        "4. LaTeX Math: Format ALL mathematical notation using LaTeX: `$inline$` for inline math, and `$$display$$` on its own line for display equations.\n"
        "5. For multiple-choice exercises: Clearly contrast why the correct option is right and why each incorrect option is wrong or misleading.\n"
        "6. Thought process critique: When the student explains their reasoning or thought process, evaluate it constructively: pinpoint what they got right, gently identify any flawed assumptions or misconceptions, and show how an expert reasons through it.\n"
        "7. Structure: Use bolding, clear headings, and bullet points so the answer is easy to digest."
    )
    if context:
        sys_prompt += "\n\n=== CURRENT EXERCISE CONTEXT ==="
        if context.get("task_id") or context.get("task_title"):
            sys_prompt += f"\nExercise: {context.get('task_id', '')} - {context.get('task_title', '')}"
        if context.get("topic_title"):
            sys_prompt += f"\nTopic: {context.get('topic_title')}"
        if context.get("selected_option"):
            sys_prompt += f"\nStudent's Selected Option: {context['selected_option']}"
        if context.get("user_reasoning"):
            sys_prompt += f"\nStudent's Stated Reasoning / Explanation:\n{context['user_reasoning']}\n"
        if context.get("task_text"):
            sys_prompt += f"\n\nTask Description:\n{context['task_text'].strip()}"
        if context.get("task_solution"):
            sys_prompt += f"\n\nReference Solution / Explanation:\n{context['task_solution'].strip()}"
        if context.get("relevant_notes"):
            sys_prompt += f"\n\nRelevant Course Notes / Glossary:\n{context['relevant_notes'].strip()}"
        sys_prompt += "\n================================\n"

    if grounding:
        sys_prompt += "\n\n=== RELEVANT OFFICIAL COURSE SLIDE EXCERPTS ==="
        for exc in grounding:
            sys_prompt += f"\n[{exc['file']} - Slide/Page {exc['page']}]:\n\"{exc['snippet']}\"\n"
        sys_prompt += "\nGuidance: Follow the exact definitions, symbols, thresholds, and conventions used in these course slides wherever relevant.\n===============================================\n"

    full = [{"role": "system", "content": sys_prompt}]
    for m in messages:
        if m.get("role") in ("user", "assistant"):
            full.append({"role": m["role"], "content": m.get("content", "")})
    return full


def get_path_suggestions(home: Path) -> list[dict]:
    candidates = []
    for rel_p in ("Projects", "Documents", "Desktop", "Downloads"):
        p = home / rel_p
        if p.is_dir():
            candidates.append({"label": f"~/{rel_p}", "path": str(p), "type": "folder"})

    common_cloud = [
        ("Google Drive", Path("G:/My Drive")),
        ("Google Drive (Home)", home / "Google Drive"),
        ("OneDrive", home / "OneDrive"),
        ("OneDrive - Documents", home / "OneDrive" / "Documents"),
    ]
    for name, p in common_cloud:
        if p.exists() and p.is_dir():
            candidates.append({"label": name, "path": str(p), "type": "cloud"})

    if sys.platform == "win32":
        for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ":
            drive = Path(f"{letter}:/")
            if drive.exists():
                candidates.append({"label": f"Drive {letter}:", "path": f"{letter}:/", "type": "drive"})

    return candidates


def test_path(raw_path: str) -> dict:
    if not raw_path or not isinstance(raw_path, str):
        return {"error": "Path string is required."}
    p = expand(raw_path)
    exists = p.exists()
    is_dir = p.is_dir() if exists else False
    is_file = p.is_file() if exists else False
    parent_exists = p.parent.is_dir() if p.parent else False
    readable = False
    items_count = None
    if is_dir:
        try:
            readable = True
            items_count = len(list(p.iterdir()))
        except Exception:
            readable = False
    return {
        "raw": raw_path,
        "resolved": str(p),
        "exists": exists,
        "is_dir": is_dir,
        "is_file": is_file,
        "parent_exists": parent_exists,
        "readable": readable,
        "items_count": items_count
    }


def api_settings(q=None) -> dict:
    raw_cfg = {}
    if CONFIG.exists():
        try:
            raw_cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
        except Exception as e:
            raw_cfg = {"error": str(e)}

    import platform
    home = Path.home()
    system_info = {
        "os": platform.system(),
        "platform": platform.platform(),
        "home": str(home),
        "cwd": str(Path.cwd()),
        "user": os.environ.get("USERNAME") or os.environ.get("USER") or home.name,
        "hostname": platform.node(),
    }

    specs = raw_cfg.get("modules") if isinstance(raw_cfg.get("modules"), list) else []
    mods_status = []
    for s in specs:
        if not isinstance(s, dict):
            continue
        mid = str(s.get("id") or "")
        name = str(s.get("name") or mid)
        mtype = str(s.get("type", "project"))
        root = str(s.get("root", ""))
        root_p = expand(root) if root else None
        root_exists = bool(root_p and root_p.is_dir())

        mounts = s.get("mounts") or {}
        mount_details = {}
        for mk, mv in mounts.items():
            mp = expand(mv) if mv else None
            mount_details[mk] = {
                "raw": str(mv),
                "resolved": str(mp) if mp else "",
                "exists": bool(mp and mp.is_dir())
            }

        notes_dir = str(s.get("notes_dir") or "")
        np = expand(notes_dir) if notes_dir else None
        notes_exists = bool(np and np.is_dir())
        notes_parent_exists = bool(np and np.parent.is_dir())

        mods_status.append({
            "id": mid,
            "name": name,
            "type": mtype,
            "root": root,
            "resolved_root": str(root_p) if root_p else "",
            "root_exists": root_exists,
            "mounts": mount_details,
            "notes_dir": notes_dir,
            "resolved_notes_dir": str(np) if np else "",
            "notes_dir_exists": notes_exists,
            "notes_parent_exists": notes_parent_exists,
            "description": str(s.get("description", ""))
        })

    suggestions = get_path_suggestions(home)

    return {
        "port": raw_cfg.get("port", 8765),
        "config_path": str(CONFIG),
        "system": system_info,
        "modules": mods_status,
        "raw_config": raw_cfg,
        "suggestions": suggestions,
        "ollama_status": is_ollama_alive()
    }


def save_settings(data: dict) -> tuple[int, dict]:
    global MODULES
    if not isinstance(data, dict):
        return 400, {"error": "Expected a JSON object."}

    port = data.get("port", 8765)
    try:
        port = int(port)
        if not (1 <= port <= 65535):
            return 400, {"error": "Port must be an integer between 1 and 65535."}
    except (ValueError, TypeError):
        return 400, {"error": "Invalid port number."}

    modules_in = data.get("modules")
    if not isinstance(modules_in, list):
        return 400, {"error": "Field 'modules' must be a list."}

    clean_modules = []
    seen_ids = set()
    warnings = []

    for i, m in enumerate(modules_in, 1):
        if not isinstance(m, dict):
            return 400, {"error": f"Module #{i} must be a JSON object."}
        mid = str(m.get("id") or "").strip().lower()
        if not mid or not MODULE_ID_RE.match(mid) or mid in RESERVED_IDS:
            return 400, {"error": f"Module #{i}: invalid id '{mid}'. Use lowercase letters, numbers, '-' or '_'."}
        if mid in seen_ids:
            return 400, {"error": f"Module #{i}: duplicate id '{mid}'."}
        seen_ids.add(mid)

        name = str(m.get("name") or mid).strip()
        mtype = str(m.get("type") or "project").strip().lower()
        if mtype not in MODULE_TYPES:
            return 400, {"error": f"Module '{mid}': type must be 'course' or 'project'."}

        root = str(m.get("root") or "").strip()
        if not root:
            return 400, {"error": f"Module '{mid}': root path is required."}

        root_p = expand(root)
        if not root_p.is_dir():
            warnings.append(f"Module '{mid}': root folder not found on disk ({root_p})")

        mounts_in = m.get("mounts") or {}
        clean_mounts = {}
        if isinstance(mounts_in, dict):
            for mk, mv in mounts_in.items():
                mk_str = str(mk).strip()
                mv_str = str(mv).strip()
                if mk_str and mv_str:
                    if not re.match(r"^[\w.-]+$", mk_str):
                        return 400, {"error": f"Module '{mid}': invalid mount name '{mk_str}'."}
                    clean_mounts[mk_str] = mv_str
                    mp = expand(mv_str)
                    if not mp.is_dir():
                        warnings.append(f"Module '{mid}': mount '{mk_str}' folder not found ({mp})")

        notes_dir = str(m.get("notes_dir") or "").strip()
        if notes_dir:
            np = expand(notes_dir)
            if not np.parent.is_dir():
                warnings.append(f"Module '{mid}': notes parent folder not found ({np.parent})")

        mod_entry = {
            "id": mid,
            "name": name,
            "type": mtype,
            "root": root
        }
        if clean_mounts:
            mod_entry["mounts"] = clean_mounts
        if notes_dir:
            mod_entry["notes_dir"] = notes_dir
        if m.get("description"):
            mod_entry["description"] = str(m["description"]).strip()

        clean_modules.append(mod_entry)

    new_cfg = {
        "port": port,
        "modules": clean_modules
    }

    try:
        tmp_config = CONFIG.with_suffix(".tmp")
        tmp_config.write_text(json.dumps(new_cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp_config.replace(CONFIG)
    except Exception as e:
        return 500, {"error": f"Failed to write config.json: {e}"}

    try:
        MODULES = load_modules(new_cfg)
    except Exception as e:
        warnings.append(f"Modules reloaded with warning: {e}")

    return 200, {
        "ok": True,
        "message": "Settings saved successfully and applied live.",
        "warnings": warnings,
        "modules": [module_summary(m) for m in MODULES.values()]
    }


API = {"overview": api_overview, "docs": api_docs, "tree": api_tree, "file": api_file, "search": api_search,
       "datasets": api_datasets, "pairs": api_pairs, "pair": api_pair, "runs": api_runs,
       "run_pairs": api_run_pairs, "pairing": api_pairing, "course": api_course, "exercises": api_exercises,
       "note": api_note, "notes": api_notes, "assistant_status": api_assistant_status, "settings": api_settings,
       "progress": api_progress, "slide_context": api_slide_context}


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
        """URLs: /<module>/ (page), /<module>/api/<name>, /<module>/raw/<path>, /api/modules (start page).
        /api/<name> and /raw/<path> without a module go to the first module (older bookmarks)."""
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        try:
            if u.path == "/api/modules":
                return self.send_json({"modules": [module_summary(m) for m in MODULES.values()]})
            if u.path in ("/api/settings",) or u.path.endswith("/api/settings"):
                return self.send_json(api_settings(q))
            head, slash, sub = u.path.lstrip("/").partition("/")
            if head in MODULES:
                if not slash:  # /ml1 → /ml1/ so relative api/ and raw/ links resolve inside the module
                    self.send_response(HTTPStatus.MOVED_PERMANENTLY)
                    self.send_header("Location", f"/{head}/" + (f"?{u.query}" if u.query else ""))
                    self.end_headers()
                    return
                _ctx.module, path = MODULES[head], "/" + sub
            else:
                _ctx.module = next(iter(MODULES.values())) if MODULES else None
                path = u.path
            if path.startswith("/api/"):
                fn = API.get(path[5:])
                if not fn:
                    return self.send_json({"error": "unknown endpoint"}, 404)
                res = fn(q)
                return self.send_json(res) if res is not None else self.send_json({"error": "not found"}, 404)
            if path.startswith("/raw/"):
                p = safe_path(path[5:])
                if not p or not p.is_file():
                    return self.send_error(HTTPStatus.NOT_FOUND)
                return self.send_file(p)
            name = path.lstrip("/") or "index.html"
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

    def local_request_ok(self) -> bool:
        """Writes only from this site: the Host must be this server (no DNS rebinding), a sent Origin must match,
        and the custom header plus JSON body force a CORS preflight, which this server never grants."""
        port = self.server.server_address[1]
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if self.headers.get("Host", "") not in allowed:
            return False
        origin = self.headers.get("Origin")
        if origin and origin not in {f"http://{h}" for h in allowed}:
            return False
        return (self.headers.get("X-TaskDashboard") == "1"
                and self.headers.get("Content-Type", "").split(";")[0].strip() == "application/json")

    def do_POST(self):  # noqa: N802
        """POST /<module>/api/note or /<module>/api/assistant/chat, and global settings."""
        u = urlparse(self.path)
        try:
            if not self.local_request_ok():
                return self.send_json({"error": "forbidden"}, 403)

            clean_path = u.path.rstrip("/")
            if clean_path in ("/api/settings",) or clean_path.endswith("/api/settings"):
                length = int(self.headers.get("Content-Length") or 0)
                data = json.loads(self.rfile.read(length) or b"{}")
                status, res = save_settings(data if isinstance(data, dict) else {})
                return self.send_json(res, status)

            if clean_path in ("/api/settings/test_path",) or clean_path.endswith("/api/settings/test_path"):
                length = int(self.headers.get("Content-Length") or 0)
                data = json.loads(self.rfile.read(length) or b"{}")
                path_str = data.get("path") if isinstance(data, dict) else ""
                return self.send_json(test_path(path_str))

            head, _, sub = u.path.lstrip("/").partition("/")
            if head not in MODULES:
                return self.send_json({"error": "unknown module"}, 404)
            _ctx.module = MODULES[head]

            if sub == "api/note":
                length = int(self.headers.get("Content-Length") or 0)
                if length > NOTE_MAX + 20_000:
                    return self.send_json({"error": "The note is too long."}, 413)
                data = json.loads(self.rfile.read(length) or b"{}")
                status, res = save_note(data if isinstance(data, dict) else {})
                return self.send_json(res, status)
            elif sub == "api/assistant/chat":
                length = int(self.headers.get("Content-Length") or 0)
                data = json.loads(self.rfile.read(length) or b"{}")
                return self.stream_assistant_chat(data)
            elif sub == "api/progress":
                length = int(self.headers.get("Content-Length") or 0)
                data = json.loads(self.rfile.read(length) or b"{}")
                status, res = save_progress(data if isinstance(data, dict) else {})
                return self.send_json(res, status)
            return self.send_json({"error": "unknown endpoint"}, 404)
        except (ValueError, json.JSONDecodeError):
            return self.send_json({"error": "The request body must be JSON."}, 400)
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            return self.send_json({"error": str(e)}, 500)

    def stream_assistant_chat(self, data: dict):
        messages = data.get("messages") or []
        context = data.get("context") or {}
        model = data.get("model") or "qwen2.5:7b"

        if not is_ollama_alive():
            ensure_ollama_running()
            if not is_ollama_alive():
                return self.send_json({"error": "Ollama service is not running. Please start Ollama."}, 503)

        grounding = get_assistant_grounding(messages, context)
        full_messages = build_assistant_messages(messages, context, grounding=grounding)
        payload = json.dumps({
            "model": model,
            "messages": full_messages,
            "stream": True,
            "options": {"temperature": 0.4}
        }).encode("utf-8")

        import urllib.request
        req = urllib.request.Request("http://127.0.0.1:11434/api/chat", data=payload,
                                     headers={"Content-Type": "application/json", "User-Agent": "TaskDashboard"})
        try:
            resp = urllib.request.urlopen(req, timeout=120)
        except Exception as e:
            return self.send_json({"error": f"Failed to connect to local model: {e}"}, 502)

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        if grounding:
            grounding_data = [{"file": g["file"], "path": g["path"], "page": g["page"], "snippet": g["snippet"][:180]} for g in grounding]
            self.wfile.write(f"data: {json.dumps({'grounding': grounding_data})}\n\n".encode("utf-8"))
            self.wfile.flush()

        try:
            for line in resp:
                if not line:
                    continue
                try:
                    chunk = json.loads(line.decode("utf-8"))
                    delta = chunk.get("message", {}).get("content", "")
                    done = chunk.get("done", False)
                    if delta:
                        chunk_str = json.dumps({"delta": delta})
                        self.wfile.write(f"data: {chunk_str}\n\n".encode("utf-8"))
                        self.wfile.flush()
                    if done:
                        self.wfile.write(b"data: [DONE]\n\n")
                        self.wfile.flush()
                        break
                except Exception:
                    continue
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            resp.close()


def find_repo(root: Path) -> Path:
    """The git repo that holds the project's docs: root itself, or the first child repo with a README."""
    if not root.is_dir():
        return root
    if (root / ".git").exists():
        return root
    try:
        kids = sorted(c for c in root.iterdir() if c.is_dir() and (c / ".git").exists())
        return next((c for c in kids if (c / "README.md").exists()), kids[0] if kids else root)
    except Exception:
        return root


def slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9_-]+", "-", name.lower()).strip("-")[:32]
    return s if MODULE_ID_RE.match(s or "") and s not in RESERVED_IDS else "project"


def build_module(spec: dict, where: str) -> Module:
    """One module from a config entry; raises ValueError with a readable message."""
    root = spec.get("root")
    if not root:
        raise ValueError(f"{where}: \"root\" is missing")
    root_p = expand(root)
    if not root_p.is_dir():
        print(f"warning: {where}: root folder not found on disk: {root_p}", file=sys.stderr)
    mid = str(spec.get("id") or slug(root_p.name))
    if not MODULE_ID_RE.match(mid) or mid in RESERVED_IDS:
        raise ValueError(f"{where}: id \"{mid}\" must be lowercase letters, digits, - or _ (and not {sorted(RESERVED_IDS)})")
    mtype = spec.get("type", "project")
    if mtype not in MODULE_TYPES:
        raise ValueError(f"{where}: type \"{mtype}\" must be one of {MODULE_TYPES}")
    mounts = {}
    for name, folder in (spec.get("mounts") or {}).items():
        if not re.match(r"^[\w.-]+$", name):
            raise ValueError(f"{where}: mount name \"{name}\" must be a single folder name")
        p = expand(folder)
        mounts[name] = p
        if not p.is_dir():
            print(f"warning: {where}: mount \"{name}\" folder not found: {p}", file=sys.stderr)
    notes_dir = None
    if spec.get("notes_dir"):
        notes_dir = expand(spec["notes_dir"])
        if not notes_dir.parent.is_dir():
            print(f"warning: {where}: notes folder parent not found: {notes_dir.parent}", file=sys.stderr)
    return Module(mid, spec.get("name") or root_p.name, mtype, root_p,
                  repo=expand(spec["repo"]) if spec.get("repo") else None, mounts=mounts,
                  description=spec.get("description") or "", notes_dir=notes_dir)


def load_modules(cfg: dict, a=None) -> dict[str, Module]:
    if a and getattr(a, "root", None):  # command line wins: show just that folder
        specs = [{"root": a.root, "repo": a.repo, "type": a.type, "id": a.id}]
    elif isinstance(cfg.get("modules"), list):
        specs = cfg["modules"]
    elif cfg.get("root"):  # old single-project config
        specs = [{"root": cfg["root"], "repo": cfg.get("repo"), "type": "project"}]
    else:
        specs = []
    out: dict[str, Module] = {}
    for i, spec in enumerate(specs, 1):
        where = f"module {i}" + (f" ({spec.get('id')})" if isinstance(spec, dict) and spec.get("id") else "")
        try:
            if not isinstance(spec, dict):
                raise ValueError(f"{where}: must be a JSON object")
            m = build_module(spec, where)
            if m.id in out:
                raise ValueError(f"{where}: id \"{m.id}\" is used twice")
            out[m.id] = m
        except ValueError as e:
            print(f"warning: {e}; module skipped", file=sys.stderr)
    return out


def main():
    global MODULES
    cfg = {}
    if CONFIG.exists():
        try:
            cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
        except Exception as e:  # noqa: BLE001
            print(f"config.json ignored: {e}", file=sys.stderr)
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", type=int, default=int(os.environ.get("SITE_PORT", cfg.get("port", 8765))))
    ap.add_argument("--root", help="show only this folder (overrides the modules in config.json)")
    ap.add_argument("--repo", help="with --root: git repo inside the root (default: found automatically)")
    ap.add_argument("--type", default="project", choices=MODULE_TYPES, help="with --root: module type")
    ap.add_argument("--id", help="with --root: module id used in the URL (default: from the folder name)")
    a = ap.parse_args()
    MODULES = load_modules(cfg, a)
    if not MODULES:
        print(f"Notice: No modules configured or found. Open http://127.0.0.1:{a.port}/#/settings to configure your document paths.", file=sys.stderr)
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(f"TaskDashboard: http://127.0.0.1:{a.port}", flush=True)
    for m in MODULES.values():
        extra = "".join(f", {k} -> {v}" for k, v in m.mounts.items())
        print(f"  /{m.id}/  {m.name} ({m.type}): {m.root}{extra}", flush=True)
        if m.notes_dir:
            print(f"         notes -> {m.notes_dir}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")


if __name__ == "__main__":
    sys.exit(main())
