// Small canvas plotting helpers in the SynaptoSnap palette.
(function (root) {
  'use strict';

  const COL = {
    bg: '#101216', panel: '#181b21', well: '#13161b', line: '#2a2f38', grid: 'rgba(255,255,255,0.05)',
    text: '#e6e8ec', muted: '#8d95a3', accent: '#6982a7', accent2: '#6982a7', teal: '#77c3b9', gold: '#debb1d', coral: '#ec585b', sage: '#70a585', grey: '#4d555b', ri: '#b9c6d3',
  };
  const FONT = '11px Lato, "Segoe UI", system-ui, -apple-system, sans-serif';

  // Size the backing store to the element and the device pixel ratio; returns a cleared context in CSS pixels.
  function prep(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const W = Math.max(1, Math.round(w * dpr)), Hh = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== W || canvas.height !== Hh) { canvas.width = W; canvas.height = Hh; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = FONT;
    return { ctx, w, h };
  }

  function niceStep(range, n) {
    const raw = range / Math.max(1, n);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / mag;
    return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  }
  function ticks(min, max, n) {
    if (!(max > min)) return [min];
    const s = niceStep(max - min, n);
    const out = [];
    for (let v = Math.ceil(min / s - 1e-9) * s; v <= max + s * 1e-9; v += s) out.push(+v.toFixed(10));
    return out;
  }
  function logTicks(min, max) {
    const out = [];
    for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) {
      const v = Math.pow(10, e);
      if (v >= min * 0.999 && v <= max * 1.001) out.push(v);
    }
    return out;
  }
  // Tick labels: thousands written out ("12,000"), exponents only for very large or tiny values.
  // (Exponents with no decimals made neighbouring ticks such as 10,000 and 12,000 both read "1e4".)
  function fmt(v) {
    if (v === 0) return '0';
    const a = Math.abs(v);
    if (a >= 1e7 || a < 1e-3) return v.toExponential(1).replace('e+', 'e').replace('.0e', 'e');
    if (a >= 1000) return Math.round(v).toLocaleString('en-GB');
    return String(+v.toPrecision(3));
  }

  // Axes, grid and labels. o: { x:[min,max], y:[min,max], ylog, yflip, xlabel, ylabel,
  // xticks, yticks, xfmt, yfmt, xmap/xinv (optional non-linear x scale) }.
  // Returns { X, Y, box } mapping data to canvas coordinates.
  function frame(ctx, w, h, o) {
    const box = { l: o.left ?? 50, r: w - 10, t: 8, b: h - 32 };
    const xmap = o.xmap || (v => v), ymap = o.ylog ? Math.log10 : (o.ymap || (v => v));
    const x0 = xmap(o.x[0]), x1 = xmap(o.x[1]), y0 = ymap(o.y[0]), y1 = ymap(o.y[1]);
    const X = v => box.l + (xmap(v) - x0) / (x1 - x0 || 1) * (box.r - box.l);
    const Y = o.yflip
      ? v => box.t + (ymap(v) - y0) / (y1 - y0 || 1) * (box.b - box.t)
      : v => box.b - (ymap(v) - y0) / (y1 - y0 || 1) * (box.b - box.t);

    const xt = o.xticks || ticks(o.x[0], o.x[1], Math.max(2, Math.floor((box.r - box.l) / 70)));
    const yt = o.yticks || (o.ylog ? logTicks(o.y[0], o.y[1]) : ticks(o.y[0], o.y[1], Math.max(2, Math.floor((box.b - box.t) / 36))));
    const xf = o.xfmt || fmt, yf = o.yfmt || fmt;
    // Widen the left margin to fit the y labels, so they never run into the axis title
    ctx.font = FONT;
    const need = Math.ceil(Math.max(0, ...yt.map(v => ctx.measureText(yf(v)).width))) + 26;
    if (need > box.l) box.l = need;

    ctx.lineWidth = 1;
    ctx.strokeStyle = COL.grid;
    ctx.beginPath();
    for (const v of yt) { const y = Math.round(Y(v)) + 0.5; ctx.moveTo(box.l, y); ctx.lineTo(box.r, y); }
    ctx.stroke();

    ctx.fillStyle = COL.muted;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const v of yt) ctx.fillText(yf(v), box.l - 6, Y(v));
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const v of xt) { const x = X(v); if (x >= box.l - 1 && x <= box.r + 1) ctx.fillText(xf(v), x, box.b + 5); }

    ctx.strokeStyle = COL.line;
    ctx.beginPath();
    ctx.moveTo(box.l + 0.5, box.t); ctx.lineTo(box.l + 0.5, box.b + 0.5); ctx.lineTo(box.r, box.b + 0.5);
    ctx.stroke();

    if (o.xlabel) { ctx.textBaseline = 'bottom'; ctx.fillText(o.xlabel, (box.l + box.r) / 2, h - 1); }
    if (o.ylabel) {
      ctx.save(); ctx.translate(11, (box.t + box.b) / 2); ctx.rotate(-Math.PI / 2);
      ctx.textBaseline = 'middle'; ctx.fillText(o.ylabel, 0, 0); ctx.restore();
    }
    return { X, Y, box };
  }

  // Bar chart. bars: [{ x0, x1, y }]; o as for frame plus color.
  function bars(canvas, list, o) {
    const { ctx, w, h } = prep(canvas);
    const ymax = Math.max(o.ymin || 0, ...list.map(b => b.y)) * 1.1 || 1;
    const f = frame(ctx, w, h, Object.assign({ y: [0, ymax] }, o));
    ctx.fillStyle = o.color || COL.accent;
    for (const b of list) {
      const xa = f.X(b.x0), xb = f.X(b.x1), y = f.Y(b.y);
      const gap = Math.min(2, (xb - xa) * 0.15);
      ctx.fillRect(xa + gap / 2, y, Math.max(1, xb - xa - gap), f.box.b - y);
    }
    return f;
  }

  function message(canvas, text) {
    const { ctx, w, h } = prep(canvas);
    ctx.fillStyle = COL.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2);
  }

  root.Plot = { COL, prep, frame, bars, ticks, fmt, message };
})(self);
