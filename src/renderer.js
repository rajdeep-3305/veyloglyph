import { RAMPS, THEMES, clamp, smooth, collectGlyphs, rankGlyphs, GLYPH_LIMIT, SPELL_LIMIT } from './core.js';

const MONO = '"IBM Plex Mono","SFMono-Regular",Consolas,"Liberation Mono",monospace';
const GLYPH_MASK = '#fff';
const rampCache = new Map();
let measureCanvas, measureCtx;

function stageColor() {
  const value = getComputedStyle(document.documentElement).getPropertyValue('--stage-bg').trim() || '#080a09';
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { css: value, rgb: [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255] };
  }
  return { css: value, rgb: [8 / 255, 10 / 255, 9 / 255] };
}

export function resetGlyphCache() {
  rampCache.clear();
  measureCtx = null;
}

export function countUsableGlyphs(text) {
  const glyphs = collectGlyphs(text);
  if (!glyphs) return 0;
  const ctx = getMeasure();
  const reference = ctx.measureText('M').width || 1;
  let usable = 0;
  for (const glyph of glyphs) if (isSingleWidth(glyph, ctx, reference)) usable++;
  return usable;
}

function measureInk(ctx, glyph) {
  ctx.clearRect(0, 0, 96, 96);
  ctx.fillText(glyph, 48, 52);
  const data = ctx.getImageData(0, 0, 96, 96).data;
  let ink = 0;
  for (let i = 3; i < data.length; i += 4) ink += data[i];
  return ink;
}

function getMeasure() {
  if (!measureCtx) {
    measureCanvas = document.createElement('canvas');
    measureCanvas.width = 96;
    measureCanvas.height = 96;
    measureCtx = measureCanvas.getContext('2d', { willReadFrequently: true });
    measureCtx.font = `500 64px ${MONO}`;
    measureCtx.textAlign = 'center';
    measureCtx.textBaseline = 'middle';
    measureCtx.fillStyle = GLYPH_MASK;
  }
  return measureCtx;
}

function isSingleWidth(glyph, ctx, reference) {
  const width = ctx.measureText(glyph).width;
  return width >= reference * 0.25 && width <= reference * 1.25;
}

// Keep one glyph per cell. Wide scripts are replaced with spaces rather than
// allowed to bleed across the atlas.
function singleWidthPhrase(text, ctx) {
  const reference = ctx.measureText('M').width || 1;
  return Array.from(text).map(character => {
    if (/\s/.test(character)) return ' ';
    return isSingleWidth(character, ctx, reference) ? character : ' ';
  }).join('');
}

function resolveRamp(settings, maxGlyphs = SPELL_LIMIT) {
  if (settings.ramp !== 'words' && settings.ramp !== 'spell') {
    return { glyphs: RAMPS[settings.ramp] || RAMPS.classic, positional: false };
  }
  const limit = settings.ramp === 'spell' ? Math.max(2, Math.min(SPELL_LIMIT, maxGlyphs)) : GLYPH_LIMIT;
  const key = `${settings.ramp}:${limit}:${settings.words || ''}`;
  if (rampCache.has(key)) return rampCache.get(key);
  const ctx = getMeasure();
  let result = { glyphs: RAMPS.classic, positional: false };
  if (settings.ramp === 'words') {
    const glyphs = collectGlyphs(settings.words);
    if (glyphs.length >= 2) {
      const reference = ctx.measureText('M').width || 1;
      const usable = [...glyphs].filter(glyph => isSingleWidth(glyph, ctx, reference)).join('');
      if (usable.length >= 2) result = { glyphs: ' ' + rankGlyphs(usable, glyph => measureInk(ctx, glyph)), positional: false };
    }
  } else {
    const phrase = Array.from(singleWidthPhrase(settings.words || '', ctx)).slice(0, limit).join('');
    if (collectGlyphs(phrase).length >= 2) result = { glyphs: phrase, positional: true };
  }
  if (rampCache.size > 40) rampCache.delete(rampCache.keys().next().value);
  rampCache.set(key, result);
  return result;
}

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 aCell;
layout(location=1) in vec3 aColor;
uniform vec2 uView;
uniform vec2 uImage;
uniform vec2 uCell;
uniform vec3 uCamera;
uniform vec4 uFocus;
uniform vec3 uPointer;
uniform vec3 uRipple;
uniform vec4 uEyes;
uniform vec2 uEyeSize;
uniform float uTime;
uniform float uPhase;
uniform float uIntro;
uniform float uMotion;
uniform float uBlink;
uniform float uExposure;
uniform float uContrast;
uniform float uGlyphs;
uniform float uWords;
uniform float uColumns;
out vec2 vUV;
out float vLight;
out vec3 vColor;

void main() {
  vec2 corners[6] = vec2[6](vec2(0,0),vec2(1,0),vec2(0,1),vec2(0,1),vec2(1,0),vec2(1,1));
  vec2 corner = corners[gl_VertexID];
  vec2 pos = aCell.xy;
  vec2 normalized = pos / uImage;
  vec2 center = (uFocus.xy + uFocus.zw) * .5;
  center.y += (uFocus.w - uFocus.y) * .08;
  vec2 radius = max(vec2(.02), (uFocus.zw - uFocus.xy) * vec2(.25,.32));
  float face = 1.0 - smoothstep(.85,1.25,length((normalized-center)/radius));
  float drift = (1.0-face) * uMotion;
  float phaseX = uPhase >= 0.0 ? uPhase : uTime*.9;
  float phaseY = uPhase >= 0.0 ? uPhase*2.0 : uTime*.7;
  pos.x += sin(normalized.y*15.0-phaseX+aCell.w*.9) * 2.3 * drift;
  pos.y += cos(normalized.y*10.0-phaseY) * .55 * drift;
  vec2 screen = pos * uCamera.z + uCamera.xy;
  vec2 delta = screen-uPointer.xy;
  float distance = length(delta);
  float force = pow(max(0.0,1.0-distance/95.0),2.0)*uPointer.z;
  screen += delta/max(distance,1.0)*force*mix(13.0,1.3,face);
  float rippleDistance = length(screen-uRipple.xy);
  float ring = exp(-pow((rippleDistance-uRipple.z*210.0)/19.0,2.0));
  screen += normalize(screen-uRipple.xy+vec2(.001))*ring*max(0.0,1.0-uRipple.z)*mix(6.0,.6,face);

  float light = clamp((aCell.z-.5)*uContrast+.5,0.0,1.0);
  light = clamp(pow(light,.88)*uExposure,0.0,1.0);
  float localY=0.0;
  float eye=0.0;
  for(int i=0;i<2;i++) {
    vec2 anchor = i==0 ? uEyes.xy : uEyes.zw;
    vec2 relative = (pos-anchor)/max(uEyeSize,vec2(1.0));
    if(anchor.x>=0.0 && abs(relative.x)<1.0) {
      float arch=pow(max(0.0,1.0-relative.x*relative.x),.65);
      if(abs(relative.y)<arch) { eye=1.0;localY=relative.y/max(.1,arch); }
    }
  }
  if(eye>.5 && uBlink>.01) {
    float lid=-1.0+uBlink*1.85;
    float cover=1.0-smoothstep(lid-.1,lid+.1,localY);
    light=mix(light,.48+localY*.06,cover*uBlink);
    float lash=exp(-pow((localY-lid)/.10,2.0))*uBlink;
    light*=1.0-lash*.86;
  }
  float start=normalized.y*2.65+aCell.w*.4;
  float reveal=mix(1.0,smoothstep(start,start+.65,uTime),uIntro);
  screen.y-=(1.0-reveal)*(90.0+aCell.w*60.0);
  light*=reveal;
  float glyph;
  if(uWords>.5) {
    float column=floor(aCell.x/uCell.x);
    float row=floor(aCell.y/uCell.y);
    glyph=mod(row*uColumns+column,uGlyphs);
  } else {
    glyph=floor(clamp(light,0.0,.9999)*(uGlyphs-1.0)+.5);
  }
  vUV=vec2((glyph+corner.x)/uGlyphs,corner.y);
  vLight=light;
  vColor=aColor;
  vec2 pixel=screen+(corner-.5)*uCell*uCamera.z*1.13;
  gl_Position=vec4(pixel/uView*vec2(2.0,-2.0)+vec2(-1.0,1.0),0,1);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D uAtlas;
uniform vec3 uTint;
uniform float uOriginal;
uniform float uWords;
in vec2 vUV;
in float vLight;
in vec3 vColor;
out vec4 outColor;
void main() {
  float alpha=texture(uAtlas,vUV).a;
  if(alpha<.03 || (vLight<.025 && uWords<.5)) discard;
  vec3 color=mix(uTint,max(vColor,vec3(.035)),uOriginal);
  float spellLight=smoothstep(.22,.86,vLight);
  float visibility=mix(1.0,.03+.97*spellLight,uWords);
  outColor=vec4(color*mix(.28+.72*vLight,1.0,uWords),alpha*visibility);
}`;

function makeAtlas(ramp) {
  const glyphs = [...ramp];
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, glyphs.length * 40);
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.font = `500 52px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = GLYPH_MASK;
  glyphs.forEach((glyph, i) => ctx.fillText(glyph, i * 40 + 20, 33));
  return canvas;
}

class GPURenderer {
  constructor(canvas, gl) {
    this.canvas = canvas;
    this.gl = gl;
    this.mode = 'WEBGL 2 / GPU';
    this.transparent = false;
    this.bgRgb = stageColor().rgb;
    this.initialize();
  }
  setTransparent(value) {
    this.transparent = !!value;
    const [r, g, b] = this.bgRgb;
    this.gl.clearColor(r, g, b, this.transparent ? 0 : 1);
  }
  refreshFonts() {
    this.ramp = null;
  }
  dispose() {
    const gl = this.gl;
    if (!gl.isContextLost()) {
      gl.deleteBuffer(this.buffer);
      gl.deleteTexture(this.texture);
      gl.deleteVertexArray(this.vao);
      gl.deleteProgram(this.program);
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  initialize() {
    const gl = this.gl;
    this.maxGlyphs = Math.max(2, Math.min(SPELL_LIMIT, Math.floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / 40)));
    const shaders = [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]].map(([type, code]) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      return shader;
    });
    this.program = gl.createProgram();
    shaders.forEach(shader => gl.attachShader(this.program, shader));
    gl.linkProgram(this.program);
    shaders.forEach(shader => gl.deleteShader(shader));
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program));
    gl.useProgram(this.program);
    this.uniforms = {};
    for (const name of ['View', 'Image', 'Cell', 'Camera', 'Focus', 'Pointer', 'Ripple', 'Eyes', 'EyeSize', 'Time', 'Phase', 'Intro', 'Motion', 'Blink', 'Exposure', 'Contrast', 'Glyphs', 'Words', 'Columns', 'Atlas', 'Tint', 'Original']) {
      this.uniforms[name] = gl.getUniformLocation(this.program, `u${name}`);
    }
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16);
    gl.vertexAttribDivisor(1, 1);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const [r, g, b] = this.bgRgb;
    gl.clearColor(r, g, b, this.transparent ? 0 : 1);
    this.ramp = null;
    if (this.scene) this.setScene(this.scene);
  }
  setScene(scene) {
    this.scene = scene;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, scene.cells, gl.STATIC_DRAW);
  }
  render(state) {
    const gl = this.gl, u = this.uniforms, s = this.scene;
    if (!s || gl.isContextLost()) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    const ramp = resolveRamp(state.settings, this.maxGlyphs);
    if (this.ramp !== ramp.glyphs) {
      const atlas = makeAtlas(ramp.glyphs);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      this.ramp = ramp.glyphs;
    }
    gl.uniform1i(u.Atlas, 0);
    gl.uniform2f(u.View, state.width, state.height);
    gl.uniform2f(u.Image, s.width, s.height);
    gl.uniform2f(u.Cell, s.cw, s.ch);
    gl.uniform3f(u.Camera, state.camera.x, state.camera.y, state.camera.scale);
    gl.uniform4fv(u.Focus, state.focus);
    gl.uniform3fv(u.Pointer, state.pointer);
    gl.uniform3fv(u.Ripple, state.ripple);
    gl.uniform4fv(u.Eyes, state.eyes);
    const fw = Math.max(0.08, state.focus[2] - state.focus[0]);
    const fh = Math.max(0.08, state.focus[3] - state.focus[1]);
    gl.uniform2f(u.EyeSize, s.width * fw * 0.068, s.height * fh * 0.03);
    gl.uniform1f(u.Time, state.time);
    gl.uniform1f(u.Phase, state.phase ?? -1);
    gl.uniform1f(u.Intro, state.intro ? 1 : 0);
    gl.uniform1f(u.Motion, state.settings.motion ? 1 : 0);
    gl.uniform1f(u.Blink, state.blink);
    gl.uniform1f(u.Exposure, state.settings.exposure);
    gl.uniform1f(u.Contrast, state.settings.contrast);
    gl.uniform1f(u.Glyphs, [...ramp.glyphs].length);
    gl.uniform1f(u.Words, ramp.positional ? 1 : 0);
    gl.uniform1f(u.Columns, Math.max(1, Math.round(s.width / s.cw)));
    gl.uniform3fv(u.Tint, THEMES[state.settings.theme]);
    gl.uniform1f(u.Original, state.settings.theme === 'original' ? 1 : 0);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, s.count);
  }
}

class CanvasRenderer {
  constructor(canvas, transparent = false) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: transparent });
    this.mode = 'CANVAS 2D';
    this.transparent = !!transparent;
    this.bgCss = stageColor().css;
    this.maxGlyphs = SPELL_LIMIT;
  }
  setTransparent(value) {
    this.transparent = !!value;
  }
  dispose() {}
  setScene(scene) { this.scene = scene; }
  render(state) {
    const ctx = this.ctx, s = this.scene;
    if (!s) return;
    const dpr = this.canvas.width / state.width;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.transparent) ctx.clearRect(0, 0, state.width, state.height);
    else {
      ctx.fillStyle = this.bgCss;
      ctx.fillRect(0, 0, state.width, state.height);
    }
    const fontSize = s.ch * state.camera.scale * 0.94;
    ctx.font = `500 ${fontSize}px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ramp = resolveRamp(state.settings, this.maxGlyphs), tint = THEMES[state.settings.theme];
    const glyphs = [...ramp.glyphs];
    const columns = Math.max(1, Math.round(s.width / s.cw));
    const cells = s.cells;
    const isOriginal = state.settings.theme === 'original';
    const contrast = state.settings.contrast, exposure = state.settings.exposure;
    const scale = state.camera.scale, camX = state.camera.x, camY = state.camera.y;
    const ptrX = state.pointer[0], ptrY = state.pointer[1], ptrZ = state.pointer[2];
    const tintR = tint[0], tintG = tint[1], tintB = tint[2];
    if (ramp.positional && !isOriginal) {
      ctx.fillStyle = `rgb(${Math.round(tintR * 255)},${Math.round(tintG * 255)},${Math.round(tintB * 255)})`;
    }
    for (let i = 0; i < cells.length; i += 7) {
      const x = cells[i], y = cells[i + 1], original = cells[i + 2], seed = cells[i + 3];
      let light = clamp(Math.pow(clamp((original - 0.5) * contrast + 0.5), 0.88) * exposure);
      const reveal = state.intro ? smooth((state.time - y / s.height * 2.65 - seed * 0.4) / 0.65) : 1;
      light *= reveal;
      if (light < (ramp.positional ? 0.015 : 0.025)) continue;
      let px = x * scale + camX;
      let py = y * scale + camY - (1 - reveal) * (90 + seed * 60);
      if (ptrZ > 0) {
        const dx = px - ptrX, dy = py - ptrY, distance = Math.hypot(dx, dy);
        if (distance < 95) {
          const force = Math.pow(1 - distance / 95, 2) * ptrZ * 2;
          px += dx / Math.max(distance, 1) * force;
          py += dy / Math.max(distance, 1) * force;
        }
      }
      if (px < -fontSize || px > state.width + fontSize || py < -fontSize || py > state.height + fontSize) continue;
      const r = isOriginal ? cells[i + 4] : tintR;
      const g = isOriginal ? cells[i + 5] : tintG;
      const b = isOriginal ? cells[i + 6] : tintB;
      const glyph = ramp.positional
        ? glyphs[(Math.floor(y / s.ch) * columns + Math.floor(x / s.cw)) % glyphs.length]
        : glyphs[Math.round(light * (glyphs.length - 1))];
      if (ramp.positional) {
        ctx.globalAlpha = 0.03 + 0.97 * smooth((light - 0.22) / 0.64);
        if (isOriginal) ctx.fillStyle = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
      } else {
        ctx.globalAlpha = 1;
        const shade = (0.28 + 0.72 * light) * 255;
        ctx.fillStyle = `rgb(${Math.round(r * shade)},${Math.round(g * shade)},${Math.round(b * shade)})`;
      }
      ctx.fillText(glyph, px, py);
    }
    ctx.globalAlpha = 1;
  }
}

export function createRenderer(canvas, options = {}) {
  const { forceCanvas = false, alpha = false } = typeof options === 'boolean' ? { forceCanvas: options } : options;
  const gl = !forceCanvas && canvas.getContext('webgl2', { alpha, antialias: false, preserveDrawingBuffer: true });
  const renderer = gl ? new GPURenderer(canvas, gl) : new CanvasRenderer(canvas, alpha);
  renderer.setTransparent?.(alpha);
  return renderer;
}
