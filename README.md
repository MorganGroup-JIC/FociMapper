# FociMapper

**Open it in your browser: <https://morgangroup-jic.github.io/FociMapper/>**

FociMapper measures foci (e.g. HEI10) along chromosome axes traced in Fiji's SNT. Load a 3D TIFF stack of the foci channel and the matching SNT traces file. For every traced axis it plots the intensity along the axis, calls the foci, and gives their positions and intensities as a CSV.

Everything runs in your web browser, on your own computer: there is nothing to install, and your images are never uploaded.

![FociMapper analysing a full 3D-SIM HEI10 field, zoomed to one nucleus with five chromosome axes traced in SNT: input files and options on the left, summary cards, and the traces drawn over the maximum projection with each of the 7 foci marked](screenshots/overview.png)

*Screenshots show real data from the Morgan Group: a full 3D-SIM HEI10 field (2048 × 2048 pixels, 112 slices) with the five chromosome axes of one nucleus traced in SNT. The overlay is zoomed in on that nucleus.*

FociMapper was first written in Python by John Fozard ([jfozard/test_path_analysis](https://github.com/jfozard/test_path_analysis)). This browser version from the Morgan Group gives the same results as the Python code (see [Checking the port](#checking-the-port)).

## Quick start

1. Open **<https://morgangroup-jic.github.io/FociMapper/>** in Chrome, Edge, Firefox or Safari. To see what it does first, click **Try example data**, which loads a small synthetic cell.
2. Drag your **foci image stack** (`.tif`) and its **SNT traces file** (`.traces`) onto the page. You can also click the two boxes on the left to choose the files.
3. Check the **xy** and **z resolution** under Options. If the TIFF or traces file records a different voxel size, FociMapper offers it with a **Use** button.
4. Click **Process**.
5. Check the overlay and intensity plots, then click **Download CSV**.
6. For the next cell, load its image and traces and click **Process** again. Every cell you process is listed under **All cells this session**, and **Download combined CSV** saves them all in one file.

## Input files

<img src="screenshots/inputs.png" alt="The Cell, Files and Options panel after loading a stack and its traces, offering the voxel size found in the image metadata" width="320" align="right">

**Foci image stack.** A TIFF stack of the foci channel, as saved by Fiji/ImageJ:

- **Pixel types:** 8-, 16- or 32-bit grayscale.
- **Compression:** uncompressed, LZW, Deflate or PackBits.
- **Multi-channel files:** ImageJ hyperstacks are fine; a **Channel** menu appears so you can pick the foci channel.
- **Not supported:** RGB images and tiled TIFFs. Re-save from Fiji with *File › Save As › Tiff…*.

**SNT traces file.** The `SNT_Data.traces` file saved by Fiji's SNT, gzipped or plain XML. It must come from tracing the same image. FociMapper warns you if any trace points fall outside the image, or if the traces were made on an image of a different size.

**Cell ID.** Written to the first column of the CSV. It is filled in from the image file name; type over it to change it.

<br clear="right">

## Options

The defaults are the same as in the original Python version. When you change an option after processing, the results update straight away.

| Option | Default | What it does |
|---|---|---|
| Trace sphere radius | 0.1984125 µm | Intensity at each trace point is the mean inside a spheroid of this radius (in xy, stretched in z by the z/xy resolution ratio). The line below shows the size in pixels and slices. |
| Peak relative threshold | 0.4 | How bright a peak must be to count as a focus, as a fraction of the way from the trace's mean to its brightest peak (*per trace*) or to the brightest point in the cell (*per cell*). |
| xy resolution | 0.0396825 µm/px | Pixel size of the image. |
| z resolution | 0.0909184 µm/slice | Spacing between slices. |
| Threshold type | Per trace | *Per trace*: each axis is thresholded against its own brightest peak. *Per cell*: against the brightest point over all axes. |
| Screening distance | 10 voxels | A peak with a brighter peak (on any trace) closer than this is ignored. It is probably light from a focus on a neighbouring axis. |
| Correct foci positions | on | On: positions are the distance measured along the traced path. Off: point index scaled to the SNT trace length, as in output from older Python versions. |

## Reading the results

**Overlaid paths.** The traces are drawn on the maximum projection of the stack, numbered as in the CSV, and each focus is marked with a cross in its trace's colour. Where a peak was screened out by a brighter one nearby, a grey line joins the two.

- **Navigate:** scroll to zoom, drag to pan, double-click to fit.
- **Contrast:** *Auto contrast* stretches the display; *Full range* scales it the way the original Python version does.
- **Extra marks:** *Path direction* colours each trace from green (start) to red (end), and *All peaks* also circles peaks below the threshold.
- **Save PNG:** saves the overlay at the image's own resolution.

**Foci intensity traces.** One plot per trace: intensity against distance along the axis, with foci marked ✕, screened peaks ●, and the focus threshold as a dotted line.

**Hovering links the two.** Point at any position on a plot, or on a trace in the overlay, and the same point is ringed on the overlay. The status bar at the bottom shows its trace, position and intensity.

![Hovering over trace 2's focus rings it on the overlay and marks the same point on trace 2's intensity plot](screenshots/hover-link.png)

![The status bar while hovering: trace 2, point 754 of 1154, 31.70 µm along, intensity 24955.7, focus 1](screenshots/hover-status.png)

![Intensity plots for the five traces, with foci (✕), one screened peak (●) on trace 4, and each trace's threshold](screenshots/intensity-traces.png)

**Detected peak data.** One row per trace, the same columns as the Python version's CSV. The table scrolls sideways to show every focus; here it is scrolled to the foci columns:

![The results table scrolled to the foci columns: foci per trace, then each focus's position and absolute and relative intensity](screenshots/results-table.png)

| Column | Meaning |
|---|---|
| `Cell_ID` | The Cell ID from the left panel. |
| `Trace` | Trace number, as labelled on the overlay (1 = first path in the traces file). |
| `SNT_trace_length(um)` | Length of the path as recorded by SNT. |
| `Measured_trace_length(um)` | Length measured along the path's points using the xy and z resolution. |
| `Trace_median_intensity` | Median of the trace's intensity profile, used as its background. |
| `Detection_sphere_radius(um)`, `Screening_distance(voxels)`, `Foci_ID_threshold` | The options used. |
| `Trace_foci_number` | Number of foci on the trace. |
| `Foci_N_position(um)` | Distance of focus *N* from the start of the trace. |
| `Foci_N_absolute_intensity` | Mean intensity in the sphere at focus *N*. |
| `Foci_N_relative_intensity` | (absolute − trace median) ÷ the mean of that quantity over all foci in the cell. |

The on-screen table is rounded for reading; the CSV has full precision.

## How it works

1. **Measure.** At every point of every trace, take the mean intensity in a spheroid around it, using only voxels inside the image.
2. **Find peaks.** Normalise each trace's profile (mean 0, s.d. 1) and find peaks as `scipy.signal.find_peaks` does, at least 5 points apart and with a prominence of at least 0.5 s.d. The ends of a trace can be peaks.
3. **Screen.** Drop any peak that has a brighter peak, on any trace, within the screening distance.
4. **Call foci.** Keep the peaks above the threshold (per trace or per cell).
5. **Report.** Write positions, absolute intensities, and intensities relative to the trace median and the cell's other foci.

The same summary is under **How it works** in the app.

## Running it without the internet

Everything the page needs is in [`docs/`](docs/). To use it offline, download or clone this repository and serve that folder:

```
python3 -m http.server 8000 --directory docs
```

Then open <http://localhost:8000>. (Opening `docs/index.html` directly also works for your own files; only the example data needs the local server.)

## Code

- **The app:** [`docs/`](docs/), published with GitHub Pages.
  - `js/analysis.js`: the analysis, a JavaScript port of `path_analysis/analyse.py` and `path_analysis/data_preprocess.py`.
  - `js/tiff.js`: the TIFF reader.
  - `js/app.js`: the interface.
- **The original Python and Gradio app:** unchanged; see the original README below.

## Checking the port

`webtests/` holds the check used during development:

```
python webtests/make_synthetic.py /tmp/fm          # synthetic stack + SNT traces
python webtests/run_python.py /tmp/fm /tmp/fm_out  # original Python analysis, 5 option sets
node webtests/run_js.mjs /tmp/fm /tmp/fm_out        # browser code in Node; compares the CSVs
```

The five option sets cover per-trace and per-cell thresholds, corrected and uncorrected positions, and other sphere sizes and screening distances. Four give byte-identical CSVs and the fifth differs only in the 16th significant digit. All TIFF variants (uncompressed, LZW, Deflate, 2-channel ImageJ) decode to identical pixels.

---

# Gradio tool for quantifying foci on meiotic chromosomes (original README, for the Python version)

## Local Use (Python)

Install 
``` 
git clone https://github.com/jfozard/test_path_analysis
cd test_path_analysis
pip install -r requirements.txt
```

To run demo
``` python app.py ```

Browse to http://127.0.0.1:7860

## Local use (Docker container)

Docker container - create from Dockerfile

### On Linux

Clone the repository

```
git clone https://github.com/jfozard/test_path_analysis
cd test_path_analysis
```

Build
```
docker build -t focimapper .
```

Run
```
docker run -dp 127.0.0.1:7860:7860 focimapper
```

Browse to http://127.0.0.1:7860

Also on DockerHub

```
docker pull jfozard/meioquant
```

### On Windows

(TODO)

## Basic usage

![usage](https://github.com/jfozard/test_path_analysis/assets/4390954/3519b10f-041e-4fa1-b8b2-8a648fd66c9c)

Upload foci-containing stack (HEI10). Also upload axis traces extracted by SNT (SNT_Data.traces).
Set X-Y and Z resolutions appropriately in "Additional options"

Online demo at https://huggingface.co/spaces/JFoz/test_path_analysis
