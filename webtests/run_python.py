"""Run the original Python analysis (path_analysis) on test data with each config in configs.json.

Usage: python run_python.py DATADIR OUTDIR   (run from the repository root)
"""
import json, sys
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from path_analysis.analyse import analyse_paths

data, out = Path(sys.argv[1]), Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
configs = json.load(open(Path(__file__).with_name('configs.json')))
for name, cfg in configs.items():
    overlay, traces, fig, df = analyse_paths('Cell', str(data/'HEI10.tif'), str(data/'SNT_Data.traces'), cfg)
    df.to_csv(out/f'py_{name}.csv')
    overlay.save(out/f'py_{name}_overlay.png')
    print(name, 'foci per trace:', list(df['Trace_foci_number']))
