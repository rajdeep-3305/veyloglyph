import { clamp, smooth, framing, blinkAt, loopBlink, normalizeRect, samplePixels, validateSettings, validateProject, sanitizeWords, collectGlyphs, encodeLook, decodeLook, PROJECT_VERSION, WORD_LIMIT, GLYPH_LIMIT, SPELL_LIMIT } from './core.js';
import { createRenderer, countUsableGlyphs, resetGlyphCache } from './renderer.js';

const $ = id => document.getElementById(id);
const canvas = $('portrait'), stage = $('stage');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let stored = {};
try {
  // Preserve preferences saved before the project was renamed.
  stored = JSON.parse(localStorage.getItem('veyloglyph.settings') ?? localStorage.getItem('afterimage.settings') ?? '{}');
} catch {}
const settings = validateSettings(stored);
let lookFromLink = false;
try {
  const look = decodeLook(new URLSearchParams(location.hash.slice(1)).get('look'));
  if (look) { Object.assign(settings, look); lookFromLink = true; }
} catch {}
if (reducedMotion) Object.assign(settings, { motion: false, zoom: false, blink: false });

const FRAME_SIZES = {
  square: [1600, 1600],
  portrait: [1600, 2000],
  story: [1080, 1920],
  wide: [1920, 1080],
};
const exportPrefs = { frame: 'stage', loop: 6, transparent: false };
try {
  const saved = JSON.parse(localStorage.getItem('veyloglyph.export') || '{}');
  if (saved.frame === 'stage' || Object.hasOwn(FRAME_SIZES, saved.frame)) exportPrefs.frame = saved.frame;
  if ([3, 6, 10].includes(saved.loop)) exportPrefs.loop = saved.loop;
  if (typeof saved.transparent === 'boolean') exportPrefs.transparent = saved.transparent;
} catch {}

let renderer;
let source = null, scene = null, sourceVersion = 0, sourceName = 'The first portrait', isDemoSource = true;
let focus = [0.02, 0, 0.66, 0.66], eyes = [134 / 640, 208 / 640, 229 / 640, 207 / 640];
let time = reducedMotion ? 10 : 0, paused = false, intro = !reducedMotion, dirty = true;
let last = performance.now(), width = 1, height = 1;
let pointer = [-1000, -1000, 0], ripple = [-1000, -1000, 2];
let rippleStart = -100, toastTimer, rebuildTimer, stageIdleTimer, cueTimer, cueHideTimer;
let draftFocus, draftEyes, resetUndo = null, tool = 'frame', drawing = false, dragStart;
let contextLost = false, exportBusy = false, recording = null;
let webcamState = null, webcamRequest = 0, preSpellDensity = null;
let preferredWordRamp = settings.ramp === 'spell' ? 'spell' : 'words';

function notify(message) {
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 4200);
}

function persist() {
  try { localStorage.setItem('veyloglyph.settings', JSON.stringify(settings)); } catch {}
}

function persistExport() {
  try { localStorage.setItem('veyloglyph.export', JSON.stringify(exportPrefs)); } catch {}
}

function updateWordCount() {
  const spell = settings.ramp === 'spell';
  const limit = spell ? SPELL_LIMIT : GLYPH_LIMIT;
  const count = spell ? Math.min(SPELL_LIMIT, Array.from(settings.words).length) : collectGlyphs(settings.words).length;
  $('words').maxLength = spell ? SPELL_LIMIT : WORD_LIMIT;
  $('word-count').textContent = `${count} / ${limit}`;
  $('word-count').title = spell ? 'Characters in the phrase / maximum' : 'Distinct characters used / maximum';
}

function syncExportControls() {
  $('export-size').value = exportPrefs.frame;
  $('loop-length').value = String(exportPrefs.loop);
  $('transparent').checked = exportPrefs.transparent;
  if (!recording) $('record-label').textContent = `Record ${exportPrefs.loop}s loop`;
  $('rec-time').textContent = `${exportPrefs.loop.toFixed(1)}s`;
}

function sliderValueText(name, value) {
  if (name === 'density') {
    const mood = value <= 120 ? 'expressive' : value >= 260 ? 'photographic' : 'balanced';
    return `${value} columns, ${mood}`;
  }
  if (name === 'exposure') {
    const mood = value < 0.9 ? 'dim' : value > 1.3 ? 'bright' : 'balanced';
    return `${value.toFixed(2)} light, ${mood}`;
  }
  const mood = value < 0.9 ? 'soft' : value > 1.25 ? 'high' : 'balanced';
  return `${value.toFixed(2)} contrast, ${mood}`;
}

function syncWordBox() {
  const show = settings.ramp === 'words' || settings.ramp === 'spell';
  $('words-box').hidden = !show;
  const status = $('words-status');
  const glyphs = collectGlyphs(settings.words);
  const usable = glyphs.length >= 2 ? countUsableGlyphs(settings.words) : 0;
  let msg = settings.ramp === 'spell'
    ? 'Spells your phrase across cells in reading order. Single-width characters render best.'
    : 'Turns text into an ink-weighted alphabet. Single-width characters render best.';
  let warning = false;
  if (show && glyphs.length < 2) {
    msg = 'Type at least two distinct characters below. Rendering Classic until ready.';
    warning = true;
  } else if (show && usable < 2) {
    msg = 'Wide characters are skipped; add two single-width characters to render words.';
    warning = true;
  }
  status.textContent = msg;
  status.classList.toggle('is-warning', warning);
}

function isFullFrameRect(rect) {
  return rect[0] <= 0.01 && rect[1] <= 0.01 && rect[2] >= 0.99 && rect[3] >= 0.99;
}

function hasMarkedEyes(list) {
  return list[0] >= 0 || list[2] >= 0;
}

function syncFocusStatus() {
  const full = isFullFrameRect(focus);
  const frameText = full ? 'Full frame' : 'Custom frame';
  const canvas2d = renderer?.mode === 'CANVAS 2D';
  const eyeActive = hasMarkedEyes(eyes);
  $('focus-status').textContent = canvas2d
    ? `${frameText} · Eyes N/A in Canvas 2D`
    : `${frameText} · ${eyeActive ? 'Eyes marked' : 'No eyes'}`;
  $('blink-status').hidden = canvas2d || eyeActive || !settings.blink;
}

function syncControls() {
  for (const name of ['density', 'exposure', 'contrast']) {
    $(name).value = settings[name];
    $(name).setAttribute('aria-valuetext', sliderValueText(name, settings[name]));
    $(`${name}-value`).textContent = name === 'density' ? settings[name] : settings[name].toFixed(2);
  }
  $('ramp').value = settings.ramp;
  $('words').value = settings.words;
  syncWordBox();
  updateWordCount();
  for (const name of ['zoom', 'motion', 'blink', 'interaction']) $(name).checked = settings[name];
  syncFocusStatus();
  document.querySelectorAll('[data-theme]').forEach(button => {
    const active = button.dataset.theme === settings.theme;
    button.classList.toggle('selected', active);
    button.setAttribute('aria-pressed', String(active));
  });
  $('theme-name').textContent = settings.theme[0].toUpperCase() + settings.theme.slice(1);
  $('pause-label').textContent = paused ? 'Play' : 'Pause';
  $('pause').setAttribute('aria-pressed', String(paused));
  $('mobile-pause-label').textContent = paused ? 'Play' : 'Pause';
  $('mobile-pause').setAttribute('aria-pressed', String(paused));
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
  if (source.width < 1 || source.height < 1) return;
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
  clearTimeout(rebuildTimer);
  $('loading').classList.remove('hidden');
  $('loading').removeAttribute('aria-hidden');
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
    next.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0, next.width, next.height);
    source = next;
    sourceName = name;
    isDemoSource = demo;
    focus = (savedFocus && normalizeRect(savedFocus)) || (demo ? [0.02, 0, 0.66, 0.66] : [0, 0, 1, 1]);
    eyes = Array.isArray(savedEyes) && savedEyes.length === 4 ? savedEyes : demo ? [134 / 640, 208 / 640, 229 / 640, 207 / 640] : [-1, -1, -1, -1];
    syncFocusStatus();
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
    if (version === sourceVersion && source) {
      $('loading').classList.add('hidden');
      $('loading').setAttribute('aria-hidden', 'true');
    }
  }
}

function syncCameraUi(active) {
  $('webcam-label').textContent = active ? 'Stop camera' : 'Use camera';
  $('webcam').classList.toggle('active', active);
  $('webcam').setAttribute('aria-pressed', String(active));
  $('mobile-webcam-label').textContent = active ? 'Stop cam' : 'Camera';
  $('mobile-webcam').classList.toggle('active', active);
  $('mobile-webcam').setAttribute('aria-pressed', String(active));
}

function stopWebcam() {
  webcamRequest++;
  if (!webcamState) return;
  cancelAnimationFrame(webcamState.rafId);
  webcamState.stream.getTracks().forEach(t => t.stop());
  webcamState.video.srcObject = null;
  webcamState = null;
  syncCameraUi(false);
  if (sourceName === 'Live camera') {
    $('source-size').textContent = $('source-size').textContent.replace(/· live$/, '· paused frame');
  }
}

async function startWebcam() {
  if (recording) { notify('Finish recording before using the camera.'); return; }
  if (!navigator.mediaDevices?.getUserMedia) {
    notify('Camera access is not available in this browser.');
    return;
  }
  stopWebcam();
  const requestId = webcamRequest;
  const version = ++sourceVersion;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    if (requestId !== webcamRequest || version !== sourceVersion) {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    video.play().catch(() => {});
    const camCanvas = document.createElement('canvas');
    let lastCapture = 0, initialized = false;
    const captureLoop = (ts) => {
      if (!webcamState || webcamState.stream !== stream) return;
      webcamState.rafId = requestAnimationFrame(captureLoop);
      if (video.readyState < 2 || ts - lastCapture < 100) return;
      lastCapture = ts;
      const ratio = Math.min(1, 640 / Math.max(video.videoWidth || 1, video.videoHeight || 1));
      const w = Math.max(1, Math.round((video.videoWidth || 1) * ratio));
      const h = Math.max(1, Math.round((video.videoHeight || 1) * ratio));
      if (camCanvas.width !== w || camCanvas.height !== h) { camCanvas.width = w; camCanvas.height = h; }
      const ctx = camCanvas.getContext('2d', { willReadFrequently: true });
      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, w, h);
      ctx.restore();
      if (!initialized) {
        initialized = true;
        clearTimeout(rebuildTimer);
        source = camCanvas;
        sourceName = 'Live camera';
        isDemoSource = false;
        focus = [0, 0, 1, 1];
        eyes = [-1, -1, -1, -1];
        syncFocusStatus();
        $('thumbnail').src = camCanvas.toDataURL('image/png');
        $('source-name').textContent = sourceName;
        $('source-size').textContent = `${video.videoWidth} × ${video.videoHeight} · live`;
        rebuild();
        replay();
        syncCameraUi(true);
        notify('Camera live. The portrait updates as you move.');
      } else {
        rebuild();
      }
    };
    webcamState = { stream, video, rafId: null };
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (webcamState?.stream === stream) { stopWebcam(); notify('The camera stopped.'); }
    });
    webcamState.rafId = requestAnimationFrame(captureLoop);
  } catch (err) {
    if (requestId !== webcamRequest || version !== sourceVersion) return;
    const isPermission = err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError';
    notify(isPermission ? 'Camera permission denied. Allow it in your browser settings.' : 'Camera could not start.');
  }
}

function chooseFile(file) {
  if (!file) return;
  stopWebcam();
  if (recording) { notify('Finish recording before changing the photo.'); return; }
  const validType = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(file.type)
    || (!file.type && /\.(jpe?g|png|webp|avif)$/i.test(file.name));
  if (!validType) {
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
  const loopPhase = recording ? recording.progress * Math.PI * 2 : null;
  if (settings.motion && time > 4) {
    const sway = Math.max(width, height) / 1000;
    camera.x += (loopPhase === null ? Math.sin(time * 0.29) : Math.sin(loopPhase)) * 0.7 * sway;
    camera.y += (loopPhase === null ? Math.sin(time * 0.8) : Math.sin(loopPhase * 2)) * 0.45 * sway;
  }
  const eyePixels = eyes.map((v, i) => v < 0 ? -100 : v * (i % 2 ? scene.height : scene.width));
  const clickAge = time - rippleStart;
  return {
    settings, time, intro, camera, focus, width, height,
    eyes: eyePixels, blink: recording ? loopBlink(recording.progress) : settings.blink && time > 4 ? blinkAt(time) : 0,
    phase: loopPhase === null ? -1 : loopPhase,
    pointer: settings.interaction && !recording ? pointer : [-1000, -1000, 0],
    ripple: settings.interaction && !recording && clickAge >= 0 && clickAge < 1 ? [ripple[0], ripple[1], clickAge] : [-1000, -1000, 2],
  };
}

function frameState(w, h, at, loopProgress = null, intro = false) {
  const progress = settings.zoom ? smooth((at - 4.7) / 4.0) : 0;
  const camera = framing(w, h, scene.width, scene.height, focus, progress);
  const loopPhase = loopProgress === null ? null : loopProgress * Math.PI * 2;
  if (settings.motion && at > 4) {
    const sway = Math.max(w, h) / 1000;
    camera.x += (loopPhase === null ? Math.sin(at * 0.29) : Math.sin(loopPhase)) * 0.7 * sway;
    camera.y += (loopPhase === null ? Math.sin(at * 0.8) : Math.sin(loopPhase * 2)) * 0.45 * sway;
  }
  return {
    settings, time: at, intro, camera, focus, width: w, height: h,
    eyes: eyes.map((v, i) => v < 0 ? -100 : v * (i % 2 ? scene.height : scene.width)),
    blink: loopProgress === null ? (settings.blink && at > 4 ? blinkAt(at) : 0) : loopBlink(loopProgress),
    phase: loopPhase,
    pointer: [-1000, -1000, 0],
    ripple: [-1000, -1000, 2],
  };
}

function exportDimensions() {
  if (exportPrefs.frame !== 'stage') return FRAME_SIZES[exportPrefs.frame];
  const scale = Math.min(1, 2400 / Math.max(canvas.width, canvas.height));
  return [Math.max(1, Math.round(canvas.width * scale)), Math.max(1, Math.round(canvas.height * scale))];
}

const exportSurfaces = new Map();

function getExportSurface(w, h, transparent = false) {
  const forceCanvas = renderer.mode === 'CANVAS 2D';
  const key = `${renderer.mode}:${transparent ? 1 : 0}`;
  let entry = exportSurfaces.get(key);
  if (!entry || entry.renderer.gl?.isContextLost?.()) {
    entry?.renderer.dispose?.();
    const surface = document.createElement('canvas');
    surface.width = w;
    surface.height = h;
    surface.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      exportSurfaces.delete(key);
    });
    const target = createRenderer(surface, { forceCanvas, alpha: transparent });
    entry = { canvas: surface, renderer: target, scene: null };
    exportSurfaces.set(key, entry);
  }
  if (entry.canvas.width !== w || entry.canvas.height !== h) {
    entry.canvas.width = w;
    entry.canvas.height = h;
  }
  if (entry.scene !== scene) {
    entry.renderer.setScene(scene);
    entry.scene = scene;
  }
  entry.renderer.setTransparent?.(transparent);
  return entry;
}

let lastPhaseText = '';
function draw() {
  if (!scene || !renderer || contextLost) return;
  renderer.render(state());
  const phaseText = time < 3.7 && intro ? 'Becoming' : settings.zoom && time < 8.7 ? 'Finding focus' : 'A quiet presence';
  if (phaseText !== lastPhaseText) {
    lastPhaseText = phaseText;
    $('phase').textContent = phaseText;
  }
  dirty = false;
}

function finishRecording() {
  if (!recording || recording.stopping) return;
  recording.stopping = true;
  recording.recorder.stop();
}

function updateRecCountdown(remainingMs) {
  const secs = `${(Math.max(0, remainingMs) / 1000).toFixed(1)}s`;
  $('rec-time').textContent = secs;
  $('mobile-rec-time').textContent = secs;
  if (recording) $('record-label').textContent = `Stop · ${secs}`;
}

function tick(now) {
  const dt = Math.min(0.5, Math.max(0, (now - last) / 1000));
  last = now;
  if (recording) {
    const progress = Math.min(1, (now - recording.started) / recording.duration);
    recording.progress = progress;
    recording.renderer.render(frameState(recording.canvas.width, recording.canvas.height, 10 + progress * recording.duration / 1000, progress));
    updateRecCountdown(recording.duration * (1 - progress));
    if (progress >= 1) finishRecording();
    requestAnimationFrame(tick);
    return;
  }
  if (!paused && !contextLost && !document.hidden && source) time += dt;
  const live = !paused && (time < 9 || settings.motion || settings.blink || settings.interaction && pointer[2] > 0 || time - rippleStart < 1);
  if (dirty || live) draw();
  requestAnimationFrame(tick);
}

function point(event) {
  const rect = canvas.getBoundingClientRect();
  return [event.clientX - rect.left, event.clientY - rect.top];
}

function dismissStageCue() {
  const cue = $('stage-cue');
  if (!cue || cue.hidden) return;
  clearTimeout(cueTimer);
  clearTimeout(cueHideTimer);
  cue.classList.remove('visible');
  cueHideTimer = setTimeout(() => { cue.hidden = true; }, reducedMotion ? 120 : 350);
}

function showStageCueOnce() {
  try {
    if (localStorage.getItem('veyloglyph.cue') === '1') return;
    localStorage.setItem('veyloglyph.cue', '1');
  } catch {}
  const cue = $('stage-cue');
  if (matchMedia('(pointer: coarse)').matches) {
    cue.textContent = 'Drag to push glyphs · Tap to ripple · Choose photo below';
  }
  cue.hidden = false;
  requestAnimationFrame(() => cue.classList.add('visible'));
  clearTimeout(cueTimer);
  cueTimer = setTimeout(dismissStageCue, 5500);
}

function resetStageIdle() {
  stage.classList.remove('stage-idle');
  clearTimeout(stageIdleTimer);
  if (source) stageIdleTimer = setTimeout(() => {
    if (!paused && $('info-popover').hidden) stage.classList.add('stage-idle');
  }, 2500);
}

function move(event) {
  pointer = [...point(event), 1];
  dirty = true;
  resetStageIdle();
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

function openExportSection() {
  const disclosure = $('export-disclosure');
  disclosure.open = true;
  $('export').setAttribute('aria-expanded', 'true');
  disclosure.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
  requestAnimationFrame(() => $('export-now').focus({ preventScroll: true }));
}

async function exportImage() {
  if (!scene || exportBusy || recording || contextLost) return;
  exportBusy = true;
  $('export-now').disabled = true;
  try {
    const [w, h] = exportDimensions();
    const target = getExportSurface(w, h, exportPrefs.transparent);
    target.renderer.render(frameState(w, h, time, null, intro));
    const blob = await new Promise(resolve => target.canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Image export failed. Try again.');
    download(blob, `veyloglyph-${exportPrefs.frame}-${settings.theme}-${Date.now()}.png`);
    notify(exportPrefs.transparent
      ? 'Transparent PNG exported. Interface not included.'
      : 'Image exported as PNG. Interface not included.');
  } catch (error) { notify(error.message); }
  finally { exportBusy = false; $('export-now').disabled = false; }
}

function saveProject() {
  if (!source || recording) return;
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

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch {}
  }
  return new Promise((resolve, reject) => {
    const area = document.createElement('textarea');
    area.value = text;
    area.className = 'visually-hidden';
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    copied ? resolve() : reject(new Error('Copy failed.'));
  });
}

async function copyLookLink() {
  if (recording) return;
  const url = new URL(location.href);
  url.search = '';
  url.hash = `look=${encodeLook(settings)}`;
  let inAddressBar = false;
  try { history.replaceState(null, '', url); inAddressBar = true; } catch {}
  try {
    await copyText(url.href);
    notify('Look link copied. It carries the style and words, never the photo.');
  } catch {
    notify(inAddressBar
      ? 'The look link is in the address bar. Copy it from there.'
      : 'Copy failed. Your browser blocked clipboard access.');
  }
}

async function openProject(file) {
  if (!file) return;
  stopWebcam();
  if (recording) { notify('Finish recording before opening a project.'); return; }
  if (file.size > 30 * 1024 * 1024) { notify('Choose a project smaller than 30 MB.'); return; }
  try {
    const project = validateProject(JSON.parse(await file.text()));
    if (!project) throw new Error('This file is not a Veyloglyph project.');
    const previous = { ...settings };
    const previousRamp = preferredWordRamp;
    Object.assign(settings, project.settings);
    if (settings.ramp === 'spell' || settings.ramp === 'words') preferredWordRamp = settings.ramp;
    const loaded = await loadPhoto(project.image, project.name, { focus: project.focus, eyes: project.eyes });
    if (loaded) {
      persist();
      syncControls();
      notify('Project opened. The photo, framing, words, and settings are restored.');
    } else {
      Object.assign(settings, previous);
      preferredWordRamp = previousRamp;
      syncControls();
    }
  } catch (error) {
    notify(error.message || 'This project could not be opened.');
  }
}

const RECORDING_LOCK_IDS = [
  'export-now', 'save-project', 'open-project', 'copy-look', 'export-size', 'loop-length',
  'transparent', 'webcam', 'demo', 'focus', 'density', 'exposure', 'contrast', 'ramp',
  'words', 'zoom', 'motion', 'blink', 'interaction', 'pause', 'replay', 'fullscreen',
  'mobile-webcam', 'mobile-pause', 'mobile-replay', 'mobile-export',
];

function setRecordingUi(active) {
  for (const id of RECORDING_LOCK_IDS) $(id).disabled = active;
  if (!active && renderer?.mode === 'CANVAS 2D') $('blink').disabled = true;
  document.querySelectorAll('[data-theme]').forEach(button => { button.disabled = active; });
  $('record').classList.toggle('is-recording', active);
  $('mobile-bar').classList.toggle('is-recording', active);
  $('mobile-rec-strip').hidden = !active;
  $('record-label').textContent = active ? `Stop · ${exportPrefs.loop.toFixed(1)}s` : `Record ${exportPrefs.loop}s loop`;
}

async function recordLoop() {
  if (recording) {
    recording.aborted = 'cancelled';
    finishRecording();
    return;
  }
  if (!scene || exportBusy || contextLost) return;
  if (!HTMLCanvasElement.prototype.captureStream || typeof MediaRecorder === 'undefined') {
    notify('Video recording is not supported in this browser.');
    return;
  }
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
    .find(type => MediaRecorder.isTypeSupported?.(type));
  if (!mime) { notify('This browser cannot record video.'); return; }
  exportBusy = true;
  setRecordingUi(true);
  let stream = null;
  let target = null;
  try {
    const [w, h] = exportDimensions();
    target = getExportSurface(w, h);
    target.renderer.render(frameState(w, h, 10, 0));
    stream = target.canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
    const chunks = [];
    recorder.ondataavailable = event => { if (event.data?.size) chunks.push(event.data); };
    const session = {
      started: performance.now(), duration: exportPrefs.loop * 1000, progress: 0,
      recorder, stream, canvas: target.canvas, renderer: target.renderer,
      aborted: false, stopping: false,
    };
    const finished = new Promise((resolve, reject) => {
      recorder.onstop = resolve;
      recorder.onerror = event => reject(event.error || new Error('Recording failed.'));
    });
    recording = session;
    recorder.start(200);
    updateRecCountdown(exportPrefs.loop * 1000);
    stage.classList.add('recording');
    $('rec-badge').hidden = false;
    notify(`Recording a ${exportPrefs.loop}-second seamless loop. Keep this tab visible.`);
    await finished;
    if (session.aborted === 'cancelled') {
      notify('Recording cancelled.');
    } else if (session.aborted) {
      notify('Recording stopped because the tab was hidden.');
    } else {
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      if (!blob.size) throw new Error('The recording was empty. Try again.');
      download(blob, `veyloglyph-loop-${exportPrefs.loop}s-${Date.now()}.${mime.startsWith('video/mp4') ? 'mp4' : 'webm'}`);
      notify('Loop exported. Its last frame meets its first.');
    }
  } catch (error) {
    notify(error.message || 'Video recording failed.');
  } finally {
    stream?.getTracks().forEach(track => track.stop());
    recording = null;
    stage.classList.remove('recording');
    $('rec-badge').hidden = true;
    last = performance.now();
    exportBusy = false;
    setRecordingUi(false);
    dirty = true;
  }
}

async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await stage.requestFullscreen();
  } catch { notify('Fullscreen is not available in this browser.'); }
}

const editorCanvas = $('focus-canvas');
const cssToken = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function drawEditor() {
  if (!source) return;
  const scale = Math.min(680 / source.width, 420 / source.height);
  const w = Math.round(source.width * scale), h = Math.round(source.height * scale);
  if (editorCanvas.width !== w || editorCanvas.height !== h) {
    editorCanvas.width = w;
    editorCanvas.height = h;
  }
  const ctx = editorCanvas.getContext('2d');
  const accentColor = cssToken('--accent', '#d9ef8b');
  const rightEyeColor = cssToken('--eye-right', '#b8c8ff');
  const scrimColor = cssToken('--editor-scrim', 'rgba(0, 0, 0, 0.6)');
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);
  ctx.fillStyle = scrimColor;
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
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x, y, bw, bh);
  for (let i = 0; i < 4; i += 2) {
    if (draftEyes[i] < 0) continue;
    const ex = draftEyes[i] * w, ey = draftEyes[i + 1] * h;
    ctx.strokeStyle = i ? rightEyeColor : accentColor;
    ctx.beginPath();
    ctx.arc(ex, ey, 7, 0, Math.PI * 2);
    ctx.moveTo(ex - 11, ey);
    ctx.lineTo(ex + 11, ey);
    ctx.moveTo(ex, ey - 11);
    ctx.lineTo(ex, ey + 11);
    ctx.stroke();
  }
}

function updateEditorReadout() {
  const pct = v => `${Math.round(v * 100)}%`;
  if (tool === 'frame') {
    const [x1, y1, x2, y2] = draftFocus;
    $('editor-readout').textContent = `Frame: ${pct(x1)} left, ${pct(y1)} top, ${pct(x2 - x1)} wide, ${pct(y2 - y1)} tall`;
    return;
  }
  const offset = tool === 'left' ? 0 : 2;
  const label = tool === 'left' ? 'Left eye' : 'Right eye';
  $('editor-readout').textContent = draftEyes[offset] < 0
    ? `${label}: not marked`
    : `${label}: ${pct(draftEyes[offset])} across, ${pct(draftEyes[offset + 1])} down`;
}

function setTool(value) {
  if (renderer?.mode === 'CANVAS 2D' && value !== 'frame') value = 'frame';
  tool = value;
  document.querySelectorAll('[data-tool]').forEach(button => {
    const active = button.dataset.tool === value;
    button.classList.toggle('selected', active);
    button.setAttribute('aria-pressed', String(active));
  });
  $('editor-instruction').textContent = value === 'frame'
    ? 'Drag from one corner of the head to the opposite corner, or use arrow keys (Shift for larger steps, Alt+Arrow to resize).'
    : `Tap the center of the ${value} eye as seen on screen, or nudge with arrow keys (Shift for larger steps).`;
  updateEditorReadout();
}

function saveResetUndo() {
  resetUndo = { focus: [...draftFocus], eyes: [...draftEyes] };
  $('undo-focus').hidden = false;
}

function nudgeEditor(dx, dy, resize) {
  if (tool === 'frame') {
    let [x1, y1, x2, y2] = draftFocus;
    const w = x2 - x1, h = y2 - y1;
    if (resize) {
      x2 = clamp(x2 + dx, Math.min(1, x1 + 0.08), 1);
      y2 = clamp(y2 + dy, Math.min(1, y1 + 0.08), 1);
    } else {
      if (dx && w >= 0.99) {
        if (dx > 0) x1 = clamp(x1 + dx, 0, 0.92);
        else x2 = clamp(x2 + dx, 0.08, 1);
      } else if (dx) {
        x1 = clamp(x1 + dx, 0, 1 - w);
        x2 = x1 + w;
      }
      if (dy && h >= 0.99) {
        if (dy > 0) y1 = clamp(y1 + dy, 0, 0.92);
        else y2 = clamp(y2 + dy, 0.08, 1);
      } else if (dy) {
        y1 = clamp(y1 + dy, 0, 1 - h);
        y2 = y1 + h;
      }
    }
    draftFocus = [x1, y1, x2, y2];
  } else {
    const offset = tool === 'left' ? 0 : 2;
    let ex = draftEyes[offset], ey = draftEyes[offset + 1];
    if (ex < 0) {
      ex = (draftFocus[0] + draftFocus[2]) * 0.5;
      ey = (draftFocus[1] + draftFocus[3]) * 0.5;
    }
    draftEyes.splice(offset, 2, clamp(ex + dx), clamp(ey + dy));
  }
  drawEditor();
  updateEditorReadout();
}

function editorPoint(event) {
  const rect = editorCanvas.getBoundingClientRect();
  return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
}

$('focus').addEventListener('click', () => {
  if (!source || recording) return;
  draftFocus = [...focus]; draftEyes = [...eyes];
  resetUndo = null;
  $('undo-focus').hidden = true;
  $('toast').classList.remove('visible');
  const canvas2d = renderer?.mode === 'CANVAS 2D';
  document.querySelectorAll('[data-tool="left"], [data-tool="right"]').forEach(b => { b.hidden = canvas2d; });
  $('clear-eyes').hidden = canvas2d;
  $('focus-desc').textContent = canvas2d
    ? 'Draw a box around the complete head, including hair and chin.'
    : 'Draw a box around the complete head, including hair and chin. Optionally mark each eye for blinking.';
  setTool('frame'); drawEditor(); $('focus-dialog').showModal();
});
document.querySelectorAll('[data-tool]').forEach(button => button.addEventListener('click', () => setTool(button.dataset.tool)));
$('reset-focus').addEventListener('click', () => { saveResetUndo(); draftFocus = [0, 0, 1, 1]; drawEditor(); updateEditorReadout(); });
$('clear-eyes').addEventListener('click', () => { saveResetUndo(); draftEyes = [-1, -1, -1, -1]; drawEditor(); updateEditorReadout(); });
$('undo-focus').addEventListener('click', () => {
  if (!resetUndo) return;
  draftFocus = [...resetUndo.focus];
  draftEyes = [...resetUndo.eyes];
  resetUndo = null;
  $('undo-focus').hidden = true;
  drawEditor();
  updateEditorReadout();
});
editorCanvas.addEventListener('keydown', event => {
  const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const dir = dirs[event.key];
  if (!dir) return;
  event.preventDefault();
  const step = event.shiftKey ? 0.05 : 0.01;
  nudgeEditor(dir[0] * step, dir[1] * step, event.altKey);
});
editorCanvas.addEventListener('pointerdown', event => {
  const pos = editorPoint(event);
  if (tool === 'frame') {
    drawing = true; dragStart = pos; editorCanvas.setPointerCapture(event.pointerId);
  } else {
    const offset = tool === 'left' ? 0 : 2;
    draftEyes.splice(offset, 2, ...pos);
    drawEditor();
    updateEditorReadout();
  }
});
editorCanvas.addEventListener('pointermove', event => {
  if (!drawing) return;
  const pos = editorPoint(event);
  draftFocus = [Math.min(dragStart[0], pos[0]), Math.min(dragStart[1], pos[1]), Math.max(dragStart[0], pos[0]), Math.max(dragStart[1], pos[1])];
  drawEditor();
  updateEditorReadout();
});
editorCanvas.addEventListener('pointerup', () => { drawing = false; });
editorCanvas.addEventListener('pointercancel', () => { drawing = false; });
editorCanvas.addEventListener('lostpointercapture', () => { drawing = false; });
$('focus-dialog').addEventListener('close', () => { drawing = false; });
$('save-focus').addEventListener('click', () => {
  const valid = normalizeRect(draftFocus);
  if (!valid) { notify('Draw a larger box around the complete head.'); return; }
  focus = valid; eyes = [...draftEyes];
  $('focus-dialog').close();
  syncFocusStatus();
  dirty = true;
  notify('Framing updated. The whole head stays inside the canvas.');
});

$('webcam').addEventListener('click', () => { if (webcamState) stopWebcam(); else startWebcam(); });
$('upload').addEventListener('change', event => { chooseFile(event.target.files[0]); event.target.value = ''; });
document.querySelector('.source-card').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('upload').click(); }
});
function applySamplePortrait() {
  if (recording) return;
  stopWebcam();
  loadPhoto('./assets/portrait.png', 'The first portrait', { demo: true });
}

$('demo').addEventListener('click', () => {
  if (recording) return;
  if (!isDemoSource) {
    $('toast').classList.remove('visible');
    $('confirm-dialog').showModal();
    return;
  }
  applySamplePortrait();
});
$('confirm-sample').addEventListener('click', () => {
  $('confirm-dialog').close();
  applySamplePortrait();
});
for (const name of ['density', 'exposure', 'contrast']) {
  $(name).addEventListener('input', () => {
    settings[name] = Number($(name).value);
    if (name === 'density') {
      preSpellDensity = null;
      $('spell-detail-note').hidden = true;
    }
    syncControls(); persist(); dirty = true;
    if (name === 'density') { clearTimeout(rebuildTimer); rebuildTimer = setTimeout(rebuild, 100); }
  });
}
$('ramp').addEventListener('change', () => {
  const next = $('ramp').value;
  if (next === 'words' || next === 'spell') preferredWordRamp = next;
  settings.ramp = next;
  if (next === 'spell') {
    settings.words = Array.from(settings.words).slice(0, SPELL_LIMIT).join('');
    if ($('words').value !== settings.words) $('words').value = settings.words;
  }
  if (next === 'spell' && settings.density > 160) {
    preSpellDensity = settings.density;
    settings.density = 140;
    $('density').value = settings.density;
    $('density').setAttribute('aria-valuetext', sliderValueText('density', settings.density));
    $('density-value').textContent = settings.density;
    $('spell-detail-note').hidden = false;
    clearTimeout(rebuildTimer);
    rebuild();
  } else if (next !== 'spell' && preSpellDensity !== null) {
    settings.density = preSpellDensity;
    preSpellDensity = null;
    $('density').value = settings.density;
    $('density').setAttribute('aria-valuetext', sliderValueText('density', settings.density));
    $('density-value').textContent = settings.density;
    $('spell-detail-note').hidden = true;
    clearTimeout(rebuildTimer);
    rebuild();
  } else {
    $('spell-detail-note').hidden = true;
  }
  syncWordBox();
  updateWordCount();
  if ((next === 'words' || next === 'spell') && collectGlyphs(settings.words).length < 2) {
    $('words').focus();
  }
  persist();
  dirty = true;
});
$('words').addEventListener('input', () => {
  if (settings.ramp === 'spell' || settings.ramp === 'words') preferredWordRamp = settings.ramp;
  const raw = sanitizeWords($('words').value);
  settings.words = preferredWordRamp === 'spell' ? Array.from(raw).slice(0, SPELL_LIMIT).join('') : raw;
  if ($('words').value !== settings.words) $('words').value = settings.words;
  if (settings.ramp === 'words' || settings.ramp === 'spell' || collectGlyphs(settings.words).length >= 2) {
    settings.ramp = preferredWordRamp;
  }
  $('ramp').value = settings.ramp;
  syncWordBox();
  updateWordCount();
  persist();
  dirty = true;
});
$('save-project').addEventListener('click', saveProject);
$('open-project').addEventListener('click', () => { if (!recording) $('project-file').click(); });
$('copy-look').addEventListener('click', copyLookLink);
$('export-size').addEventListener('change', () => {
  exportPrefs.frame = $('export-size').value;
  persistExport();
});
$('loop-length').addEventListener('change', () => {
  exportPrefs.loop = Number($('loop-length').value) || 6;
  persistExport();
  syncExportControls();
});
$('transparent').addEventListener('change', () => {
  exportPrefs.transparent = $('transparent').checked;
  persistExport();
});
$('project-file').addEventListener('change', event => {
  openProject(event.target.files[0]);
  event.target.value = '';
});
$('record').addEventListener('click', recordLoop);
document.querySelectorAll('[data-theme]').forEach(button => button.addEventListener('click', () => {
  settings.theme = button.dataset.theme; syncControls(); persist(); dirty = true;
}));
for (const name of ['zoom', 'motion', 'blink', 'interaction']) $(name).addEventListener('change', () => {
  settings[name] = $(name).checked;
  if (name === 'blink') syncFocusStatus();
  persist(); dirty = true;
  if (name === 'blink' && renderer?.mode === 'CANVAS 2D') notify('Eye deformation needs WebGL 2. The fallback preserves the original eyes.');
});
if (!stage.requestFullscreen) $('fullscreen').hidden = true;
stage.addEventListener('focusin', resetStageIdle);
stage.addEventListener('pointermove', resetStageIdle);
stage.addEventListener('pointerdown', resetStageIdle);
function toggleInfoPopover(force) {
  const popover = $('info-popover');
  const open = typeof force === 'boolean' ? force : popover.hidden;
  popover.hidden = !open;
  $('info-btn').setAttribute('aria-expanded', String(open));
  document.querySelector('.stage-top').classList.toggle('has-open-popover', open);
  if (open) resetStageIdle();
}

$('info-btn').addEventListener('click', event => {
  event.stopPropagation();
  toggleInfoPopover();
});
document.addEventListener('pointerdown', event => {
  const popover = $('info-popover');
  if (!popover.hidden && !popover.contains(event.target) && event.target !== $('info-btn') && !$('info-btn').contains(event.target)) {
    toggleInfoPopover(false);
  }
});
$('shortcuts-btn').addEventListener('click', () => { toggleInfoPopover(false); $('toast').classList.remove('visible'); $('shortcuts-dialog').showModal(); });
$('pause').addEventListener('click', () => { if (recording) return; paused = !paused; if (!paused) resetStageIdle(); dirty = true; syncControls(); });
$('replay').addEventListener('click', () => { if (!recording) replay(); });
$('mobile-webcam').addEventListener('click', () => $('webcam').click());
$('mobile-pause').addEventListener('click', () => $('pause').click());
$('mobile-replay').addEventListener('click', () => $('replay').click());
$('mobile-export').addEventListener('click', openExportSection);
$('mobile-stop-rec').addEventListener('click', recordLoop);
$('export').addEventListener('click', openExportSection);
$('export-now').addEventListener('click', exportImage);
$('export-disclosure').addEventListener('toggle', () => {
  $('export').setAttribute('aria-expanded', String($('export-disclosure').open));
});
$('fullscreen').addEventListener('click', () => { if (!recording) fullscreen(); });
canvas.addEventListener('pointermove', move);
canvas.addEventListener('pointerleave', leave);
canvas.addEventListener('pointerdown', event => {
  dismissStageCue();
  move(event);
  ripple = [...point(event), 0];
  rippleStart = time;
  dirty = true;
});
canvas.addEventListener('pointerup', event => { if (event.pointerType !== 'mouse') leave(); });
canvas.addEventListener('pointercancel', leave);
window.addEventListener('blur', leave);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('info-popover').hidden) {
    toggleInfoPopover(false);
    $('info-btn').focus();
    return;
  }
  if (recording || event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.querySelector('dialog[open]') || event.target?.closest?.('button, a, input, select, textarea, label, dialog')) return;
  if (event.code === 'Space') { event.preventDefault(); $('pause').click(); }
  if (event.key.toLowerCase() === 'r') replay();
  if (event.key.toLowerCase() === 'f') fullscreen();
  if (event.key === '?') $('shortcuts-dialog').showModal();
});
window.addEventListener('dragover', event => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  if (!recording) stage.classList.add('dragging');
});
window.addEventListener('dragleave', event => { if (!event.relatedTarget) stage.classList.remove('dragging'); });
window.addEventListener('drop', event => {
  const file = event.dataTransfer?.files?.[0];
  if (!file && !event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault(); stage.classList.remove('dragging');
  dismissStageCue();
  if (recording) { notify('Finish recording before changing the photo.'); return; }
  if (file && (file.type === 'application/json' || file.name.toLowerCase().endsWith('.json'))) {
    openProject(file);
  } else {
    chooseFile(file);
  }
});
document.addEventListener('visibilitychange', () => {
  last = performance.now();
  if (document.hidden && recording && !recording.stopping) {
    recording.aborted = true;
    finishRecording();
  }
  leave();
});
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
  syncExportControls();
  new ResizeObserver(resize).observe(stage);
  resize();
  await loadPhoto('./assets/portrait.png', 'The first portrait', { demo: true });
  if (lookFromLink) notify('Look applied from the link. Add your own photo to make it yours.');
  showStageCueOnce();
  resetStageIdle();
  requestAnimationFrame(tick);
  document.fonts?.ready.then(() => {
    resetGlyphCache();
    renderer?.refreshFonts?.();
    for (const entry of exportSurfaces.values()) entry.renderer.refreshFonts?.();
    dirty = true;
  });
  window.addEventListener('pagehide', () => {
    for (const entry of exportSurfaces.values()) entry.renderer.dispose?.();
    exportSurfaces.clear();
  });
} catch (error) {
  console.error(error);
  $('loading').lastElementChild.textContent = 'Graphics could not start. Reload with ?canvas=1 for the compatibility renderer.';
  notify('Graphics initialization failed. Try the Canvas compatibility mode.');
}

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
