/*
 * FociMapper analysis: a JavaScript port of path_analysis/analyse.py and
 * path_analysis/data_preprocess.py from the original Python version of FociMapper
 * (https://github.com/jfozard/test_path_analysis).
 *
 * Given a foci image stack and SNT traces of the chromosome axes, it measures the mean intensity
 * in a spheroid around every point of every trace, finds peaks along each trace (as
 * scipy.signal.find_peaks), removes peaks screened by a brighter peak nearby in 3D on any trace,
 * calls foci above a relative threshold, and builds the same table (and CSV) as the Python code.
 *
 * Works as a classic script in the browser (defines self.FociAnalysis) and in Node (module.exports).
 */
(function (root) {
  'use strict';

  const DEFAULT_CONFIG = {
    sphere_radius: 0.1984125,    // µm
    peak_threshold: 0.4,
    xy_res: 0.0396825,           // µm per pixel
    z_res: 0.0909184,            // µm per slice
    threshold_type: 'per-trace', // or 'per-cell'
    use_corrected_positions: true,
    screening_distance: 10,      // voxels
  };

  // ── SNT traces ─────────────────────────────────────────────────────────
  // All <path> elements, in file order, as in get_paths_from_traces_file().
  function parseTraces(xml) {
    const attrs = (s) => { const o = {}; s.replace(/([\w:.-]+)\s*=\s*"([^"]*)"/g, (_, k, v) => { o[k] = v; return ''; }); return o; };
    const paths = [], lengths = [], info = [];
    const re = /<path\b([^>]*?)(\/>|>([\s\S]*?)<\/path\s*>)/g;
    let m;
    while ((m = re.exec(xml))) {
      const a = attrs(m[1]);
      const pts = [];
      const body = m[3] || '';
      const pre = /<point\b([^>]*?)\/?>/g;
      let q;
      while ((q = pre.exec(body))) {
        const p = attrs(q[1]);
        pts.push([Math.trunc(Number(p.x)), Math.trunc(Number(p.y)), Math.trunc(Number(p.z))]);
      }
      paths.push(pts);
      lengths.push(Number(a.reallength));
      info.push({ id: a.id, name: a.name, fittedVersionOf: a.fittedversionof, color: a.color });
    }
    let spacing = null;
    const sm = /<samplespacing\b([^>]*?)\/?>/.exec(xml);
    if (sm) {
      const a = attrs(sm[1]);
      spacing = { x: Number(a.x), y: Number(a.y), z: Number(a.z), units: a.units };
    }
    return { paths, lengths, info, spacing };
  }

  // ── Small numeric helpers matching numpy ───────────────────────────────
  function sum(a) { // Neumaier summation: close to numpy's pairwise sum
    let s = 0, c = 0;
    for (const v of a) { const t = s + v; c += Math.abs(s) >= Math.abs(v) ? (s - t) + v : (v - t) + s; s = t; }
    return s + c;
  }
  const mean = (a) => sum(a) / a.length;
  function std(a) { const m = mean(a); return Math.sqrt(sum(Array.from(a, v => (v - m) * (v - m))) / a.length); }
  function median(a) {
    const s = Array.from(a).sort((x, y) => x - y), n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }
  const max = (a) => { let m = -Infinity; for (const v of a) if (v > m) m = v; return m; };

  // Cumulative Euclidean length along a path, in µm (calculate_path_length_partials).
  function pathLengthPartials(points, voxel) {
    const out = new Float64Array(points.length);
    for (let i = 1; i < points.length; i++) {
      const dx = voxel[0] * (points[i][0] - points[i - 1][0]);
      const dy = voxel[1] * (points[i][1] - points[i - 1][1]);
      const dz = voxel[2] * (points[i][2] - points[i - 1][2]);
      out[i] = out[i - 1] + Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    return out;
  }

  // ── Intensity along a path ─────────────────────────────────────────────
  // Spheroid of voxel offsets: x² + y² + (ratio·z)² <= R² (make_sphere).
  function makeSphere(R, ratio) {
    const Rz = Math.ceil(R / ratio);
    const off = [];
    for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) for (let dz = -Rz; dz <= Rz; dz++) {
      const rz = ratio * dz;
      if (dx * dx + dy * dy + rz * rz <= R * R) off.push(dx, dy, dz);
    }
    return { R, Rz, off: Int32Array.from(off) };
  }

  // Mean intensity in the spheroid around each point, using only voxels inside the stack
  // (measure_at_point with op='mean'). stack: { width, height, depth, data } indexed [z][y][x].
  function measurePath(points, stack, config) {
    const ratio = config.z_res / config.xy_res;
    const R = Math.ceil(config.sphere_radius / config.xy_res);
    const sph = makeSphere(R, ratio), off = sph.off;
    const { width: X, height: Y, depth: Z, data } = stack;
    const out = new Float64Array(points.length);
    for (let i = 0; i < points.length; i++) {
      const [x, y, z] = points[i];
      let s = 0, n = 0;
      for (let k = 0; k < off.length; k += 3) {
        const xx = x + off[k], yy = y + off[k + 1], zz = z + off[k + 2];
        if (xx < 0 || yy < 0 || zz < 0 || xx >= X || yy >= Y || zz >= Z) continue;
        s += data[(zz * Y + yy) * X + xx]; n++;
      }
      out[i] = s / n;
    }
    return { values: out, R, Rz: sph.Rz, sphereVoxels: off.length / 3 };
  }

  // ── scipy.signal.find_peaks(x, distance, prominence) ───────────────────
  function localMaxima(x) {
    const peaks = [];
    let i = 1;
    const iMax = x.length - 1;
    while (i < iMax) {
      if (x[i - 1] < x[i]) {
        let ia = i + 1;
        while (ia < iMax && x[ia] === x[i]) ia++;
        if (x[ia] < x[i]) { peaks.push(Math.floor((i + ia - 1) / 2)); i = ia; }
      }
      i++;
    }
    return peaks;
  }
  function selectByDistance(peaks, x, distance) {
    const n = peaks.length, d = Math.ceil(distance);
    const keep = new Array(n).fill(true);
    const order = [...Array(n).keys()].sort((a, b) => x[peaks[a]] - x[peaks[b]] || a - b);
    for (let i = n - 1; i >= 0; i--) {
      const j = order[i];
      if (!keep[j]) continue;
      for (let k = j - 1; k >= 0 && peaks[j] - peaks[k] < d; k--) keep[k] = false;
      for (let k = j + 1; k < n && peaks[k] - peaks[j] < d; k++) keep[k] = false;
    }
    return peaks.filter((_, k) => keep[k]);
  }
  function prominence(x, peak) {
    let lmin = x[peak];
    for (let i = peak; i >= 0 && x[i] <= x[peak]; i--) if (x[i] < lmin) lmin = x[i];
    let rmin = x[peak];
    for (let i = peak; i < x.length && x[i] <= x[peak]; i++) if (x[i] < rmin) rmin = x[i];
    return x[peak] - Math.max(lmin, rmin);
  }
  function findPeaks(x, distance, minProminence) {
    let p = localMaxima(x);
    p = selectByDistance(p, x, distance);
    return p.filter(k => prominence(x, k) >= minProminence);
  }
  // find_peaks2: pad both ends with the minimum so that peaks at the ends can be found.
  function findPeaks2(v, distance, prom) {
    const pad = Math.ceil(distance) + 1, mn = Math.min(...v);
    const ext = new Float64Array(v.length + 2 * pad).fill(mn);
    ext.set(v, pad);
    return findPeaks(ext, distance, prom).map(k => k - pad);
  }

  // ── Peaks, screening and foci (data_preprocess.py) ─────────────────────
  // thin_peaks: drop any peak with a brighter peak within dmin voxels (any trace).
  function thinPeaks(list, dmin) {
    const removed = [], larger = [];
    const isRemoved = (key) => removed.some(k => k[0] === key[0] && k[1] === key[1]);
    for (let i = 0; i < list.length; i++) {
      if (isRemoved(list[i].key)) continue;
      for (let j = 0; j < list.length; j++) {
        if (i === j || isRemoved(list[j].key)) continue;
        const a = list[i].pos, b = list[j].pos;
        const d = Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
        if (d < dmin) {
          if (list[i].intensity < list[j].intensity) { removed.push(list[i].key); larger.push(list[j].key); break; }
          removed.push(list[j].key); larger.push(list[i].key);
        }
      }
    }
    return { removed, larger };
  }

  function processCellTraces(paths, lengths, measured, dmin) {
    const cellPeaks = [];
    for (let k = 0; k < paths.length; k++) {
      const o = measured[k];
      const m = mean(o), s = std(o);
      const norm = Array.from(o, v => (v - m) / s);
      const peaks = findPeaks2(norm, 5, 0.5 * std(norm));
      cellPeaks.push({ peaks, points: peaks.map(u => paths[k][u]), heights: peaks.map(u => o[u]) });
    }
    const toThin = [];
    cellPeaks.forEach((cp, k) => cp.peaks.forEach((_, u) => toThin.push({ pos: cp.points[u], intensity: cp.heights[u], key: [k, u] })));
    const { removed, larger } = thinPeaks(toThin, dmin);
    const out = [];
    for (let k = 0; k < paths.length; k++) {
      const kept = [], gone = [];
      cellPeaks[k].peaks.forEach((idx, u) => {
        const r = removed.findIndex(key => key[0] === k && key[1] === u);
        if (r < 0) kept.push(idx);
        else { const [lp, lu] = larger[r]; gone.push({ idx, screeningPeak: [lp, cellPeaks[lp].peaks[lu]] }); }
      });
      out.push({ peaks: kept, removed: gone, points: paths[k], o: measured[k], length: lengths[k], allPeaks: cellPeaks[k].peaks });
    }
    return out;
  }

  function analyseCellData(cell, config) {
    const t = config.peak_threshold;
    const res = { fociAbs: [], fociPos: [], fociIdx: [], screened: [], medians: [], thresholds: [] };
    let maxCell = -Infinity;
    if (config.threshold_type === 'per-cell') {
      for (const pd of cell) { const m = mean(pd.o); maxCell = Math.max(maxCell, max(Array.from(pd.o, v => v - m))); }
    } else if (config.threshold_type !== 'per-trace') {
      throw new Error('Unknown threshold type: ' + config.threshold_type);
    }
    for (const pd of cell) {
      const o = pd.o, peaks = pd.peaks, m = mean(o);
      let fociIdx, threshold;
      if (config.threshold_type === 'per-trace') {
        const s = std(Array.from(o, v => v - m));
        const h = peaks.map(u => (o[u] - m) / s);
        const hmax = max(h);
        fociIdx = peaks.length ? peaks.filter((_, i) => h[i] >= t * hmax) : [];
        threshold = peaks.length ? (1 - t) * m + t * max(peaks.map(u => o[u])) : null;
      } else {
        fociIdx = peaks.filter(u => o[u] - m > t * maxCell);
        threshold = m + t * maxCell;
      }
      const thr = threshold === null ? -Infinity : threshold;
      res.screened.push(pd.removed.filter(r => o[r.idx] > thr));
      res.fociPos.push(fociIdx.map(u => (u / pd.points.length) * pd.length));
      res.fociAbs.push(fociIdx.map(u => o[u]));
      res.fociIdx.push(fociIdx);
      res.medians.push(median(o));
      res.thresholds.push(threshold);
    }
    return res;
  }

  // ── Whole analysis (analyse_paths + extract_peaks) ─────────────────────
  function analysePaths(cellId, stack, traces, config) {
    config = Object.assign({}, DEFAULT_CONFIG, config);
    const { paths, lengths } = traces;
    const bad = paths.findIndex(p => p.length < 2);
    if (bad >= 0) throw new Error(`Trace ${bad + 1} has fewer than two points`);
    const meas = paths.map(p => measurePath(p, stack, config));
    const measured = meas.map(m => m.values);
    const cell = processCellTraces(paths, lengths, measured, config.screening_distance);
    const a = analyseCellData(cell, config);

    const rel = [];
    a.fociAbs.forEach((fa, i) => fa.forEach(v => rel.push(v - a.medians[i])));
    const meanInt = rel.length ? mean(rel) : NaN;

    const voxel = [config.xy_res, config.xy_res, config.z_res];
    const rows = [], positions = [];
    for (let i = 0; i < paths.length; i++) {
      const pl = pathLengthPartials(paths[i], voxel);
      const row = {
        'Cell_ID': cellId,
        'Trace': i + 1,
        'SNT_trace_length(um)': lengths[i],
        'Measured_trace_length(um)': pl[pl.length - 1],
        'Trace_median_intensity': a.medians[i],
        'Detection_sphere_radius(um)': config.sphere_radius,
        'Screening_distance(voxels)': config.screening_distance,
        'Foci_ID_threshold': config.peak_threshold,
        'Trace_foci_number': a.fociIdx[i].length,
      };
      a.fociIdx[i].forEach((idx, j) => {
        row[`Foci_${j + 1}_position(um)`] = config.use_corrected_positions ? pl[idx] : a.fociPos[i][j];
        row[`Foci_${j + 1}_absolute_intensity`] = a.fociAbs[i][j];
        row[`Foci_${j + 1}_relative_intensity`] = (a.fociAbs[i][j] - a.medians[i]) / meanInt;
      });
      rows.push(row);
      positions.push(pl);
    }
    return {
      cellId, config, paths, lengths, rows, columns: columnsOf(rows), measured, positions,
      peaks: cell.map(c => c.peaks), allPeaks: cell.map(c => c.allPeaks), removed: cell.map(c => c.removed),
      fociIdx: a.fociIdx, screened: a.screened, thresholds: a.thresholds, medians: a.medians,
      sphere: { R: meas[0].R, Rz: meas[0].Rz, voxels: meas[0].sphereVoxels },
    };
  }

  // Columns in order of first appearance, as pandas builds them from a list of dicts.
  function columnsOf(rows) {
    const cols = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
    return cols;
  }

  // ── CSV in pandas' DataFrame.to_csv() format (index column, repr floats, NaN empty) ──
  const INT_COLS = new Set(['Trace', 'Trace_foci_number']);
  function pyRepr(v) {
    if (Number.isNaN(v)) return '';
    if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
    if (v === 0) return Object.is(v, -0) ? '-0.0' : '0.0';
    const [mant, ex] = v.toExponential().split('e');
    const exp = Number(ex);
    const neg = mant.startsWith('-');
    const digits = mant.replace('-', '').replace('.', '');
    if (exp >= -4 && exp < 16) {
      let s;
      if (exp >= 0) {
        const ip = digits.length > exp + 1 ? digits.slice(0, exp + 1) : digits.padEnd(exp + 1, '0');
        const fp = digits.slice(exp + 1);
        s = ip + '.' + (fp || '0');
      } else s = '0.' + '0'.repeat(-exp - 1) + digits;
      return (neg ? '-' : '') + s;
    }
    const m = digits.length > 1 ? digits[0] + '.' + digits.slice(1) : digits;
    return (neg ? '-' : '') + m + 'e' + (exp < 0 ? '-' : '+') + String(Math.abs(exp)).padStart(2, '0');
  }
  function csvCell(v, col) {
    if (v === undefined || v === null) return '';
    if (typeof v === 'number') return INT_COLS.has(col) ? String(v) : pyRepr(v);
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(rows, columns, startIndex = 0) {
    columns = columns || columnsOf(rows);
    const lines = [',' + columns.map(c => csvCell(c, '')).join(',')];
    rows.forEach((r, i) => lines.push([String(startIndex + i), ...columns.map(c => csvCell(r[c], c))].join(',')));
    return lines.join('\n') + '\n';
  }

  // Colours used for traces in the overlay (col_map in analyse.py).
  const COL_MAP = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255],
    [255, 127, 0], [255, 0, 127], [127, 255, 0], [0, 255, 127], [127, 0, 255], [0, 127, 255]];

  const api = { DEFAULT_CONFIG, COL_MAP, parseTraces, measurePath, makeSphere, findPeaks, findPeaks2, thinPeaks, analysePaths, columnsOf, toCSV, pyRepr, pathLengthPartials };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FociAnalysis = api;
})(typeof self !== 'undefined' ? self : this);
