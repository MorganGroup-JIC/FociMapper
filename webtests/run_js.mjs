// Run the FociMapper port on test data with each config in configs.json and compare with the Python CSVs.
// Usage: node run_js.mjs DATADIR OUTDIR
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const here = path.dirname(new URL(import.meta.url).pathname);
const A = require(path.join(here, '../docs/js/analysis.js'));
const T = require(path.join(here, '../docs/js/tiff.js'));
const [data, out] = process.argv.slice(2);
const configs = JSON.parse(fs.readFileSync(path.join(here, 'configs.json'), 'utf8'));
const ab = (f) => { const b = fs.readFileSync(path.join(data, f)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };

const traces = A.parseTraces(new TextDecoder().decode(await T.maybeGunzip(ab('SNT_Data.traces'))));
const stacks = {};
for (const [f, ch] of [['HEI10.tif', 0], ['HEI10_deflate.tif', 0], ['HEI10_lzw.tif', 0], ['HEI10_2ch.tif', 1]]) {
  if (!fs.existsSync(path.join(data, f))) continue;
  const t = T.readTiff(ab(f));
  stacks[f] = await t.readStack({ channel: ch });
  if (f === 'HEI10.tif') console.log('ImageJ metadata:', JSON.stringify(t.imagej), 'resolution:', JSON.stringify(t.resolution));
}
const ref = stacks['HEI10.tif'].data;
for (const [f, s] of Object.entries(stacks)) {
  let same = s.data.length === ref.length;
  for (let i = 0; same && i < ref.length; i++) if (s.data[i] !== ref[i]) same = false;
  console.log(`${f}: ${s.width}x${s.height}x${s.depth} ${s.dtype} ${same ? 'identical to HEI10.tif' : 'DIFFERS from HEI10.tif'}`);
}

function parseCSV(text) {
  const lines = text.trim().split('\n');
  return { header: lines[0].split(','), rows: lines.slice(1).map(l => l.split(',')) };
}
let worst = 0, fail = false;
for (const [name, cfg] of Object.entries(configs)) {
  const r = A.analysePaths('Cell', stacks['HEI10.tif'], traces, cfg);
  const csv = A.toCSV(r.rows, r.columns);
  fs.writeFileSync(path.join(out, `js_${name}.csv`), csv);
  const py = fs.readFileSync(path.join(out, `py_${name}.csv`), 'utf8');
  const a = parseCSV(csv), b = parseCSV(py);
  let msg = '';
  if (a.header.join() !== b.header.join()) { msg += ' HEADER DIFFERS'; fail = true; }
  let maxRel = 0;
  b.rows.forEach((row, i) => row.forEach((v, j) => {
    const w = a.rows[i]?.[j];
    if (v === w) return;
    const x = Number(v), y = Number(w);
    if (v === '' || w === '' || !Number.isFinite(x) || !Number.isFinite(y)) { msg += ` [${i},${b.header[j]}] py=${v} js=${w}`; fail = true; return; }
    maxRel = Math.max(maxRel, Math.abs(x - y) / Math.max(1e-12, Math.abs(x)));
  }));
  worst = Math.max(worst, maxRel);
  console.log(`${name}: ${csv === py ? 'byte-identical CSV' : 'max relative difference ' + maxRel.toExponential(2)}; foci per trace ${r.fociIdx.map(f => f.length)}; screened ${r.screened.map(s => s.length)}${msg}`);
}
// Every stack variant gives the same result
for (const f of Object.keys(stacks)) {
  const r = A.analysePaths('Cell', stacks[f], traces, configs.default);
  if (A.toCSV(r.rows, r.columns) !== fs.readFileSync(path.join(out, 'js_default.csv'), 'utf8')) { console.log(f, 'gives a different result'); fail = true; }
}
if (worst > 1e-9) fail = true;
console.log(fail ? 'FAILED' : 'PASSED');
process.exit(fail ? 1 : 0);
