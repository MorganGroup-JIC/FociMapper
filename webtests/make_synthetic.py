"""Make a synthetic HEI10 stack and SNT traces for checking the FociMapper port against the Python code.

Usage: python make_synthetic.py OUTDIR
Writes HEI10.tif (uncompressed), HEI10_deflate.tif, HEI10_lzw.tif (needs imagecodecs),
HEI10_2ch.tif (ImageJ hyperstack, foci in channel 2) and SNT_Data.traces (gzipped XML).
"""
import gzip, math, sys
from pathlib import Path
import numpy as np
import tifffile

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(1)
Z, Y, X = 24, 220, 300
xy, zr = 0.0396825, 0.0909184

def curve(p0, p1, p2, p3, n=4000):
    t = np.linspace(0, 1, n)[:, None]
    return ((1-t)**3*p0 + 3*(1-t)**2*t*p1 + 3*(1-t)*t**2*p2 + t**3*p3)

axes = [
    curve(np.array([20, 30, 6.]), np.array([90, 10, 8.]), np.array([160, 80, 14.]), np.array([270, 40, 12.])),
    curve(np.array([15, 120, 10.]), np.array([80, 160, 12.]), np.array([150, 100, 9.]), np.array([285, 150, 15.])),
    curve(np.array([40, 205, 17.]), np.array([120, 190, 15.]), np.array([200, 215, 10.]), np.array([280, 190, 8.])),
    curve(np.array([1, 60, 4.]), np.array([40, 70, 5.]), np.array([60, 95, 6.]), np.array([110, 110, 7.])),   # starts at the image edge
    curve(np.array([150, 20, 12.]), np.array([158, 55, 13.]), np.array([175, 90, 14.]), np.array([190, 125, 16.])),  # passes near a focus on axis 1
]

def to_path(c):
    pts = [tuple(int(round(v)) for v in p) for p in c]
    path = [pts[0]]
    for p in pts[1:]:
        if p != path[-1]:
            path.append(p)
    return path

paths = [to_path(c) for c in axes]

zz, yy, xx = np.mgrid[0:Z, 0:Y, 0:X]
img = np.full((Z, Y, X), 100.0)
def blob(c, amp, sxy=2.2, sz=1.1):
    x, y, z = c
    x0, x1, y0, y1, z0, z1 = max(0, int(x)-10), min(X, int(x)+11), max(0, int(y)-10), min(Y, int(y)+11), max(0, int(z)-5), min(Z, int(z)+6)
    sub = (slice(z0, z1), slice(y0, y1), slice(x0, x1))
    img[sub] += amp*np.exp(-((xx[sub]-x)**2+(yy[sub]-y)**2)/(2*sxy**2) - (zz[sub]-z)**2/(2*sz**2))
# weak signal along each axis
for p in paths:
    for (x, y, z) in p[::3]:
        blob((x, y, z), 60, 1.5, 0.8)
# foci: (axis, fraction along axis, amplitude)
foci = [(0, 0.2, 3000), (0, 0.55, 4200), (0, 0.85, 900), (1, 0.12, 2500), (1, 0.6, 3800), (1, 0.33, 350),
        (2, 0.5, 5000), (2, 0.05, 2600), (3, 0.0, 2800), (3, 0.7, 1500), (4, 0.8, 600)]
for a, f, amp in foci:
    p = paths[a][int(f*(len(paths[a])-1))]
    blob(p, amp)
img += rng.normal(0, 12, img.shape)
img = np.clip(img, 0, 65535).astype(np.uint16)

meta = {'spacing': zr, 'unit': 'micron', 'axes': 'ZYX'}
res = (1/xy, 1/xy)
tifffile.imwrite(out/'HEI10.tif', img, imagej=True, resolution=res, metadata=meta)
tifffile.imwrite(out/'HEI10_deflate.tif', img, compression='zlib', predictor=True)
try:
    tifffile.imwrite(out/'HEI10_lzw.tif', img, compression='lzw', predictor=True)
except Exception as e:
    print('LZW not written:', e)
dapi = (img[::-1] // 3).astype(np.uint16)
tifffile.imwrite(out/'HEI10_2ch.tif', np.stack([dapi, img], axis=1), imagej=True, resolution=res, metadata={'spacing': zr, 'unit': 'micron', 'axes': 'ZCYX'})

def reallen(p):
    a = np.array(p, float) * np.array([xy, xy, zr])
    return float(np.sum(np.linalg.norm(np.diff(a, axis=0), axis=1)))

lines = ['<?xml version="1.0"?>', '<!DOCTYPE tracings [ ]>', '<tracings>',
         f'  <samplespacing x="{xy}" y="{xy}" z="{zr}" units="microns"/>',
         f'  <imagesize width="{X}" height="{Y}" depth="{Z}"/>']
for i, p in enumerate(paths):
    lines.append(f'  <path id="{i}" swctype="0" color="#00ff00" channel="1" frame="1" spines="false" reallength="{reallen(p)}" name="Path ({i})">')
    for (x, y, z) in p:
        lines.append(f'    <point x="{x}" y="{y}" z="{z}" xd="{x*xy}" yd="{y*xy}" zd="{z*zr}"/>')
    lines.append('  </path>')
lines.append('</tracings>')
with gzip.open(out/'SNT_Data.traces', 'wt') as f:
    f.write('\n'.join(lines) + '\n')
print('wrote', out, img.shape, [len(p) for p in paths])
