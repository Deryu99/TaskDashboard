/* TaskDashboard – local project site. Vanilla JS, hash routing. */
"use strict";

const $app = document.getElementById("app");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => (n == null ? "–" : Number(n).toLocaleString("en-US"));
const pct = (x, d = 1) => (x == null ? "–" : (x * 100).toFixed(d) + " %");
const bytes = (n) => n == null ? "" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(2) + " GB";
const ago = (t) => { const s = Date.now() / 1000 - t; if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago"; if (s < 86400) return Math.round(s / 3600) + " h ago"; if (s < 86400 * 30) return Math.round(s / 86400) + " d ago"; return new Date(t * 1000).toISOString().slice(0, 10); };
const enc = encodeURIComponent;
const cache = {};

async function api(name, params = {}, { fresh = false } = {}) {
  const qs = new URLSearchParams(params).toString();
  const key = name + "?" + qs;
  if (!fresh && cache[key]) return cache[key];
  const r = await fetch("/api/" + key);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || r.statusText);
  if (["docs", "overview", "runs", "pairing", "datasets"].includes(name)) cache[key] = j;
  return j;
}

/* ---------- small UI helpers ---------- */
function cloneBadge(ct) {
  if (!ct) return '<span class="badge">–</span>';
  const cls = ct === "Not clones" ? "b-NC" : "b-" + ct;
  return `<span class="badge ${cls}">${esc(ct)}</span>`;
}
const REL_SHORT = {
  "Functionally Equivalent": "Equivalent", "Functionally Related": "Related",
  "Left function has added functionality": "Left adds", "Right function has added functionality": "Right adds",
  "Similar code structure but different functionalities": "Different",
};
const relBadge = (r) => r ? `<span class="badge" title="${esc(r)}">${esc(REL_SHORT[r] || r)}</span>` : '<span class="muted">–</span>';
const CT_COLOR = { T1: "var(--t1)", T2: "var(--t2)", T3: "var(--t3)", T4: "var(--t4)", "Not clones": "var(--nc)" };

function bars(obj, { order, onClick, color } = {}) {
  let entries = Object.entries(obj || {});
  if (order) entries.sort((a, b) => (order.indexOf(a[0]) + 99 * (order.indexOf(a[0]) < 0)) - (order.indexOf(b[0]) + 99 * (order.indexOf(b[0]) < 0)));
  else entries.sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  return `<div class="bars">${entries.map(([k, v]) => `
    <div class="bar ${onClick ? "click" : ""}" ${onClick ? `data-v="${esc(k)}"` : ""}>
      <span class="lbl" title="${esc(k)}">${esc(REL_SHORT[k] || k)}</span>
      <span class="track"><span class="fill" style="width:${(v / max) * 100}%;background:${(color && color(k)) || CT_COLOR[k] || "var(--accent)"}"></span></span>
      <span class="num muted">${fmt(v)}</span></div>`).join("")}</div>`;
}

function mdLinkTarget(href, base) {
  if (!href || /^(https?:|mailto:|#)/.test(href)) return null;
  let [p, anchor] = href.split("#");
  const parts = (base ? base.split("/").slice(0, -1) : []);
  for (const seg of p.split("/")) {
    if (seg === "..") parts.pop(); else if (seg && seg !== ".") parts.push(seg);
  }
  const path = parts.join("/");
  return { path, anchor };
}

function renderMarkdown(text, basePath) {
  if (!window.marked) return `<pre>${esc(text)}</pre>`;
  const html = marked.parse(text, { gfm: true });
  const div = document.createElement("div");
  div.innerHTML = html;
  div.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href");
    if (/^https?:/.test(href)) { a.target = "_blank"; a.rel = "noopener"; return; }
    if (href.startsWith("#")) { a.dataset.anchor = href.slice(1); a.removeAttribute("href"); a.style.cursor = "pointer"; a.style.color = "var(--accent)"; return; }
    const t = mdLinkTarget(href, basePath);
    if (!t) return;
    const isMd = t.path.toLowerCase().endsWith(".md");
    const hasExt = /\.[a-z0-9]+$/i.test(t.path.split("/").pop());
    a.setAttribute("href", isMd ? `#/docs/${t.path}${t.anchor ? "?a=" + enc(t.anchor) : ""}` : `#/files/${t.path}`);
    if (!hasExt) a.setAttribute("href", `#/files/${t.path.replace(/\/$/, "")}`);
  });
  div.querySelectorAll("img[src]").forEach((img) => {
    const src = img.getAttribute("src");
    if (/^(https?:|data:)/.test(src)) return;
    const t = mdLinkTarget(src, basePath);
    if (t) img.src = "/raw/" + t.path;
  });
  div.querySelectorAll("h1,h2,h3,h4").forEach((h) => {
    h.id = h.textContent.trim().toLowerCase().replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-");
  });
  div.querySelectorAll("pre code").forEach((c) => {
    if (window.hljs) { try { hljs.highlightElement(c); } catch (e) { /* ignore */ } }
  });
  return div.innerHTML;
}

function wireAnchors(root) {
  root.querySelectorAll("a[data-anchor]").forEach((a) => a.addEventListener("click", () => {
    const el = document.getElementById(a.dataset.anchor);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
}

function highlightCode(code, ext) {
  const lang = { ".py": "python", ".json": "json", ".jsonl": "json", ".xml": "xml", ".html": "xml", ".sh": "bash", ".yml": "yaml", ".yaml": "yaml", ".toml": "ini", ".md": "markdown", ".sol": "solidity", ".ipynb": "json" }[ext];
  if (window.hljs && lang && hljs.getLanguage(lang) && code.length < 400000) {
    try { return hljs.highlight(code, { language: lang }).value; } catch (e) { /* fall through */ }
  }
  return esc(code);
}

function withLineNumbers(html) {
  return html.split("\n").map((l, i) => `<span class="ln">${i + 1}</span>${l}`).join("\n");
}

/* Solidity grammar for highlight.js (compact). */
if (window.hljs) {
  hljs.registerLanguage("solidity", (h) => ({
    keywords: {
      keyword: "function modifier event struct enum contract interface library is returns return if else for while do break continue emit require assert revert new delete using memory storage calldata public private internal external view pure payable virtual override constant immutable unchecked try catch mapping",
      type: "address bool string bytes byte int uint uint8 uint16 uint32 uint64 uint128 uint256 int256 bytes4 bytes32",
      literal: "true false wei ether gwei seconds minutes hours days",
      built_in: "msg block tx this super abi keccak256 sha256 ecrecover",
    },
    contains: [h.C_LINE_COMMENT_MODE, h.C_BLOCK_COMMENT_MODE, h.APOS_STRING_MODE, h.QUOTE_STRING_MODE, h.C_NUMBER_MODE,
      { className: "title.function", begin: /\b[a-zA-Z_]\w*(?=\s*\()/ }],
  }));
}

/* ---------- line diff (LCS on trimmed lines) ---------- */
function diffLines(a, b) {
  const A = a.split("\n"), B = b.split("\n");
  const norm = (s) => s.trim().replace(/\s+/g, " ");
  const n = A.length, m = B.length;
  if (n * m > 4_000_000) return A.map((l, i) => ({ l, r: B[i], li: i + 1, ri: i + 1, t: "same" }));
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    dp[i][j] = norm(A[i]) === norm(B[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = []; let i = 0, j = 0; const dels = [], adds = [];
  const flush = () => {
    const k = Math.max(dels.length, adds.length);
    for (let x = 0; x < k; x++) {
      const d = dels[x], ad = adds[x];
      out.push({ l: d?.[0], li: d?.[1], r: ad?.[0], ri: ad?.[1], t: d && ad ? "chg" : d ? "del" : "add" });
    }
    dels.length = 0; adds.length = 0;
  };
  while (i < n && j < m) {
    if (norm(A[i]) === norm(B[j])) { flush(); out.push({ l: A[i], r: B[j], li: i + 1, ri: j + 1, t: "same" }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { dels.push([A[i], i + 1]); i++; }
    else { adds.push([B[j], j + 1]); j++; }
  }
  while (i < n) { dels.push([A[i], i + 1]); i++; }
  while (j < m) { adds.push([B[j], j + 1]); j++; }
  flush();
  return out;
}

function renderDiff(left, right, plain) {
  const rows = plain
    ? Array.from({ length: Math.max(left.split("\n").length, right.split("\n").length) }, (_, k) => ({ l: left.split("\n")[k], r: right.split("\n")[k], li: k + 1, ri: k + 1, t: "same" }))
    : diffLines(left, right);
  const hl = (s) => (s == null ? "" : highlightCode(s, ".sol"));
  return rows.map((r) => {
    const lc = r.l == null ? "gap" : r.t === "del" ? "del" : r.t === "chg" ? "chg" : "";
    const rc = r.r == null ? "gap" : r.t === "add" ? "add" : r.t === "chg" ? "chg" : "";
    return `<div class="c l ${lc}"><span class="n">${r.l == null ? "" : r.li}</span><span>${hl(r.l)}</span></div>` +
           `<div class="c r ${rc}"><span class="n">${r.r == null ? "" : r.ri}</span><span>${hl(r.r)}</span></div>`;
  }).join("");
}

/* ---------- router ---------- */
function parseHash() {
  const h = location.hash.replace(/^#\/?/, "");
  const [pathPart, query = ""] = h.split("?");
  const parts = pathPart.split("/").map(decodeURIComponent);
  return { section: parts[0] || "", rest: parts.slice(1).join("/"), q: Object.fromEntries(new URLSearchParams(query)) };
}
function setNav(section) {
  document.querySelectorAll("#nav a").forEach((a) => a.classList.toggle("on", a.dataset.r === (section === "pair" ? "data" : section)));
}
let REPO_PREFIX = "";
async function route() {
  const { section, rest, q } = parseHash();
  if (!route.init) {
    route.init = true;
    try {
      const o = await api("overview");
      REPO_PREFIX = o.repo ? o.repo + "/" : "";
      document.title = o.project + " · TaskDashboard";
      document.getElementById("brandName").textContent = o.project;
    } catch (e) { /* keep defaults */ }
  }
  setNav(section);
  document.getElementById("nav").classList.remove("open");
  const view = { "": viewOverview, docs: viewDocs, files: viewFiles, data: viewData, pair: viewPair,
    experiments: viewExperiments, pairing: viewPairing, search: viewSearch }[section] || viewOverview;
  try { await view(rest, q); }
  catch (e) { $app.innerHTML = `<div class="page"><div class="card"><h3>Something went wrong</h3><p class="muted">${esc(e.message)}</p></div></div>`; console.error(e); }
}
window.addEventListener("hashchange", route);
document.getElementById("menuBtn").onclick = () => document.getElementById("nav").classList.toggle("open");
document.getElementById("gsearch").onsubmit = (e) => { e.preventDefault(); const v = document.getElementById("gq").value.trim(); if (v) location.hash = `#/search?q=${enc(v)}`; };
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) { e.preventDefault(); document.getElementById("gq").focus(); }
});

/* ---------- Overview ---------- */
async function viewOverview() {
  const o = await api("overview");
  const s = o.stats;
  const area = (a) => `<a class="card" href="${a.readme ? "#/docs/" + a.readme : "#/files/" + a.path}">
      <h3>${esc(a.name)}/</h3><div class="muted small">${esc(a.summary || a.title)}</div></a>`;
  $app.innerHTML = `<div class="page">
    <div class="hero"><div><h1>${esc(o.project)}</h1><p class="muted" style="max-width:760px;margin:0">${esc(o.intro)}</p></div></div>
    <div class="grid g4">
      ${stat(s.course_pairs, "Course pairs (annotations_2002)", "#/data")}
      ${stat(s.unique_functions, "Unique functions in the catalogue", "#/pairing")}
      ${stat(s.corrections, "Label corrections recorded", "#/files/" + (o.repo ? o.repo + "/" : "") + "labelstudio/corrected/changes.csv")}
      ${stat(s.llm_runs, "LLM labelling runs", "#/experiments")}
      ${stat(s.pair_datasets, "Pair datasets found", "#/data")}
    </div>
    <div class="grid g2" style="margin-top:14px">
      <div class="card"><h3>Course labels by clone type</h3>${s.clone_types ? bars(s.clone_types, { order: ["T1", "T2", "T3", "T4", "Not clones"] }) : '<p class="muted">No annotations_2002.json found.</p>'}</div>
      <div class="card"><h3>Weekly meetings</h3><ul class="list">${o.meetings.map((m) => `<li><a href="#/docs/${m.path}">${esc(m.title)}</a></li>`).join("") || '<li class="muted">None yet</li>'}</ul></div>
    </div>
    <h2>Project areas</h2>
    <div class="grid g3">${o.areas.map(area).join("")}</div>
    <div class="grid g2" style="margin-top:28px">
      <div class="card"><h3>Recently changed docs</h3><ul class="list">${o.recent.map((d) => `<li><a href="#/docs/${d.path}">${esc(d.title)}</a><span class="sp"></span><span class="muted small">${ago(d.mtime)}</span></li>`).join("")}</ul></div>
      <div class="card"><h3>Recent commits</h3><ul class="list">${o.git.map((g) => `<li><span class="mono muted">${esc(g.hash)}</span><span>${esc(g.subject)}</span><span class="sp"></span><span class="muted small" style="white-space:nowrap">${esc(g.author)} · ${esc(g.date)}</span></li>`).join("") || '<li class="muted">No git history</li>'}</ul></div>
    </div>
    <p class="muted small" style="margin-top:26px">Showing files under <span class="mono">${esc(o.root)}</span>. Pages read the files live; reload to see changes.</p>
  </div>`;
}
const stat = (v, l, href) => `<a class="card stat" href="${href}"><div class="v">${fmt(v)}</div><div class="l">${esc(l)}</div></a>`;

/* ---------- Docs ---------- */
function groupDocs(docs) {
  const groups = {};
  for (const d of docs) {
    const parts = d.path.split("/");
    let g;
    if (parts.length === 1) g = "Project root";
    else if (parts[1] === "docs") g = parts.length > 3 ? "docs / " + parts[2] : "docs";
    else g = parts.slice(1, -1).join(" / ") || parts[0];
    (groups[g] = groups[g] || []).push(d);
  }
  const order = ["docs", "docs / meetings", "docs / experiments", "docs / pairing"];
  return Object.entries(groups).sort((a, b) => {
    const ia = order.indexOf(a[0]), ib = order.indexOf(b[0]);
    return (ia < 0 ? 50 : ia) - (ib < 0 ? 50 : ib) || a[0].localeCompare(b[0]);
  });
}

async function viewDocs(path, q) {
  const { docs } = await api("docs");
  if (!path) {
    const readme = docs.find((d) => /(^|\/)docs\/README\.md$/.test(d.path)) || docs.find((d) => d.path.endsWith("README.md")) || docs[0];
    location.replace("#/docs/" + readme.path); return;
  }
  const f = await api("file", { path });
  const side = groupDocs(docs).map(([g, list]) => `<div class="grp">${esc(g)}</div>` +
    list.sort((a, b) => g.includes("meetings") || g.includes("experiments") ? b.path.localeCompare(a.path) : a.path.localeCompare(b.path))
      .map((d) => `<a href="#/docs/${d.path}" class="${d.path === path ? "on" : ""}" title="${esc(d.path)}">${esc(d.title)}</a>`).join("")).join("");
  const crumbs = path.split("/").map((p, i, arr) => i === arr.length - 1 ? `<span>${esc(p)}</span>` : `<a href="#/files/${arr.slice(0, i + 1).join("/")}">${esc(p)}</a>`).join(" / ");
  const body = renderMarkdown(f.text || "", path);
  $app.innerHTML = `<div class="split"><aside class="side"><input type="search" id="docFilter" placeholder="Filter docs…" style="width:100%;margin-bottom:8px"><div class="tree" id="docTree">${side}</div></aside>
    <section class="content"><div class="doc-head"><span class="crumbs">${crumbs}</span><span>updated ${ago(f.mtime)} · <a href="/raw/${path}" target="_blank">raw</a></span></div>
    <article class="md" id="md">${body}</article></section><nav class="toc" id="toc"></nav></div>`;
  const md = document.getElementById("md");
  wireAnchors(md);
  const hs = [...md.querySelectorAll("h2,h3")];
  document.getElementById("toc").innerHTML = hs.length > 2 ? `<div class="muted small" style="font-weight:600;margin-bottom:4px">On this page</div>` + hs.map((h) => `<a class="${h.tagName.toLowerCase()}" data-anchor="${h.id}" style="cursor:pointer">${esc(h.textContent)}</a>`).join("") : "";
  wireAnchors(document.getElementById("toc"));
  if (q.a) { const el = document.getElementById(q.a); if (el) el.scrollIntoView(); } else window.scrollTo(0, 0);
  if (q.hl) highlightText(md, q.hl);
  const tree = document.getElementById("docTree");
  tree.querySelector("a.on")?.scrollIntoView({ block: "center" });
  document.getElementById("docFilter").oninput = (e) => {
    const v = e.target.value.toLowerCase();
    tree.querySelectorAll("a").forEach((a) => (a.style.display = !v || (a.textContent + a.title).toLowerCase().includes(v) ? "" : "none"));
  };
}

function highlightText(root, term) {
  const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
  let first = null;
  for (const n of nodes) {
    if (!rx.test(n.nodeValue)) continue; rx.lastIndex = 0;
    const span = document.createElement("span");
    span.innerHTML = esc(n.nodeValue).replace(new RegExp(esc(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (m) => `<mark class="hl">${m}</mark>`);
    n.replaceWith(span); first = first || span;
  }
  first?.scrollIntoView({ block: "center" });
}

/* ---------- Search ---------- */
async function viewSearch(_, q) {
  const term = q.q || "";
  document.getElementById("gq").value = term;
  const scope = q.scope || "docs";
  $app.innerHTML = `<div class="page"><h1>Search</h1><div class="loading">Searching…</div></div>`;
  const { results } = await api("search", { q: term, scope: scope === "all" ? "all" : "docs" });
  const re = new RegExp("(" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "gi");
  const mark = (s) => esc(s).replace(re, '<mark class="hl">$1</mark>');
  $app.innerHTML = `<div class="page"><h1>Search: “${esc(term)}”</h1>
    <div class="tabs"><a href="#/search?q=${enc(term)}" class="${scope !== "all" ? "on" : ""}">Docs (Markdown)</a><a href="#/search?q=${enc(term)}&scope=all" class="${scope === "all" ? "on" : ""}">All text files (code, CSV, XML)</a></div>
    <p class="muted">${results.length} file${results.length === 1 ? "" : "s"}${results.length >= 80 ? " (first 80)" : ""}</p>
    ${results.map((r) => {
      const link = r.path.endsWith(".md") ? `#/docs/${r.path}?hl=${enc(term)}` : `#/files/${r.path}`;
      return `<div class="card" style="margin-bottom:10px"><div class="row"><a href="${link}"><b>${esc(r.title)}</b></a><span class="muted small mono">${esc(r.path)}</span><span class="sp"></span><span class="badge">${r.count}×</span></div>
        <ul class="list small">${r.hits.map((h) => `<li><span class="mono muted">${h.line}</span><span>${mark(h.text)}</span></li>`).join("")}</ul></div>`;
    }).join("") || '<div class="empty">No matches.</div>'}</div>`;
}

/* ---------- Files ---------- */
async function viewFiles(path) {
  path = path.replace(/\/$/, "");
  let f = null, t = null;
  try { t = await api("tree", { path }); } catch (e) { f = await api("file", { path }); }
  const crumbs = `<a href="#/files">root</a>` + (path ? " / " + path.split("/").map((p, i, arr) => i === arr.length - 1 ? `<span>${esc(p)}</span>` : `<a href="#/files/${arr.slice(0, i + 1).join("/")}">${esc(p)}</a>`).join(" / ") : "");
  if (t) {
    $app.innerHTML = `<div class="page"><div class="doc-head"><span class="crumbs">${crumbs}</span></div>
      <div class="tbl-wrap"><table><thead><tr><th>Name</th><th class="num">Size</th><th>Modified</th></tr></thead><tbody>
      ${path ? `<tr class="click" data-href="#/files/${path.split("/").slice(0, -1).join("/")}"><td>↩ ..</td><td></td><td></td></tr>` : ""}
      ${t.entries.map((e) => `<tr class="click" data-href="${e.dir ? "#/files/" + e.path : e.name.endsWith(".md") ? "#/docs/" + e.path : "#/files/" + e.path}">
        <td>${e.dir ? "📁" : "📄"} ${esc(e.name)}${e.dir ? "/" : ""}</td><td class="num muted">${e.dir ? (e.children ?? "") + " items" : bytes(e.size)}</td><td class="muted small">${ago(e.mtime)}</td></tr>`).join("")}
      </tbody></table></div>
      ${t.readme ? `<div class="card" style="margin-top:18px"><div class="muted small" style="margin-bottom:8px">README.md</div><div class="md">${renderMarkdown(t.readme, t.readme_path)}</div></div>` : ""}</div>`;
    $app.querySelectorAll("tr[data-href]").forEach((tr) => (tr.onclick = () => (location.hash = tr.dataset.href)));
    wireAnchors($app);
    return;
  }
  let body;
  if (f.binary) {
    body = /\.(png|jpe?g|gif|svg|webp)$/i.test(path) ? `<img src="/raw/${path}" style="max-width:100%">`
      : `<div class="empty">Binary file (${bytes(f.size)}). <a href="/raw/${path}" target="_blank">Open raw</a></div>`;
  } else if (f.ext === ".html") {
    body = `<iframe class="dash" src="/raw/${path}"></iframe>`;
  } else if (f.csv) {
    body = csvTable(f.csv);
  } else if (f.notebook) {
    body = f.notebook.map((c) => `<div class="nb-cell">${c.type === "markdown" ? `<div class="md">${renderMarkdown(c.source, path)}</div>` :
      `<pre class="code"><code>${highlightCode(c.source, ".py")}</code></pre>${c.outputs.filter(Boolean).map((o) => `<div class="nb-out">${esc(o)}</div>`).join("")}${c.images.map((i) => `<img src="data:image/png;base64,${i}" style="max-width:100%">`).join("")}`}</div>`).join("");
  } else {
    body = `<pre class="code"><code>${withLineNumbers(highlightCode(f.text, f.ext))}</code></pre>`;
  }
  $app.innerHTML = `<div class="page"><div class="doc-head"><span class="crumbs">${crumbs}</span><span>${bytes(f.size)} · updated ${ago(f.mtime)} · <a href="/raw/${path}" target="_blank">raw</a></span></div>
    ${f.truncated ? '<p class="badge pill-warn">Large file: showing the first 2 MB only</p>' : ""}${body}</div>`;
  const ft = document.getElementById("csvFilter");
  if (ft) ft.oninput = () => { const v = ft.value.toLowerCase(); $app.querySelectorAll("tbody tr").forEach((tr) => (tr.style.display = !v || tr.textContent.toLowerCase().includes(v) ? "" : "none")); };
  $app.querySelectorAll("td a[data-pair]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openPairAnywhere(a.dataset.pair); }));
}

function csvTable(c) {
  const pidCol = c.header.indexOf("pair_id");
  return `<div class="row" style="margin-bottom:10px"><input type="search" id="csvFilter" placeholder="Filter rows…" style="width:320px"><span class="muted small">${fmt(c.rows.length)} rows · ${c.header.length} columns</span></div>
  <div class="tbl-wrap" style="max-height:75vh"><table><thead><tr>${c.header.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>
  ${c.rows.slice(0, 5000).map((r) => `<tr>${r.map((v, i) => `<td>${i === pidCol ? `<a href="#" data-pair="${esc(v)}" class="mono">${esc(v)}</a>` : esc(v.length > 400 ? v.slice(0, 400) + "…" : v)}</td>`).join("")}</tr>`).join("")}
  </tbody></table></div>${c.rows.length > 5000 ? '<p class="muted small">First 5,000 rows shown.</p>' : ""}`;
}

async function openPairAnywhere(pid) {
  const { datasets } = await api("datasets");
  const order = datasets.filter((d) => d.labelled).concat(datasets.filter((d) => !d.labelled));
  for (const d of order) {
    try { await api("pair", { ds: d.path, id: pid }); location.hash = `#/pair?ds=${enc(d.path)}&id=${enc(pid)}`; return; } catch (e) { /* next */ }
  }
  alert("Pair " + pid + " was not found in any dataset.");
}

/* ---------- Data ---------- */
async function viewData(_, q) {
  const { datasets } = await api("datasets");
  if (!datasets.length) { $app.innerHTML = `<div class="page"><h1>Data</h1><div class="empty">No pair datasets found.</div></div>`; return; }
  const ds = q.ds || datasets[0].path;
  const params = { ds, q: q.q || "", clone_type: q.clone_type || "", relationship: q.relationship || "", label_source: q.label_source || "",
    corrected: q.corrected || "", code: q.code || "", sort: q.sort || "", offset: q.offset || 0, limit: 50 };
  const res = await api("pairs", params);
  const set = (patch) => { const n = { ...q, ds, ...patch }; if (!("offset" in patch)) delete n.offset; Object.keys(n).forEach((k) => (n[k] === "" || n[k] == null) && delete n[k]); location.hash = "#/data?" + new URLSearchParams(n); };
  const facet = (key, title, order) => {
    const all = res.all_facets[key], cur = res.facets[key];
    const keys = Object.keys(all);
    if (keys.length <= 1 && (keys[0] === "(empty)" || !keys.length)) return "";
    keys.sort(order ? (a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)) : (a, b) => all[b] - all[a]);
    return `<div class="facet"><h4>${title}</h4>${keys.map((k) => `<a href="#" data-f="${key}" data-v="${esc(k)}" class="${q[key] === k ? "on" : ""}"><span>${esc(REL_SHORT[k] || k)}</span><span>${fmt(cur[k] || 0)}</span></a>`).join("")}</div>`;
  };
  const dsOpt = datasets.map((d) => `<option value="${esc(d.path)}" ${d.path === ds ? "selected" : ""}>${esc(d.path.replace(REPO_PREFIX, ""))} (${fmt(d.pairs)}${d.labelled ? "" : ", unlabelled"})</option>`).join("");
  const sortTh = (k, label, cls = "") => { const on = (q.sort || "").replace("-", "") === k; const dir = on ? (q.sort.startsWith("-") ? " ↓" : " ↑") : ""; return `<th class="sortable ${cls}" data-sort="${k}">${label}${dir}</th>`; };
  const off = res.offset;
  const ctColor = (k) => CT_COLOR[k];
  $app.innerHTML = `<div class="split"><aside class="side">
      <div class="facets">
        <div class="facet"><h4>Dataset</h4><select id="dsSel" style="width:100%">${dsOpt}</select></div>
        ${facet("clone_type", "Clone type", ["T1", "T2", "T3", "T4", "Not clones", "(empty)"])}
        ${facet("relationship", "Relationship")}
        ${facet("label_source", "Label source")}
        <div class="facet"><h4>Other</h4><a href="#" id="corrToggle" class="${q.corrected === "1" ? "on" : ""}"><span>Only pairs with corrections</span><span></span></a></div>
      </div></aside>
    <section class="content">
      <div class="row" style="margin-bottom:14px"><h1 style="margin:0">Pair browser</h1><span class="sp"></span>
        <form id="pf" class="row"><input type="search" id="pq" value="${esc(q.q || "")}" placeholder="pair id, function or contract…" style="width:280px">
        <label class="small muted"><input type="checkbox" id="pcode" ${q.code === "1" ? "checked" : ""}> also search code</label></form></div>
      <div class="grid g2" style="margin-bottom:16px">
        <div class="card"><h3>Clone type <span class="muted small">(${fmt(res.matched)} of ${fmt(res.total)} pairs)</span></h3>${bars(res.facets.clone_type, { order: ["T1", "T2", "T3", "T4", "Not clones"], onClick: true })}</div>
        <div class="card"><h3>Relationship</h3>${bars(res.facets.relationship, { color: () => "var(--accent)" })}</div>
      </div>
      <div class="tbl-wrap"><table><thead><tr>${sortTh("idx", "#", "num")}<th>Pair</th><th>Left function</th><th>Right function</th>${sortTh("clone_type", "Clone")}${sortTh("relationship", "Relationship")}${res.rows.some((r) => r.label_source) ? "<th>Source</th>" : ""}${res.rows.some((r) => r.similarity != null) ? sortTh("similarity", "Sim.", "num") : ""}${sortTh("left_lines", "Lines", "num")}</tr></thead><tbody>
      ${res.rows.map((r) => `<tr class="click" data-id="${esc(r.pair_id)}"><td class="num muted">${r.idx + 1}</td><td class="mono small">${esc(r.pair_id)}${r.corrected ? ' <span class="badge pill-warn" title="Has recorded corrections">corr.</span>' : ""}</td>
        <td><b>${esc(r.left_fn)}</b><div class="muted small">${esc(r.left_contract)}</div></td><td><b>${esc(r.right_fn)}</b><div class="muted small">${esc(r.right_contract)}</div></td>
        <td>${cloneBadge(r.clone_type)}</td><td>${relBadge(r.relationship)}</td>${res.rows.some((x) => x.label_source) ? `<td class="small muted">${esc(r.label_source)}</td>` : ""}
        ${res.rows.some((x) => x.similarity != null) ? `<td class="num">${r.similarity != null ? r.similarity.toFixed(3) : ""}</td>` : ""}<td class="num muted">${r.left_lines}/${r.right_lines}</td></tr>`).join("") || `<tr><td colspan="9" class="empty">No pairs match.</td></tr>`}
      </tbody></table></div>
      <div class="row" style="margin-top:12px"><span class="muted small">${fmt(res.matched ? off + 1 : 0)}–${fmt(Math.min(off + 50, res.matched))} of ${fmt(res.matched)}</span><span class="sp"></span>
        <button class="btn" id="prev" ${off <= 0 ? "disabled" : ""}>← Prev</button><button class="btn" id="next" ${off + 50 >= res.matched ? "disabled" : ""}>Next →</button></div>
    </section></div>`;
  document.getElementById("dsSel").onchange = (e) => (location.hash = "#/data?ds=" + enc(e.target.value));
  $app.querySelectorAll(".facet a[data-f]").forEach((a) => (a.onclick = (e) => { e.preventDefault(); set({ [a.dataset.f]: q[a.dataset.f] === a.dataset.v ? "" : a.dataset.v }); }));
  $app.querySelectorAll(".bar.click").forEach((b) => (b.onclick = () => set({ clone_type: q.clone_type === b.dataset.v ? "" : b.dataset.v })));
  document.getElementById("corrToggle").onclick = (e) => { e.preventDefault(); set({ corrected: q.corrected === "1" ? "" : "1" }); };
  document.getElementById("pf").onsubmit = (e) => { e.preventDefault(); set({ q: document.getElementById("pq").value.trim(), code: document.getElementById("pcode").checked ? "1" : "" }); };
  document.getElementById("pcode").onchange = () => document.getElementById("pf").requestSubmit();
  $app.querySelectorAll("th[data-sort]").forEach((th) => (th.onclick = () => { const k = th.dataset.sort; set({ sort: q.sort === k ? "-" + k : q.sort === "-" + k ? "" : k }); }));
  document.getElementById("prev").onclick = () => set({ offset: Math.max(0, off - 50) });
  document.getElementById("next").onclick = () => set({ offset: off + 50 });
  $app.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => (location.hash = `#/pair?ds=${enc(ds)}&id=${enc(tr.dataset.id)}`)));
}

async function viewPair(_, q) {
  const p = await api("pair", { ds: q.ds, id: q.id });
  const plain = q.view === "plain";
  const meta = (m) => `<dl class="meta-kv">${Object.entries(m).map(([k, v]) => `<dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
  const go = (id) => `#/pair?ds=${enc(q.ds)}&id=${enc(id)}${plain ? "&view=plain" : ""}`;
  const llm = p.llm.length ? `<div class="card"><h3>LLM labels</h3><div class="tbl-wrap"><table><thead><tr><th>Run</th><th>Setup</th><th>Clone</th><th>Relationship</th><th>Reasoning</th></tr></thead><tbody>
      ${p.llm.map((l) => `<tr><td class="small mono">${esc(l.run.split("/").slice(-2).join("/"))}</td><td>${esc(l.setup)}</td>
        <td>${cloneBadge(l.clone_type)} ${l.matches ? (l.matches.clone_type ? '<span class="ok">✓</span>' : '<span class="no">✗</span>') : ""}</td>
        <td>${relBadge(l.relationship)} ${l.matches ? (l.matches.relationship ? '<span class="ok">✓</span>' : '<span class="no">✗</span>') : ""}</td>
        <td class="small">${esc(l.clone_type_reasoning || "")}<div class="muted">${esc(l.relationship_reasoning || "")}</div></td></tr>`).join("")}
      </tbody></table></div></div>` : "";
  const corr = p.corrections.length ? `<div class="card"><h3>Recorded corrections</h3><ul class="list">${p.corrections.map((c) => `<li><div><span class="badge">${esc(c.field)}</span> <s class="muted">${esc(c.course_label)}</s> → <b>${esc(c.new_label)}</b> <span class="muted small">(${esc(c.part)})</span><div class="reason">${esc(c.why)}</div></div></li>`).join("")}</ul></div>` : "";
  const others = p.other_datasets.length ? `<div class="card"><h3>Also in</h3><ul class="list">${p.other_datasets.map((o) => `<li><a href="#/pair?ds=${enc(o.ds)}&id=${enc(p.pair_id)}" class="small mono">${esc(o.ds.replace(REPO_PREFIX, ""))}</a><span class="sp"></span>${cloneBadge(o.clone_type)} ${relBadge(o.relationship)}</li>`).join("")}</ul></div>` : "";
  const fields = Object.entries(p.fields).filter(([k]) => !["clone_type", "relationship", "label_source", "pair_id", "manual_label"].includes(k));
  $app.innerHTML = `<div class="page" style="max-width:1500px">
    <div class="row" style="margin-bottom:12px"><a class="btn" href="#/data?ds=${enc(q.ds)}">← All pairs</a>
      <h1 style="margin:0 6px" class="mono">${esc(p.pair_id)}</h1><span class="muted small">${p.index + 1} of ${fmt(p.count)} · ${esc(q.ds.replace(REPO_PREFIX, ""))}</span><span class="sp"></span>
      <a class="btn" href="${go(p.pair_id).replace(/&view=plain/, "")}${plain ? "" : "&view=plain"}">${plain ? "Show diff" : "Hide diff"}</a>
      <a class="btn" ${p.prev ? `href="${go(p.prev)}"` : 'style="opacity:.4;pointer-events:none"'} title="Previous (←)">←</a><a class="btn" ${p.next ? `href="${go(p.next)}"` : 'style="opacity:.4;pointer-events:none"'} title="Next (→)">→</a></div>
    <div class="card" style="margin-bottom:14px"><div class="labelbox"><span class="muted small">Label</span>${cloneBadge(p.clone_type)}${relBadge(p.relationship)}${p.relationship ? `<span class="small muted">${esc(p.relationship)}</span>` : ""}
      ${p.label_source ? `<span class="badge">${esc(p.label_source)}</span>` : ""}${p.similarity != null ? `<span class="sp"></span><span class="muted small">similarity ${p.similarity.toFixed(4)}</span>` : ""}</div>
      ${fields.length ? `<dl class="meta-kv" style="margin-top:10px">${fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd style="white-space:pre-wrap;word-break:normal">${esc(v)}</dd>`).join("")}</dl>` : ""}</div>
    <div class="pairhead"><div class="card"><h3>Left · ${esc(p.left.meta.function || "")}</h3>${meta(p.left.meta)}</div><div class="card"><h3>Right · ${esc(p.right.meta.function || "")}</h3>${meta(p.right.meta)}</div></div>
    ${plain ? "" : '<p class="muted small" style="margin:6px 0">Lines compared ignoring whitespace: <span class="badge" style="background:var(--del)">only left</span> <span class="badge" style="background:var(--add)">only right</span> <span class="badge" style="background:var(--chg)">changed</span></p>'}
    <div class="diff">${renderDiff(p.left.source, p.right.source, plain)}</div>
    <div class="grid g2" style="margin-top:14px">${corr}${others}</div>
    <div style="margin-top:14px">${llm}</div></div>`;
  document.onkeydown = (e) => {
    if (parseHash().section !== "pair" || ["INPUT", "SELECT"].includes(document.activeElement.tagName)) return;
    if (e.key === "ArrowLeft" && p.prev) location.hash = go(p.prev);
    if (e.key === "ArrowRight" && p.next) location.hash = go(p.next);
  };
  window.scrollTo(0, 0);
}

/* ---------- Experiments ---------- */
async function viewExperiments(_, q) {
  const { runs, reports } = await api("runs");
  const expReadme = reports.find((r) => r.path.endsWith("experiments/README.md"));
  const rows = runs.flatMap((r) => r.scores.map((s) => ({ ...s, run: r })));
  const metric = (v) => `<div class="row" style="gap:8px;flex-wrap:nowrap"><span class="track" style="flex:1;height:8px;border-radius:5px;background:var(--panel2);min-width:60px;overflow:hidden"><span style="display:block;height:100%;width:${(v || 0) * 100}%;background:${v >= 0.97 ? "var(--good)" : v >= 0.9 ? "var(--accent)" : "var(--warn)"}"></span></span><b style="min-width:52px;text-align:right">${pct(v)}</b></div>`;
  const sel = q.run || (runs.find((r) => r.has_pairs) || {}).path;
  $app.innerHTML = `<div class="page"><h1>Experiments</h1><p class="muted">LLM labelling runs on fixed pair lists. Scores are read from each run's <span class="mono">run.json</span>.</p>
    <div class="tbl-wrap" style="margin-top:16px"><table><thead><tr><th>Started</th><th>Model</th><th>Setup</th><th>Prompts</th><th class="num">Pairs</th><th style="width:170px">Clone type acc.</th><th style="width:170px">Relationship acc.</th><th class="num">Macro F1 (C / R)</th><th class="num">Req./pair</th><th class="num">Median s</th><th class="num">Tokens in / out</th><th></th></tr></thead><tbody>
    ${rows.map((s) => `<tr><td class="small">${esc((s.run.started || "").slice(0, 16).replace("T", " "))}</td><td>${esc(s.run.model)}</td><td><b>${esc(s.setup)}</b></td><td class="mono small">${esc(s.run.prompts)}</td>
      <td class="num">${fmt(s.pairs)}</td><td>${metric(s.clone_accuracy)}</td><td>${metric(s.relationship_accuracy)}</td>
      <td class="num">${s.clone_macro_f1 ?? "–"} / ${s.relationship_macro_f1 ?? "–"}</td><td class="num">${s.requests_per_pair ?? "–"}</td><td class="num">${s.median_seconds ?? "–"}</td>
      <td class="num small">${fmt(s.input_tokens)} / ${fmt(s.output_tokens)}</td><td>${s.run.readme ? `<a href="#/docs/${s.run.readme}">notes</a>` : ""}</td></tr>`).join("") || '<tr><td colspan="12" class="empty">No runs found under llm_labelling/results/.</td></tr>'}
    </tbody></table></div>
    <h2>Reports</h2><div class="grid g3">${reports.map((r) => `<a class="card" href="#/docs/${r.path}"><h3>${esc(r.title)}</h3><div class="muted small mono">${esc(r.path.split("/").pop())}</div></a>`).join("")}</div>
    <h2>Per-pair results</h2>
    <div class="row" style="margin-bottom:10px"><select id="runSel">${runs.filter((r) => r.has_pairs).map((r) => `<option value="${esc(r.path)}" ${r.path === sel ? "selected" : ""}>${esc(r.path.split("/").slice(-2).join(" / "))}</option>`).join("")}</select>
      <label class="small muted"><input type="checkbox" id="onlyMiss" ${q.miss === "1" ? "checked" : ""}> only disagreements</label><span class="sp"></span><span id="runInfo" class="muted small"></span></div>
    <div id="runPairs"><div class="loading">Loading…</div></div></div>`;
  const runSel = document.getElementById("runSel");
  if (runSel) runSel.onchange = () => (location.hash = `#/experiments?run=${enc(runSel.value)}${q.miss === "1" ? "&miss=1" : ""}`);
  document.getElementById("onlyMiss").onchange = (e) => (location.hash = `#/experiments?run=${enc(sel || "")}${e.target.checked ? "&miss=1" : ""}`);
  if (!sel) { document.getElementById("runPairs").innerHTML = '<div class="empty">No run with per-pair results.</div>'; return; }
  const { rows: pr } = await api("run_pairs", { path: sel });
  const setups = [...new Set(pr.flatMap((r) => Object.keys(r.setups)))];
  const miss = (r) => Object.values(r.setups).some((s) => s.matches && (!s.matches.clone_type || !s.matches.relationship));
  const shown = q.miss === "1" ? pr.filter(miss) : pr;
  document.getElementById("runInfo").textContent = `${shown.length} of ${pr.length} pairs · ${pr.filter(miss).length} with a disagreement`;
  const ok = (b) => (b == null ? "" : b ? '<span class="ok">✓</span>' : '<span class="no">✗</span>');
  document.getElementById("runPairs").innerHTML = `<div class="tbl-wrap" style="max-height:70vh"><table><thead><tr><th>Pair</th><th>Functions</th><th>Human</th>${setups.map((s) => `<th>${esc(s)}</th>`).join("")}</tr></thead><tbody>
    ${shown.map((r) => `<tr class="click" data-pair="${esc(r.pair_id)}"><td class="mono small">${esc(r.pair_id)}</td><td class="small">${esc(r.functions)}</td><td>${cloneBadge(r.human.clone_type)} ${relBadge(r.human.relationship)}</td>
      ${setups.map((s) => { const x = r.setups[s]; return x ? `<td>${cloneBadge(x.clone_type)}${ok(x.matches.clone_type)} ${relBadge(x.relationship)}${ok(x.matches.relationship)}</td>` : "<td></td>"; }).join("")}</tr>`).join("")}
    </tbody></table></div>`;
  document.querySelectorAll("#runPairs tr[data-pair]").forEach((tr) => (tr.onclick = () => openPairAnywhere(tr.dataset.pair)));
}

/* ---------- Pairing ---------- */
async function viewPairing(_, q) {
  const p = await api("pairing");
  const docs = (await api("docs")).docs.filter((d) => d.path.includes("docs/pairing/") || d.path.endsWith("pairing/README.md"));
  const tab = q.tab || "batches";
  const kv = (o) => `<dl class="meta-kv">${Object.entries(o || {}).filter(([, v]) => typeof v !== "object").map(([k, v]) => `<dt>${esc(k.replace(/_/g, " "))}</dt><dd>${esc(v)}</dd>`).join("")}</dl>`;
  let body = "";
  if (tab === "batches") {
    body = p.batches.length ? `<div class="grid g2">${p.batches.map((b) => {
      const v = b.verification || {}, s = b.selection_summary || {};
      return `<div class="card"><div class="row"><h3 style="margin:0">${esc(b.name)}</h3>${v.status ? `<span class="badge ${v.status === "passed" ? "pill-ok" : "pill-no"}">verification ${esc(v.status)}</span>` : ""}<span class="sp"></span><a href="#/files/${b.path}" class="small">files</a></div>
        <div class="grid" style="grid-template-columns:repeat(3,1fr);margin:12px 0">${[["Selected", s.selected], ["Unique functions", v.unique_selected_functions], ["Token-identical", s.token_identical]].map(([l, x]) => `<div class="stat"><div class="v" style="font-size:20px">${fmt(x)}</div><div class="l">${l}</div></div>`).join("")}</div>
        ${v.source_counts ? `<h4 class="muted small" style="margin:8px 0 4px">By candidate source</h4>${bars(v.source_counts, { color: () => "var(--accent)" })}` : ""}
        ${s.realized_strata ? `<details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Strata (${Object.keys(s.realized_strata).length})</summary><div style="margin-top:8px">${bars(s.realized_strata, { color: () => "var(--t3)" })}</div></details>` : ""}
        <details style="margin-top:8px"><summary class="small muted" style="cursor:pointer">Reuse limits & checks</summary><div style="margin-top:8px">${kv(s)}${v.independent_score_checks ? `<div class="small" style="margin-top:6px">${Object.entries(v.independent_score_checks).map(([k, c]) => `<div><span class="mono">${esc(k)}</span>: ${fmt(c.checked)} checked, max error ${c.maximum_absolute_error != null ? Number(c.maximum_absolute_error).toExponential(1) : "–"}</div>`).join("")}</div>` : ""}</div></details>
        <div class="row" style="margin-top:10px">${b.files.includes("tasks.unlabeled.json") ? `<a class="btn" href="#/data?ds=${enc(b.path + "/tasks.unlabeled.json")}">Browse pairs</a>` : ""}${p.dashboards.find((d) => d.name === b.name) ? `<a class="btn" href="#/pairing?tab=dash&d=${enc(b.name)}">Score dashboard</a>` : ""}</div></div>`;
    }).join("")}</div>` : '<div class="empty">No batches under reports/. Generate them with <span class="mono">pairing/build_dataset.py</span>.</div>';
    if (p.registry) body += `<h2>Batch registry</h2><div class="card">${kv(p.registry.summary)}<a class="small" href="#/files/${p.registry.path}">open</a></div>`;
  } else if (tab === "dash") {
    const d = p.dashboards.find((x) => x.name === q.d) || p.dashboards[0];
    body = d ? `<div class="row" style="margin-bottom:10px">${p.dashboards.map((x) => `<a class="btn" style="${x === d ? "border-color:var(--accent);color:var(--accent)" : ""}" href="#/pairing?tab=dash&d=${enc(x.name)}">${esc(x.name)}</a>`).join("")}<span class="sp"></span><a href="/raw/${d.path}" target="_blank" class="small">open in new tab ↗</a></div><iframe class="dash" src="/raw/${d.path}"></iframe>` : '<div class="empty">No dashboards rendered yet.</div>';
  } else if (tab === "candidates") {
    body = p.derived_stats.length ? `<div class="grid g2">${p.derived_stats.map((s) => {
      const d = s.data;
      const bands = d.pairs_per_score_band ? `<h4 class="muted small" style="margin:10px 0 4px">Pairs per score band</h4>${bars(d.pairs_per_score_band, { order: Object.keys(d.pairs_per_score_band), color: () => "var(--t3)" })}` : "";
      const tiers = ["T1", "T2"].filter((t) => d[t]).map((t) => `<h4 class="muted small" style="margin:10px 0 4px">${t} hash buckets</h4>${kv(d[t])}`).join("");
      const counts = d.counts ? `<h4 class="muted small" style="margin:10px 0 4px">Function extraction</h4>${bars(d.counts, { color: () => "var(--accent)" })}` : "";
      const lc = d.labelled_check ? `<details style="margin-top:10px"><summary class="small muted" style="cursor:pointer">Recall check against course labels</summary>${Object.entries(d.labelled_check).map(([k, v]) => `<h4 class="small" style="margin:8px 0 4px">${esc(k)}</h4>${bars(v, { color: () => "var(--t1)" })}`).join("")}</details>` : "";
      return `<div class="card"><div class="row"><h3 style="margin:0">${esc(s.path.split("/").slice(-2).join("/"))}</h3><span class="sp"></span><a class="small" href="#/files/${s.path}">json</a></div>${kv(d)}${counts}${tiers}${bands}${lc}</div>`;
    }).join("")}</div>` : '<div class="empty">No stats.json found in a derived/ folder.</div>';
  } else if (tab === "policies") {
    body = `<ul class="list card">${p.policies.map((x) => `<li><a href="#/files/${x.path}">${esc(x.name)}</a><span class="muted small mono">${esc(x.path)}</span></li>`).join("")}</ul>`;
  }
  $app.innerHTML = `<div class="page"><h1>Pairing pipeline</h1><p class="muted">From the function catalogue to candidate pairs, scored and sampled into Label Studio batches.</p>
    <div class="row" style="margin-top:10px">${docs.map((d) => `<a class="btn" href="#/docs/${d.path}">${esc(d.title)}</a>`).join("")}</div>
    <div class="tabs">${[["batches", "Batches"], ["dash", "Score dashboards"], ["candidates", "Candidate statistics"], ["policies", "Sampling policies"]].map(([k, l]) => `<a href="#/pairing?tab=${k}" class="${tab === k ? "on" : ""}">${l}</a>`).join("")}</div>${body}</div>`;
}

route();
