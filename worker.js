// Spracherkennung (Whisper) auf dem Gerät. Tonaufnahmen verlassen diesen Worker nicht.
import { pipeline, env } from './vendor/transformers.min.js';
env.allowLocalModels = false;
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: new URL('vendor/ort-wasm-simd-threaded.asyncify.mjs', import.meta.url).href,
  wasm: new URL('vendor/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url).href,
};
// Feste Modellversionen: Es wird immer genau dieser geprüfte Stand geladen.
const REV = {
  'onnx-community/whisper-base': '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
  'onnx-community/whisper-small': '36050c46d777d46dc4b5f43f6d90574fc38f8732',
};
// Nicht über die Option `revision`: transformers.js prüft sonst offline gegen "main" und scheitert.
env.fetch = (url, init) => {
  let u = String(url?.url ?? url);
  for (const m in REV) u = u.replace(`${m}/resolve/main/`, `${m}/resolve/${REV[m]}/`);
  return fetch(u, init);
};
let asr;
onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      const files = {};
      asr = await pipeline('automatic-speech-recognition', data.model, {
        dtype: 'q8', device: 'wasm',
        progress_callback: p => {
          if (p.status !== 'progress' || !p.total) return;
          files[p.file] = [p.loaded, p.total];
          const v = Object.values(files);
          postMessage({ type: 'progress', loaded: v.reduce((a, x) => a + x[0], 0), total: v.reduce((a, x) => a + x[1], 0) });
        },
      });
      postMessage({ type: 'ready' });
    } else {
      const r = await asr(data.pcm, { language: data.language, task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
      postMessage({ type: 'text', text: r.text.trim() });
    }
  } catch (e) { postMessage({ type: 'error', message: String(e?.message || e) }); }
};
