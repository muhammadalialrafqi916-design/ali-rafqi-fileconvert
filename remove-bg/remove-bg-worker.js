import {
  AutoModel,
  AutoProcessor,
  RawImage,
  env,
} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
import { refineAndCompositeMask } from './remove-bg-postprocess.js';

env.allowLocalModels = false;
env.useBrowserCache = true;
env.allowRemoteModels = true;

if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
  env.backends.onnx.wasm.proxy = false;
  if (!self.crossOriginIsolated) {
    env.backends.onnx.wasm.numThreads = 1;
  }
}

const ALLOWED_INPUT_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp', 'image/avif', 'image/heic', 'image/heif']);
const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_INPUT_PIXELS = 40 * 1000 * 1000;

function hasOwn(obj, key) {
  return Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);
}

function readAscii(bytes, start, len) {
  let s = '';
  for (let i = start; i < start + len && i < bytes.length; i++) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

function detectImageFormatFromBuffer(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 12) return null;
  const b = new Uint8Array(buffer, 0, Math.min(32, buffer.byteLength));
  // JPEG (also matches Samsung/Pixel Motion Photos with appended MP4 trailer)
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG
  if (
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP (RIFF....WEBP)
  if (
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return 'image/gif';
  }
  // BMP
  if (b[0] === 0x42 && b[1] === 0x4d) {
    return 'image/bmp';
  }
  // ISO BMFF containers (HEIC / HEIF / AVIF / Live Photo still)
  if (b.length >= 12 && readAscii(b, 4, 4) === 'ftyp') {
    const brand = readAscii(b, 8, 4).toLowerCase();
    const compatible = readAscii(b, 12, Math.min(16, b.length - 12)).toLowerCase();
    if (brand === 'avif' || brand === 'avis' || compatible.includes('avif')) {
      return 'image/avif';
    }
    if (
      brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx' ||
      brand === 'mif1' || brand === 'msf1' || brand === 'heim' || brand === 'heis' ||
      compatible.includes('heic') || compatible.includes('heix') || compatible.includes('mif1')
    ) {
      return 'image/heic';
    }
    if (brand.startsWith('mp4') || brand === 'isom' || brand === 'qt  ' || brand === 'm4v ') {
      return 'video/container';
    }
  }
  return null;
}

function isFatalWorkerError(err) {
  const msg = String(err && err.message ? err.message : err || '').toLowerCase();
  return (
    msg.includes('out of memory') ||
    msg.includes('aborted') ||
    msg.includes('cannot enlarge memory') ||
    msg.includes('memory access out of bounds') ||
    msg.includes('allocation failed') ||
    msg.includes('bad_alloc') ||
    msg.includes('runtimeerror') ||
    msg.includes('rangeerror') ||
    msg.includes('webassembly') ||
    msg.includes('oom')
  );
}

function disposeTensorsSafely(obj) {
  if (!obj) return;
  try {
    if (typeof obj.dispose === 'function') {
      obj.dispose();
      return;
    }
    if (typeof obj === 'object') {
      for (const k of Object.keys(obj)) {
        const val = obj[k];
        if (val && typeof val.dispose === 'function') {
          try { val.dispose(); } catch (_e) {}
        }
      }
    }
  } catch (_e) {}
}

function createCodedError(message, code, fatal = false) {
  const e = new Error(message);
  e.code = code;
  e.fatal = fatal;
  return e;
}

const MODEL_SPECS = {
  'modnet': {
    id: 'Xenova/modnet',
    label: 'MODNet (Cepat & Ringan)',
    inputKey: 'input',
    needsSigmoid: false,
    preferFp16OnGpu: false, // fp32 is only ~25 MB — crisp portrait matting with fast download
    gpuDtypes: ['fp32'],
    wasmDtypes: ['fp32'],
    sizeLabels: { fp32: '25 MB', fp16: '12 MB', q8: '7 MB' },
    sizeLabelFp16: '12 MB',
    sizeLabelFp32: '25 MB',
  },
  'isnet-q8': {
    id: 'xrds/isnet-general-onnx-int8',
    label: 'IS-Net QDQ (Stabil & Tajam)',
    inputKey: 'input_image',
    needsSigmoid: false,
    allowWebGpu: false, // onnxruntime-web WebGPU lacks MaxPool ceil_mode=True support used by IS-Net
    preferFp16OnGpu: false,
    gpuDtypes: [],
    wasmDtypes: ['q8'],
    sizeLabels: { q8: '44 MB', fp32: '176 MB' },
    sizeLabelFp16: '44 MB',
    sizeLabelFp32: '44 MB',
  },
};

const loadedSessions = new Map();
let cachedCapabilities = null;

function postProgress(requestId, stage, percent, detail, extra = {}) {
  self.postMessage({
    type: 'progress',
    requestId,
    stage,
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    detail,
    ...extra,
  });
}

async function detectCapabilities() {
  if (cachedCapabilities) return cachedCapabilities;

  let webgpu = false;
  let shaderF16 = false;
  let gpuInfo = '';

  try {
    if (self.navigator && self.navigator.gpu) {
      const adapter = await self.navigator.gpu.requestAdapter({
        powerPreference: 'high-performance',
      });
      if (adapter) {
        webgpu = true;
        shaderF16 = Boolean(adapter.features && adapter.features.has('shader-f16'));
        try {
          const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : null);
          if (info) {
            gpuInfo = [info.vendor, info.architecture].filter(Boolean).join(' ');
          }
        } catch (_e) {}
      }
    }
  } catch (_e) {
    webgpu = false;
  }

  cachedCapabilities = {
    webgpu,
    shaderF16,
    gpuInfo,
    crossOriginIsolated: Boolean(self.crossOriginIsolated),
    wasmThreads: self.crossOriginIsolated ? (self.navigator?.hardwareConcurrency || 2) : 1,
    deviceMemory: (self.navigator && typeof self.navigator.deviceMemory === 'number')
      ? self.navigator.deviceMemory
      : null,
  };
  return cachedCapabilities;
}

function getCacheName() {
  return env.cacheKey || 'transformers-cache';
}

async function inspectCachedModels() {
  const result = {};
  for (const [key, spec] of Object.entries(MODEL_SPECS)) {
    result[key] = false;
    try {
      if (typeof caches !== 'undefined') {
        const cache = await caches.open(getCacheName());
        const keys = await cache.keys();
        const found = keys.some((req) => req.url.includes(spec.id) && req.url.includes('.onnx'));
        result[key] = found;
      }
    } catch (_e) {}
  }
  return result;
}

async function clearModelCache() {
  if (typeof caches === 'undefined') return 0;
  let removed = 0;
  try {
    const cache = await caches.open(getCacheName());
    const keys = await cache.keys();
    for (const req of keys) {
      const ok = await cache.delete(req);
      if (ok) removed++;
    }
  } catch (_e) {}
  loadedSessions.clear();
  return removed;
}

function buildLoadAttempts(modelKey, caps) {
  const spec = (hasOwn(MODEL_SPECS, modelKey) ? MODEL_SPECS[modelKey] : MODEL_SPECS['isnet-q8']);
  const attempts = [];

  const canUseWebGpu = Boolean(caps && caps.webgpu && spec.allowWebGpu !== false);
  if (canUseWebGpu) {
    const gpuList = Array.isArray(spec.gpuDtypes)
      ? spec.gpuDtypes
      : (spec.preferFp16OnGpu ? ['fp16', 'fp32'] : ['fp32']);
    for (const dtype of gpuList) {
      if (dtype === 'fp16' && !caps.shaderF16) continue;
      attempts.push({ device: 'webgpu', dtype });
    }
  }

  const wasmList = Array.isArray(spec.wasmDtypes) && spec.wasmDtypes.length
    ? spec.wasmDtypes
    : ['fp32'];
  for (const dtype of wasmList) {
    attempts.push({ device: 'wasm', dtype });
  }

  return attempts;
}

function getWasmOnlyModels() {
  return Object.keys(MODEL_SPECS).filter((k) => MODEL_SPECS[k].allowWebGpu === false);
}

function isWebGpuKernelError(err) {
  const msg = String(err && err.message ? err.message : err || '').toLowerCase();
  return (
    msg.includes('maxpool') ||
    msg.includes('ceil()') ||
    msg.includes('webgpu') ||
    msg.includes('wgsl') ||
    msg.includes('jsep')
  );
}

async function disposeSessionSafely(session) {
  try {
    if (session && session.model && typeof session.model.dispose === 'function') {
      await session.model.dispose();
    }
  } catch (_e) {}
}

function extractMaskTensor(outputs, modelKey) {
  const spec = MODEL_SPECS[modelKey] || MODEL_SPECS['modnet'];
  if (!outputs || typeof outputs !== 'object') {
    throw new Error('Model tidak mengembalikan tensor mask.');
  }

  const candidate =
    outputs.output_image ||
    outputs.output ||
    outputs.alphas ||
    outputs.logits ||
    outputs[Object.keys(outputs)[0]];

  if (!candidate || !candidate.data || !candidate.dims) {
    throw new Error('Format output mask model tidak dikenali: ' + Object.keys(outputs).join(', '));
  }

  const dims = candidate.dims.map((d) => Number(d));
  let h = 0;
  let w = 0;
  if (dims.length === 4) {
    // [batch, channel, height, width]
    h = dims[2];
    w = dims[3];
  } else if (dims.length === 3) {
    // [batch, height, width] or [channel, height, width]
    h = dims[1];
    w = dims[2];
  } else if (dims.length === 2) {
    h = dims[0];
    w = dims[1];
  } else {
    throw new Error('Dimensi mask tidak didukung: ' + dims.join('x'));
  }

  const planeLen = w * h;
  const rawData = candidate.data;
  if (!planeLen || rawData.length < planeLen) {
    throw new Error('Ukuran data mask tidak sesuai dimensi.');
  }

  // Inspect value range to decide reliably whether sigmoid or min-max scaling is needed
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < planeLen; i++) {
    const v = Number(rawData[i]);
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }

  const mask = new Float32Array(planeLen);
  const applySigmoid = spec.needsSigmoid || minVal < -0.15 || maxVal > 1.15;

  if (applySigmoid) {
    for (let i = 0; i < planeLen; i++) {
      const v = Number(rawData[i]);
      const clamped = v < -20 ? -20 : v > 20 ? 20 : v;
      mask[i] = 1 / (1 + Math.exp(-clamped));
    }
  } else {
    // Check if values are already in [0, 255]
    if (maxVal > 1.5 && maxVal <= 255.5) {
      for (let i = 0; i < planeLen; i++) {
        const v = Number(rawData[i]) / 255;
        mask[i] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
    } else {
      const range = maxVal - minVal;
      // Only re-normalize tiny drift; preserve true zero/one confidence when valid
      if (minVal >= -0.05 && maxVal <= 1.05 && range > 0.05) {
        for (let i = 0; i < planeLen; i++) {
          const v = Number(rawData[i]);
          mask[i] = v < 0 ? 0 : v > 1 ? 1 : v;
        }
      } else if (range > 1e-6) {
        for (let i = 0; i < planeLen; i++) {
          const v = (Number(rawData[i]) - minVal) / range;
          mask[i] = v < 0 ? 0 : v > 1 ? 1 : v;
        }
      }
    }
  }

  return { mask, maskW: w, maskH: h };
}

async function runModelInference(session, modelKey, rawImage) {
  const { model, processor } = session;
  const spec = MODEL_SPECS[modelKey] || MODEL_SPECS['isnet-q8'];

  const inputs = await processor(rawImage);
  const pixelValues = inputs.pixel_values || inputs.input || inputs.input_image;
  if (!pixelValues) {
    disposeTensorsSafely(inputs);
    throw new Error('Gagal membuat tensor pixel_values dari gambar.');
  }

  // Match exact ONNX input tensor name dynamically when available
  let inputName = spec.inputKey;
  try {
    const onnxNames =
      (model.sessions && model.sessions.model && model.sessions.model.inputNames) ||
      (model.session && model.session.inputNames) ||
      null;
    if (Array.isArray(onnxNames) && onnxNames.length > 0) {
      inputName = onnxNames[0];
    }
  } catch (_e) {}

  let outputs = null;
  try {
    const feeds = { [inputName]: pixelValues };
    outputs = await model(feeds);
    // Extract mask into independent Float32Array BEFORE disposing ONNX output tensors
    return extractMaskTensor(outputs, modelKey);
  } finally {
    disposeTensorsSafely(outputs);
    disposeTensorsSafely(inputs);
  }
}

async function loadSession(modelKey, requestId, forceDevice) {
  const spec = MODEL_SPECS[modelKey] || MODEL_SPECS['modnet'];
  const caps = await detectCapabilities();

  const existing = loadedSessions.get(modelKey);
  if (existing && (!forceDevice || existing.device === forceDevice)) {
    return existing;
  }

  let attempts = buildLoadAttempts(modelKey, caps);
  if (forceDevice === 'wasm' || (forceDevice === 'webgpu' && spec.allowWebGpu === false)) {
    attempts = attempts.filter((a) => a.device === 'wasm');
  } else if (forceDevice === 'webgpu' && caps.webgpu && spec.allowWebGpu !== false) {
    attempts = attempts.filter((a) => a.device === 'webgpu');
    if (!attempts.length && (!Array.isArray(spec.gpuDtypes) || spec.gpuDtypes.length > 0)) {
      attempts.push({ device: 'webgpu', dtype: 'fp32' });
    }
  }
  if (!attempts.length) {
    const fallbackWasm = Array.isArray(spec.wasmDtypes) && spec.wasmDtypes.length ? spec.wasmDtypes[0] : 'fp32';
    attempts.push({ device: 'wasm', dtype: fallbackWasm });
  }

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    const attempt = attempts[i];
    try {
      const sizeHint = (spec.sizeLabels && spec.sizeLabels[attempt.dtype])
        || (attempt.dtype === 'fp16' ? spec.sizeLabelFp16 : spec.sizeLabelFp32);
      postProgress(
        requestId,
        'loading',
        8,
        `Menyiapkan ${spec.label} (${attempt.device.toUpperCase()} · ${attempt.dtype.toUpperCase()} · ±${sizeHint})...`,
        { device: attempt.device, dtype: attempt.dtype }
      );

      const fileProgress = new Map();
      const progressCallback = (info) => {
        if (!info) return;
        if (info.status === 'progress' && typeof info.progress === 'number') {
          const fname = info.file || 'model';
          fileProgress.set(fname, {
            loaded: Number(info.loaded || 0),
            total: Number(info.total || 0),
            progress: Number(info.progress || 0),
          });
          let totalLoaded = 0;
          let totalSize = 0;
          for (const f of fileProgress.values()) {
            totalLoaded += f.loaded;
            totalSize += f.total;
          }
          const pct = totalSize > 0 ? (totalLoaded / totalSize) * 100 : info.progress;
          const mbLoaded = (totalLoaded / (1024 * 1024)).toFixed(1);
          const mbTotal = totalSize > 0 ? (totalSize / (1024 * 1024)).toFixed(1) : '?';
          postProgress(
            requestId,
            'download',
            10 + pct * 0.42,
            `Mengunduh model lokal (${attempt.dtype.toUpperCase()}): ${mbLoaded} / ${mbTotal} MB (disimpan di perangkat)`,
            { device: attempt.device, dtype: attempt.dtype }
          );
        } else if (info.status === 'initiate' && info.file && info.file.endsWith('.onnx')) {
          postProgress(
            requestId,
            'loading',
            10,
            `Memuat bobot ${info.file.split('/').pop()}...`,
            { device: attempt.device, dtype: attempt.dtype }
          );
        }
      };

      const processor = await AutoProcessor.from_pretrained(spec.id);
      const modelOptions = {
        device: attempt.device,
        dtype: attempt.dtype,
        progress_callback: progressCallback,
      };
      const model = await AutoModel.from_pretrained(spec.id, modelOptions);

      const sessionObj = {
        modelKey,
        model,
        processor,
        device: attempt.device,
        dtype: attempt.dtype,
        label: spec.label,
      };
      loadedSessions.set(modelKey, sessionObj);
      return sessionObj;
    } catch (err) {
      lastErr = err;
      console.warn(`[remove-bg-worker] Gagal memuat ${modelKey} (${attempt.device}/${attempt.dtype}):`, err);
    }
  }

  throw new Error(
    'Gagal memuat model AI lokal di browser. ' +
    (lastErr && lastErr.message ? lastErr.message : 'Periksa koneksi internet untuk unduhan model pertama kali.')
  );
}

async function decodeImageToRgba(arrayBuffer, mimeType, maxOutputDim) {
  if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 12) {
    throw createCodedError('File gambar tidak valid atau kosong.', 'invalid-input');
  }
  if (arrayBuffer.byteLength > MAX_INPUT_BYTES) {
    throw createCodedError('Ukuran file terlalu besar (maksimal 25 MB untuk mode AI lokal).', 'too-large');
  }

  const sniffedMime = detectImageFormatFromBuffer(arrayBuffer);
  if (sniffedMime === 'video/container') {
    throw createCodedError(
      'File ini adalah video/klip Live Photo, bukan gambar statis. Ekstrak frame foto atau simpan sebagai JPG/PNG dulu.',
      'unsupported-video'
    );
  }

  const declaredMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
  const effectiveMime = sniffedMime || (ALLOWED_INPUT_MIMES.has(declaredMime) ? declaredMime : '');

  if (!sniffedMime) {
    throw createCodedError(
      'Isi file bukan gambar JPG/PNG/WebP yang dikenali (mungkin rusak, belum terunduh penuh dari cloud, atau format RAW/khusus kamera).',
      'invalid-format'
    );
  }

  const blob = new Blob([arrayBuffer], { type: effectiveMime });
  let bitmap = null;
  try {
    try {
      bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    } catch (_optErr) {
      // Fallback without imageOrientation option (fixes quirks on some Android Chrome builds / Motion Photos)
      bitmap = await createImageBitmap(blob);
    }
  } catch (_decodeErr) {
    if (effectiveMime === 'image/heic' || effectiveMime === 'image/heif') {
      throw createCodedError(
        'Format HEIC/HEIF (sering dari Live Photo/kamera HP) belum bisa dibuka di browser ini. Simpan/ubah ke JPG atau PNG dulu ya.',
        'unsupported-heic'
      );
    }
    if (effectiveMime === 'image/avif') {
      throw createCodedError(
        'Format AVIF ini tidak dapat dibuka di browser. Coba ubah ke JPG atau PNG dulu ya.',
        'unsupported-avif'
      );
    }
    throw createCodedError(
      'Gambar gagal didekode oleh browser (file mungkin korup atau encoding khusus kamera).',
      'decode-failed'
    );
  }

  let canvas = null;
  try {
    const origW = bitmap.width;
    const origH = bitmap.height;
    if (!origW || !origH || origW * origH > MAX_INPUT_PIXELS) {
      throw createCodedError('Resolusi gambar terlalu besar atau tidak valid (maksimal 40 MP).', 'too-large');
    }

    const cap = Math.max(512, Math.min(2600, Number(maxOutputDim) || 1600));
    const scale = Math.min(1, cap / Math.max(origW, origH));
    const w = Math.max(1, Math.round(origW * scale));
    const h = Math.max(1, Math.round(origH * scale));

    canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw createCodedError('Gagal menyiapkan kanvas memori di browser.', 'canvas-error', true);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);

    const imageData = ctx.getImageData(0, 0, w, h);
    const rawImage = new RawImage(new Uint8ClampedArray(imageData.data), w, h, 4).rgb();

    return {
      rgba: imageData.data,
      rawImage,
      width: w,
      height: h,
      origWidth: origW,
      origHeight: origH,
    };
  } finally {
    try { bitmap.close(); } catch (_e) {}
    if (canvas) {
      try { canvas.width = 0; canvas.height = 0; } catch (_e) {}
    }
  }
}

async function encodeCanvasBlob(rgba, width, height, outputFormat) {
  const canvas = new OffscreenCanvas(width, height);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw createCodedError('Gagal menyiapkan kanvas hasil.', 'canvas-error', true);
    }
    const outImageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
    ctx.putImageData(outImageData, 0, 0);
    const mime = outputFormat === 'webp' ? 'image/webp' : 'image/png';
    return await canvas.convertToBlob({ type: mime, quality: 1.0 });
  } finally {
    try { canvas.width = 0; canvas.height = 0; } catch (_e) {}
  }
}

self.addEventListener('message', async (event) => {
  const msg = event.data || {};
  const { type, requestId } = msg;

  try {
    if (type === 'capabilities') {
      const caps = await detectCapabilities();
      const cachedModels = await inspectCachedModels();
      self.postMessage({
        type: 'capabilities',
        requestId,
        caps,
        cachedModels,
        wasmOnlyModels: getWasmOnlyModels(),
      });
      return;
    }

    if (type === 'clear-cache') {
      const removed = await clearModelCache();
      self.postMessage({ type: 'clear-cache', requestId, removed });
      return;
    }

    if (type === 'remove-bg') {
      const requestedKey = typeof msg.modelKey === 'string' ? msg.modelKey : '';
      const modelKey = hasOwn(MODEL_SPECS, requestedKey) ? requestedKey : 'isnet-q8';
      const options = (msg.options && typeof msg.options === 'object') ? msg.options : {};
      const safeEdge = Number.isFinite(Number(options.edgeRefinement))
        ? Math.max(0, Math.min(100, Number(options.edgeRefinement)))
        : 35;
      const tStart = performance.now();

      postProgress(requestId, 'decode', 4, 'Membaca gambar...');
      let decoded = await decodeImageToRgba(msg.buffer, msg.mimeType, options.maxOutputDim);

      let session = await loadSession(modelKey, requestId, options.forceDevice);
      let maskResult;
      try {
        postProgress(
          requestId,
          'infer',
          56,
          `Menganalisis subjek dengan ${session.label} (${session.device.toUpperCase()} · ${session.dtype.toUpperCase()})...`,
          { device: session.device, dtype: session.dtype }
        );
        maskResult = await runModelInference(session, modelKey, decoded.rawImage);
      } catch (inferErr) {
        if (session.device === 'webgpu') {
          console.warn('[remove-bg-worker] WebGPU inference gagal, beralih ke WASM:', inferErr);
          await disposeSessionSafely(session);
          loadedSessions.delete(modelKey);
          session = await loadSession(modelKey, requestId, 'wasm');
          postProgress(
            requestId,
            'infer',
            60,
            `Menjalankan ulang dengan CPU / WASM (${session.dtype.toUpperCase()})...`,
            { device: session.device, dtype: session.dtype }
          );
          maskResult = await runModelInference(session, modelKey, decoded.rawImage);
        } else {
          if (isFatalWorkerError(inferErr)) {
            await disposeSessionSafely(session);
            loadedSessions.delete(modelKey);
            throw createCodedError(
              'Memori perangkat penuh saat memproses foto. Sistem akan memulihkan mesin AI otomatis.',
              'oom',
              true
            );
          }
          if (isWebGpuKernelError(inferErr)) {
            await disposeSessionSafely(session);
            loadedSessions.delete(modelKey);
            throw createCodedError(
              'Perangkat GPU tidak mendukung operasi model ini. Muat ulang halaman agar memakai mode CPU / WASM Q8.',
              'webgpu-unsupported',
              true
            );
          }
          throw inferErr;
        }
      }

      // Free raw RGB image immediately before post-processing to cut peak RAM
      decoded.rawImage = null;
      const { mask, maskW, maskH } = maskResult;

      postProgress(
        requestId,
        'refine',
        78,
        'Membersihkan bintik, menerapkan Guided Filter & Defringing tepi...',
        { device: session.device, dtype: session.dtype }
      );

      let refined = refineAndCompositeMask(
        decoded.rgba,
        decoded.width,
        decoded.height,
        mask,
        maskW,
        maskH,
        {
          edgeRefinement: safeEdge,
          guidedFilterEnabled: options.guidedFilterEnabled !== false,
          removeSpeckles: options.removeSpeckles !== false,
          defringe: options.defringe !== false,
          bgColor: options.bgColor || 'transparent',
        }
      );

      const width = decoded.width;
      const height = decoded.height;
      const origWidth = decoded.origWidth;
      const origHeight = decoded.origHeight;
      decoded.rgba = null;
      decoded = null;

      postProgress(requestId, 'encode', 94, 'Menyimpan gambar hasil presisi...');
      const blob = await encodeCanvasBlob(
        refined.rgba,
        width,
        height,
        options.outputFormat || 'png'
      );
      const outBuffer = await blob.arrayBuffer();
      const alphaLen = refined.alpha.length;
      const alphaBytes = new Uint8Array(alphaLen);
      for (let i = 0; i < alphaLen; i++) {
        const a = refined.alpha[i];
        alphaBytes[i] = a <= 0 ? 0 : a >= 1 ? 255 : Math.round(a * 255);
      }
      const stats = refined.stats;
      refined = null;
      const alphaBuffer = alphaBytes.buffer;
      const elapsedMs = Math.round(performance.now() - tStart);

      self.postMessage(
        {
          type: 'result',
          requestId,
          buffer: outBuffer,
          alphaBuffer,
          mimeType: blob.type || 'image/png',
          width,
          height,
          origWidth,
          origHeight,
          maskW,
          maskH,
          modelKey,
          modelLabel: session.label,
          device: session.device,
          dtype: session.dtype,
          elapsedMs,
          stats,
        },
        [outBuffer, alphaBuffer]
      );
      return;
    }

    throw new Error('Perintah worker tidak dikenali: ' + String(type));
  } catch (err) {
    const fatal = Boolean((err && err.fatal) || isFatalWorkerError(err));
    if (fatal) {
      for (const s of loadedSessions.values()) {
        await disposeSessionSafely(s);
      }
      loadedSessions.clear();
    }
    self.postMessage({
      type: 'error',
      requestId,
      code: (err && err.code) ? String(err.code) : '',
      fatal,
      message: err && err.message ? err.message : String(err),
    });
  }
});
