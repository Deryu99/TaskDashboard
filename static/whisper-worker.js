/* Lazy-loaded Whisper Wasm Web Worker for cross-platform offline dictation (Windows/macOS/Linux). */

const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.1.2/dist/transformers.min.js";
const MODEL_ID = "Xenova/whisper-tiny";

let transcriber = null;
let initPromise = null;

function postStatus(state, detail = "") {
  self.postMessage({ type: "status", state, detail });
}

async function ensureTranscriber() {
  if (transcriber) return transcriber;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      postStatus("loading", "Loading local Whisper Wasm engine…");
      const { pipeline, env } = await import(TRANSFORMERS_URL);
      env.allowLocalModels = false;
      env.useBrowserCache = true;

      let lastPct = -1;
      transcriber = await pipeline("automatic-speech-recognition", MODEL_ID, {
        dtype: "q8",
        device: "wasm",
        progress_callback: (info) => {
          if (info && info.status === "progress" && typeof info.progress === "number") {
            const pct = Math.round(info.progress);
            if (pct !== lastPct && pct % 5 === 0) {
              lastPct = pct;
              postStatus("loading", `Caching Whisper model (${pct}%)…`);
            }
          }
        },
      });
      postStatus("ready", "Local Whisper ready");
      return transcriber;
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
      await ensureTranscriber();
    } catch (_) {}
    return;
  }
  if (msg.type === "transcribe") {
    const { id, audio, language } = msg;
    const t0 = performance.now();
    try {
      const asr = await ensureTranscriber();
      postStatus("transcribing", "Transcribing locally…");
      const lang = (language || "en").split("-")[0].toLowerCase();
      const out = await asr(audio, {
        language: lang === "de" ? "german" : "english",
        task: "transcribe",
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      const text = (out && out.text ? out.text : "").trim();
      postStatus("ready", "Local Whisper ready");
      self.postMessage({ type: "result", id, ok: true, text, durationMs: Math.round(performance.now() - t0) });
    } catch (err) {
      postStatus("error", err && err.message ? err.message : String(err));
      self.postMessage({ type: "result", id, ok: false, error: err && err.message ? err.message : String(err) });
    }
  }
};
