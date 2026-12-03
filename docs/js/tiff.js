/*
 * Minimal TIFF stack reader for FociMapper.
 *
 * Reads grayscale 8/16/32-bit integer and 32/64-bit float images, classic TIFF and BigTIFF,
 * either byte order, strips (not tiles), uncompressed / LZW / Deflate / PackBits, with or without
 * horizontal-differencing predictor. Understands ImageJ hyperstack metadata (channels, slices,
 * frames, spacing) so one channel can be picked from a multi-channel file.
 *
 * readTiff(arrayBuffer) -> { width, height, pages, dtype, imagej, resolution, readStack(opts) }
 * readStack({ channel, frame }) -> Promise<{ width, height, depth, data }> with data indexed [z][y][x].
 */
(function (root) {
  'use strict';

  const HOST_LE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
  const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8 };

  function readTiff(buf) {
    const dv = new DataView(buf);
    const bo = String.fromCharCode(dv.getUint8(0), dv.getUint8(1));
    if (bo !== 'II' && bo !== 'MM') throw new Error('Not a TIFF file');
    const le = bo === 'II';
    const magic = dv.getUint16(2, le);
    const big = magic === 43;
    if (magic !== 42 && !big) throw new Error('Not a TIFF file');
    const u16 = (o) => dv.getUint16(o, le), u32 = (o) => dv.getUint32(o, le);
    const u64 = (o) => { const lo = dv.getUint32(o + (le ? 0 : 4), le), hi = dv.getUint32(o + (le ? 4 : 0), le); return hi * 4294967296 + lo; };

    function readValues(type, count, off) {
      const out = [];
      for (let i = 0; i < count; i++) {
        const o = off + i * TYPE_SIZE[type];
        switch (type) {
          case 1: case 7: out.push(dv.getUint8(o)); break;
          case 2: out.push(dv.getUint8(o)); break;
          case 3: out.push(u16(o)); break;
          case 4: out.push(u32(o)); break;
          case 5: out.push(u32(o) / u32(o + 4)); break;
          case 6: out.push(dv.getInt8(o)); break;
          case 8: out.push(dv.getInt16(o, le)); break;
          case 9: out.push(dv.getInt32(o, le)); break;
          case 10: out.push(dv.getInt32(o, le) / dv.getInt32(o + 4, le)); break;
          case 11: out.push(dv.getFloat32(o, le)); break;
          case 12: out.push(dv.getFloat64(o, le)); break;
          case 16: case 18: out.push(u64(o)); break;
          case 17: out.push(u64(o)); break;
          default: out.push(0);
        }
      }
      if (type === 2) { let s = ''; for (const c of out) { if (!c) break; s += String.fromCharCode(c); } return s; }
      return out;
    }

    function readIFD(off) {
      const n = big ? u64(off) : u16(off);
      const entrySize = big ? 20 : 12, hdr = big ? 8 : 2, inline = big ? 8 : 4;
      const tags = {};
      for (let i = 0; i < n; i++) {
        const e = off + hdr + i * entrySize;
        const tag = u16(e), type = u16(e + 2), count = big ? u64(e + 4) : u32(e + 4);
        const size = (TYPE_SIZE[type] || 1) * count;
        const vo = size <= inline ? e + (big ? 12 : 8) : (big ? u64(e + 12) : u32(e + 8));
        if (!TYPE_SIZE[type]) continue;
        tags[tag] = readValues(type, count, vo);
      }
      const next = big ? u64(off + hdr + n * entrySize) : u32(off + hdr + n * entrySize);
      return { tags, next };
    }

    const ifds = [];
    let off = big ? u64(8) : u32(4);
    const seen = new Set();
    while (off && !seen.has(off) && off < buf.byteLength) {
      seen.add(off);
      const ifd = readIFD(off);
      ifds.push(ifd.tags);
      off = ifd.next;
    }
    if (!ifds.length) throw new Error('TIFF has no images');

    const first = ifds[0];
    const g = (t, tag, d) => (t[tag] !== undefined ? (Array.isArray(t[tag]) ? t[tag][0] : t[tag]) : d);
    const width = g(first, 256), height = g(first, 257);
    const bits = g(first, 258, 1), spp = g(first, 277, 1), fmt = g(first, 339, 1);
    if (spp !== 1) throw new Error(`Images with ${spp} samples per pixel (e.g. RGB) are not supported; save a single grayscale channel`);
    if (first[322] || first[324]) throw new Error('Tiled TIFFs are not supported; re-save the stack from Fiji/ImageJ');
    let dtype;
    if (fmt === 3) dtype = bits === 32 ? 'float32' : bits === 64 ? 'float64' : null;
    else if (fmt === 2) dtype = bits === 8 ? 'int8' : bits === 16 ? 'int16' : bits === 32 ? 'int32' : null;
    else dtype = bits === 8 ? 'uint8' : bits === 16 ? 'uint16' : bits === 32 ? 'uint32' : null;
    if (!dtype) throw new Error(`Unsupported pixel type: ${bits}-bit, sample format ${fmt}`);

    // ImageJ metadata
    const desc = typeof first[270] === 'string' ? first[270] : '';
    const ij = {};
    if (desc.startsWith('ImageJ=')) for (const line of desc.split('\n')) { const k = line.indexOf('='); if (k > 0) ij[line.slice(0, k)] = line.slice(k + 1); }
    const imagej = desc.startsWith('ImageJ=') ? {
      images: +ij.images || null, channels: +ij.channels || 1, slices: +ij.slices || null, frames: +ij.frames || 1,
      spacing: ij.spacing ? +ij.spacing : null, unit: ij.unit || null,
    } : null;
    // X resolution (pixels per unit)
    // Pixel size in µm, only when the unit is known: ImageJ's unit=micron, or ResolutionUnit = cm.
    let resolution = null;
    const ppu = g(first, 282, 0), resUnit = g(first, 296, 2);
    if (ppu > 0) {
      if (imagej && /^(micron|microns|µm|um)$/i.test(imagej.unit || '')) resolution = { xy: 1 / ppu, z: imagej.spacing || null, unit: 'micron' };
      else if (resUnit === 3) resolution = { xy: 1e4 / ppu, z: null, unit: 'micron' };
    }

    // Pages: every IFD with the same size as the first; or ImageJ contiguous data (>4 GB files).
    let pages = ifds.filter(t => g(t, 256) === width && g(t, 257) === height);
    let contiguous = null;
    if (imagej && imagej.images > 1 && pages.length === 1 && g(first, 259, 1) === 1) {
      const so = first[273], bytes = width * height * bits / 8;
      if (so && so[0] + bytes * imagej.images <= buf.byteLength) contiguous = { offset: so[0], count: imagej.images };
    }
    const nPages = contiguous ? contiguous.count : pages.length;
    if (imagej && !imagej.slices) imagej.slices = Math.floor(nPages / (imagej.channels * imagej.frames)) || 1;

    const bytesPer = bits / 8;
    const Typed = { uint8: Uint8Array, int8: Int8Array, uint16: Uint16Array, int16: Int16Array, uint32: Uint32Array, int32: Int32Array, float32: Float32Array, float64: Float64Array }[dtype];

    async function pageBytes(i) {
      if (contiguous) {
        const n = width * height * bytesPer;
        return new Uint8Array(buf, contiguous.offset + i * n, n);
      }
      const t = pages[i];
      const comp = g(t, 259, 1), pred = g(t, 317, 1);
      const offs = t[273], counts = t[279];
      const rps = g(t, 278, height);
      const rowBytes = width * bytesPer;
      const out = new Uint8Array(rowBytes * height);
      let pos = 0;
      for (let s = 0; s < offs.length; s++) {
        const raw = new Uint8Array(buf, offs[s], counts ? counts[s] : Math.min(buf.byteLength - offs[s], rowBytes * rps));
        let dec;
        if (comp === 1) dec = raw;
        else if (comp === 5) dec = lzw(raw, rowBytes * Math.min(rps, height - s * rps));
        else if (comp === 8 || comp === 32946) dec = await inflate(raw);
        else if (comp === 32773) dec = packbits(raw, rowBytes * Math.min(rps, height - s * rps));
        else throw new Error(`Unsupported TIFF compression (${comp}); re-save uncompressed, LZW or Deflate`);
        const n = Math.min(dec.length, out.length - pos);
        out.set(dec.subarray(0, n), pos);
        pos += n;
      }
      if (pred === 2) undoPredictor(out, width, height, bytesPer, le);
      else if (pred !== 1) throw new Error('Unsupported TIFF predictor ' + pred);
      return out;
    }

    function toTyped(bytes, target, at) {
      const n = width * height;
      if (bytesPer === 1) { for (let i = 0; i < n; i++) target[at + i] = dtype === 'int8' ? (bytes[i] << 24 >> 24) : bytes[i]; return; }
      if (le === HOST_LE) { new Uint8Array(target.buffer, target.byteOffset + at * bytesPer, n * bytesPer).set(bytes.subarray(0, n * bytesPer)); return; }
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const rd = { uint16: (o) => v.getUint16(o, le), int16: (o) => v.getInt16(o, le), uint32: (o) => v.getUint32(o, le), int32: (o) => v.getInt32(o, le), float32: (o) => v.getFloat32(o, le), float64: (o) => v.getFloat64(o, le) }[dtype];
      for (let i = 0; i < n; i++) target[at + i] = rd(i * bytesPer);
    }

    // channel / frame are 0-based; ImageJ stores planes in CZT order (channel fastest).
    async function readStack(opts = {}) {
      const C = imagej ? imagej.channels : 1, F = imagej ? imagej.frames : 1;
      const Z = imagej ? imagej.slices : nPages;
      const c = Math.min(opts.channel || 0, C - 1), f = Math.min(opts.frame || 0, F - 1);
      const idx = [];
      if (imagej && C * Z * F <= nPages) for (let z = 0; z < Z; z++) idx.push((f * Z + z) * C + c);
      else for (let i = 0; i < nPages; i++) idx.push(i);
      const data = new Typed(width * height * idx.length);
      for (let k = 0; k < idx.length; k++) {
        toTyped(await pageBytes(idx[k]), data, k * width * height);
        if (opts.onProgress) opts.onProgress((k + 1) / idx.length);
      }
      return { width, height, depth: idx.length, data, dtype };
    }

    return { width, height, pages: nPages, dtype, bits, imagej, resolution, readStack };
  }

  function undoPredictor(b, w, h, bpp, le) {
    if (bpp === 1) { for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) b[y * w + x] = (b[y * w + x] + b[y * w + x - 1]) & 255; return; }
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    for (let y = 0; y < h; y++) for (let x = 1; x < w; x++) {
      const o = (y * w + x) * bpp, p = o - bpp;
      if (bpp === 2) v.setUint16(o, (v.getUint16(o, le) + v.getUint16(p, le)) & 0xffff, le);
      else v.setUint32(o, (v.getUint32(o, le) + v.getUint32(p, le)) >>> 0, le);
    }
  }

  function lzw(src, expected) {
    const out = new Uint8Array(expected + 4096);
    let op = 0, bitPos = 0, codeLen = 9, next = 258, old = -1;
    const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), len = new Int32Array(4096);
    for (let i = 0; i < 256; i++) { prefix[i] = -1; suffix[i] = i; len[i] = 1; }
    const total = src.length * 8;
    const write = (code) => {
      const l = len[code];
      let p = op + l - 1, c = code;
      while (c >= 0) { if (p < out.length) out[p] = suffix[c]; p--; c = prefix[c]; }
      op += l;
    };
    const first = (code) => { let c = code; while (prefix[c] >= 0) c = prefix[c]; return suffix[c]; };
    while (bitPos + codeLen <= total) {
      let code = 0;
      for (let i = 0; i < codeLen; i++) { const bp = bitPos + i; code = (code << 1) | ((src[bp >> 3] >> (7 - (bp & 7))) & 1); }
      bitPos += codeLen;
      if (code === 257) break;
      if (code === 256) { codeLen = 9; next = 258; old = -1; continue; }
      if (old < 0) { write(code); old = code; continue; }
      if (code < next) {
        write(code);
        if (next < 4096) { prefix[next] = old; suffix[next] = first(code); len[next] = len[old] + 1; next++; }
      } else {
        const k = first(old);
        if (next < 4096) { prefix[next] = old; suffix[next] = k; len[next] = len[old] + 1; next++; }
        write(code);
      }
      old = code;
      if (next + 1 >= (1 << codeLen) && codeLen < 12) codeLen++;
      if (op >= expected) break;
    }
    return out.subarray(0, Math.min(op, expected));
  }

  function packbits(src, expected) {
    const out = new Uint8Array(expected);
    let i = 0, o = 0;
    while (i < src.length && o < expected) {
      const n = src[i] << 24 >> 24; i++;
      if (n >= 0) { for (let k = 0; k <= n && o < expected; k++) out[o++] = src[i++]; }
      else if (n !== -128) { const b = src[i++]; for (let k = 0; k < 1 - n && o < expected; k++) out[o++] = b; }
    }
    return out;
  }

  async function inflate(raw) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot read Deflate-compressed TIFFs');
    const ds = new DecompressionStream('deflate');
    const stream = new Blob([raw]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // Gunzip if the bytes start with the gzip magic number (SNT saves .traces gzipped).
  async function maybeGunzip(buf) {
    const b = new Uint8Array(buf);
    if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot read gzipped files');
    const stream = new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await new Response(stream).arrayBuffer();
  }

  const api = { readTiff, maybeGunzip };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FociTiff = api;
})(typeof self !== 'undefined' ? self : this);
