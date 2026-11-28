import config from '../config.js';
import { t, applyI18n, setLangValue, getLang } from './i18n.js';
import { Viewer } from './viewer.js';
import { loadItems } from './loader.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: fine */ } },
};

const SAMPLES = [
  { id: 'head', title: 'sampleHead', desc: 'sampleHeadDesc' },
  { id: 'chest', title: 'sampleChest', desc: 'sampleChestDesc' },
  { id: 'card', title: 'sampleCard', desc: 'sampleCardDesc' },
];

const state = { stacks: [], active: null, isSample: false, manifest: null };

// ───────── language ─────────
function setLang(lang, persist = true) {
  setLangValue(lang);
  const html = document.documentElement;
  html.lang = lang;
  html.dir = lang === 'ar' ? 'rtl' : 'ltr';
  if (persist) store.set('nafitha.lang', lang);
  applyI18n();
  applyBrand();
  const sw = $('[data-lang-switch]');
  sw.textContent = lang === 'ar' ? 'English' : 'العربية';
  sw.lang = lang === 'ar' ? 'en' : 'ar';
  sw.setAttribute('aria-label', lang === 'ar' ? 'Switch to English' : 'التبديل إلى العربية');
  renderSamples();
  renderPresets();
  renderPanel();
  setTitle();
  viewer.requestRender();
}

function applyBrand() {
  const lang = getLang();
  const name = config.name[lang] || config.name.en;
  const alt = lang === 'ar' ? config.name.en : config.name.ar;
  $$('[data-brand="name"]').forEach((el) => { el.textContent = name; });
  $$('[data-brand="name-en"]').forEach((el) => { el.textContent = config.name.en; });
  $$('[data-brand="alt"]').forEach((el) => { el.textContent = alt; el.lang = lang === 'ar' ? 'en' : 'ar'; el.dir = lang === 'ar' ? 'ltr' : 'rtl'; });
  $$('[data-brand="tagline"]').forEach((el) => { el.textContent = config.tagline[lang]; });
  $$('[data-demo-badge]').forEach((el) => { el.hidden = !config.isDemo; });
  $$('[data-repo-line]').forEach((el) => { el.hidden = !config.repoUrl; });
  $$('[data-repo-link]').forEach((el) => { if (config.repoUrl) el.href = config.repoUrl; });
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.content = config.tagline[lang];
}

function setTitle() {
  const name = config.name[getLang()];
  const route = currentRoute();
  const page = { viewer: '', guide: t('guideTitle'), about: t('aboutTitle'), feedback: t('feedbackTitle') }[route];
  document.title = page ? `${page} · ${name}` : `${name} · ${t('pageTitleSuffix')}`;
}

// ───────── router ─────────
function currentRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  return ['guide', 'about', 'feedback'].includes(h) ? h : 'viewer';
}
function route(focus = true) {
  const r = currentRoute();
  $$('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== r; });
  $$('[data-route]').forEach((a) => {
    if (a.dataset.route === r) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  document.body.dataset.route = r;
  setTitle();
  if (r === 'viewer') viewer.resize();
  if (focus) {
    const h1 = $(`[data-view="${r}"] h1`);
    window.scrollTo(0, 0);
    h1?.focus({ preventScroll: true });
  }
}

// ───────── viewer wiring ─────────
const wrap = $('[data-canvas-wrap]');
const viewer = new Viewer({
  wrap,
  canvas: $('[data-canvas]'),
  overlays: { tl: $('[data-ov="tl"]'), tr: $('[data-ov="tr"]'), bl: $('[data-ov="bl"]'), br: $('[data-ov="br"]') },
  orient: { top: $('[data-orient="top"]'), bottom: $('[data-orient="bottom"]'), left: $('[data-orient="left"]'), right: $('[data-orient="right"]') },
  noteEditor: $('[data-note-editor]'),
  noteInput: $('[data-note-input]'),
  onChange: () => scheduleUi(),
});

let uiQueued = false;
function scheduleUi() {
  if (uiQueued) return;
  uiQueued = true;
  requestAnimationFrame(() => { uiQueued = false; syncUi(); });
}

let liveTimer = 0;
let lastAnnSig = '';
function syncUi() {
  const has = !!viewer.stack;
  $$('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === viewer.tool)));
  $('[data-action="invert"]').setAttribute('aria-pressed', String(viewer.invert));
  ['invert', 'reset', 'save'].forEach((a) => { $(`[data-action="${a}"]`).disabled = !has; });
  $('[data-action="undo"]').disabled = !viewer.annotations.length;
  const sel = $('[data-preset]');
  sel.disabled = !has;
  if (has) {
    if (![...sel.options].some((o) => o.value === viewer.presetId)) renderPresets();
    sel.value = viewer.presetId;
  }
  const bar = $('[data-slicebar]');
  if (has) {
    const n = viewer.stack.slices.length;
    bar.hidden = n < 2;
    const range = $('[data-slice-range]');
    range.max = String(n);
    range.value = String(viewer.index + 1);
    range.setAttribute('aria-valuetext', t('liveSlice', { i: viewer.index + 1, n }));
    $('[data-slice-count]').textContent = t('sliceOf', { i: viewer.index + 1, n });
    $('[data-action="prev-slice"]').disabled = viewer.index === 0;
    $('[data-action="next-slice"]').disabled = viewer.index === n - 1;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { $('[data-live]').textContent = n > 1 ? t('liveSlice', { i: viewer.index + 1, n }) : ''; }, 450);
  }
  const sig = viewer.annotations.map((a) => `${a.id}:${a.p2}`).join('|') + getLang() + viewer.index;
  if (sig !== lastAnnSig) { lastAnnSig = sig; renderAnnotations(); }
}

function renderPresets() {
  const sel = $('[data-preset]');
  sel.innerHTML = '';
  for (const p of viewer.presets()) sel.add(new Option(p.label, p.id));
  const custom = new Option(t('presetCustom'), 'custom');
  custom.disabled = true;
  sel.add(custom);
  if (viewer.stack) sel.value = viewer.presetId;
}

function renderSamples() {
  const ul = $('[data-samples]');
  ul.innerHTML = '';
  for (const s of SAMPLES) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sample';
    b.dataset.sample = s.id;
    const thumb = document.createElement('span');
    thumb.className = `sample-thumb sample-thumb-${s.id}`;
    thumb.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span');
    txt.className = 'sample-text';
    const title = document.createElement('span');
    title.className = 'sample-title';
    title.textContent = t(s.title);
    const desc = document.createElement('span');
    desc.className = 'sample-desc';
    desc.textContent = t(s.desc);
    txt.append(title, desc);
    b.append(thumb, txt);
    b.addEventListener('click', () => openSample(s.id));
    li.append(b);
    ul.append(li);
  }
}

function infoRow(dl, label, value) {
  const div = document.createElement('div');
  const dt = document.createElement('dt'); dt.textContent = label;
  const dd = document.createElement('dd'); dd.textContent = value; dd.dir = 'auto';
  div.append(dt, dd); dl.append(div);
}

function renderPanel() {
  const dl = $('[data-info]');
  const st = viewer.stack;
  dl.innerHTML = '';
  if (!st) {
    const p = document.createElement('div'); p.className = 'info-empty'; p.textContent = t('infoEmpty'); dl.append(p);
  } else {
    const s = st.slices[viewer.index];
    if (st.modality) infoRow(dl, t('infoModality'), st.modality);
    if (st.description) infoRow(dl, t('infoDescription'), st.description);
    infoRow(dl, t('infoSize'), `${st.width} × ${st.height}`);
    infoRow(dl, t('infoSlices'), String(st.slices.length));
    if (s.spacing) {
      const v = `${fmtNum(s.spacing[1])} × ${fmtNum(s.spacing[0])} ${t('unitMM')}` + (s.spacingSource === 'detector' ? ` (${t('infoDetector')})` : '');
      infoRow(dl, t('infoSpacing'), v);
    } else infoRow(dl, t('infoSpacing'), t('infoNone'));
    if (st.thickness) infoRow(dl, t('infoThickness'), `${fmtNum(st.thickness)} ${t('unitMM')}`);
    infoRow(dl, t('infoValues'), st.samples === 3 ? t('infoValuesRGB') : st.isHU ? t('infoValuesHU') : st.kind === 'image' ? t('infoValues8') : t('infoValuesRaw'));
    infoRow(dl, t('infoFormat'), st.format);
    if (!st.orientation) infoRow(dl, t('orientTitle'), t('orientUnknown'));
  }
  // series list
  const sec = $('[data-series-sec]');
  sec.hidden = state.stacks.length < 2;
  const ul = $('[data-series-list]');
  ul.innerHTML = '';
  state.stacks.forEach((s) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'series-btn';
    if (s === viewer.stack) b.setAttribute('aria-current', 'true');
    const name = document.createElement('span'); name.className = 'series-name'; name.textContent = [s.modality, s.label].filter(Boolean).join(' · '); name.dir = 'auto';
    const meta = document.createElement('span'); meta.className = 'series-meta'; meta.textContent = `${t('seriesItem', { n: s.slices.length })} · ${s.width}×${s.height}`;
    b.append(name, meta);
    b.addEventListener('click', () => showStack(s));
    li.append(b); ul.append(li);
  });
  // sample badge on canvas
  const tc = $('[data-ov="tc"]');
  tc.hidden = !(st && state.isSample);
  tc.textContent = t('sampleBadge');
  renderAnnotations();
}

const fmtNum = (v) => (Math.round(v * 1000) / 1000).toString();

function renderAnnotations() {
  const ul = $('[data-ann-list]');
  ul.innerHTML = '';
  const list = viewer.annotations;
  $('[data-ann-empty]').hidden = list.length > 0;
  $('[data-action="clear-all"]').hidden = list.length === 0;
  list.forEach((a) => {
    const li = document.createElement('li');
    li.className = 'ann' + (a.slice === viewer.index ? ' ann-here' : '');
    const go = document.createElement('button');
    go.type = 'button'; go.className = 'ann-go';
    go.setAttribute('aria-label', t('annGo', { i: a.slice + 1 }));
    const kind = document.createElement('span');
    kind.className = `ann-kind ann-kind-${a.type}`;
    kind.textContent = a.type === 'length' ? t('annLength') : t('annNote');
    const val = document.createElement('span');
    val.className = 'ann-val'; val.dir = 'auto';
    val.textContent = a.type === 'length' ? viewer.lengthOf(a).text : a.text;
    const where = document.createElement('span');
    where.className = 'ann-where';
    where.textContent = t('annOnSlice', { i: a.slice + 1 });
    go.append(kind, val, where);
    go.addEventListener('click', () => { viewer.setIndex(a.slice); wrap.focus(); });
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'icon-btn ann-del';
    del.setAttribute('aria-label', `${t('annDelete')}: ${val.textContent}`);
    del.title = t('annDelete');
    del.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-trash"/></svg>';
    del.addEventListener('click', () => {
      const idx = list.indexOf(a);
      viewer.removeAnnotation(a.id);
      // keep keyboard focus in the list
      requestAnimationFrame(() => { const btns = $$('.ann-del'); (btns[idx] || btns[idx - 1] || $('[data-ann-empty]'))?.focus?.(); });
    });
    li.append(go, del);
    ul.append(li);
  });
}

// ───────── messages ─────────
function showMessages(errors, skipped) {
  const box = $('[data-messages]');
  box.innerHTML = '';
  const lines = [];
  const byCode = new Map();
  for (const e of errors) { if (!byCode.has(e.code)) byCode.set(e.code, []); byCode.get(e.code).push(e); }
  for (const [code, list] of byCode) {
    const key = 'err' + code[0].toUpperCase() + code.slice(1);
    let line = t(key, { file: list[0].name, detail: list[0].detail });
    if (line === key) line = t('errUnknown', { file: list[0].name });
    if (list.length > 1) line += ' ' + t('errMore', { n: list.length - 1 });
    lines.push(line);
  }
  if (skipped.length) lines.push(`${t('skipped', { n: skipped.length })} ${skipped.slice(0, 3).join('، ')}${skipped.length > 3 ? '…' : ''}`);
  if (!lines.length) { box.hidden = true; return; }
  for (const l of lines) { const p = document.createElement('p'); p.textContent = l; box.append(p); }
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'link-btn'; close.textContent = t('dismiss');
  close.addEventListener('click', () => { box.hidden = true; });
  box.append(close);
  box.hidden = false;
}
function showError(text) {
  const box = $('[data-messages]');
  box.innerHTML = '';
  const p = document.createElement('p'); p.textContent = text; box.append(p);
  box.hidden = false;
}

// ───────── loading ─────────
let loadingTimer = 0;
function setLoading(text) {
  const el = $('[data-loading]');
  clearTimeout(loadingTimer);
  if (text === null) { el.hidden = true; return; }
  $('[data-loading-text]').textContent = text;
  // skip the indicator entirely for quick loads (< 150 ms)
  if (el.hidden) loadingTimer = setTimeout(() => { el.hidden = false; }, 150);
}

function showStack(stack) {
  viewer.setStack(stack);
  $('[data-start]').hidden = true;
  wrap.classList.add('has-image');
  renderPresets();
  renderPanel();
  syncUi();
}

async function openItems(items, isSample = false) {
  if (!items.length) return;
  $('[data-messages]').hidden = true;
  setLoading(isSample ? t('loadingSample') : t('loadingFiles', { done: 0, total: items.length }));
  try {
    const res = await loadItems(items, (done, total) => { if (!isSample) setLoading(t('loadingFiles', { done, total })); });
    setLoading(null);
    if (!res.stacks.length) {
      showMessages(res.errors, res.skipped);
      if (!res.errors.length) showError(t('errNothing'));
      return;
    }
    state.stacks = res.stacks.sort((a, b) => b.slices.length - a.slices.length);
    state.isSample = isSample;
    showStack(state.stacks[0]);
    showMessages(res.errors, res.skipped);
    wrap.focus({ preventScroll: true });
  } catch (e) {
    setLoading(null);
    console.error(e);
    showError(t('errUnknown', { file: items[0].name }));
  }
}

async function openSample(id) {
  try {
    if (!state.manifest) state.manifest = await (await fetch('samples/manifest.json')).json();
    const entry = state.manifest.find((m) => m.id === id);
    setLoading(t('loadingSample'));
    const base = entry.folder ? `samples/${entry.folder}/` : 'samples/';
    const items = await Promise.all(entry.files.map(async (f) => {
      const r = await fetch(base + f);
      if (!r.ok) throw new Error(String(r.status));
      return { name: f, blob: await r.blob() };
    }));
    await openItems(items, true);
    if (id === 'chest') { viewer.applyPreset('lung'); }
  } catch (e) {
    setLoading(null);
    console.error(e);
    showError(t('errSample'));
  }
}

// ───────── controls ─────────
const fileInput = $('[data-file-input]');
const folderInput = $('[data-folder-input]');
const folderSupported = 'webkitdirectory' in folderInput && !/Android|iPhone|iPad/i.test(navigator.userAgent);
$$('[data-folder-only]').forEach((el) => { el.hidden = !folderSupported; });

fileInput.addEventListener('change', () => {
  openItems([...fileInput.files].map((f) => ({ name: f.name, blob: f })));
  fileInput.value = '';
});
folderInput.addEventListener('change', () => {
  openItems([...folderInput.files].map((f) => ({ name: f.webkitRelativePath || f.name, blob: f })));
  folderInput.value = '';
});

const actions = {
  'open-files': () => fileInput.click(),
  'open-folder': () => folderInput.click(),
  invert: () => viewer.toggleInvert(),
  reset: () => viewer.reset(),
  undo: () => viewer.undo(),
  save: saveImage,
  'prev-slice': () => viewer.step(-1),
  'next-slice': () => viewer.step(1),
  'clear-all': () => {
    const n = viewer.annotations.length;
    if (n && window.confirm(t('clearAllConfirm', { n }))) viewer.clearAll();
  },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-action]');
  if (b && actions[b.dataset.action]) actions[b.dataset.action]();
  const tool = e.target.closest('[data-tool]');
  if (tool) viewer.setTool(tool.dataset.tool);
});
$('[data-preset]').addEventListener('change', (e) => viewer.applyPreset(e.target.value));
$('[data-slice-range]').addEventListener('input', (e) => viewer.setIndex(Number(e.target.value) - 1));
$('[data-lang-switch]').addEventListener('click', () => setLang(getLang() === 'ar' ? 'en' : 'ar'));

async function saveImage() {
  if (!viewer.stack) return;
  const blob = await viewer.snapshot(config.name[getLang()]);
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${config.name.en.toLowerCase()}-slice-${viewer.index + 1}.png`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// drag & drop (files and folders)
let dragDepth = 0;
const dropHint = $('[data-drop-hint]');
window.addEventListener('dragenter', (e) => {
  if (currentRoute() !== 'viewer' || !e.dataTransfer?.types?.includes('Files')) return;
  dragDepth++; dropHint.hidden = false;
});
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropHint.hidden = true; });
window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!e.dataTransfer?.types?.includes('Files')) return;
  e.preventDefault();
  dragDepth = 0; dropHint.hidden = true;
  if (currentRoute() !== 'viewer') location.hash = '#/';
  const entries = [...e.dataTransfer.items].map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length && entries.some((en) => en.isDirectory)) {
    const items = [];
    const walk = async (entry, path) => {
      if (entry.isFile) {
        const file = await new Promise((res, rej) => entry.file(res, rej));
        items.push({ name: path + file.name, blob: file });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const child of batch) await walk(child, path + entry.name + '/');
        } while (batch.length);
      }
    };
    for (const en of entries) await walk(en, '');
    openItems(items);
  } else {
    openItems([...e.dataTransfer.files].map((f) => ({ name: f.name, blob: f })));
  }
});

// keyboard
const TOOL_KEYS = { s: 'scroll', w: 'wl', p: 'pan', z: 'zoom', m: 'length', a: 'note' };
document.addEventListener('keydown', (e) => {
  if (currentRoute() !== 'viewer') return;
  const tag = e.target.tagName;
  const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !inField) {
    e.preventDefault(); viewer.undo(); return;
  }
  if (inField || e.ctrlKey || e.metaKey || e.altKey || !viewer.stack) return;
  const k = e.key;
  const n = viewer.stack.slices.length;
  if (k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); viewer.step(k === 'PageUp' ? -Math.max(1, Math.round(n / 10)) : -1); }
  else if (k === 'ArrowDown' || k === 'PageDown') { e.preventDefault(); viewer.step(k === 'PageDown' ? Math.max(1, Math.round(n / 10)) : 1); }
  else if (k === 'Home') { e.preventDefault(); viewer.setIndex(0); }
  else if (k === 'End') { e.preventDefault(); viewer.setIndex(n - 1); }
  else if (k === '+' || k === '=') viewer.zoomBy(1.25);
  else if (k === '-' || k === '_') viewer.zoomBy(0.8);
  else if (k === 'Escape') viewer.cancelNote();
  else if (/^[1-9]$/.test(k)) { const p = viewer.presets()[Number(k) - 1]; if (p) viewer.applyPreset(p.id); }
  else {
    const lower = k.toLowerCase();
    if (TOOL_KEYS[lower]) viewer.setTool(TOOL_KEYS[lower]);
    else if (lower === 'i') viewer.toggleInvert();
    else if (lower === 'r') viewer.reset();
  }
});

// ───────── feedback ─────────
const form = $('[data-feedback-form]');
const msg = $('#fb-message');
const msgError = $('[data-field-error]');
const fbEnabled = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(config.feedbackEmail || '');
$('[data-feedback-off]').hidden = fbEnabled;
$('[data-feedback-submit]').disabled = !fbEnabled;

function composeFeedback() {
  const topicSel = $('#fb-topic');
  const topic = topicSel.options[topicSel.selectedIndex].text;
  const name = $('#fb-name').value.trim();
  const subject = t('fbSubject', { name: config.name[getLang()], topic });
  const body = [msg.value.trim(), '', name ? t('fbFrom', { name }) : '', t('fbPage')].filter((l, i, arr) => l !== '' || i < arr.length - 1).join('\n');
  return { subject, body };
}
function validateMessage(show) {
  const ok = msg.value.trim().length > 0;
  if (show || ok) {
    msgError.hidden = ok;
    msgError.textContent = ok ? '' : t('fbMessageRequired');
    msg.setAttribute('aria-invalid', String(!ok));
  }
  return ok;
}
msg.addEventListener('blur', () => { if (msg.value !== '' || msg.dataset.touched) validateMessage(true); msg.dataset.touched = '1'; });
msg.addEventListener('input', () => { if (msg.getAttribute('aria-invalid') === 'true') validateMessage(false); });
form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!fbEnabled) return;
  if (!validateMessage(true)) { msg.focus(); return; }
  const { subject, body } = composeFeedback();
  const href = `mailto:${encodeURIComponent(config.feedbackEmail).replace('%40', '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  window.location.href = href;
  $('[data-feedback-status]').textContent = t('fbOpened', { email: config.feedbackEmail });
});
$('[data-feedback-copy]').addEventListener('click', async () => {
  if (!validateMessage(true)) { msg.focus(); return; }
  const { subject, body } = composeFeedback();
  const text = `${subject}\n\n${body}`;
  try { await navigator.clipboard.writeText(text); $('[data-feedback-status]').textContent = t('fbCopied'); }
  catch { $('[data-feedback-status]').textContent = t('fbCopyFailed'); }
});

// exposed for automated tests only (no data leaves the page)
window.__nafitha = { viewer, state, composeFeedback, config };

// ───────── start ─────────
const saved = store.get('nafitha.lang');
setLang(saved === 'en' || saved === 'ar' ? saved : (config.defaultLang || 'ar'), false);
window.addEventListener('hashchange', () => route(true));
route(false);
