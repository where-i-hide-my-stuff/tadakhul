// Image viewer: rendering, window/level, zoom/pan, slice navigation, measurements and notes.
// The canvas area is always left-to-right; nothing in here depends on page direction.
import { t } from './i18n.js';

const HU_PRESETS = [
  { id: 'brain', key: 'presetBrain', wc: 40, ww: 80 },
  { id: 'soft', key: 'presetSoft', wc: 40, ww: 400 },
  { id: 'lung', key: 'presetLung', wc: -600, ww: 1500 },
  { id: 'bone', key: 'presetBone', wc: 400, ww: 1800 },
];

const COLORS = {
  length: '#f2b544',
  note: '#7fd6e6',
  halo: 'rgba(0,0,0,0.75)',
  bg: '#000000',
};

const fmt = (v, digits = 0) => {
  if (!Number.isFinite(v)) return '–';
  return v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits, useGrouping: false });
};

export class Viewer {
  constructor({ wrap, canvas, overlays, orient, noteEditor, noteInput, onChange }) {
    this.wrap = wrap;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.ov = overlays;
    this.orient = orient;
    this.noteEditor = noteEditor;
    this.noteInput = noteInput;
    this.onChange = onChange || (() => {});
    this.off = document.createElement('canvas');
    this.offCtx = this.off.getContext('2d');
    this.stack = null;
    this.index = 0;
    this.tool = 'wl';
    this.wc = 0; this.ww = 1; this.invert = false;
    this.presetId = null;
    this.scale = 1; this.panX = 0; this.panY = 0;
    this.annotations = []; // {id, type, slice, p1, p2, text}
    this.draft = null;
    this.drag = null;
    this.pointers = new Map();
    this.hover = null;
    this.cache = { key: null };
    this.wheelAcc = 0;
    this.annId = 1;
    this.dpr = 1;
    this._raf = 0;
    this.bindEvents();
    new ResizeObserver(() => this.resize()).observe(wrap);
  }

  // ───────── stack & state ─────────
  setStack(stack) {
    this.cancelNote();
    this.stack = stack;
    this.annotations = [];
    this.index = Math.floor((stack.slices.length - 1) / 2);
    this.computeRange();
    this.invert = false;
    this.applyPreset(this.defaultPresetId());
    this.resize();
    this.fit();
    this.updateOrientation();
    this.emit();
  }

  get slice() { return this.stack ? this.stack.slices[this.index] : null; }

  computeRange() {
    const st = this.stack;
    let sMin = Infinity, sMax = -Infinity;
    const step = Math.max(1, Math.floor(st.slices.length / 12));
    for (let i = 0; i < st.slices.length; i += step) {
      const d = st.slices[i].data;
      const stride = Math.max(1, Math.floor(d.length / 200000));
      for (let j = 0; j < d.length; j += stride) { const v = d[j]; if (v < sMin) sMin = v; if (v > sMax) sMax = v; }
    }
    // include the middle slice fully, so the default window is exact there
    const mid = st.slices[Math.floor((st.slices.length - 1) / 2)].data;
    for (let j = 0; j < mid.length; j++) { const v = mid[j]; if (v < sMin) sMin = v; if (v > sMax) sMax = v; }
    const s0 = st.slices[0];
    const a = sMin * s0.slope + s0.intercept, b = sMax * s0.slope + s0.intercept;
    this.valueMin = Math.min(a, b);
    this.valueMax = Math.max(a, b);
    if (this.valueMax === this.valueMin) this.valueMax = this.valueMin + 1;
  }

  presets() {
    const st = this.stack;
    if (!st) return [];
    const list = [];
    const s = st.slices[Math.floor((st.slices.length - 1) / 2)];
    if (st.kind === 'image') {
      list.push({ id: 'original', label: t('presetOriginal'), wc: 127.5, ww: 256 });
    } else if (s.wc !== null && s.ww !== null) {
      list.push({ id: 'file', label: `${t('presetFile')} · ${fmt(s.ww)}/${fmt(s.wc)}`, wc: s.wc, ww: s.ww });
    }
    if (st.isHU) for (const p of HU_PRESETS) list.push({ id: p.id, label: `${t(p.key)} · ${p.ww}/${p.wc}`, wc: p.wc, ww: p.ww });
    const lo = this.valueMin, hi = this.valueMax;
    list.push({ id: 'full', label: t('presetFull'), wc: (lo + hi) / 2, ww: hi - lo + 1 });
    return list;
  }

  defaultPresetId() {
    const ids = this.presets().map((p) => p.id);
    if (ids.includes('original')) return 'original';
    if (ids.includes('file')) return 'file';
    if (ids.includes('soft')) return 'soft';
    return 'auto';
  }

  applyPreset(id) {
    const p = this.presets().find((x) => x.id === id);
    if (p) { this.wc = p.wc; this.ww = Math.max(1, p.ww); this.presetId = id; }
    else { this.autoWindow(); this.presetId = 'custom'; }
    this.requestRender(); this.emit();
  }

  // Robust default for files without a stored window: 1st–99th percentile of the middle slice.
  autoWindow() {
    const s = this.slice;
    const d = s.data;
    const n = d.length;
    const sample = [];
    const stride = Math.max(1, Math.floor(n / 50000));
    for (let i = 0; i < n; i += stride) sample.push(d[i] * s.slope + s.intercept);
    sample.sort((a, b) => a - b);
    const lo = sample[Math.floor(sample.length * 0.01)], hi = sample[Math.floor(sample.length * 0.99)];
    if (hi > lo) { this.wc = (lo + hi) / 2; this.ww = hi - lo; }
    else { this.wc = (this.valueMin + this.valueMax) / 2; this.ww = this.valueMax - this.valueMin + 1; }
  }

  setWindow(wc, ww) {
    this.wc = wc; this.ww = Math.max(1, ww); this.presetId = 'custom';
    this.requestRender(); this.emit();
  }

  setIndex(i) {
    if (!this.stack) return;
    const n = this.stack.slices.length;
    const next = Math.max(0, Math.min(n - 1, Math.round(i)));
    if (next === this.index) return;
    this.cancelNote();
    this.index = next;
    this.requestRender(); this.emit();
  }
  step(d) { this.setIndex(this.index + d); }

  setTool(tool) { this.cancelNote(); this.tool = tool; this.wrap.dataset.tool = tool; this.emit(); }
  toggleInvert() { this.invert = !this.invert; this.requestRender(); this.emit(); }

  // ───────── geometry ─────────
  aspect() {
    const sp = this.slice?.spacing;
    return sp ? sp[0] / sp[1] : 1; // row spacing / column spacing: vertical stretch
  }
  resize() {
    const r = this.wrap.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.cw = Math.max(1, r.width); this.ch = Math.max(1, r.height);
    this.canvas.width = Math.round(this.cw * this.dpr);
    this.canvas.height = Math.round(this.ch * this.dpr);
    this.canvas.style.width = this.cw + 'px';
    this.canvas.style.height = this.ch + 'px';
    if (this.stack && !this.userMovedView) this.fit(false);
    this.requestRender();
  }
  fit(emit = true) {
    if (!this.stack) return;
    const w = this.stack.width, h = this.stack.height * this.aspect();
    const pad = 28;
    this.scale = Math.max(0.01, Math.min((this.cw - pad * 2) / w, (this.ch - pad * 2) / h));
    this.panX = 0; this.panY = 0;
    this.userMovedView = false;
    this.requestRender();
    if (emit) this.emit();
  }
  reset() {
    if (!this.stack) return;
    this.invert = false;
    this.applyPreset(this.defaultPresetId());
    this.fit();
  }
  toScreen(x, y) {
    const st = this.stack, s = this.scale, ay = this.aspect();
    return [this.cw / 2 + this.panX + (x - st.width / 2) * s, this.ch / 2 + this.panY + (y - st.height / 2) * s * ay];
  }
  toImage(sx, sy) {
    const st = this.stack, s = this.scale, ay = this.aspect();
    return [(sx - this.cw / 2 - this.panX) / s + st.width / 2, (sy - this.ch / 2 - this.panY) / (s * ay) + st.height / 2];
  }
  zoomAt(factor, sx, sy) {
    if (!this.stack) return;
    const ns = Math.max(0.05, Math.min(40, this.scale * factor));
    const f = ns / this.scale;
    // keep the point under (sx, sy) fixed
    const cx = this.cw / 2 + this.panX, cy = this.ch / 2 + this.panY;
    this.panX += (sx - cx) * (1 - f);
    this.panY += (sy - cy) * (1 - f);
    this.scale = ns;
    this.userMovedView = true;
    this.requestRender(); this.emit();
  }
  zoomBy(f) { this.zoomAt(f, this.cw / 2, this.ch / 2); }

  // ───────── rendering ─────────
  requestRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.render(); });
  }

  buildSliceImage() {
    const s = this.slice;
    const key = `${this.stack.id}|${this.index}|${this.wc}|${this.ww}|${this.invert}`;
    if (this.cache.key === key) return;
    const { width: w, height: h, data, slope, intercept } = s;
    if (this.off.width !== w || this.off.height !== h) { this.off.width = w; this.off.height = h; }
    const img = this.offCtx.createImageData(w, h);
    const out = img.data;
    const lo = this.wc - 0.5 - (this.ww - 1) / 2;
    const span = Math.max(1, this.ww - 1);
    const inv = this.invert !== (s.photometric === 'MONOCHROME1');
    const map = (v) => {
      let g = ((v - lo) / span) * 255;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      return inv ? 255 - g : g;
    };
    if (s.samples === 3) {
      for (let i = 0, j = 0; i < w * h; i++, j += 4) {
        out[j] = map(data[i * 3]); out[j + 1] = map(data[i * 3 + 1]); out[j + 2] = map(data[i * 3 + 2]); out[j + 3] = 255;
      }
    } else if ((data instanceof Uint8Array || data instanceof Int8Array || data instanceof Uint16Array || data instanceof Int16Array)) {
      // Lookup table over the stored-value range: fast even for 512×512×16-bit.
      const minS = data instanceof Int16Array ? -32768 : data instanceof Int8Array ? -128 : 0;
      const size = data instanceof Uint8Array || data instanceof Int8Array ? 256 : 65536;
      if (!this.lut || this.lutKey !== `${lo}|${span}|${inv}|${slope}|${intercept}|${size}|${minS}`) {
        this.lut = new Uint8ClampedArray(size);
        for (let k = 0; k < size; k++) this.lut[k] = map((k + minS) * slope + intercept);
        this.lutKey = `${lo}|${span}|${inv}|${slope}|${intercept}|${size}|${minS}`;
      }
      const lut = this.lut;
      for (let i = 0, j = 0; i < w * h; i++, j += 4) {
        const g = lut[data[i] - minS];
        out[j] = g; out[j + 1] = g; out[j + 2] = g; out[j + 3] = 255;
      }
    } else {
      for (let i = 0, j = 0; i < w * h; i++, j += 4) {
        const g = map(data[i] * slope + intercept);
        out[j] = g; out[j + 1] = g; out[j + 2] = g; out[j + 3] = 255;
      }
    }
    this.offCtx.putImageData(img, 0, 0);
    this.cache.key = key;
  }

  render() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.cw, this.ch);
    if (!this.stack) return;
    this.buildSliceImage();
    const [x0, y0] = this.toScreen(0, 0);
    const dw = this.stack.width * this.scale, dh = this.stack.height * this.scale * this.aspect();
    ctx.imageSmoothingEnabled = this.scale < 3;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.off, x0, y0, dw, dh);
    for (const a of this.annotations) if (a.slice === this.index) this.drawAnnotation(a, false);
    if (this.draft) this.drawAnnotation(this.draft, true);
    this.updateOverlays();
  }

  lengthOf(a) {
    const s = this.stack.slices[a.slice];
    const dx = a.p2[0] - a.p1[0], dy = a.p2[1] - a.p1[1];
    if (s.spacing) {
      const mm = Math.hypot(dx * s.spacing[1], dy * s.spacing[0]);
      return { value: mm, unit: t('unitMM'), approx: s.spacingSource === 'detector', text: `${s.spacingSource === 'detector' ? '≈ ' : ''}${fmt(mm, 1)} ${t('unitMM')}` };
    }
    const px = Math.hypot(dx, dy);
    return { value: px, unit: t('unitPX'), approx: false, text: `${fmt(px, 0)} ${t('unitPX')}` };
  }

  drawLabel(text, x, y, color, align = 'left') {
    const ctx = this.ctx;
    ctx.font = '500 13px "IBM Plex Sans Arabic", "IBM Plex Mono", system-ui, sans-serif';
    ctx.direction = 'inherit';
    const m = ctx.measureText(text);
    const padX = 6, h = 20;
    let bx = align === 'right' ? x - m.width - padX * 2 : x;
    bx = Math.max(4, Math.min(this.cw - m.width - padX * 2 - 4, bx));
    const by = Math.max(4, Math.min(this.ch - h - 4, y - h / 2));
    ctx.fillStyle = 'rgba(10,12,15,0.82)';
    ctx.beginPath(); ctx.roundRect(bx, by, m.width + padX * 2, h, 5); ctx.fill();
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, bx + padX, by + h / 2 + 0.5);
  }

  drawAnnotation(a, isDraft) {
    const ctx = this.ctx;
    const [x1, y1] = this.toScreen(a.p1[0], a.p1[1]);
    const [x2, y2] = this.toScreen(a.p2[0], a.p2[1]);
    const color = a.type === 'length' ? COLORS.length : COLORS.note;
    ctx.lineCap = 'round';
    const stroke = (w, c) => { ctx.lineWidth = w; ctx.strokeStyle = c; ctx.stroke(); };
    if (a.type === 'length') {
      const ang = Math.atan2(y2 - y1, x2 - x1), nx = -Math.sin(ang) * 5, ny = Math.cos(ang) * 5;
      ctx.beginPath();
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
      ctx.moveTo(x1 - nx, y1 - ny); ctx.lineTo(x1 + nx, y1 + ny);
      ctx.moveTo(x2 - nx, y2 - ny); ctx.lineTo(x2 + nx, y2 + ny);
      stroke(3.5, COLORS.halo); stroke(1.5, color);
      const L = this.lengthOf(a);
      const right = x2 >= x1;
      this.drawLabel(L.text, x2 + (right ? 10 : -10), y2, color, right ? 'left' : 'right');
    } else {
      // arrow: tip at p1, tail at p2 (where the text sits)
      const ang = Math.atan2(y1 - y2, x1 - x2), hl = 9;
      ctx.beginPath();
      ctx.moveTo(x2, y2); ctx.lineTo(x1, y1);
      ctx.moveTo(x1, y1); ctx.lineTo(x1 - hl * Math.cos(ang - 0.45), y1 - hl * Math.sin(ang - 0.45));
      ctx.moveTo(x1, y1); ctx.lineTo(x1 - hl * Math.cos(ang + 0.45), y1 - hl * Math.sin(ang + 0.45));
      stroke(3.5, COLORS.halo); stroke(1.5, color);
      if (!isDraft && a.text) {
        const right = x2 >= x1;
        this.drawLabel(a.text, x2 + (right ? 4 : -4), y2, color, right ? 'left' : 'right');
      }
    }
  }

  setText(el, s) { if (el && el.textContent !== s) el.textContent = s; }

  updateOverlays() {
    const st = this.stack, s = this.slice, n = st.slices.length;
    const parts = [st.modality, st.description || (st.kind === 'image' ? s.name : '')].filter(Boolean);
    this.setText(this.ov.tl, parts.join(' · '));
    this.setText(this.ov.bl, `${t('ovSlice', { i: this.index + 1, n })}  ·  ${t('ovZoom', { z: Math.round(this.scale * 100) })}`);
    this.setText(this.ov.br, t('ovWindow', { w: fmt(this.ww), l: fmt(this.wc) }) + (this.invert ? ' · ⇋' : ''));
    let tr = '';
    if (this.hover) {
      const [ix, iy] = this.hover;
      const x = Math.floor(ix), y = Math.floor(iy);
      if (x >= 0 && y >= 0 && x < s.width && y < s.height) {
        const k = y * s.width + x;
        if (s.samples === 3) tr = t('ovValueRGB', { v: `${s.data[k * 3]}, ${s.data[k * 3 + 1]}, ${s.data[k * 3 + 2]}` });
        else {
          const v = s.data[k] * s.slope + s.intercept;
          tr = t('ovValue', { unit: st.isHU ? t('unitHU') : t('unitValue'), v: fmt(v, Number.isInteger(v) ? 0 : 2) });
        }
        tr += `  ·  (${x}, ${y})`;
      }
    }
    this.setText(this.ov.tr, tr);
  }

  updateOrientation() {
    const o = this.stack?.orientation;
    for (const side of ['top', 'bottom', 'left', 'right']) {
      const el = this.orient[side];
      el.textContent = o ? o[side] : '';
      el.hidden = !o;
    }
  }

  // ───────── annotations ─────────
  addAnnotation(a) {
    a.id = this.annId++;
    this.annotations.push(a);
    this.requestRender(); this.emit();
  }
  removeAnnotation(id) {
    this.annotations = this.annotations.filter((a) => a.id !== id);
    this.requestRender(); this.emit();
  }
  undo() {
    if (this.draft || !this.noteEditor.hidden) { this.cancelNote(); return; }
    this.annotations.pop();
    this.requestRender(); this.emit();
  }
  clearAll() { this.annotations = []; this.requestRender(); this.emit(); }

  openNoteEditor(a) {
    this.pendingNote = a; this.noteOpenedAt = performance.now();
    const [sx, sy] = this.toScreen(a.p2[0], a.p2[1]);
    const ed = this.noteEditor;
    ed.hidden = false;
    const w = Math.min(260, this.cw - 16);
    ed.style.width = w + 'px';
    ed.style.left = Math.max(8, Math.min(this.cw - w - 8, sx)) + 'px';
    ed.style.top = Math.max(8, Math.min(this.ch - 64, sy - 18)) + 'px';
    this.noteInput.value = '';
    this.noteInput.focus({ preventScroll: true });
  }
  commitNote() {
    const a = this.pendingNote;
    if (!a) return;
    const text = this.noteInput.value.trim();
    this.pendingNote = null; this.draft = null;
    this.noteEditor.hidden = true;
    if (text) { a.text = text; this.addAnnotation(a); }
    else this.requestRender();
    this.wrap.focus({ preventScroll: true });
  }
  cancelNote() {
    if (this.pendingNote || this.draft) { this.pendingNote = null; this.draft = null; this.requestRender(); }
    if (!this.noteEditor.hidden) { this.noteEditor.hidden = true; }
  }

  // ───────── snapshot ─────────
  async snapshot(brand) {
    this.render();
    const c = document.createElement('canvas');
    c.width = this.canvas.width; c.height = this.canvas.height;
    const x = c.getContext('2d');
    x.drawImage(this.canvas, 0, 0);
    x.scale(this.dpr, this.dpr);
    x.font = '600 15px "IBM Plex Mono", monospace';
    x.fillStyle = '#e7e9ec';
    x.textBaseline = 'middle'; x.textAlign = 'center';
    const o = this.stack.orientation;
    if (o) {
      x.fillText(o.top, this.cw / 2, 16); x.fillText(o.bottom, this.cw / 2, this.ch - 16);
      x.fillText(o.left, 14, this.ch / 2); x.fillText(o.right, this.cw - 14, this.ch / 2);
    }
    x.font = '500 12px "IBM Plex Sans Arabic", sans-serif';
    x.textAlign = 'left'; x.fillStyle = 'rgba(231,233,236,0.85)';
    x.fillText(`${t('ovSlice', { i: this.index + 1, n: this.stack.slices.length })} · ${t('ovWindow', { w: fmt(this.ww), l: fmt(this.wc) })}`, 12, this.ch - 34);
    x.fillText(t('snapshotFooter', { name: brand }), 12, this.ch - 16);
    return new Promise((res) => c.toBlob(res, 'image/png'));
  }

  // ───────── input ─────────
  bindEvents() {
    const c = this.wrap;
    c.addEventListener('contextmenu', (e) => { if (this.stack) e.preventDefault(); });
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    c.addEventListener('pointermove', (e) => this.onMove(e));
    c.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('pointercancel', (e) => this.onUp(e, true));
    c.addEventListener('pointerleave', () => { if (!this.drag) { this.hover = null; this.requestRender(); } });
    this.noteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.commitNote(); }
      else if (e.key === 'Escape') { e.preventDefault(); this.cancelNote(); this.wrap.focus({ preventScroll: true }); }
      e.stopPropagation();
    });
    this.noteInput.addEventListener('blur', () => { if (this.pendingNote && performance.now() - this.noteOpenedAt > 400) this.commitNote(); });
  }

  local(e) {
    const r = this.wrap.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  onWheel(e) {
    if (!this.stack) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const [sx, sy] = this.local(e);
      this.zoomAt(Math.exp(-e.deltaY * 0.0025), sx, sy);
      return;
    }
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
    const dy = e.deltaY * unit;
    if (Math.abs(dy) >= 50) { this.wheelAcc = 0; this.step(Math.sign(dy)); return; } // mouse notch: one slice
    this.wheelAcc += dy; // trackpad: many small deltas
    while (Math.abs(this.wheelAcc) >= 50) { const d = Math.sign(this.wheelAcc); this.step(d); this.wheelAcc -= d * 50; }
  }

  onDown(e) {
    if (!this.stack || e.target.closest('[data-note-editor]')) return;
    if (this.pendingNote) { this.commitNote(); return; }
    this.wrap.focus({ preventScroll: true });
    this.wrap.setPointerCapture(e.pointerId);
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 2) { // pinch: zoom + pan, cancels any single-pointer action
      this.draft = null;
      const [a, b] = [...this.pointers.values()];
      this.drag = { mode: 'pinch', dist: Math.hypot(a[0] - b[0], a[1] - b[1]), mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
      this.requestRender();
      return;
    }
    if (this.pointers.size > 2) return;
    let mode = this.tool;
    if (e.pointerType === 'mouse') {
      if (e.button === 1) mode = 'pan';
      else if (e.button === 2) mode = 'wl';
      else if (e.button !== 0) return;
    }
    e.preventDefault();
    const ip = this.toImage(p[0], p[1]);
    this.drag = { mode, start: p, last: p, startWc: this.wc, startWw: this.ww, acc: 0 };
    if (mode === 'length') this.draft = { type: 'length', slice: this.index, p1: this.clampImg(ip), p2: this.clampImg(ip) };
    if (mode === 'note') this.draft = { type: 'note', slice: this.index, p1: this.clampImg(ip), p2: this.clampImg(ip), text: '' };
  }

  clampImg([x, y]) {
    return [Math.max(0, Math.min(this.stack.width, x)), Math.max(0, Math.min(this.stack.height, y))];
  }

  onMove(e) {
    if (!this.stack) return;
    const p = this.local(e);
    if (e.pointerType === 'mouse' || this.pointers.has(e.pointerId)) {
      this.hover = this.toImage(p[0], p[1]);
    }
    if (!this.pointers.has(e.pointerId)) { this.requestRender(); return; }
    this.pointers.set(e.pointerId, p);
    const d = this.drag;
    if (!d) return;
    if (d.mode === 'pinch') {
      if (this.pointers.size < 2) return;
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      this.panX += mid[0] - d.mid[0]; this.panY += mid[1] - d.mid[1];
      if (d.dist > 10) this.zoomAt(dist / d.dist, mid[0], mid[1]);
      d.dist = dist; d.mid = mid;
      this.userMovedView = true;
      this.requestRender();
      return;
    }
    const dx = p[0] - d.last[0], dy = p[1] - d.last[1];
    d.last = p;
    switch (d.mode) {
      case 'wl': {
        const k = Math.max((this.valueMax - this.valueMin) / 700, 0.05);
        const tx = p[0] - d.start[0], ty = p[1] - d.start[1];
        this.setWindow(d.startWc + ty * k, Math.max(1, d.startWw + tx * k * 2));
        break;
      }
      case 'pan':
        this.panX += dx; this.panY += dy; this.userMovedView = true; this.requestRender(); this.emit();
        break;
      case 'zoom':
        this.zoomAt(Math.exp(-dy * 0.01), d.start[0], d.start[1]);
        break;
      case 'scroll': {
        d.acc += dy;
        const stepPx = Math.max(4, Math.min(14, 300 / this.stack.slices.length));
        while (Math.abs(d.acc) >= stepPx) { const s = Math.sign(d.acc); this.step(s); d.acc -= s * stepPx; }
        break;
      }
      case 'length':
      case 'note':
        if (this.draft) { this.draft.p2 = this.clampImg(this.toImage(p[0], p[1])); this.requestRender(); }
        break;
    }
  }

  onUp(e, cancelled = false) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    try { this.wrap.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    const d = this.drag;
    if (!d) return;
    if (d.mode === 'pinch') {
      if (this.pointers.size === 0) this.drag = null;
      return;
    }
    this.drag = null;
    if (e.pointerType !== 'mouse') this.hover = null;
    const draft = this.draft;
    if (!draft || cancelled) { this.draft = null; this.requestRender(); return; }
    const [x1, y1] = this.toScreen(draft.p1[0], draft.p1[1]);
    const [x2, y2] = this.toScreen(draft.p2[0], draft.p2[1]);
    const moved = Math.hypot(x2 - x1, y2 - y1);
    if (draft.type === 'length') {
      this.draft = null;
      if (moved >= 4) this.addAnnotation(draft); else this.requestRender();
    } else {
      if (moved < 12) {
        // simple click: put the text up and to the right (or left near the edge)
        const ox = x1 + 60 > this.cw - 40 ? -60 : 60;
        const oy = y1 - 50 < 20 ? 50 : -50;
        draft.p2 = this.toImage(x1 + ox, y1 + oy);
      }
      this.requestRender();
      // open after the browser finishes this click, or its focus handling would close the editor
      setTimeout(() => this.openNoteEditor(draft), 0);
    }
  }

  emit() { this.onChange(this); }
}
