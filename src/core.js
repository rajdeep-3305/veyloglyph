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
  ramp: 'classic', theme: 'silver',
  zoom: true, motion: true, blink: true, interaction: true,
};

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

