// Turns user files (or sample files fetched from this site) into viewable "stacks".
// Nothing here talks to the network except fetching the built-in samples from our own origin.
import { parseDicom, decodeFrames, DicomError, TS } from './dicom.js';

const IMAGE_EXT = /\.(png|jpe?g)$/i;
const IGNORE = /(^|\/)(\.|__MACOSX|thumbs\.db$|desktop\.ini$)/i;

const TS_LABEL = {
  [TS.IMPLICIT_LE]: 'DICOM · Implicit VR',
  [TS.EXPLICIT_LE]: 'DICOM · Explicit VR',
  [TS.EXPLICIT_BE]: 'DICOM · Big Endian',
  [TS.DEFLATED_LE]: 'DICOM · Deflate',
  [TS.RLE]: 'DICOM · RLE',
  [TS.JPEG_BASELINE]: 'DICOM · JPEG',
};

const first = (v) => (Array.isArray(v) ? v[0] : v);
const naturalCompare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;

async function decodeImageFile(blob) {
  let bmp;
  try { bmp = await createImageBitmap(blob); } catch { throw new DicomError('imageDecode'); }
  const { width, height } = bmp;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close?.();
  const rgba = ctx.getImageData(0, 0, width, height).data;
  let grey = true;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) { grey = false; break; }
  }
  const n = width * height;
  let data;
  if (grey) { data = new Uint8Array(n); for (let i = 0; i < n; i++) data[i] = rgba[i * 4]; }
  else { data = new Uint8Array(n * 3); for (let i = 0; i < n; i++) { data[i * 3] = rgba[i * 4]; data[i * 3 + 1] = rgba[i * 4 + 1]; data[i * 3 + 2] = rgba[i * 4 + 2]; } }
  return { width, height, samples: grey ? 1 : 3, data, photometric: grey ? 'MONOCHROME2' : 'RGB' };
}

function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Orientation letters for a direction vector in patient coordinates (LPS). */
export function directionLetters(v) {
  const letters = [];
  const axes = [
    [Math.abs(v[0]), v[0] > 0 ? 'L' : 'R'],
    [Math.abs(v[1]), v[1] > 0 ? 'P' : 'A'],
    [Math.abs(v[2]), v[2] > 0 ? 'S' : 'I'],
  ].sort((a, b) => b[0] - a[0]);
  for (const [mag, l] of axes) if (mag > 0.25) letters.push(l);
  return letters.slice(0, 2).join('');
}
const OPPOSITE = { L: 'R', R: 'L', A: 'P', P: 'A', S: 'I', I: 'S', H: 'F', F: 'H' };
const opposite = (s) => s.split('').map((c) => OPPOSITE[c] || c).join('');

function orientationFor(tags) {
  const iop = tags.ImageOrientationPatient;
  if (Array.isArray(iop) && iop.length === 6) {
    const row = iop.slice(0, 3), col = iop.slice(3, 6);
    const right = directionLetters(row), bottom = directionLetters(col);
    return { right, left: opposite(right), bottom, top: opposite(bottom) };
  }
  const po = tags.PatientOrientation;
  if (typeof po === 'string' && po.includes('\\')) {
    const [r, c] = po.split('\\').map((s) => s.trim().toUpperCase().replace(/H/g, 'S').replace(/F/g, 'I'));
    if (r && c) return { right: r, left: opposite(r), bottom: c, top: opposite(c) };
  }
  return null;
}

/** Turn one parsed DICOM file into slice records. */
async function dicomToSlices(buf, name) {
  const parsed = await parseDicom(buf);
  const t = parsed.tags;
  const frames = await decodeFrames(parsed);
  let spacing = null, spacingSource = null;
  const ps = t.PixelSpacing, ips = t.ImagerPixelSpacing;
  if (Array.isArray(ps) && ps.length >= 2 && ps[0] > 0 && ps[1] > 0) { spacing = [ps[0], ps[1]]; spacingSource = 'patient'; }
  else if (Array.isArray(ips) && ips.length >= 2 && ips[0] > 0 && ips[1] > 0) { spacing = [ips[0], ips[1]]; spacingSource = 'detector'; }
  const slope = Number.isFinite(t.RescaleSlope) ? t.RescaleSlope : 1;
  const intercept = Number.isFinite(t.RescaleIntercept) ? t.RescaleIntercept : 0;
  const modality = (t.Modality || '').toUpperCase();
  const isHU = modality === 'CT' && (t.RescaleIntercept !== undefined || (t.RescaleType || '').toUpperCase() === 'HU');
  const iop = Array.isArray(t.ImageOrientationPatient) && t.ImageOrientationPatient.length === 6 ? t.ImageOrientationPatient : null;
  const ipp = Array.isArray(t.ImagePositionPatient) && t.ImagePositionPatient.length === 3 ? t.ImagePositionPatient : null;
  const wc = first(t.WindowCenter), ww = first(t.WindowWidth);
  const presets = [];
  if (Array.isArray(t.WindowCenter) && Array.isArray(t.WindowWidth)) {
    for (let i = 0; i < Math.min(t.WindowCenter.length, t.WindowWidth.length); i++) presets.push([t.WindowCenter[i], t.WindowWidth[i]]);
  }
  const base = {
    kind: 'dicom', name, slope, intercept, spacing, spacingSource, iop, ipp,
    instance: Number.isFinite(t.InstanceNumber) ? t.InstanceNumber : null,
    wc: Number.isFinite(wc) ? wc : null, ww: Number.isFinite(ww) && ww > 0 ? ww : null,
  };
  const series = {
    key: `${t.SeriesInstanceUID || name}|${frames[0].width}x${frames[0].height}x${frames[0].samples}`,
    modality, isHU,
    description: t.SeriesDescription || t.StudyDescription || '',
    bodyPart: t.BodyPartExamined || '',
    thickness: Number.isFinite(t.SliceThickness) ? t.SliceThickness : null,
    seriesNumber: Number.isFinite(t.SeriesNumber) ? t.SeriesNumber : null,
    format: TS_LABEL[parsed.transferSyntax] || 'DICOM',
    orientation: orientationFor(t),
    filePresets: presets,
  };
  return frames.map((f, i) => ({ ...base, ...f, frame: i, series }));
}

/**
 * Load files into stacks.
 * @param {Array<{name:string, blob:Blob}>} items
 * @param {(done:number,total:number)=>void} onProgress
 * @returns {Promise<{stacks: object[], errors: {name:string, code:string, detail:string}[], skipped: string[]}>}
 */
export async function loadItems(items, onProgress) {
  const errors = [], skipped = [];
  const dicomGroups = new Map();
  const imageGroups = new Map();
  const list = items.filter((it) => !IGNORE.test(it.name));
  let done = 0;
  for (const it of list) {
    try {
      if (IMAGE_EXT.test(it.name) || /^image\/(png|jpeg)$/.test(it.blob.type)) {
        const img = await decodeImageFile(it.blob);
        const key = `${img.width}x${img.height}x${img.samples}`;
        if (!imageGroups.has(key)) imageGroups.set(key, []);
        imageGroups.get(key).push({ ...img, kind: 'image', name: it.name, slope: 1, intercept: 0, spacing: null });
      } else {
        const buf = await it.blob.arrayBuffer();
        const slices = await dicomToSlices(buf, it.name);
        const key = slices[0].series.key;
        if (!dicomGroups.has(key)) dicomGroups.set(key, []);
        dicomGroups.get(key).push(...slices);
      }
    } catch (e) {
      const code = e instanceof DicomError ? e.code : 'unknown';
      if (code === 'noPixels' || code === 'dicomdir') skipped.push(it.name);
      else errors.push({ name: it.name, code, detail: e.detail || '' });
      if (!(e instanceof DicomError)) console.error(it.name, e);
    }
    done++;
    onProgress?.(done, list.length);
    if (done % 8 === 0) await new Promise((r) => setTimeout(r)); // keep the page responsive
  }

  const stacks = [];
  for (const slices of dicomGroups.values()) stacks.push(buildDicomStack(slices));
  for (const slices of imageGroups.values()) {
    slices.sort((a, b) => naturalCompare(a.name, b.name));
    stacks.push({
      id: crypto.randomUUID?.() || String(Math.random()),
      kind: 'image', slices, modality: '', isHU: false,
      label: slices.length === 1 ? slices[0].name : `${slices[0].name} …`,
      description: '', format: slices[0].name.match(IMAGE_EXT)?.[1]?.toUpperCase().replace('JPG', 'JPEG') || 'Image',
      orientation: null, thickness: null, filePresets: [],
      width: slices[0].width, height: slices[0].height, samples: slices[0].samples,
    });
  }
  return { stacks, errors, skipped };
}

function buildDicomStack(slices) {
  const s0 = slices[0];
  const ser = s0.series;
  const canSortByPosition = slices.every((s) => s.ipp && s.iop) && slices.length > 1;
  if (canSortByPosition) {
    const n = cross(s0.iop.slice(0, 3), s0.iop.slice(3, 6));
    // Order from feet to head (ascending position along the slice normal), the usual reading order.
    slices.sort((a, b) => dot(a.ipp, n) - dot(b.ipp, n) || a.frame - b.frame);
  } else {
    slices.sort((a, b) => (a.instance ?? 0) - (b.instance ?? 0) || naturalCompare(a.name, b.name) || a.frame - b.frame);
  }
  return {
    id: crypto.randomUUID?.() || String(Math.random()),
    kind: 'dicom', slices,
    modality: ser.modality, isHU: ser.isHU,
    label: ser.description || s0.name,
    description: ser.description, bodyPart: ser.bodyPart,
    format: ser.format, orientation: ser.orientation, thickness: ser.thickness,
    filePresets: ser.filePresets,
    width: s0.width, height: s0.height, samples: s0.samples,
  };
}
