export const RAMPS = {
  classic: ' .:-=+*#%@',
  soft: ' ·:oO0',
  binary: ' 01',
  type: ' .aesxkHM@',
};

export const THEMES = {
  silver: [0.88, 0.94, 0.92],
  amber: [1.0, 0.77, 0.48],
  sage: [0.73, 0.9, 0.63],
  lavender: [0.83, 0.73, 1.0],
  original: [1, 1, 1],
};

export const DEFAULTS = {
  density: 260, exposure: 1.15, contrast: 1.05,
  ramp: 'classic', theme: 'silver', words: '',
  zoom: true, motion: true, blink: true, interaction: true,
};

export const PROJECT_VERSION = 1;
export const WORD_LIMIT = 120;
export const GLYPH_LIMIT = 28;
export const SPELL_LIMIT = 100;

export const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
export const smooth = (v) => { const t = clamp(v); return t * t * (3 - 2 * t); };
export const hash = (n) => { const x = Math.sin(n * 127.1 + 19.7) * 43758.5453; return x - Math.floor(x); };

export function normalizeRect(rect) {
  const x1 = clamp(Math.min(rect[0], rect[2]));
  const y1 = clamp(Math.min(rect[1], rect[3]));
  const x2 = clamp(Math.max(rect[0], rect[2]));
  const y2 = clamp(Math.max(rect[1], rect[3]));
  return x2 - x1 >= 0.08 && y2 - y1 >= 0.08 ? [x1, y1, x2, y2] : null;
}

// Interpolate visible rectangles, not screen offsets. Every intermediate
// rectangle contains the focus rectangle, including on portrait displays.
export function framing(viewWidth, viewHeight, imageWidth, imageHeight, focus, progress) {
  const p = smooth(progress);
  const box = [focus[0] * p, focus[1] * p, 1 + (focus[2] - 1) * p, 1 + (focus[3] - 1) * p];
  const bw = (box[2] - box[0]) * imageWidth;
  const bh = (box[3] - box[1]) * imageHeight;
  const scale = Math.min(viewWidth * 0.86 / bw, viewHeight * 0.88 / bh);
  return {
    scale,
    x: viewWidth * 0.5 - (box[0] + box[2]) * 0.5 * imageWidth * scale,
    y: viewHeight * 0.49 - (box[1] + box[3]) * 0.5 * imageHeight * scale,
  };
}

export function blinkAt(time) {
  const cycle = time % 5.7;
  if (cycle < 5.3) return 0;
  const t = cycle - 5.3;
  if (t < 0.09) return smooth(t / 0.09);
  if (t < 0.13) return 1;
  return 1 - smooth((t - 0.13) / 0.27);
}

// One complete blink cycle across a loop, resting at both endpoints.
export function loopBlink(progress) {
  return blinkAt(clamp(progress) * 5.7);
}

// Keep user-supplied text safe to store and render. Newlines stay for the
// textarea; other control characters are dropped.
export function sanitizeWords(value) {
  if (typeof value !== 'string') return '';
  const clean = value.normalize('NFC').replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return Array.from(clean).slice(0, WORD_LIMIT).join('');
}

export function collectGlyphs(text, limit = GLYPH_LIMIT) {
  if (typeof text !== 'string') return '';
  const seen = new Set();
  const glyphs = [];
  for (const glyph of text.normalize('NFC')) {
    if (glyphs.length >= limit) break;
    if (/\s/.test(glyph) || seen.has(glyph)) continue;
    seen.add(glyph);
    glyphs.push(glyph);
  }
  return glyphs.join('');
}

// Order glyphs from least to most ink so the existing luminance ramp maps
// naturally onto the user's own alphabet.
export function rankGlyphs(glyphs, measure) {
  const items = [...glyphs].map((glyph, index) => ({ glyph, index, ink: measure(glyph) }));
  items.sort((a, b) => a.ink - b.ink || a.index - b.index);
  return items.map(item => item.glyph).join('');
}

export function validateProject(value) {
  if (!value || typeof value !== 'object' || value.app !== 'veyloglyph' || value.version !== PROJECT_VERSION) return null;
  if (typeof value.image !== 'string' || value.image.length > 16_000_000) return null;
  if (!/^data:image\/(?:png|jpeg|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(value.image)) return null;
  const focus = Array.isArray(value.focus) ? normalizeRect(value.focus) : null;
  if (!focus) return null;
  const eyes = Array.isArray(value.eyes) && value.eyes.length === 4 && value.eyes.every(Number.isFinite)
    ? value.eyes.map(eye => eye < 0 ? -1 : clamp(eye))
    : [-1, -1, -1, -1];
  const name = typeof value.name === 'string'
    ? value.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120) || 'Untitled portrait'
    : 'Untitled portrait';
  return {
    settings: validateSettings(value.settings),
    focus,
    eyes,
    name,
    image: value.image,
  };
}

// Look links carry style only. The photo never enters the URL.
export function encodeLook(settings) {
  const json = JSON.stringify(validateSettings(settings));
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeLook(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 4000) return null;
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (!parsed || typeof parsed !== 'object') return null;
    if (!['density', 'exposure', 'contrast', 'ramp', 'theme', 'words', 'zoom', 'motion', 'blink', 'interaction'].some(key => key in parsed)) return null;
    return validateSettings(parsed);
  } catch {
    return null;
  }
}

export function validateSettings(values = {}) {
  if (!values || typeof values !== 'object') values = {};
  const out = { ...DEFAULTS };
  for (const [key, min, max] of [['density', 60, 360], ['exposure', 0.6, 1.8], ['contrast', 0.6, 1.6]]) {
    if (Number.isFinite(values[key])) out[key] = clamp(values[key], min, max);
  }
  out.density = Math.round(out.density / 20) * 20;
  out.words = sanitizeWords(values.words);
  if ((values.ramp === 'words' || values.ramp === 'spell') && collectGlyphs(out.words).length >= 2) out.ramp = values.ramp;
  else if (Object.hasOwn(RAMPS, values.ramp)) out.ramp = values.ramp;
  if (Object.hasOwn(THEMES, values.theme)) out.theme = values.theme;
  for (const key of ['zoom', 'motion', 'blink', 'interaction']) {
    if (typeof values[key] === 'boolean') out[key] = values[key];
  }
  return out;
}

// Keep image colors and luminance separate. Contrast changes do not require
// sampling the photo or rebuilding GPU buffers.
export function samplePixels(data, width, height, columns) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || data.length !== width * height * 4) {
    throw new Error('Invalid image dimensions or pixel buffer.');
  }
  if (!Number.isFinite(columns) || columns < 1) throw new Error('Invalid character density.');
  // Extreme panoramas and narrow scans must not allocate millions of cells.
  columns = Math.max(1, Math.min(360, Math.round(columns), Math.floor(Math.sqrt(120_000 / (height / width * 0.64)))));
  const rows = Math.max(1, Math.round(columns * height / width * 0.64));
  const cw = width / columns, ch = height / rows;
  const luminances = [];
  for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
    const i = (y * width + x) * 4;
    if (data[i + 3] > 30) luminances.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  }
  luminances.sort((a, b) => a - b);
  let low = luminances[Math.floor(luminances.length * 0.01)] ?? 0;
  let high = luminances[Math.floor(luminances.length * 0.995)] ?? 255;
  if (high - low < 8) { low = 0; high = 255; }
  const span = Math.max(50, high - low);
  const result = [];
  for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
    const x0 = Math.floor(col * cw), x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((col + 1) * cw)));
    const y0 = Math.floor(row * ch), y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((row + 1) * ch)));
    let red = 0, green = 0, blue = 0, alpha = 0, samples = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * 4, a = data[i + 3] / 255;
      red += data[i] * a; green += data[i + 1] * a; blue += data[i + 2] * a;
      alpha += a; samples++;
    }
    if (alpha / samples < 0.25) continue;
    red /= alpha; green /= alpha; blue /= alpha;
    const lum = clamp((0.2126 * red + 0.7152 * green + 0.0722 * blue - low) / span);
    result.push((col + 0.5) * cw, (row + 0.5) * ch, lum, hash(col + row * columns), red / 255, green / 255, blue / 255);
  }
  return { cells: new Float32Array(result), count: result.length / 7, cw, ch, width, height };
}
