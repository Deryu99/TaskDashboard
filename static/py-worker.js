/* Lazy-loaded Pyodide Web Worker for sandboxed in-browser Python execution. */
/* global importScripts, loadPyodide */

const PYODIDE_BASE = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/";

let pyodide = null;
let initPromise = null;

function postStatus(state, detail = "") {
  self.postMessage({ type: "status", state, detail });
}

async function ensurePyodide() {
  if (pyodide) return pyodide;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      postStatus("loading", "Downloading Pyodide Wasm runtime…");
      importScripts(PYODIDE_BASE + "pyodide.js");
      postStatus("loading", "Initializing Python interpreter…");
      pyodide = await loadPyodide({ indexURL: PYODIDE_BASE });
      postStatus("ready", "Python 3.12 (Pyodide) ready");
      return pyodide;
    } catch (err) {
      initPromise = null;
      const msg = err && err.message ? err.message : String(err);
      postStatus("error", msg);
      throw err;
    }
  })();

  return initPromise;
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  if (msg.type === "init") {
    try {
      await ensurePyodide();
    } catch (_) {
      /* status already posted */
    }
    return;
  }

  if (msg.type === "run") {
    const { id, code } = msg;
    const t0 = performance.now();
    const outLines = [];
    const errLines = [];

    try {
      const py = await ensurePyodide();
      postStatus("running", "Checking imports…");

      py.setStdout({ batched: (line) => outLines.push(line) });
      py.setStderr({ batched: (line) => errLines.push(line) });

      try {
        await py.loadPackagesFromImports(code, {
          messageCallback: (m) => postStatus("loading", m),
        });
      } catch (pkgErr) {
        errLines.push(`Package load warning: ${pkgErr && pkgErr.message ? pkgErr.message : pkgErr}`);
      }

      if (py.loadedPackages && py.loadedPackages["matplotlib"]) {
        try {
          await py.runPythonAsync("import matplotlib\nmatplotlib.use('agg')");
        } catch (_) { /* ignore */ }
      }

      postStatus("running", "Executing Python…");
      let rawResult = await py.runPythonAsync(code);
      let resultStr = "";
      if (rawResult !== undefined && rawResult !== null) {
        try {
          resultStr = typeof rawResult === "object" && typeof rawResult.toString === "function"
            ? rawResult.toString()
            : String(rawResult);
          if (typeof rawResult.destroy === "function") rawResult.destroy();
        } catch (_) {
          resultStr = String(rawResult);
        }
      }

      let images = [];
      if (py.loadedPackages && py.loadedPackages["matplotlib"]) {
        try {
          const imgProxy = await py.runPythonAsync(`
import io, base64
import matplotlib.pyplot as _td_plt
_td_imgs = []
for _td_fn in _td_plt.get_fignums():
    _td_fig = _td_plt.figure(_td_fn)
    _td_buf = io.BytesIO()
    _td_fig.savefig(_td_buf, format="png", bbox_inches="tight", dpi=130)
    _td_imgs.append(base64.b64encode(_td_buf.getvalue()).decode("ascii"))
_td_plt.close("all")
_td_imgs
`);
          if (imgProxy && typeof imgProxy.toJs === "function") {
            images = Array.from(imgProxy.toJs());
            imgProxy.destroy?.();
          }
        } catch (_) { /* ignore plot capture errors */ }
      }

      const durationMs = Math.round(performance.now() - t0);
      postStatus("ready", `Ran in ${durationMs} ms`);
      self.postMessage({
        type: "result",
        id,
        ok: true,
        stdout: outLines.join("\n"),
        stderr: errLines.join("\n"),
        result: resultStr,
        images,
        durationMs,
      });
    } catch (err) {
      const durationMs = Math.round(performance.now() - t0);
      const errorStr = err && err.message ? err.message : String(err);
      postStatus("ready", "Ready (last run raised an exception)");
      self.postMessage({
        type: "result",
        id,
        ok: false,
        error: errorStr,
        stdout: outLines.join("\n"),
        stderr: errLines.join("\n"),
        images: [],
        durationMs,
      });
    }
  }
};
