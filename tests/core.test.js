import test from 'node:test';
import assert from 'node:assert/strict';
import { framing, normalizeRect, validateSettings, validateProject, samplePixels, blinkAt, loopBlink, collectGlyphs, rankGlyphs, sanitizeWords, encodeLook, decodeLook, PROJECT_VERSION, RAMPS, DEFAULTS } from '../src/core.js';

test('framing keeps the full head inside every intermediate camera view', () => {
  const focus = [0.02, 0, 0.66, 0.66];
  for (const [w, h] of [[1432, 784], [375, 812], [1920, 1080], [812, 375], [320, 400]]) {
    for (let step = 0; step <= 100; step++) {
      const c = framing(w, h, 640, 640, focus, step / 100);
      assert(focus[0] * 640 * c.scale + c.x >= 0);
      assert(focus[2] * 640 * c.scale + c.x <= w);
      assert(focus[1] * 640 * c.scale + c.y >= 0);
      assert(focus[3] * 640 * c.scale + c.y <= h);
    }
  }
});

test('full view preserves arbitrary image aspect ratios without clipping', () => {
  for (const [iw, ih] of [[1200, 600], [600, 1200], [640, 640]]) {
    const c = framing(375, 812, iw, ih, [0, 0, 1, 1], 0);
    assert(c.x >= 0 && c.y >= 0);
    assert(iw * c.scale + c.x <= 375);
    assert(ih * c.scale + c.y <= 812);
  }
});

test('focus rectangles normalize reversed drags, clamp edges, and reject tiny boxes', () => {
  assert.deepEqual(normalizeRect([0.8, 0.9, 0.1, 0.2]), [0.1, 0.2, 0.8, 0.9]);
  assert.deepEqual(normalizeRect([-1, -1, 2, 2]), [0, 0, 1, 1]);
  assert.equal(normalizeRect([0.1, 0.1, 0.11, 0.12]), null);
});

test('stored preferences cannot introduce invalid rendering values', () => {
  assert.deepEqual(validateSettings(null), DEFAULTS);
  assert.deepEqual(validateSettings('invalid'), DEFAULTS);
  const result = validateSettings({ density: 999, exposure: NaN, contrast: -1, theme: '__proto__', ramp: 'missing', motion: 'yes' });
  assert.equal(result.density, 360);
  assert.equal(validateSettings({ density: 1 }).density, 60);
  assert.equal(result.exposure, DEFAULTS.exposure);
  assert.equal(result.contrast, 0.6);
  assert.equal(result.theme, 'silver');
  assert.equal(result.ramp, 'classic');
  assert.equal(result.motion, true);
});

test('transparent images do not create visible cells', () => {
  const result = samplePixels(new Uint8ClampedArray(4 * 16 * 16), 16, 16, 8);
  assert.equal(result.count, 0);
});

test('sampling produces finite colors and bounds for dark, flat, and tiny images', () => {
  for (const value of [0, 64, 255]) {
    const data = new Uint8ClampedArray(4 * 8 * 8);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = data[i + 1] = data[i + 2] = value;
      data[i + 3] = 255;
    }
    const scene = samplePixels(data, 8, 8, 12);
    assert(scene.count > 0);
    assert([...scene.cells].every(Number.isFinite));
    if (value === 255) assert.equal(scene.cells[2], 1);
    for (let i = 0; i < scene.cells.length; i += 7) {
      assert(scene.cells[i] >= 0 && scene.cells[i] <= 8);
      assert(scene.cells[i + 1] >= 0 && scene.cells[i + 1] <= 8);
      assert(scene.cells[i + 2] >= 0 && scene.cells[i + 2] <= 1);
    }
  }
});

test('extremely narrow images have a bounded cell count', () => {
  const pixels = new Uint8ClampedArray(4 * 1024).fill(255);
  const result = samplePixels(pixels, 1, 1024, 360);
  assert(result.count <= 120_360);
  assert(result.cells.length <= 120_360 * 7);
});

test('sampling normalizes luminance percentiles across dynamic range', () => {
  const w = 20, h = 20;
  const data = new Uint8ClampedArray(4 * w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const v = y < 10 ? 40 : 200;
    data[i] = data[i + 1] = data[i + 2] = v;
    data[i + 3] = 255;
  }
  data[0] = data[1] = data[2] = 0;
  data[(w * (h - 1)) * 4] = data[(w * (h - 1)) * 4 + 1] = data[(w * (h - 1)) * 4 + 2] = 255;
  const scene = samplePixels(data, w, h, 10);
  const lums = [];
  for (let i = 2; i < scene.cells.length; i += 7) lums.push(scene.cells[i]);
  assert(Math.min(...lums) <= 0.05);
  assert(Math.max(...lums) >= 0.95);
});

test('invalid pixel buffers and densities are rejected', () => {
  assert.throws(() => samplePixels(new Uint8Array(4), 0, 0, 260));
  assert.throws(() => samplePixels(new Uint8Array(4), 1, 1, Infinity));
});

test('blink controller stays bounded and contains open and closed intervals', () => {
  for (let t = 0; t < 60; t += 0.013) assert(blinkAt(t) >= 0 && blinkAt(t) <= 1);
  assert.equal(blinkAt(1), 0);
  assert.equal(blinkAt(5.41), 1);
});

test('glyph ramps begin with transparent space and contain usable characters', () => {
  for (const ramp of Object.values(RAMPS)) {
    assert.equal(ramp[0], ' ');
    assert(ramp.length >= 3);
  }
});

test('word alphabets are unique, safe, bounded, and ordered by ink', () => {
  assert.equal(sanitizeWords('  a\u0000b\nc  '), '  ab\nc  ');
  assert.equal(sanitizeWords('x'.repeat(500)).length, 120);
  assert.equal(collectGlyphs('a a b c b'), 'abc');
  assert.equal(collectGlyphs('a b c d e', 3), 'abc');
  assert.equal(collectGlyphs('   '), '');
  assert.equal(rankGlyphs('abc', glyph => ({ a: 3, b: 1, c: 2 })[glyph]), 'bca');
  assert.equal(rankGlyphs('abc', () => 1), 'abc');
});

test('word ramp settings require at least two distinct characters', () => {
  const words = validateSettings({ ramp: 'words', words: 'Veylo' });
  assert.equal(words.ramp, 'words');
  assert.equal(words.words, 'Veylo');
  assert.equal(validateSettings({ ramp: 'words', words: 'a a' }).ramp, 'classic');
  assert.equal(validateSettings({ ramp: 'words' }).ramp, 'classic');
  assert.equal(validateSettings({ ramp: 'words', words: 'ab' }).ramp, 'words');
  assert.equal(validateSettings({ ramp: 'spell', words: 'ab' }).ramp, 'spell');
  assert.equal(validateSettings({ ramp: 'spell', words: 'a' }).ramp, 'classic');
});

test('look links round-trip style and never carry a photo', () => {
  const look = encodeLook({ theme: 'amber', ramp: 'spell', words: 'Stay curious', density: 140, motion: false });
  assert.doesNotMatch(look, /data:image/);
  assert.match(look, /^[A-Za-z0-9_-]+$/);
  const restored = decodeLook(look);
  assert.equal(restored.theme, 'amber');
  assert.equal(restored.ramp, 'spell');
  assert.equal(restored.words, 'Stay curious');
  assert.equal(restored.density, 140);
  assert.equal(restored.motion, false);
  assert.equal(decodeLook('not-base64'), null);
  assert.equal(decodeLook(''), null);
  assert.equal(decodeLook(null), null);
  assert.equal(decodeLook(encodeLook({ ramp: 'spell', words: '你好世界' })).words, '你好世界');
});

test('loop blink rests at both endpoints and stays bounded', () => {
  assert.equal(loopBlink(0), 0);
  assert.equal(loopBlink(1), 0);
  for (let p = 0; p <= 1; p += 0.01) assert(loopBlink(p) >= 0 && loopBlink(p) <= 1);
});

test('project files round-trip and reject malformed or oversized data', () => {
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const project = validateProject({
    app: 'veyloglyph', version: PROJECT_VERSION, name: '  A portrait\u0000  ',
    image, focus: [0.9, 0.8, 0.1, 0.2], eyes: [0.4, 0.5, -1, 2],
    settings: { ramp: 'words', words: 'hello', density: 999 },
  });
  assert.equal(project.name, 'A portrait');
  assert.deepEqual(project.focus, [0.1, 0.2, 0.9, 0.8]);
  assert.deepEqual(project.eyes, [0.4, 0.5, -1, 1]);
  assert.equal(project.settings.ramp, 'words');
  assert.equal(project.settings.density, 360);
  const spellProject = validateProject({
    app: 'veyloglyph', version: PROJECT_VERSION, name: 'Spell', image,
    focus: [0, 0, 1, 1], settings: { ramp: 'spell', words: 'Stay curious' },
  });
  assert.equal(spellProject.settings.ramp, 'spell');
  assert.equal(spellProject.settings.words, 'Stay curious');
  assert.equal(validateProject(null), null);
  assert.equal(validateProject({ app: 'other', version: 1, image, focus: [0, 0, 1, 1] }), null);
  assert.equal(validateProject({ app: 'veyloglyph', version: 2, image, focus: [0, 0, 1, 1] }), null);
  assert.equal(validateProject({ app: 'veyloglyph', version: 1, image: 'https://example.com/a.png', focus: [0, 0, 1, 1] }), null);
  assert.equal(validateProject({ app: 'veyloglyph', version: 1, image, focus: [0, 0, 0.01, 0.01] }), null);
  assert.equal(validateProject({ app: 'veyloglyph', version: 1, image: 'data:image/png;base64,' + 'A'.repeat(16_000_001), focus: [0, 0, 1, 1] }), null);
});
