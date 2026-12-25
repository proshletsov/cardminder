// Ленивый JS-fallback для распознавания QR (когда нет BarcodeDetector).
// Собирается отдельным ассетом webapp/qr-decoder.js и грузится только при сканировании.
// Для «дырявых» термочеков после jsQR пробует порог по яркости бумаги и
// морфологическое открытие: оно заполняет белые пропуски печати в тёмных модулях.
import jsQR from 'jsqr';

const PREPROCESS_VARIANTS = [
  { factor: 0.82, kernel: 3 },
  { factor: 0.86, kernel: 3 },
  { factor: 0.82, kernel: 5 },
  { factor: 0.78, kernel: 3 },
  { factor: 0.86, kernel: 5 },
];
let nextVariantIndex = 0;

function decodeRaw(rgba, width, height) {
  try {
    const code = jsQR(rgba, width, height);
    return code && code.data ? String(code.data) : '';
  } catch (err) {
    return '';
  }
}

function buildGrayscale(rgba, width, height) {
  const total = width * height;
  const gray = new Uint8Array(total);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; j < total; i += 4, j++) {
    const v = (rgba[i] * 306 + rgba[i + 1] * 601 + rgba[i + 2] * 117) >> 10;
    gray[j] = v;
    hist[v]++;
  }
  const target = Math.floor(total * 0.9);
  let acc = 0;
  let paper = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= target) {
      paper = v;
      break;
    }
  }
  return { gray, paper };
}

// Раздельный min/max-фильтр (морфология): min сужает светлые участки,
// max возвращает их обратно — белые пропуски внутри тёмных модулей закрываются.
function minMaxPass(src, width, height, radius, isMin) {
  const tmp = new Uint8Array(width * height);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let v = isMin ? 255 : 0;
      for (let d = -radius; d <= radius; d++) {
        const xx = x + d < 0 ? 0 : x + d >= width ? width - 1 : x + d;
        const p = src[row + xx];
        if (isMin ? p < v : p > v) v = p;
      }
      tmp[row + x] = v;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = isMin ? 255 : 0;
      for (let d = -radius; d <= radius; d++) {
        const yy = y + d < 0 ? 0 : y + d >= height ? height - 1 : y + d;
        const p = tmp[yy * width + x];
        if (isMin ? p < v : p > v) v = p;
      }
      out[y * width + x] = v;
    }
  }
  return out;
}

function decodeThresholded(gray, width, height, threshold, kernel) {
  const total = width * height;
  const bin = new Uint8Array(total);
  for (let i = 0; i < total; i++) bin[i] = gray[i] > threshold ? 255 : 0;
  const radius = kernel >> 1;
  const opened = minMaxPass(
    minMaxPass(bin, width, height, radius, true),
    width,
    height,
    radius,
    false,
  );
  const rgba = new Uint8ClampedArray(total * 4);
  for (let i = 0, j = 0; i < total; i++, j += 4) {
    const v = opened[i];
    rgba[j] = v;
    rgba[j + 1] = v;
    rgba[j + 2] = v;
    rgba[j + 3] = 255;
  }
  try {
    const code = jsQR(rgba, width, height, { inversionAttempts: 'dontInvert' });
    return code && code.data ? String(code.data) : '';
  } catch (err) {
    return '';
  }
}

/**
 * Декодирует QR из ImageData.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} imageData
 * @param {{maxAttempts?: number}} [options] — для камеры можно передать 1:
 *   тогда за вызов пробуется один вариант предобработки, а следующие кадры
 *   начнут со следующего варианта.
 * @returns {string}
 */
function decodeQrImageData(imageData, options) {
  try {
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) return '';
    const width = imageData.width;
    const height = imageData.height;
    const rgba = imageData.data;
    if (rgba.length !== width * height * 4) return '';
    const raw = decodeRaw(rgba, width, height);
    if (raw) return raw;
    const { gray, paper } = buildGrayscale(rgba, width, height);
    if (!paper || paper < 24) return '';
    const opts = options && typeof options === 'object' ? options : {};
    const requested = Number.isFinite(Number(opts.maxAttempts))
      ? Math.floor(Number(opts.maxAttempts))
      : PREPROCESS_VARIANTS.length;
    const maxAttempts = Math.max(1, Math.min(PREPROCESS_VARIANTS.length, requested));
    const rotate = maxAttempts < PREPROCESS_VARIANTS.length;
    let start = 0;
    if (rotate) {
      start = nextVariantIndex % PREPROCESS_VARIANTS.length;
      nextVariantIndex = (nextVariantIndex + maxAttempts) % PREPROCESS_VARIANTS.length;
    }
    for (let i = 0; i < maxAttempts; i++) {
      const variant = PREPROCESS_VARIANTS[(start + i) % PREPROCESS_VARIANTS.length];
      const threshold = Math.round(paper * variant.factor);
      const text = decodeThresholded(gray, width, height, threshold, variant.kernel);
      if (text) return text;
    }
    return '';
  } catch (err) {
    return '';
  }
}

if (typeof window !== 'undefined') {
  window.CardMinderDecodeQr = decodeQrImageData;
}
