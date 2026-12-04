import { clamp, smooth, framing, blinkAt, normalizeRect, samplePixels, validateSettings, validateProject, sanitizeWords, collectGlyphs, PROJECT_VERSION, GLYPH_LIMIT } from './core.js';
import { createRenderer } from './renderer.js';

const $ = id => document.getElementById(id);
const canvas = $('portrait'), stage = $('stage');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let stored = {};
try {
  // Preserve preferences saved before the project was renamed.
  stored = JSON.parse(localStorage.getItem('veyloglyph.settings') ?? localStorage.getItem('afterimage.settings') ?? '{}');
} catch { /* Storage is optional. */ }
const settings = validateSettings(stored);
if (reducedMotion) Object.assign(settings, { motion: false, zoom: false, blink: false });

let renderer;
let source = null, scene = null, sourceVersion = 0, sourceName = 'The first portrait';
let focus = [0.02, 0, 0.66, 0.66], eyes = [134 / 640, 208 / 640, 229 / 640, 207 / 640];
let time = reducedMotion ? 10 : 0, paused = false, intro = !reducedMotion, dirty = true;
let last = performance.now(), width = 1, height = 1;
let pointer = [-1000, -1000, 0], ripple = [-1000, -1000, 2];
let rippleStart = -100, toastTimer, rebuildTimer;
let draftFocus, draftEyes, tool = 'frame', drawing = false, dragStart;
let contextLost = false, exportBusy = false;

function notify(message) {
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 4200);
}

function persist() {
  try { localStorage.setItem('veyloglyph.settings', JSON.stringify(settings)); } catch { /* Private browsing may block storage. */ }
}

function syncControls() {
  for (const name of ['density', 'exposure', 'contrast']) {
    $(name).value = settings[name];
    $(`${name}-value`).textContent = name === 'density' ? settings[name] : settings[name].toFixed(2);
  }
  $('ramp').value = settings.ramp;
  $('words').value = settings.words;
  $('word-count').textContent = `${collectGlyphs(settings.words).length} / ${GLYPH_LIMIT}`;
  for (const name of ['zoom', 'motion', 'blink', 'interaction']) $(name).checked = settings[name];
  document.querySelectorAll('[data-theme]').forEach(button => {
    const active = button.dataset.theme === settings.theme;
    button.classList.toggle('selected', active);
    button.setAttribute('aria-pressed', String(active));
  });
  $('theme-name').textContent = settings.theme[0].toUpperCase() + settings.theme.slice(1);
  $('pause').textContent = paused ? 'Play' : 'Pause';
  $('pause').setAttribute('aria-pressed', String(paused));
}

function resize() {
  const rect = stage.getBoundingClientRect();
  width = Math.max(1, rect.width);
  height = Math.max(1, rect.height);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  dirty = true;
}

function rebuild() {
  if (!source || !renderer) return;
  const ctx = source.getContext('2d', { willReadFrequently: true });
  scene = samplePixels(ctx.getImageData(0, 0, source.width, source.height).data, source.width, source.height, settings.density);
  renderer.setScene(scene);
  $('cell-count').textContent = `${scene.count.toLocaleString()} CHARACTERS`;
  dirty = true;
}

function replay() {
  time = reducedMotion ? 10 : 0;
  intro = !reducedMotion;
  paused = false;
  ripple = [-1000, -1000, 2];
  pointer = [-1000, -1000, 0];
  last = performance.now();
  dirty = true;
  syncControls();
}

async function loadPhoto(url, name, options = {}) {
  const { demo = false, focus: savedFocus, eyes: savedEyes } = options;
  const version = ++sourceVersion;
  $('loading').classList.remove('hidden');
  $('loading').lastElementChild.textContent = 'Finding the details…';
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (version !== sourceVersion) return;
    if (image.naturalWidth < 32 || image.naturalHeight < 32) throw new Error('Use an image at least 32 × 32 pixels.');
    if (image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error('Use an image smaller than 40 megapixels.');
    const ratio = Math.min(1, 1024 / Math.max(image.naturalWidth, image.naturalHeight));
    const next = document.createElement('canvas');
    next.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    next.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    next.getContext('2d').drawImage(image, 0, 0, next.width, next.height);
    source = next;
    sourceName = name;
    focus = (savedFocus && normalizeRect(savedFocus)) || (demo ? [0.02, 0, 0.66, 0.66] : [0, 0, 1, 1]);
    eyes = Array.isArray(savedEyes) && savedEyes.length === 4 ? savedEyes : demo ? [134 / 640, 208 / 640, 229 / 640, 207 / 640] : [-1, -1, -1, -1];
    $('thumbnail').src = source.toDataURL('image/png');
    $('source-name').textContent = name;
    $('source-size').textContent = `${image.naturalWidth} × ${image.naturalHeight} · on-device`;
    rebuild();
    replay();
    if (!demo && !savedFocus) notify('Photo ready. Adjust framing to choose the close-up and mark the eyes.');
    return true;
  } catch (error) {
    if (version === sourceVersion) {
      notify(error.message || 'This photo could not be opened.');
      if (!source) $('loading').lastElementChild.textContent = 'Choose a photo using the Source control.';
    }
    return false;
  } finally {
    if (version === sourceVersion && source) $('loading').classList.add('hidden');
  }
}

function chooseFile(file) {
  if (!file) return;
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(file.type)) {
    notify('Choose a JPG, PNG, WebP or AVIF image.');
    return;
  }
  if (file.size > 20 * 1024 * 1024) { notify('Choose an image smaller than 20 MB.'); return; }
  const url = URL.createObjectURL(file);
  loadPhoto(url, file.name).finally(() => URL.revokeObjectURL(url));
}

function state() {
  const progress = settings.zoom ? smooth((time - 4.7) / 4.0) : 0;
  const camera = framing(width, height, scene.width, scene.height, focus, progress);
  if (settings.motion && time > 4) {
    camera.x += Math.sin(time * 0.29) * 0.7;
    camera.y += Math.sin(time * 0.8) * 0.45;
  }
  const eyePixels = eyes.map((v, i) => v < 0 ? -100 : v * (i % 2 ? scene.height : scene.width));
  const clickAge = time - rippleStart;
  return {
    settings, time, intro, camera, focus, width, height,
    eyes: eyePixels, blink: settings.blink && time > 4 ? blinkAt(time) : 0,
    pointer: settings.interaction ? pointer : [-1000, -1000, 0],
    ripple: settings.interaction && clickAge >= 0 && clickAge < 1 ? [ripple[0], ripple[1], clickAge] : [-1000, -1000, 2],
  };
}

function draw() {
  if (!scene || !renderer || contextLost) return;
  renderer.render(state());
  $('phase').textContent = time < 3.7 && intro ? '01 / Becoming' : settings.zoom && time < 8.7 ? '02 / Finding focus' : '03 / A quiet presence';
  dirty = false;
}

function tick(now) {
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  if (!paused && !contextLost && !document.hidden && source) time += dt;
  const live = !paused && (time < 9 || settings.motion || settings.blink || settings.interaction && pointer[2] > 0 || time - rippleStart < 1);
  if (dirty || live) draw();
  requestAnimationFrame(tick);
}

function point(event) {
  const rect = canvas.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}

function move(event) {
  pointer = [...point(event), 1];
  dirty = true;
}

function leave() { pointer = [-1000, -1000, 0]; dirty = true; }

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function exportImage() {
  if (!scene || exportBusy || contextLost) return;
  exportBusy = true;
  $('export').disabled = true;
  try {
    draw();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Image export failed. Try again.');
    download(blob, `veyloglyph-${settings.theme}-${Date.now()}.png`);
    notify('Canvas exported as PNG. Interface not included.');
  } catch (error) { notify(error.message); }
  finally { exportBusy = false; $('export').disabled = false; }
}

function saveProject() {
  if (!source) return;
  try {
    const project = {
      app: 'veyloglyph',
      version: PROJECT_VERSION,
      name: sourceName,
      image: source.toDataURL('image/png'),
      focus,
      eyes,
      settings,
    };
    download(new Blob([JSON.stringify(project)], { type: 'application/json' }), `veyloglyph-project-${Date.now()}.json`);
    notify('Project saved with its photo, framing, words, and settings.');
  } catch { notify('This project could not be saved.'); }
}

async function openProject(file) {
  if (!file) return;
  if (file.size > 30 * 1024 * 1024) { notify('Choose a project smaller than 30 MB.'); return; }
  try {
    const project = validateProject(JSON.parse(await file.text()));
    if (!project) throw new Error('This file is not a Veyloglyph project.');
    Object.assign(settings, project.settings);
    persist();
    syncControls();
    const loaded = await loadPhoto(project.image, project.name, { focus: project.focus, eyes: project.eyes });
    if (loaded) notify('Project opened. The photo, framing, words, and settings are restored.');
  } catch (error) {
    notify(error.message || 'This project could not be opened.');
  }
}

async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await stage.requestFullscreen();
  } catch { notify('Fullscreen is not available in this browser.'); }
}

const editorCanvas = $('focus-canvas');
function drawEditor() {
  if (!source) return;
  const scale = Math.min(680 / source.width, 420 / source.height);
  editorCanvas.width = Math.round(source.width * scale);
  editorCanvas.height = Math.round(source.height * scale);
  const ctx = editorCanvas.getContext('2d'), w = editorCanvas.width, h = editorCanvas.height;
  ctx.drawImage(source, 0, 0, w, h);
  ctx.fillStyle = '#0009';
  ctx.fillRect(0, 0, w, h);
  const [x1, y1, x2, y2] = draftFocus;
  const x = x1 * w, y = y1 * h, bw = (x2 - x1) * w, bh = (y2 - y1) * h;
  if (bw > 0 && bh > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, bw, bh);
    ctx.clip();
    ctx.drawImage(source, 0, 0, w, h);
    ctx.restore();
  }
  ctx.strokeStyle = '#d9ef8b';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, bw, bh);
  for (let i = 0; i < 4; i += 2) {
    if (draftEyes[i] < 0) continue;
    const ex = draftEyes[i] * w, ey = draftEyes[i + 1] * h;
    ctx.strokeStyle = i ? '#b8c8ff' : '#d9ef8b';
    ctx.beginPath();
    ctx.arc(ex, ey, 7, 0, Math.PI * 2);
    ctx.moveTo(ex - 11, ey);
    ctx.lineTo(ex + 11, ey);
    ctx.moveTo(ex, ey - 11);
    ctx.lineTo(ex, ey + 11);
    ctx.stroke();
  }
}

function setTool(value) {
  tool = value;
  document.querySelectorAll('[data-tool]').forEach(button => button.classList.toggle('selected', button.dataset.tool === value));
  $('editor-instruction').textContent = value === 'frame'
    ? 'Drag from one corner of the head to the opposite corner.'
    : `Tap the center of the ${value} eye as seen on screen.`;
}

function editorPoint(event) {
  const rect = editorCanvas.getBoundingClientRect();
  return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
}

$('focus').addEventListener('click', () => {
  if (!source) return;
  draftFocus = [...focus]; draftEyes = [...eyes];
  setTool('frame'); drawEditor(); $('focus-dialog').showModal();
});
document.querySelectorAll('[data-tool]').forEach(button => button.addEventListener('click', () => setTool(button.dataset.tool)));
$('clear-eyes').addEventListener('click', () => { draftEyes = [-1, -1, -1, -1]; drawEditor(); });
editorCanvas.addEventListener('pointerdown', event => {
  const pos = editorPoint(event);
  if (tool === 'frame') {
    drawing = true; dragStart = pos; editorCanvas.setPointerCapture(event.pointerId);
  } else {
    const offset = tool === 'left' ? 0 : 2;
    draftEyes.splice(offset, 2, ...pos);
    drawEditor();
  }
});
editorCanvas.addEventListener('pointermove', event => {
  if (!drawing) return;
  const pos = editorPoint(event);
  draftFocus = [Math.min(dragStart[0], pos[0]), Math.min(dragStart[1], pos[1]), Math.max(dragStart[0], pos[0]), Math.max(dragStart[1], pos[1])];
  drawEditor();
});
editorCanvas.addEventListener('pointerup', () => { drawing = false; });
editorCanvas.addEventListener('pointercancel', () => { drawing = false; });
$('save-focus').addEventListener('click', () => {
  const valid = normalizeRect(draftFocus);
  if (!valid) { notify('Draw a larger box around the complete head.'); return; }
  focus = valid; eyes = [...draftEyes];
  $('focus-dialog').close();
  dirty = true;
  notify('Framing updated. The whole head stays inside the canvas.');
});

$('upload').addEventListener('change', event => { chooseFile(event.target.files[0]); event.target.value = ''; });
document.querySelector('.source-card').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('upload').click(); }
});
$('demo').addEventListener('click', () => loadPhoto('./assets/portrait.png', 'The first portrait', { demo: true }));
for (const name of ['density', 'exposure', 'contrast']) {
  $(name).addEventListener('input', () => {
    settings[name] = Number($(name).value); syncControls(); persist(); dirty = true;
    if (name === 'density') { clearTimeout(rebuildTimer); rebuildTimer = setTimeout(rebuild, 100); }
  });
}
$('ramp').addEventListener('change', () => {
  const next = $('ramp').value;
  if (next === 'words' && collectGlyphs(settings.words).length < 2) {
    $('ramp').value = settings.ramp;
    notify('Type at least two different characters in Words first.');
    return;
  }
  settings.ramp = next;
  persist();
  dirty = true;
});
$('words').addEventListener('input', () => {
  settings.words = sanitizeWords($('words').value);
  settings.ramp = collectGlyphs(settings.words).length >= 2 ? 'words' : 'classic';
  $('ramp').value = settings.ramp;
  $('word-count').textContent = `${collectGlyphs(settings.words).length} / ${GLYPH_LIMIT}`;
  persist();
  dirty = true;
});
$('save-project').addEventListener('click', saveProject);
$('open-project').addEventListener('click', () => $('project-file').click());
$('project-file').addEventListener('change', event => {
  openProject(event.target.files[0]);
  event.target.value = '';
});
document.querySelectorAll('[data-theme]').forEach(button => button.addEventListener('click', () => {
  settings.theme = button.dataset.theme; syncControls(); persist(); dirty = true;
}));
for (const name of ['zoom', 'motion', 'blink', 'interaction']) $(name).addEventListener('change', () => {
  settings[name] = $(name).checked; persist(); dirty = true;
  if (name === 'blink' && renderer?.mode === 'CANVAS 2D') notify('Eye deformation needs WebGL 2. The fallback preserves the original eyes.');
});
$('pause').addEventListener('click', () => { paused = !paused; dirty = true; syncControls(); });
$('replay').addEventListener('click', replay);
$('export').addEventListener('click', exportImage);
$('fullscreen').addEventListener('click', fullscreen);
canvas.addEventListener('pointermove', move);
canvas.addEventListener('pointerleave', leave);
canvas.addEventListener('pointerdown', event => {
  move(event);
  ripple = [...point(event), 0];
  rippleStart = time;
  dirty = true;
});
canvas.addEventListener('pointerup', event => { if (event.pointerType !== 'mouse') leave(); });
canvas.addEventListener('pointercancel', leave);
window.addEventListener('blur', leave);
window.addEventListener('keydown', event => {
  if (/INPUT|SELECT|TEXTAREA|BUTTON/.test(document.activeElement.tagName) || $('focus-dialog').open) return;
  if (event.code === 'Space') { event.preventDefault(); $('pause').click(); }
  if (event.key.toLowerCase() === 'r') replay();
  if (event.key.toLowerCase() === 'f') fullscreen();
});
window.addEventListener('dragover', event => { event.preventDefault(); stage.classList.add('dragging'); });
window.addEventListener('dragleave', event => { if (!event.relatedTarget) stage.classList.remove('dragging'); });
window.addEventListener('drop', event => {
  event.preventDefault(); stage.classList.remove('dragging');
  chooseFile(event.dataTransfer.files[0]);
});
document.addEventListener('visibilitychange', () => { last = performance.now(); leave(); });
canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault(); contextLost = true; notify('Graphics paused. Waiting for the GPU to recover.');
});
canvas.addEventListener('webglcontextrestored', () => {
  renderer.initialize(); contextLost = false; dirty = true; notify('Graphics restored.');
});

try {
  renderer = createRenderer(canvas, new URLSearchParams(location.search).has('canvas'));
  $('render-mode').textContent = renderer.mode;
  if (renderer.mode === 'CANVAS 2D') {
    $('blink').disabled = true;
    $('blink').closest('label').title = 'Eye deformation requires WebGL 2.';
  }
  syncControls();
  new ResizeObserver(resize).observe(stage);
  resize();
  await loadPhoto('./assets/portrait.png', 'The first portrait', { demo: true });
  requestAnimationFrame(tick);
} catch (error) {
  console.error(error);
  $('loading').lastElementChild.textContent = 'Graphics could not start. Reload with ?canvas=1 for the compatibility renderer.';
  notify('Graphics initialization failed. Try the Canvas compatibility mode.');
}
