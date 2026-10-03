"""Independent desktop-frame measurement for the offline screenshot reproducer."""
import json, os, sys, time
import cv2
import mss
import numpy as np

out, seconds = sys.argv[1], float(sys.argv[2])
os.makedirs(out, exist_ok=True)
rows = []
with mss.MSS() as capture:
    monitor = capture.monitors[1]
    print(json.dumps({'ready': True, 'monitor': monitor}), flush=True)
    end = time.perf_counter() + seconds
    baseline = None
    saved = 0
    while time.perf_counter() < end:
        at = time.time() * 1000
        frame = np.asarray(capture.grab(monitor))
        # Only inspect/save our bright-magenta test canvas, not other windows.
        sampled = frame[::4, ::4, :3]
        mask = (sampled[:, :, 0] > 170) & (sampled[:, :, 1] < 90) & (sampled[:, :, 2] > 170)
        y, x = np.where(mask)
        bounds = [int(x.min()*4), int(y.min()*4), int(x.max()*4), int(y.max()*4)] if len(x) else None
        rows.append({'at': at, 'pixels': len(x), 'bounds': bounds})
        if bounds and baseline is None:
            baseline = bounds
        if baseline and bounds and bounds != baseline and saved < 12:
            l,t,r,b = baseline
            cv2.imwrite(os.path.join(out, f'change-{saved}.png'), frame[t:b+4,l:r+4,:3])
            saved += 1
        time.sleep(0.002)
with open(os.path.join(out, 'display.json'), 'w') as f:
    json.dump(rows, f)
print(json.dumps({'frames': len(rows), 'saved': saved}), flush=True)
