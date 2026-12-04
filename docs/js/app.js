// FociMapper user interface.
(function () {
  'use strict';
  const A = window.FociAnalysis, T = window.FociTiff, P = window.Plot, COL = P.COL;
  const $ = (s) => document.querySelector(s);

  // ── State ──────────────────────────────────────────────────────────────
  const opts = Object.assign({}, A.DEFAULT_CONFIG);
  let img = null;      // { name, reader, stack, mip, channel }
  let tr = null;       // { name, traces }
  let result = null;   // analysis result for the current files
  let processed = false; // Process has been run on the current files
  let sessionEntry = null;
  const session = [];  // [{ cellId, result, time }]
  let hover = null;    // { t: trace index, i: point index }
  const view = { scale: 1, ox: 0, oy: 0 };
  let mipCanvas = null;

  // Trace colours: the Python version's col_map, lightened a little for the dark display.
  const colExact = (i) => A.COL_MAP[i % A.COL_MAP.length];
  const colDisp = (i) => { const c = colExact(i); return `rgb(${c.map(v => Math.round(v + (255 - v) * 0.22)).join(',')})`; };

  // ── Status bar ─────────────────────────────────────────────────────────
  function status(text, kind) { const s = $('#statusText'); s.textContent = text; s.className = kind || ''; }
  const hoverInfo = (t) => { $('#hoverInfo').textContent = t || ''; };
  const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : '–');

  // ── Options ────────────────────────────────────────────────────────────
  const NUM_OPTS = ['sphere_radius', 'peak_threshold', 'xy_res', 'z_res', 'screening_distance'];
  function loadOpts() {
    try { const s = JSON.parse(localStorage.getItem('focimapper.options') || 'null'); if (s) for (const k of Object.keys(opts)) if (k in s && typeof s[k] === typeof opts[k]) opts[k] = s[k]; } catch (e) { /* storage unavailable */ }
  }
  function saveOpts() { try { localStorage.setItem('focimapper.options', JSON.stringify(opts)); } catch (e) { /* storage unavailable */ } }
  function syncOpts() {
    for (const k of NUM_OPTS) { const el = $('#o_' + k); el.value = String(opts[k]); el.style.borderColor = ''; el.classList.toggle('changed', opts[k] !== A.DEFAULT_CONFIG[k]); }
    $('#o_use_corrected_positions').checked = opts.use_corrected_positions;
    for (const b of document.querySelectorAll('#segThreshold button')) b.classList.toggle('on', b.dataset.v === opts.threshold_type);
    sphereHint(); resHint();
  }
  function optsValid() {
    return opts.sphere_radius > 0 && opts.xy_res > 0 && opts.z_res > 0 && opts.peak_threshold >= 0 && opts.screening_distance >= 0;
  }
  function onOptsChanged() { saveOpts(); sphereHint(); resHint(); if (processed) scheduleRun(); }

  function sphereHint() {
    if (!(opts.sphere_radius > 0 && opts.xy_res > 0 && opts.z_res > 0)) { $('#sphereHint').textContent = ''; return; }
    const R = Math.ceil(opts.sphere_radius / opts.xy_res);
    if (R > 60) { $('#sphereHint').textContent = 'Sphere is very large: check the radius and resolution.'; return; }
    const s = A.makeSphere(R, opts.z_res / opts.xy_res);
    $('#sphereHint').innerHTML = `Sphere: <b>${R} px</b> in xy, <b>±${s.Rz}</b> slices in z, ${s.off.length / 3} voxels`;
  }

  // Offer resolutions found in the image or traces metadata when they differ from the options.
  function resHint() {
    const el = $('#resHint');
    const cands = [];
    const r7 = (v) => +v.toPrecision(7);
    if (img && img.reader.resolution) {
      const r = img.reader.resolution;
      cands.push({ src: 'Image', xy: r7(r.xy), z: r.z ? r7(r.z) : null });
    }
    if (tr && tr.traces.spacing && tr.traces.spacing.x > 0) {
      const s = tr.traces.spacing;
      cands.push({ src: 'Traces', xy: r7(s.x), z: s.z > 0 ? r7(s.z) : null });
    }
    const off = (a, b) => Math.abs(a - b) / b > 0.005;
    const c = cands.find(c => off(c.xy, opts.xy_res) || (c.z && off(c.z, opts.z_res)));
    if (!c) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `${c.src} metadata: <b>${c.xy}</b> µm/px${c.z ? `, z <b>${c.z}</b> µm` : ''} <button class="small" id="btnUseRes">Use</button>`;
    $('#btnUseRes').onclick = () => { opts.xy_res = c.xy; if (c.z) opts.z_res = c.z; syncOpts(); onOptsChanged(); };
  }

  function buildOptions() {
    for (const k of NUM_OPTS) {
      const el = $('#o_' + k);
      el.addEventListener('input', () => {
        const v = Number(el.value);
        const ok = el.value !== '' && Number.isFinite(v) && v >= 0 && (k !== 'peak_threshold' || v <= 1) && (k === 'screening_distance' || k === 'peak_threshold' || v > 0);
        el.style.borderColor = ok ? '' : 'var(--danger)';
        if (ok) { opts[k] = v; el.classList.toggle('changed', v !== A.DEFAULT_CONFIG[k]); onOptsChanged(); }
      });
    }
    $('#o_use_corrected_positions').addEventListener('change', (e) => { opts.use_corrected_positions = e.target.checked; onOptsChanged(); });
    for (const b of document.querySelectorAll('#segThreshold button')) b.addEventListener('click', () => { opts.threshold_type = b.dataset.v; syncOpts(); onOptsChanged(); });
    $('#btnDefaults').addEventListener('click', () => { Object.assign(opts, A.DEFAULT_CONFIG); syncOpts(); onOptsChanged(); });
  }

  // ── Loading files ──────────────────────────────────────────────────────
  const stem = (name) => name.replace(/\.(ome\.)?tiff?$/i, '');

  async function loadImage(name, buf) {
    const box = $('#dropImage');
    box.classList.remove('loaded', 'error');
    status('Reading ' + name + '…');
    try {
      const reader = T.readTiff(buf);
      const ch = $('#channel');
      const C = reader.imagej ? reader.imagej.channels : 1;
      ch.innerHTML = '';
      for (let c = 0; c < C; c++) { const o = document.createElement('option'); o.value = c; o.textContent = `Channel ${c + 1}`; ch.appendChild(o); }
      $('#channelRow').hidden = C <= 1;
      img = { name, reader, channel: 0 };
      await readChannel(0);
      $('#cellId').value = stem(name);
      box.classList.add('loaded');
      invalidate();
      fitView();
      status(`Loaded ${name}`);
    } catch (e) {
      img = null;
      box.classList.add('error');
      $('#imageInfo').textContent = 'Could not read this file: ' + e.message;
      status('Could not read ' + name + ': ' + e.message, 'err');
      invalidate();
    }
  }

  async function readChannel(c) {
    const r = img.reader;
    img.channel = c;
    img.stack = await r.readStack({ channel: c, onProgress: (q) => status(`Reading ${img.name}… ${Math.round(q * 100)}%`) });
    const { width: X, height: Y, depth: Z, data } = img.stack;
    const mip = new Float32Array(X * Y).fill(-Infinity);
    for (let z = 0; z < Z; z++) { const o = z * X * Y; for (let i = 0; i < X * Y; i++) { const v = data[o + i]; if (v > mip[i]) mip[i] = v; } }
    img.mip = mip;
    const ij = r.imagej;
    const extra = ij && (ij.channels > 1 || ij.frames > 1) ? ` · ImageJ ${ij.channels} ch${ij.frames > 1 ? `, ${ij.frames} frames (first used)` : ''}` : '';
    $('#imageInfo').textContent = `${img.name} · ${X} × ${Y} × ${Z} · ${r.dtype}${extra}`;
    buildMip();
  }

  async function loadTraces(name, buf) {
    const box = $('#dropTraces');
    box.classList.remove('loaded', 'error');
    try {
      const text = new TextDecoder().decode(await T.maybeGunzip(buf));
      const traces = A.parseTraces(text);
      if (!traces.paths.length) throw new Error('no <path> elements found');
      const size = /<imagesize\b[^>]*width="(\d+)"[^>]*height="(\d+)"[^>]*depth="(\d+)"/.exec(text);
      traces.imagesize = size ? size.slice(1).map(Number) : null;
      tr = { name, traces };
      const npts = traces.paths.reduce((s, p) => s + p.length, 0);
      const fitted = traces.info.filter(i => i.fittedVersionOf !== undefined).length;
      $('#tracesInfo').textContent = `${name} · ${traces.paths.length} traces, ${npts.toLocaleString()} points${fitted ? ` (${fitted} are fitted copies)` : ''}`;
      box.classList.add('loaded');
      invalidate();
      if (img) fitView();
      status(`Loaded ${name}`);
    } catch (e) {
      tr = null;
      box.classList.add('error');
      $('#tracesInfo').textContent = 'Could not read this file: ' + e.message;
      status('Could not read ' + name + ': ' + e.message, 'err');
      invalidate();
    }
  }

  // New files: drop old results until Process is pressed again.
  function invalidate() {
    result = null; processed = false; sessionEntry = null; hover = null;
    $('#btnProcess').disabled = !(img && tr);
    $('#btnPng').disabled = !img;
    $('#overlayEmpty').hidden = !!img;
    for (const s of ['#secTraces', '#secTable', '#secGallery']) $(s).hidden = true;
    resHint();
    renderCards();
    drawOverlay();
  }

  async function loadFile(file) {
    const buf = await file.arrayBuffer();
    const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    const isTiff = /\.tiff?$/i.test(file.name) || (b[0] === 0x49 && b[1] === 0x49 && b[2] === 42) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 42);
    if (isTiff) await loadImage(file.name, buf); else await loadTraces(file.name, buf);
  }

  // ── Processing ─────────────────────────────────────────────────────────
  function warnings() {
    const w = [];
    const { width: X, height: Y, depth: Z } = img.stack;
    let outside = 0;
    for (const p of tr.traces.paths) for (const [x, y, z] of p) if (x < 0 || y < 0 || z < 0 || x >= X || y >= Y || z >= Z) outside++;
    if (outside) w.push(`${outside} trace points lie outside the ${X} × ${Y} × ${Z} image; are these traces from this image?`);
    const s = tr.traces.imagesize;
    if (s && (s[0] !== X || s[1] !== Y || s[2] !== Z)) w.push(`The traces were made on a ${s[0]} × ${s[1]} × ${s[2]} image, but this one is ${X} × ${Y} × ${Z}.`);
    return w;
  }

  function run(commit) {
    if (!img || !tr) return;
    if (!optsValid()) { status('Check the options: every value must be a positive number', 'err'); return; }
    const cellId = $('#cellId').value;
    const t0 = performance.now();
    try {
      result = A.analysePaths(cellId, img.stack, tr.traces, opts);
    } catch (e) {
      result = null;
      status('Analysis failed: ' + e.message, 'err');
      return;
    }
    processed = true;
    hover = null;
    if (commit || sessionEntry) storeInSession(cellId);
    renderAll();
    const w = warnings();
    const nf = result.fociIdx.reduce((s, f) => s + f.length, 0);
    if (w.length) status('Warning: ' + w.join(' '), 'warn');
    else status(`Processed ${result.paths.length} traces: ${nf} foci (${Math.round(performance.now() - t0)} ms)`);
  }
  let runTimer = null;
  function scheduleRun() { clearTimeout(runTimer); runTimer = setTimeout(() => run(false), 120); }

  function storeInSession(cellId) {
    if (sessionEntry && session.includes(sessionEntry)) { sessionEntry.cellId = cellId; sessionEntry.result = result; sessionEntry.time = new Date(); }
    else {
      const i = session.findIndex(e => e.cellId === cellId);
      sessionEntry = { cellId, result, time: new Date() };
      if (i >= 0) session[i] = sessionEntry; else session.push(sessionEntry);
    }
    renderSession();
  }

  // ── Rendering ──────────────────────────────────────────────────────────
  function renderAll() {
    renderCards();
    drawOverlay();
    renderTraces();
    renderTable();
    renderGallery();
  }

  function renderCards() {
    const host = $('#cards');
    host.innerHTML = '';
    if (!result) { host.hidden = true; return; }
    host.hidden = false;
    const r = result;
    const nf = r.fociIdx.map(f => f.length), tot = nf.reduce((a, b) => a + b, 0);
    const scr = r.screened.reduce((s, x) => s + x.length, 0);
    const len = r.positions.reduce((s, p) => s + p[p.length - 1], 0);
    const list = [
      { k: 'Cell', v: r.cellId || '(no ID)', s: img.name },
      { k: 'Traces', v: String(r.paths.length), s: `${fmt(len, 1)} µm measured in total` },
      { k: 'Foci', v: String(tot), s: 'per trace: ' + nf.join(', ') },
      { k: 'Screened peaks', v: String(scr), s: 'above threshold but near a brighter peak' },
      { k: 'Detection sphere', v: `${r.sphere.R} px`, s: `±${r.sphere.Rz} slices, ${r.sphere.voxels} voxels` },
    ];
    for (const c of list) {
      const d = document.createElement('div'); d.className = 'stat';
      d.innerHTML = '<div class="k"></div><div class="v"></div><div class="s"></div>';
      d.children[0].textContent = c.k; d.children[1].textContent = c.v; d.children[2].textContent = c.s; d.children[2].title = c.s;
      host.appendChild(d);
    }
  }

  // Max projection as an 8-bit image with the chosen contrast.
  function mipBytes(mode) {
    const { mip } = img, n = mip.length;
    let lo = 0, hi = 0;
    for (let i = 0; i < n; i++) if (mip[i] > hi) hi = mip[i];
    const out = new Uint8ClampedArray(n);
    if (mode === 'full') { // (im / max * 255).astype(uint8), as draw_paths()
      for (let i = 0; i < n; i++) out[i] = hi > 0 ? Math.floor(mip[i] / hi * 255) : 0;
      return out;
    }
    const step = Math.max(1, Math.floor(n / 200000)), sample = [];
    for (let i = 0; i < n; i += step) sample.push(mip[i]);
    sample.sort((a, b) => a - b);
    lo = sample[Math.floor(sample.length * 0.002)]; hi = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.9995))];
    if (!(hi > lo)) hi = lo + 1;
    for (let i = 0; i < n; i++) out[i] = (mip[i] - lo) / (hi - lo) * 255;
    return out;
  }
  function buildMip() {
    const { width: X, height: Y } = img.stack;
    const g = mipBytes($('#contrast').value);
    const c = document.createElement('canvas'); c.width = X; c.height = Y;
    const ctx = c.getContext('2d'), id = ctx.createImageData(X, Y);
    for (let i = 0; i < g.length; i++) { id.data[4 * i] = id.data[4 * i + 1] = id.data[4 * i + 2] = g[i]; id.data[4 * i + 3] = 255; }
    ctx.putImageData(id, 0, 0);
    mipCanvas = c;
  }

  function fitView() {
    if (!img) return;
    const wrap = $('#overlayWrap'), W = wrap.clientWidth, H = wrap.clientHeight;
    const { width: X, height: Y } = img.stack;
    view.scale = Math.min(W / X, H / Y) * 0.96;
    view.ox = (W - X * view.scale) / 2; view.oy = (H - Y * view.scale) / 2;
    drawOverlay();
  }
  const sx = (x) => view.ox + (x + 0.5) * view.scale, sy = (y) => view.oy + (y + 0.5) * view.scale;

  function drawOverlay() {
    const cv = $('#cvOverlay');
    const { ctx, w, h } = P.prep(cv);
    if (!img) return;
    const { width: X, height: Y } = img.stack;
    ctx.imageSmoothingEnabled = view.scale < 1;
    ctx.drawImage(mipCanvas, view.ox, view.oy, X * view.scale, Y * view.scale);
    if (!tr) return;
    const paths = tr.traces.paths;
    const dir = $('#chkDir').checked;
    ctx.lineJoin = 'round';
    paths.forEach((p, t) => {
      if (dir) {
        ctx.lineWidth = 2;
        for (let i = 1; i < p.length; i++) {
          const q = i / p.length;
          ctx.strokeStyle = `rgb(${Math.round(255 * q)},${Math.round(255 * (1 - q))},0)`;
          ctx.beginPath(); ctx.moveTo(sx(p[i - 1][0]), sy(p[i - 1][1])); ctx.lineTo(sx(p[i][0]), sy(p[i][1])); ctx.stroke();
        }
      } else {
        ctx.strokeStyle = colDisp(t); ctx.lineWidth = hover && hover.t === t ? 2.2 : 1.3;
        ctx.beginPath();
        p.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
        ctx.stroke();
      }
    });
    if (result) {
      // Screened peaks: grey line to the brighter peak that screened them
      ctx.strokeStyle = 'rgba(170,176,186,0.95)'; ctx.lineWidth = 2;
      result.screened.forEach((list, t) => list.forEach(rp => {
        const u = paths[t][rp.idx], v = paths[rp.screeningPeak[0]][rp.screeningPeak[1]];
        ctx.beginPath(); ctx.moveTo(sx(u[0]), sy(u[1])); ctx.lineTo(sx(v[0]), sy(v[1])); ctx.stroke();
      }));
      if ($('#chkPeaks').checked) {
        ctx.strokeStyle = 'rgba(230,232,236,0.8)'; ctx.lineWidth = 1.2;
        result.peaks.forEach((pk, t) => pk.forEach(i => { if (result.fociIdx[t].includes(i)) return; const u = paths[t][i]; ctx.beginPath(); ctx.arc(sx(u[0]), sy(u[1]), 5, 0, 2 * Math.PI); ctx.stroke(); }));
      }
      // Foci: crosses in the trace colour
      const arm = Math.max(5, Math.min(10, 3 * view.scale));
      result.fociIdx.forEach((idx, t) => idx.forEach(i => {
        const u = paths[t][i], x = sx(u[0]), y = sy(u[1]);
        for (const [lw, c] of [[4.5, 'rgba(0,0,0,0.75)'], [2.2, colDisp(t)]]) {
          ctx.strokeStyle = c; ctx.lineWidth = lw;
          ctx.beginPath(); ctx.moveTo(x - arm, y); ctx.lineTo(x + arm, y); ctx.moveTo(x, y - arm); ctx.lineTo(x, y + arm); ctx.stroke();
        }
      }));
    }
    if ($('#chkLabels').checked) {
      ctx.font = '700 12px Lato, "Segoe UI", sans-serif'; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
      paths.forEach((p, t) => {
        if (!p.length) return;
        const x = sx(p[0][0]) + 3, y = sy(p[0][1]) - 3;
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.strokeText(String(t + 1), x, y);
        ctx.fillStyle = colDisp(t); ctx.fillText(String(t + 1), x, y);
      });
    }
    if (hover) {
      const u = paths[hover.t][hover.i];
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(sx(u[0]), sy(u[1]), Math.max(7, (result ? result.sphere.R : 3) * view.scale), 0, 2 * Math.PI); ctx.stroke();
    }
  }

  function describePoint(t, i) {
    const u = tr.traces.paths[t][i];
    let s = `Trace ${t + 1} · point ${i + 1} of ${tr.traces.paths[t].length} · x ${u[0]}, y ${u[1]}, z ${u[2]}`;
    if (result) {
      s += ` · ${fmt(result.positions[t][i], 2)} µm along · intensity ${fmt(result.measured[t][i], 1)}`;
      const f = result.fociIdx[t].indexOf(i);
      if (f >= 0) s += ` · focus ${f + 1}`;
      else if (result.screened[t].some(r => r.idx === i)) s += ' · screened peak';
    }
    return s;
  }

  function setHover(hv) {
    const same = (hover && hv && hover.t === hv.t && hover.i === hv.i) || (!hover && !hv);
    if (same) return;
    const prev = hover;
    hover = hv;
    drawOverlay();
    if (result) {
      if (prev) drawTrace(prev.t);
      if (hv && (!prev || prev.t !== hv.t)) drawTrace(hv.t);
    }
    hoverInfo(hv ? describePoint(hv.t, hv.i) : '');
  }

  // Overlay interaction: zoom, pan, hover
  function overlayEvents() {
    const wrap = $('#overlayWrap');
    let drag = null;
    wrap.addEventListener('wheel', (e) => {
      if (!img) return;
      e.preventDefault();
      const r = wrap.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      const f = Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015));
      const ns = Math.min(64, Math.max(0.05, view.scale * f));
      view.ox = mx - (mx - view.ox) * ns / view.scale; view.oy = my - (my - view.oy) * ns / view.scale; view.scale = ns;
      drawOverlay();
    }, { passive: false });
    wrap.addEventListener('pointerdown', (e) => { if (!img) return; drag = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy }; wrap.setPointerCapture(e.pointerId); wrap.classList.add('panning'); });
    wrap.addEventListener('pointerup', () => { drag = null; wrap.classList.remove('panning'); });
    wrap.addEventListener('pointermove', (e) => {
      if (drag) { view.ox = drag.ox + e.clientX - drag.x; view.oy = drag.oy + e.clientY - drag.y; drawOverlay(); return; }
      if (!img || !tr) return;
      const r = wrap.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      let best = null, bd = 10 * 10;
      tr.traces.paths.forEach((p, t) => p.forEach(([x, y], i) => { const d = (sx(x) - mx) ** 2 + (sy(y) - my) ** 2; if (d < bd) { bd = d; best = { t, i }; } }));
      setHover(best);
    });
    wrap.addEventListener('pointerleave', () => setHover(null));
    wrap.addEventListener('dblclick', fitView);
  }

  // Per-trace intensity plots
  function renderTraces() {
    const host = $('#traces');
    host.innerHTML = '';
    $('#secTraces').hidden = !result;
    if (!result) return;
    result.paths.forEach((p, t) => {
      const d = document.createElement('div'); d.className = 'trace';
      const nf = result.fociIdx[t].length;
      d.innerHTML = `<div class="th"><span class="sw" style="background:${colDisp(t)}"></span><b>Trace ${t + 1}</b><span class="n">${nf} ${nf === 1 ? 'focus' : 'foci'} · ${fmt(result.positions[t][result.positions[t].length - 1], 2)} µm</span></div><canvas></canvas>`;
      const cv = d.querySelector('canvas');
      cv.dataset.t = t;
      cv.addEventListener('mousemove', (e) => {
        const f = cv._frame; if (!f) return;
        const r = cv.getBoundingClientRect(), mx = e.clientX - r.left;
        const pos = result.positions[t];
        let best = 0, bd = Infinity;
        for (let i = 0; i < pos.length; i++) { const dd = Math.abs(f.X(pos[i]) - mx); if (dd < bd) { bd = dd; best = i; } }
        setHover({ t, i: best });
      });
      cv.addEventListener('mouseleave', () => setHover(null));
      host.appendChild(d);
    });
    result.paths.forEach((_, t) => drawTrace(t));
  }

  function drawTrace(t) {
    const cv = document.querySelector(`#traces canvas[data-t="${t}"]`);
    if (!cv || !result) return;
    const { ctx, w, h } = P.prep(cv);
    const pos = result.positions[t], m = result.measured[t];
    let lo = Infinity, hi = -Infinity;
    for (const v of m) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const thr = result.thresholds[t];
    if (thr !== null && Number.isFinite(thr)) { lo = Math.min(lo, thr); hi = Math.max(hi, thr); }
    const pad = (hi - lo) * 0.08 || 1;
    const f = P.frame(ctx, w, h, { x: [0, pos[pos.length - 1] || 1], y: [lo - pad, hi + pad], xlabel: 'Distance from start (µm)', ylabel: 'Intensity', left: 54 });
    cv._frame = f;
    if (thr !== null && Number.isFinite(thr)) {
      ctx.setLineDash([3, 4]); ctx.strokeStyle = COL.coral; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(f.box.l, f.Y(thr)); ctx.lineTo(f.box.r, f.Y(thr)); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.strokeStyle = colDisp(t); ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < m.length; i++) { const x = f.X(pos[i]), y = f.Y(m[i]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }
    ctx.stroke();
    ctx.fillStyle = 'rgba(170,176,186,0.95)';
    for (const rp of result.screened[t]) { ctx.beginPath(); ctx.arc(f.X(pos[rp.idx]), f.Y(m[rp.idx]), 4, 0, 2 * Math.PI); ctx.fill(); }
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
    for (const i of result.fociIdx[t]) {
      const x = f.X(pos[i]), y = f.Y(m[i]), a = 5;
      ctx.beginPath(); ctx.moveTo(x - a, y - a); ctx.lineTo(x + a, y + a); ctx.moveTo(x + a, y - a); ctx.lineTo(x - a, y + a); ctx.stroke();
    }
    if (hover && hover.t === t) {
      const x = f.X(pos[hover.i]);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, f.box.t); ctx.lineTo(x, f.box.b); ctx.stroke();
      ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(x, f.Y(m[hover.i]), 3.5, 0, 2 * Math.PI); ctx.fill();
    }
  }

  // Results table
  function cellText(v, col) {
    if (v === undefined) return '';
    if (typeof v !== 'number') return String(v);
    if (/position|length|radius/.test(col)) return fmt(v, 3);
    if (/relative/.test(col)) return fmt(v, 4);
    if (/intensity/.test(col)) return fmt(v, 2);
    return String(v);
  }
  function renderTable() {
    $('#secTable').hidden = !result;
    if (!result) return;
    const t = $('#table');
    const cols = result.columns;
    t.innerHTML = '';
    const thead = document.createElement('thead'), tr0 = document.createElement('tr');
    for (const c of cols) { const th = document.createElement('th'); th.textContent = c; tr0.appendChild(th); }
    thead.appendChild(tr0); t.appendChild(thead);
    const tb = document.createElement('tbody');
    result.rows.forEach((r, i) => {
      const row = document.createElement('tr');
      row.addEventListener('mouseenter', () => setHover({ t: i, i: result.fociIdx[i][0] ?? 0 }));
      for (const c of cols) { const td = document.createElement('td'); td.textContent = cellText(r[c], c); row.appendChild(td); }
      tb.appendChild(row);
    });
    t.appendChild(tb);
    t.onmouseleave = () => setHover(null);
    $('#tableNote').textContent = `${result.rows.length} traces · CSV has full precision`;
  }

  function renderSession() {
    $('#secSession').hidden = !session.length;
    const t = $('#sessionTable');
    t.innerHTML = '<thead><tr><th>Cell ID</th><th>Traces</th><th>Foci</th><th>Foci per trace</th><th>Threshold</th><th>Processed</th><th></th></tr></thead>';
    const tb = document.createElement('tbody');
    session.forEach((e, k) => {
      const nf = e.result.fociIdx.map(f => f.length);
      const row = document.createElement('tr');
      const cells = [e.cellId || '(no ID)', e.result.paths.length, nf.reduce((a, b) => a + b, 0), nf.join(', '), `${e.result.config.peak_threshold} ${e.result.config.threshold_type}`, e.time.toLocaleTimeString()];
      for (const c of cells) { const td = document.createElement('td'); td.textContent = c; row.appendChild(td); }
      const td = document.createElement('td'); const b = document.createElement('button'); b.className = 'small'; b.textContent = 'Remove';
      b.onclick = () => { session.splice(k, 1); if (sessionEntry === e) sessionEntry = null; renderSession(); };
      td.appendChild(b); row.appendChild(td);
      tb.appendChild(row);
    });
    t.appendChild(tb);
  }

  // Point order along each trace (visualise_ordering), drawn at a reduced size for large images.
  function renderGallery() {
    $('#secGallery').hidden = !result;
    if (!result) return;
    const host = $('#gallery'); host.innerHTML = '';
    const { width: X, height: Y } = img.stack;
    const k = Math.min(1, 480 / Math.max(X, Y)), W = Math.max(1, Math.round(X * k)), H = Math.max(1, Math.round(Y * k));
    const wr = result.sphere.R;
    result.paths.forEach((p, t) => {
      const fig = document.createElement('figure');
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
      p.forEach(([x, y], n) => {
        const r = Math.floor(255 * n / p.length);
        ctx.fillStyle = `rgb(${r},${255 - r},0)`;
        ctx.fillRect((x - wr) * k, (y - wr) * k, Math.max(1, (2 * wr + 1) * k), Math.max(1, (2 * wr + 1) * k));
      });
      const cap = document.createElement('figcaption'); cap.textContent = `Trace ${t + 1}`;
      fig.appendChild(c); fig.appendChild(cap); host.appendChild(fig);
    });
  }

  // ── Downloads ──────────────────────────────────────────────────────────
  function download(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  const safe = (s) => (s || 'cell').replace(/[^\w.-]+/g, '_');

  function exportCsv() { download(`${safe(result.cellId)}_foci.csv`, new Blob([A.toCSV(result.rows, result.columns)], { type: 'text/csv' })); }
  function exportCsvAll() {
    const rows = session.flatMap(e => e.result.rows);
    download(`foci_${session.length}_cells.csv`, new Blob([A.toCSV(rows, A.columnsOf(rows))], { type: 'text/csv' }));
  }

  // Overlay at the image's own resolution, drawn like draw_paths() in analyse.py.
  function exportPng() {
    const { width: X, height: Y } = img.stack;
    const c = document.createElement('canvas'); c.width = X; c.height = Y;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mipCanvas, 0, 0);
    const rgb = (t) => `rgb(${colExact(t).join(',')})`;
    if (tr) {
      const paths = tr.traces.paths;
      ctx.lineWidth = 1;
      paths.forEach((p, t) => {
        ctx.strokeStyle = rgb(t); ctx.beginPath();
        p.forEach(([x, y], i) => (i ? ctx.lineTo(x + 0.5, y + 0.5) : ctx.moveTo(x + 0.5, y + 0.5)));
        ctx.stroke();
        ctx.fillStyle = rgb(t); ctx.font = '10px sans-serif'; ctx.textBaseline = 'top';
        ctx.fillText(String(t + 1), p[0][0], p[0][1]);
      });
      if (result) {
        ctx.strokeStyle = 'rgb(127,127,127)'; ctx.lineWidth = 2;
        result.screened.forEach((list, t) => list.forEach(rp => {
          const u = paths[t][rp.idx], v = paths[rp.screeningPeak[0]][rp.screeningPeak[1]];
          ctx.beginPath(); ctx.moveTo(u[0], u[1]); ctx.lineTo(v[0], v[1]); ctx.stroke();
        }));
        result.fociIdx.forEach((idx, t) => idx.forEach(i => {
          const [x, y] = paths[t][i];
          ctx.strokeStyle = rgb(t); ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x - 3, y); ctx.lineTo(x + 3, y); ctx.moveTo(x, y - 3); ctx.lineTo(x, y + 3); ctx.stroke();
        }));
      }
    }
    c.toBlob(b => download(`${safe($('#cellId').value || stem(img.name))}_overlay.png`, b), 'image/png');
  }

  // ── Wiring ─────────────────────────────────────────────────────────────
  function dropZone(box, input, loader) {
    input.addEventListener('change', async () => { if (input.files[0]) await loader(input.files[0]); input.value = ''; });
    box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', async (e) => { e.preventDefault(); e.stopPropagation(); box.classList.remove('over'); document.body.classList.remove('dragging'); const f = e.dataTransfer.files[0]; if (f) await loader(f); });
  }

  async function loadExample() {
    status('Loading example data…');
    try {
      const [a, b] = await Promise.all(['example/synthetic_HEI10.tif', 'example/synthetic_SNT_Data.traces'].map(u => fetch(u).then(r => { if (!r.ok) throw new Error(r.status + ' ' + u); return r.arrayBuffer(); })));
      await loadImage('synthetic_HEI10.tif', a);
      await loadTraces('synthetic_SNT_Data.traces', b);
      run(true);
    } catch (e) { status('Could not load the example: ' + e.message, 'err'); }
  }

  loadOpts();
  buildOptions();
  syncOpts();
  overlayEvents();
  dropZone($('#dropImage'), $('#fileImage'), (f) => f.arrayBuffer().then(b => loadImage(f.name, b)));
  dropZone($('#dropTraces'), $('#fileTraces'), (f) => f.arrayBuffer().then(b => loadTraces(f.name, b)));
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    const files = [...e.dataTransfer.files];
    files.sort((a, b) => (/\.tiff?$/i.test(b.name) ? 1 : 0) - (/\.tiff?$/i.test(a.name) ? 1 : 0));
    for (const f of files) await loadFile(f);
  });
  $('#channel').addEventListener('change', async (e) => { await readChannel(+e.target.value); invalidate(); status(`Using channel ${+e.target.value + 1}`); });
  $('#btnProcess').addEventListener('click', () => run(true));
  $('#cellId').addEventListener('input', () => { if (processed) scheduleRun(); });
  $('#btnExample').addEventListener('click', (e) => { e.preventDefault(); loadExample(); });
  $('#btnCsv').addEventListener('click', exportCsv);
  $('#btnCsvAll').addEventListener('click', exportCsvAll);
  $('#btnClearSession').addEventListener('click', () => { session.length = 0; sessionEntry = null; renderSession(); });
  $('#btnPng').addEventListener('click', exportPng);
  $('#contrast').addEventListener('change', () => { if (img) { buildMip(); drawOverlay(); } });
  for (const id of ['#chkLabels', '#chkDir']) $(id).addEventListener('change', drawOverlay);
  $('#chkPeaks').addEventListener('change', () => { $('#legPeaks').hidden = !$('#chkPeaks').checked; drawOverlay(); });
  $('#lnkAbout').addEventListener('click', (e) => { e.preventDefault(); $('#about').scrollIntoView({ behavior: 'smooth' }); });
  let rt = null;
  new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { drawOverlay(); if (result) result.paths.forEach((_, t) => drawTrace(t)); }, 60); }).observe($('#main'));
  renderCards();
  drawOverlay();
  // Canvas text uses the web fonts: redraw once they have loaded.
  if (document.fonts) document.fonts.ready.then(() => { drawOverlay(); if (result) result.paths.forEach((_, t) => drawTrace(t)); });
})();
