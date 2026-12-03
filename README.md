# FociMapper

**Use it in your browser: <https://morgangroup-jic.github.io/FociMapper/>**

FociMapper measures foci (e.g. HEI10) along chromosome axes traced with Fiji's SNT. Give it a 3D TIFF stack of the foci channel and the `SNT_Data.traces` file. For every trace it plots the mean intensity along the axis, calls foci, and gives their positions and intensities as a CSV.

This is the Morgan Group's fork of [jfozard/test_path_analysis](https://github.com/jfozard/test_path_analysis) (MeioQuant, by John Fozard), which runs as a Gradio app on [Hugging Face](https://huggingface.co/spaces/JFoz/test_path_analysis). The browser version in [`docs/`](docs/) is a JavaScript port of `path_analysis/analyse.py` and `path_analysis/data_preprocess.py`:

- **Same results:** it produces the same CSV columns and values as the Python code; see [Checking the port](#checking-the-port).
- **Runs locally:** everything runs on your own computer. There is nothing to install, and images are never uploaded.
- **Inputs:** 8/16/32-bit TIFF stacks (uncompressed, LZW, Deflate or PackBits), including multi-channel ImageJ hyperstacks, where you choose the channel. Traces can be gzipped or plain XML.
- **Extras:**
  - zoomable overlay with auto contrast
  - hover links each point on the overlay to its intensity plot
  - per-trace intensity plots
  - the Cell ID is filled in from the file name
  - all cells processed in a session are collected into one combined CSV

The page is published with GitHub Pages from the `docs/` folder. The original Python app is unchanged; its instructions follow below.

### Checking the port

`webtests/` holds the check used during development:

```
python webtests/make_synthetic.py /tmp/fm          # synthetic stack + SNT traces
python webtests/run_python.py /tmp/fm /tmp/fm_out  # original Python analysis, 5 option sets
node webtests/run_js.mjs /tmp/fm /tmp/fm_out        # browser code in Node; compares the CSVs
```

The five option sets cover per-trace and per-cell thresholds, corrected and uncorrected positions, and other sphere sizes and screening distances. Four give byte-identical CSVs and the fifth differs only in the 16th significant digit. All TIFF variants (uncompressed, LZW, Deflate, 2-channel ImageJ) decode to identical pixels.

---

# Gradio tool for quantifying foci on meiotic chromosomes (original README)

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
docker build -t meioquant .
```

Run
```
docker run -dp 127.0.0.1:7860:7860 meioquant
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
