// Minimal DICOM Part 10 reader. Runs entirely in the browser (and in Node for tests).
// Supports: implicit VR little endian, explicit VR little/big endian, deflated explicit VR,
// RLE lossless, and baseline 8-bit JPEG (decoded by the browser). Other compressed
// transfer syntaxes (JPEG 2000, JPEG-LS, JPEG lossless) are reported as unsupported.

export const TS = {
  IMPLICIT_LE: '1.2.840.10008.1.2',
  EXPLICIT_LE: '1.2.840.10008.1.2.1',
  DEFLATED_LE: '1.2.840.10008.1.2.1.99',
  EXPLICIT_BE: '1.2.840.10008.1.2.2',
  RLE: '1.2.840.10008.1.2.5',
  JPEG_BASELINE: '1.2.840.10008.1.2.4.50',
};

const TS_NAMES = {
  '1.2.840.10008.1.2.4.51': 'JPEG Extended (12-bit)',
  '1.2.840.10008.1.2.4.57': 'JPEG Lossless',
  '1.2.840.10008.1.2.4.70': 'JPEG Lossless',
  '1.2.840.10008.1.2.4.80': 'JPEG-LS',
  '1.2.840.10008.1.2.4.81': 'JPEG-LS',
  '1.2.840.10008.1.2.4.90': 'JPEG 2000',
  '1.2.840.10008.1.2.4.91': 'JPEG 2000',
  '1.2.840.10008.1.2.4.201': 'HTJ2K',
  '1.2.840.10008.1.2.4.202': 'HTJ2K',
  '1.2.840.10008.1.2.4.203': 'HTJ2K',
};

export class DicomError extends Error {
  constructor(code, detail) {
    super(code + (detail ? `: ${detail}` : ''));
    this.code = code; // stable key used for translated messages
    this.detail = detail || '';
  }
}

// Tags we read. Key = 'ggggeeee'. Value = [name, type] where type controls decoding in implicit VR.
const T = {
  '00020010': ['TransferSyntaxUID', 'UI'],
  '00080016': ['SOPClassUID', 'UI'],
  '00080060': ['Modality', 'CS'],
  '00081030': ['StudyDescription', 'LO'],
  '0008103e': ['SeriesDescription', 'LO'],
  '00180015': ['BodyPartExamined', 'CS'],
  '00180050': ['SliceThickness', 'DS'],
  '00181164': ['ImagerPixelSpacing', 'DS'],
  '0020000e': ['SeriesInstanceUID', 'UI'],
  '00200011': ['SeriesNumber', 'IS'],
  '00200013': ['InstanceNumber', 'IS'],
  '00200020': ['PatientOrientation', 'CS'],
  '00200032': ['ImagePositionPatient', 'DS'],
  '00200037': ['ImageOrientationPatient', 'DS'],
  '00280002': ['SamplesPerPixel', 'US'],
  '00280004': ['PhotometricInterpretation', 'CS'],
  '00280006': ['PlanarConfiguration', 'US'],
  '00280008': ['NumberOfFrames', 'IS'],
  '00280010': ['Rows', 'US'],
  '00280011': ['Columns', 'US'],
  '00280030': ['PixelSpacing', 'DS'],
  '00280100': ['BitsAllocated', 'US'],
  '00280101': ['BitsStored', 'US'],
  '00280102': ['HighBit', 'US'],
  '00280103': ['PixelRepresentation', 'US'],
  '00281050': ['WindowCenter', 'DS'],
  '00281051': ['WindowWidth', 'DS'],
  '00281052': ['RescaleIntercept', 'DS'],
  '00281053': ['RescaleSlope', 'DS'],
  '00281054': ['RescaleType', 'LO'],
  '00041220': ['DirectoryRecordSequence', 'SQ'],
};

const LONG_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT', 'SV', 'UV']);
const UNDEFINED = 0xffffffff;

const tagKey = (g, e) => g.toString(16).padStart(4, '0') + e.toString(16).padStart(4, '0');

class Reader {
  constructor(buffer, offset, littleEndian, explicit) {
    this.buf = buffer;
    this.view = new DataView(buffer);
    this.pos = offset;
    this.le = littleEndian;
    this.explicit = explicit;
  }
  u16() { const v = this.view.getUint16(this.pos, this.le); this.pos += 2; return v; }
  u32() { const v = this.view.getUint32(this.pos, this.le); this.pos += 4; return v; }
  str(n) {
    const bytes = new Uint8Array(this.buf, this.pos, n);
    this.pos += n;
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }
  get done() { return this.pos >= this.buf.byteLength; }
}

function decodeValue(r, start, length, type) {
  const view = r.view;
  if (type === 'US') {
    const out = [];
    for (let i = 0; i + 1 < length; i += 2) out.push(view.getUint16(start + i, r.le));
    return out.length === 1 ? out[0] : out;
  }
  const bytes = new Uint8Array(r.buf, start, length);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  s = s.replace(/[\0 ]+$/, '').replace(/^ +/, '');
  if (type === 'DS' || type === 'IS') {
    const parts = s.split('\\').map((p) => parseFloat(p)).filter((n) => Number.isFinite(n));
    if (!parts.length) return undefined;
    return parts.length === 1 ? parts[0] : parts;
  }
  return s;
}

// Reads one element header. Returns {group, element, vr, length}.
function readHeader(r) {
  const group = r.u16();
  const element = r.u16();
  let vr = null;
  let length;
  // Item / delimitation tags never carry a VR, even in explicit transfer syntaxes.
  if (group === 0xfffe) {
    length = r.u32();
    return { group, element, vr: null, length };
  }
  if (r.explicit) {
    vr = r.str(2);
    if (LONG_VRS.has(vr)) { r.pos += 2; length = r.u32(); }
    else if (/^[A-Z]{2}$/.test(vr)) length = r.u16();
    else { // Not a VR after all: some writers mix implicit elements in. Treat as implicit.
      r.pos -= 2; vr = null; length = r.u32();
    }
  } else {
    length = r.u32();
  }
  return { group, element, vr, length };
}

// Skip over a sequence or item of undefined length, recursively parsing contents
// so we can pick up nested values (e.g. pixel spacing inside functional groups).
function parseUntil(r, end, out, nested, stopAtItemDelim) {
  while (r.pos < end && r.pos + 8 <= r.buf.byteLength) {
    const h = readHeader(r);
    if (h.group === 0xfffe) {
      if (h.element === 0xe00d) { if (stopAtItemDelim) return; continue; } // item delimiter
      if (h.element === 0xe0dd) return;                                    // sequence delimiter
      if (h.element === 0xe000) {                                          // item
        if (h.length === UNDEFINED) parseUntil(r, r.buf.byteLength, nested, nested, true);
        else { const itemEnd = r.pos + h.length; parseUntil(r, itemEnd, nested, nested, false); r.pos = itemEnd; }
        continue;
      }
    }
    const key = tagKey(h.group, h.element);
    if (key === '7fe00010') {
      out.__pixel = { offset: r.pos, length: h.length, vr: h.vr };
      if (h.length === UNDEFINED) out.__pixel.fragments = readFragments(r);
      else r.pos += h.length;
      continue;
    }
    const isSequence = h.vr === 'SQ' || (h.length === UNDEFINED);
    if (isSequence) {
      if (key === '00041220') out.DirectoryRecordSequence = true;
      if (h.length === UNDEFINED) parseUntil(r, r.buf.byteLength, nested, nested, false);
      else { const seqEnd = r.pos + h.length; parseUntil(r, seqEnd, nested, nested, false); r.pos = seqEnd; }
      continue;
    }
    if (r.pos + h.length > r.buf.byteLength) throw new DicomError('truncated');
    const def = T[key];
    if (def) {
      const type = h.vr && h.vr !== 'UN' ? h.vr : def[1];
      const v = decodeValue(r, r.pos, h.length, type);
      if (v !== undefined && v !== '' && !(def[0] in out)) out[def[0]] = v;
    }
    r.pos += h.length;
  }
}

function readFragments(r) {
  const frags = [];
  while (r.pos + 8 <= r.buf.byteLength) {
    const group = r.u16(), element = r.u16(), length = r.u32();
    if (group !== 0xfffe) throw new DicomError('badEncapsulation');
    if (element === 0xe0dd) break;
    frags.push({ offset: r.pos, length });
    r.pos += length;
  }
  return frags; // frags[0] is the basic offset table
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new DicomError('unsupportedSyntax', 'Deflate');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).arrayBuffer();
}

/**
 * Parse a DICOM file. Returns { tags, transferSyntax, pixel, buffer }.
 * Throws DicomError for files we cannot read.
 */
export async function parseDicom(arrayBuffer) {
  let buffer = arrayBuffer;
  const u8 = new Uint8Array(buffer);
  let pos = 0;
  const hasPreamble = buffer.byteLength > 132 && u8[128] === 0x44 && u8[129] === 0x49 && u8[130] === 0x43 && u8[131] === 0x4d;
  const tags = {};
  const nested = {};
  let ts = TS.IMPLICIT_LE;
  if (hasPreamble) {
    pos = 132;
    // File meta group: always explicit VR little endian.
    const r = new Reader(buffer, pos, true, true);
    while (r.pos + 8 <= buffer.byteLength && r.view.getUint16(r.pos, true) === 0x0002) {
      const h = readHeader(r);
      const key = tagKey(h.group, h.element);
      if (key === '00020010') tags.TransferSyntaxUID = decodeValue(r, r.pos, h.length, 'UI');
      r.pos += h.length;
    }
    pos = r.pos;
    if (tags.TransferSyntaxUID) ts = tags.TransferSyntaxUID;
  } else {
    // No preamble: accept only if it plausibly starts with a group 0002/0008 element.
    const g = buffer.byteLength >= 4 ? new DataView(buffer).getUint16(0, true) : 0;
    if (g !== 0x0002 && g !== 0x0008) throw new DicomError('notDicom');
    if (g === 0x0008 && /^[A-Z]{2}$/.test(String.fromCharCode(u8[4], u8[5]))) ts = TS.EXPLICIT_LE;
  }

  if (ts === TS.DEFLATED_LE) {
    const inflated = await inflateRaw(u8.subarray(pos));
    buffer = inflated;
    pos = 0;
  }
  const littleEndian = ts !== TS.EXPLICIT_BE;
  const explicit = ts !== TS.IMPLICIT_LE;
  const r = new Reader(buffer, pos, littleEndian, explicit);
  try {
    parseUntil(r, buffer.byteLength, tags, nested, false);
  } catch (e) {
    if (e instanceof DicomError) throw e;
    if (!tags.__pixel) throw new DicomError('truncated');
  }
  for (const k of Object.keys(nested)) if (!(k in tags)) tags[k] = nested[k];
  tags.TransferSyntaxUID = ts;
  if (tags.DirectoryRecordSequence) throw new DicomError('dicomdir');
  if (!tags.__pixel) throw new DicomError('noPixels');
  if (!tags.Rows || !tags.Columns) throw new DicomError('noPixels');
  return { tags, transferSyntax: ts, buffer, littleEndian };
}

// ---------- pixel decoding ----------

function decodeRleFrame(bytes, rows, cols, bitsAllocated, samples) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nSeg = view.getUint32(0, true);
  const offsets = [];
  for (let i = 0; i < nSeg; i++) offsets.push(view.getUint32(4 + i * 4, true));
  const pixels = rows * cols;
  const bytesPerSample = bitsAllocated / 8;
  if (nSeg !== bytesPerSample * samples) throw new DicomError('badEncapsulation', 'RLE segments');
  const out = new Uint8Array(pixels * bytesPerSample * samples);
  for (let s = 0; s < nSeg; s++) {
    const start = offsets[s];
    const end = s + 1 < nSeg ? offsets[s + 1] : bytes.length;
    // Segment order: for each sample, most significant byte first.
    const sample = Math.floor(s / bytesPerSample);
    const byteIdx = bytesPerSample - 1 - (s % bytesPerSample); // little-endian position
    let p = start, i = 0;
    while (p < end && i < pixels) {
      const n = (bytes[p++] << 24) >> 24; // signed
      if (n >= 0) {
        for (let k = 0; k <= n && i < pixels; k++) out[(i++ * samples + sample) * bytesPerSample + byteIdx] = bytes[p++];
      } else if (n !== -128) {
        const v = bytes[p++];
        for (let k = 0; k < 1 - n && i < pixels; k++) out[(i++ * samples + sample) * bytesPerSample + byteIdx] = v;
      }
    }
  }
  return out; // little-endian, interleaved samples
}

function framesFromFragments(buffer, fragments, nFrames) {
  const bot = fragments[0];
  const data = fragments.slice(1);
  const bytesOf = (list) => {
    const total = list.reduce((a, f) => a + f.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const f of list) { out.set(new Uint8Array(buffer, f.offset, f.length), o); o += f.length; }
    return out;
  };
  if (nFrames === 1) return [bytesOf(data)];
  if (data.length === nFrames) return data.map((f) => bytesOf([f]));
  if (bot && bot.length >= 4 * nFrames) {
    const view = new DataView(buffer, bot.offset, bot.length);
    const starts = [];
    for (let i = 0; i < nFrames; i++) starts.push(view.getUint32(i * 4, true));
    // Map offsets (relative to first fragment item header) onto fragment lists.
    let rel = 0;
    const relStarts = data.map((f) => { const s = rel; rel += f.length + 8; return s; });
    return starts.map((s, i) => {
      const e = i + 1 < nFrames ? starts[i + 1] : Infinity;
      return bytesOf(data.filter((_, k) => relStarts[k] >= s && relStarts[k] < e));
    });
  }
  throw new DicomError('badEncapsulation', 'frames');
}

async function decodeJpegToPixels(bytes, rows, cols, samples) {
  if (typeof createImageBitmap === 'undefined') throw new DicomError('unsupportedSyntax', 'JPEG');
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(cols, rows) : Object.assign(document.createElement('canvas'), { width: cols, height: rows });
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const rgba = ctx.getImageData(0, 0, cols, rows).data;
  const out = new Uint8Array(rows * cols * samples);
  for (let i = 0, j = 0; i < rows * cols; i++, j += 4) {
    if (samples === 1) out[i] = rgba[j];
    else { out[i * 3] = rgba[j]; out[i * 3 + 1] = rgba[j + 1]; out[i * 3 + 2] = rgba[j + 2]; }
  }
  return out;
}

function typedFromBytes(bytes, bitsAllocated, pixelRepresentation, littleEndian, bitsStored) {
  if (bitsAllocated === 8) {
    return pixelRepresentation === 1 ? new Int8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) : new Uint8Array(bytes);
  }
  if (bitsAllocated === 16) {
    const n = bytes.byteLength >> 1;
    const out = pixelRepresentation === 1 ? new Int16Array(n) : new Uint16Array(n);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const shift = 16 - (bitsStored || 16);
    for (let i = 0; i < n; i++) {
      let v = view.getUint16(i * 2, littleEndian);
      if (shift > 0) {
        v &= (1 << bitsStored) - 1;
        if (pixelRepresentation === 1) v = (v << (shift + 16)) >> (shift + 16); // sign-extend
      }
      out[i] = v;
    }
    return out;
  }
  if (bitsAllocated === 32) {
    const n = bytes.byteLength >> 2;
    const out = pixelRepresentation === 1 ? new Int32Array(n) : new Uint32Array(n);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < n; i++) out[i] = pixelRepresentation === 1 ? view.getInt32(i * 4, littleEndian) : view.getUint32(i * 4, littleEndian);
    return out;
  }
  throw new DicomError('unsupportedBits', String(bitsAllocated));
}

/**
 * Decode all frames of a parsed DICOM file into display-ready slices.
 * Returns an array of { width, height, samples, data (typed array, interleaved RGB if samples=3) }.
 */
export async function decodeFrames(parsed) {
  const t = parsed.tags;
  const rows = t.Rows, cols = t.Columns;
  const samples = t.SamplesPerPixel || 1;
  const bits = t.BitsAllocated || 16;
  const pr = t.PixelRepresentation || 0;
  const nFrames = Math.max(1, Math.round(t.NumberOfFrames || 1));
  const ts = parsed.transferSyntax;
  const photometric = (t.PhotometricInterpretation || 'MONOCHROME2').toUpperCase();
  if (samples !== 1 && samples !== 3) throw new DicomError('unsupportedPhotometric', photometric);
  if (samples === 3 && bits !== 8) throw new DicomError('unsupportedBits', String(bits));
  if (!['MONOCHROME1', 'MONOCHROME2', 'RGB', 'YBR_FULL', 'YBR_FULL_422'].includes(photometric) && !(ts === TS.JPEG_BASELINE)) {
    throw new DicomError('unsupportedPhotometric', photometric);
  }
  const pixel = t.__pixel;
  const frameBytes = rows * cols * samples * (bits / 8);
  let raws = [];
  let alreadyInterleaved = false;
  let littleEndian = parsed.littleEndian;

  if (!pixel.fragments) {
    if (pixel.offset + frameBytes * nFrames > parsed.buffer.byteLength) throw new DicomError('truncated');
    for (let f = 0; f < nFrames; f++) raws.push(new Uint8Array(parsed.buffer, pixel.offset + f * frameBytes, frameBytes));
  } else if (ts === TS.RLE) {
    raws = framesFromFragments(parsed.buffer, pixel.fragments, nFrames).map((b) => decodeRleFrame(b, rows, cols, bits, samples));
    alreadyInterleaved = true; littleEndian = true;
  } else if (ts === TS.JPEG_BASELINE) {
    if (bits !== 8) throw new DicomError('unsupportedSyntax', 'JPEG 12-bit');
    const frames = framesFromFragments(parsed.buffer, pixel.fragments, nFrames);
    raws = [];
    for (const b of frames) raws.push(await decodeJpegToPixels(b, rows, cols, samples));
    alreadyInterleaved = true;
    return raws.map((data) => ({ width: cols, height: rows, samples, data, photometric: samples === 3 ? 'RGB' : photometric }));
  } else {
    throw new DicomError('unsupportedSyntax', TS_NAMES[ts] || ts);
  }

  return raws.map((bytes) => {
    let data = typedFromBytes(bytes, bits, pr, littleEndian, t.BitsStored);
    if (samples === 3) {
      if (!alreadyInterleaved && t.PlanarConfiguration === 1) {
        const n = rows * cols, out = new Uint8Array(n * 3);
        for (let i = 0; i < n; i++) { out[i * 3] = data[i]; out[i * 3 + 1] = data[n + i]; out[i * 3 + 2] = data[2 * n + i]; }
        data = out;
      }
      if (photometric.startsWith('YBR_FULL')) data = ybrToRgb(data);
    }
    return { width: cols, height: rows, samples, data, photometric: samples === 3 ? 'RGB' : photometric };
  });
}

function ybrToRgb(d) {
  const out = new Uint8Array(d.length);
  const c = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  for (let i = 0; i < d.length; i += 3) {
    const y = d[i], cb = d[i + 1] - 128, cr = d[i + 2] - 128;
    out[i] = c(Math.round(y + 1.402 * cr));
    out[i + 1] = c(Math.round(y - 0.344136 * cb - 0.714136 * cr));
    out[i + 2] = c(Math.round(y + 1.772 * cb));
  }
  return out;
}
