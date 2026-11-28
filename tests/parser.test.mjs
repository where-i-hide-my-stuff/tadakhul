// Compares js/dicom.js against reference pixel arrays produced by pydicom.
// Usage: node tests/parser.test.mjs <fixtures-dir>
// The fixtures dir holds <name>.dcm, <name>.f64 (float64 reference pixels) and cases.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDicom, decodeFrames } from '../js/dicom.js';

const dir = process.argv[2];
if (!dir) { console.error('usage: node tests/parser.test.mjs <fixtures-dir>'); process.exit(2); }
const cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
let failed = 0;
for (const c of cases) {
  try {
    const buf = readFileSync(join(dir, c.name + '.dcm'));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const parsed = await parseDicom(ab);
    const frames = await decodeFrames(parsed);
    const refBuf = readFileSync(join(dir, c.name + '.f64'));
    const ref = new Float64Array(refBuf.buffer.slice(refBuf.byteOffset, refBuf.byteOffset + refBuf.byteLength));
    const got = frames.flatMap((f) => Array.from(f.data));
    if (got.length !== ref.length) throw new Error(`length ${got.length} != ${ref.length}`);
    let bad = 0;
    for (let i = 0; i < ref.length; i++) if (got[i] !== ref[i]) bad++;
    if (bad) throw new Error(`${bad} pixels differ`);
    console.log(`ok   ${c.name}  ${frames.length} frame(s) ${frames[0].width}x${frames[0].height}x${frames[0].samples} ${parsed.transferSyntax}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${c.name}: ${e.message}`);
  }
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
