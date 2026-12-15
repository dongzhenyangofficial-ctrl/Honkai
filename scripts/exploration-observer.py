#!/usr/bin/env python3
"""Read-only file-fed image observer. Never connects to a game or sends input."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

from PIL import Image


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def atomic_text(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(value)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def atomic_json(path, value):
    atomic_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def numbers(text, count):
    try:
        result = [int(item) for item in text.split(",")]
    except ValueError as error:
        raise ValueError("coordinates must be comma-separated integers") from error
    if len(result) != count:
        raise ValueError(f"expected {count} integers")
    return result


def validate_size(size):
    if not isinstance(size, list) or len(size) != 2 or any(type(n) is not int or n <= 0 or n > 16384 for n in size):
        raise ValueError("image_size must contain two positive integers <= 16384")
    return size


def validate_roi(roi, size, label):
    if not isinstance(roi, list) or len(roi) != 4 or any(type(n) is not int for n in roi):
        raise ValueError(f"{label}: expected integer [x,y,width,height]")
    x, y, width, height = roi
    if min(x, y) < 0 or min(width, height) <= 0 or x + width > size[0] or y + height > size[1]:
        raise ValueError(f"{label}: ROI outside calibrated image_size")
    return roi


def validate_calibration(config):
    if not isinstance(config, dict):
        raise ValueError("calibration must be a JSON object")
    if config.get("schema_version") != 1:
        raise ValueError("calibration schema_version must be 1")
    size = validate_size(config.get("image_size"))
    for label in ("world", "minimap"):
        validate_roi(config.get(label), size, label)
    return config


def calibrate(output, size=None, world=None, minimap=None, config_path=None):
    config = read_json(config_path) if config_path else {
        "schema_version": 1, "image_size": size, "world": world, "minimap": minimap,
    }
    validate_calibration(config)
    config = {key: config[key] for key in ("schema_version", "image_size", "world", "minimap")}
    config["calibrated_at"] = now()
    config["invalidated_at"] = None
    config["invalidated_reason"] = None
    atomic_json(Path(output) / "calibration.json", config)
    return config


def validate_source(source):
    if not isinstance(source, dict):
        raise ValueError("sidecar must be a JSON object")
    if source.get("schema_version") != 1:
        raise ValueError("sidecar schema_version must be 1")
    frame_id = source.get("frame_id")
    if not isinstance(frame_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", frame_id):
        raise ValueError("frame_id must contain 1-100 letters, digits, underscore or hyphen")
    image_name = source.get("image")
    if image_name not in (frame_id + ".png", frame_id + ".jpg", frame_id + ".jpeg"):
        raise ValueError("sidecar image must be frame_id + .png/.jpg/.jpeg (no path)")
    mode = source.get("source_mode", "history")
    if mode not in ("history", "observed"):
        raise ValueError("source_mode must be history or observed")
    capture_time = source.get("capture_time")
    if capture_time is not None:
        if not isinstance(capture_time, str):
            raise ValueError("capture_time must be ISO8601 with timezone or null")
        try:
            parsed = datetime.fromisoformat(capture_time.replace("Z", "+00:00"))
        except ValueError as error:
            raise ValueError("capture_time must be ISO8601 with timezone") from error
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            raise ValueError("capture_time must include timezone")
        if parsed.timestamp() > time.time() + 5:
            raise ValueError("capture_time is in the future")
    session_label = source.get("session_label")
    if session_label is not None and (not isinstance(session_label, str) or not session_label.strip() or len(session_label) > 300):
        raise ValueError("session_label must be nonempty text <=300 characters")
    if mode == "observed" and (capture_time is None or not session_label):
        raise ValueError("observed frames require capture_time and session_label from capture caller")
    scene = source.get("scene_mode", "unknown")
    if scene not in ("world", "map", "menu", "dialogue", "battle", "puzzle", "unknown"):
        raise ValueError("invalid scene_mode")
    result = {"schema_version": 1, "frame_id": frame_id, "image": image_name,
              "source_mode": mode, "capture_time": capture_time, "session_label": session_label,
              "scene_mode": scene}
    for field in ("capture_started_at", "capture_time_basis", "tab_id"):
        value = source.get(field)
        if value is not None and (not isinstance(value, str) or len(value) > 500):
            raise ValueError(f"{field} must be text <=500 characters")
        result[field] = value
    return result


def tracker_url(value):
    if not value:
        return None
    if urlparse(value).scheme not in ("http", "https", "file"):
        raise ValueError("tracker-url must be an http, https or file URL")
    return value


def update(input_path, output, source, tracker=None):
    source = validate_source(source)
    if Path(input_path).name != source["image"]:
        raise ValueError("input PNG filename must match sidecar image")
    tracker_url(tracker)
    output = Path(output).resolve()
    config = validate_calibration(read_json(output / "calibration.json"))
    input_bytes = Path(input_path).read_bytes()
    with Image.open(io.BytesIO(input_bytes)) as opened:
        if opened.format not in ("PNG", "JPEG"):
            raise ValueError("input must contain PNG or JPEG image bytes")
        input_format = opened.format
        opened.load()
        validate_size(list(opened.size))
        picture = opened.convert("RGB")
    actual_size = list(picture.size)
    old = read_json(output / "state.json") if (output / "state.json").exists() else {}
    # A viewport change latches invalidation even if the following frame returns to the old size.
    if actual_size != config["image_size"] and not config.get("invalidated_at"):
        config["invalidated_at"] = now()
        config["invalidated_reason"] = f"resolution changed: calibrated {config['image_size']}, received {actual_size}; explicit recalibration required"
        atomic_json(output / "calibration.json", config)
    valid = not config.get("invalidated_at") and actual_size == config["image_size"]
    crops_available = valid and source["scene_mode"] == "world"
    fingerprint = hashlib.sha256(input_bytes).hexdigest()
    pixel_fingerprint = hashlib.sha256(picture.tobytes()).hexdigest()
    directory_name = f"{time.time_ns()}-{source['frame_id']}"
    frame_dir = output / "frames" / directory_name
    frame_dir.mkdir(parents=True, exist_ok=False)
    files = {}
    original_name = "original.jpg" if input_format == "JPEG" else "original.png"
    (frame_dir / original_name).write_bytes(input_bytes)
    files["original"] = f"frames/{directory_name}/{original_name}"
    if crops_available:
        for label in ("world", "minimap"):
            x, y, width, height = config[label]
            picture.crop((x, y, x + width, y + height)).save(frame_dir / (label + ".png"))
            files[label] = f"frames/{directory_name}/{label}.png"
    current = {**source, "processed_at": now(), "image_size": actual_size,
               "input_sha256": fingerprint, "input_format": input_format, "pixel_sha256": pixel_fingerprint, "files": files,
               "matches_previous_pixels": bool(old.get("current") and old["current"].get("image_size") == actual_size and old["current"].get("pixel_sha256") == pixel_fingerprint),
               "calibration": {**config, "valid": valid},
               "crops_available": crops_available,
               "crop_pause_reason": None if crops_available else (config.get("invalidated_reason") or "scene is not confirmed world; minimap/world cropping paused"),
               "capture_time_authority": "caller-supplied; not independently verified"}
    atomic_json(frame_dir / "metadata.json", current)
    state = {"schema_version": 1, "updated_at": now(), "output_dir": output.as_posix(),
             "current": current, "previous": old.get("current"),
             "tracker_url": tracker_url(tracker) if tracker is not None else old.get("tracker_url"),
             "mode": "read-only file feed; no automatic capture or game input"}
    atomic_text(output / "index.html", HTML)
    # Publish last: paths refer to immutable complete images before the reader sees state.
    atomic_json(output / "state.json", state)
    return state


def process_feed(feed, output, tracker=None):
    feed = Path(feed).resolve()
    feed.mkdir(parents=True, exist_ok=True)
    output = Path(output).resolve()
    journal_path = output / "feed-journal.json"
    journal = read_json(journal_path) if journal_path.exists() else {"processed": {}, "errors": {}}
    count = 0
    for sidecar in sorted(feed.glob("*.json")):
        signature = hashlib.sha256(sidecar.read_bytes()).hexdigest()
        if sidecar.name in journal["processed"] or journal["errors"].get(sidecar.name, {}).get("signature") == signature:
            continue
        try:
            if not sidecar.resolve().is_relative_to(feed):
                raise ValueError("sidecar escapes feed directory")
            source = validate_source(read_json(sidecar))
            if sidecar.stem != source["frame_id"]:
                raise ValueError("sidecar filename must match frame_id")
            image_path = feed / source["image"]
            if not image_path.resolve().is_relative_to(feed):
                raise ValueError("image escapes feed directory")
            if not image_path.is_file():
                # A producer may not yet have published the image; retry on the next poll.
                continue
            update(image_path, output, source, tracker)
            journal["processed"][sidecar.name] = {"signature": signature, "processed_at": now()}
            journal["errors"].pop(sidecar.name, None)
            count += 1
            print(f"processed {source['frame_id']}", flush=True)
        except (ValueError, OSError, KeyError) as error:
            journal["errors"][sidecar.name] = {"signature": signature, "error": str(error), "at": now()}
            print(f"rejected {sidecar.name}: {error}", flush=True)
        atomic_json(journal_path, journal)
    return count


HTML = r'''<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>探索截图观察台</title><style>
*{box-sizing:border-box}body{margin:0;background:#0e1420;color:#e8eef8;font:15px system-ui,sans-serif}main{max-width:1600px;margin:auto;padding:20px}h1{font-size:24px;margin:0 0 8px}h2{font-size:17px;margin:0 0 10px}p{line-height:1.5}.muted{color:#aab8cb}a{color:#91c6ff}#status{padding:12px;background:#283853;border-radius:8px;white-space:pre-wrap;margin:14px 0}.warn{background:#62431d!important}.grid{display:grid;grid-template-columns:minmax(0,3fr) minmax(260px,1fr);gap:16px}.card{padding:14px;border:1px solid #33435a;border-radius:10px;background:#172131;min-width:0}.world{width:100%;height:auto;display:block}.minimaps{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:16px}.mini{width:100%;image-rendering:auto;min-height:100px;object-fit:contain;background:#0a101b}.hidden{display:none}label{display:block;margin:8px 0}input{max-width:100%;width:220px;background:#0b1422;color:#fff;border:1px solid #55667c;border-radius:4px;padding:7px}button{background:#315888;color:#fff;border:0;border-radius:5px;padding:9px;margin:6px 8px 6px 0;cursor:pointer}canvas{max-width:100%;height:auto;border:1px solid #778da9}code{overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}.stamp{font-size:12px;white-space:pre-wrap}.badge{color:#ffcf80}@media(max-width:850px){.grid{grid-template-columns:1fr}}
</style><main><h1>探索截图观察台</h1><div class="muted">只读文件刷新 · 同帧世界 / 小地图 · 不产生游戏输入 · 不推测位置</div>
<div id="status">等待 state.json…</div><div><a id="tracker" class="hidden" target="_blank" rel="noopener">打开现有探索账本 tracker.html</a><span id="trackerNote" class="muted"></span></div>
<div class="grid"><section class="card"><h2>当前帧 · 世界视图</h2><div id="worldWarning" class="badge"></div><img id="world" class="world" alt="当前世界裁剪"><p id="currentStamp" class="stamp"></p></section>
<section class="card"><h2>前后帧 · 放大小地图</h2><div class="minimaps"><div><p>前帧</p><img id="previousMini" class="mini" alt="前帧小地图"><p id="previousStamp" class="stamp"></p></div><div><p>当前帧</p><img id="currentMini" class="mini" alt="当前小地图"></div></div><label>过期阈值（秒）<input id="maxAge" type="number" min="1" max="3600" value="15"></label><p class="muted">按调用方采集时间判断。历史帧始终标为非现场；处理时间不能替代采集时间。</p></section></div>
<details class="card" style="margin-top:16px" open><summary>原图核对 / 手动 ROI 校准</summary><p class="muted">坐标基于原图像素，格式 x,y,width,height。修改只影响本地预览。导出 JSON 后由 CLI 显式应用；服务端只读。</p>
<label>世界 ROI <input id="worldROI" placeholder="x,y,width,height"></label><label>小地图 ROI <input id="miniROI" placeholder="x,y,width,height"></label><button id="preview">预览校准</button><button id="download">导出 calibration.json</button><p id="roiMessage"></p><canvas id="originalCanvas"></canvas><div class="minimaps"><canvas id="worldPreview"></canvas><canvas id="miniPreview"></canvas></div><p><a id="originalLink" target="_blank" rel="noopener">打开当前原图（保留真实格式）</a></p><p id="applyCommand" class="stamp"></p></details>
<details class="card" style="margin-top:16px"><summary>前帧世界 / 完整 metadata</summary><img id="previousWorld" class="world" alt="前帧世界视图"><a id="previousOriginal" target="_blank" rel="noopener">打开前帧原图</a><pre id="metadata"></pre></details></main>
<script>
let state=null,lastKey='',original=new Image(),editing=false,lastPollError='';
const el=id=>document.getElementById(id);
const stamp=f=>f?`ID: ${f.frame_id}\n采集: ${f.capture_time||'未知'}\n开始: ${f.capture_started_at||'未知'}\n时间依据: ${f.capture_time_basis||'未提供；非云端视频时间'}\n处理: ${f.processed_at}\n${f.source_mode==='history'?'历史截图 · 非现场':'调用方记录现场采集'} · ${f.session_label||'无会话说明'}\n界面: ${f.scene_mode} · tab: ${f.tab_id||'未提供'}\n尺寸: ${f.image_size.join(' × ')}`:'无前帧';
function setImage(id,path){el(id).classList.toggle('hidden',!path);if(path)el(id).src=path;else el(id).removeAttribute('src')}
function status(){if(!state)return;const f=state.current,age=f.capture_time?(Date.now()-Date.parse(f.capture_time))/1000:null,max=Number(el('maxAge').value)||15;
let lines=[f.source_mode==='history'?'历史截图 · 非现场':'调用方记录现场采集（工具未核验时间/会话）'];let warn=f.source_mode==='history';
if(age===null){lines.push('采集时间未知，无法判定新鲜度');warn=true}else{lines.push(`帧龄 ${Math.max(0,age).toFixed(1)} 秒`);if(age>max){lines.push(`已过期：超过 ${max} 秒；请等待新的文件帧`);warn=true}}
if(!f.calibration.valid){lines.push('校准失效：'+(f.calibration.invalidated_reason||'尺寸不匹配')+'；已停用裁剪');warn=true}
if(f.scene_mode!=='world'){lines.push('界面未确认为世界（'+f.scene_mode+'），暂停小地图 / 世界裁剪');warn=true}
if(f.matches_previous_pixels){lines.push('与前帧图像相同，未观察到画面变化；不能据此判断碰撞或位移');warn=true}
if(lastPollError){lines.push('刷新失败，画面保持旧帧：'+lastPollError);warn=true}
lines.push('文件 feed 刷新不等于连续实时视频；不验证移动结果、奖励或地图位置。');el('status').textContent=lines.join('\n');el('status').classList.toggle('warn',warn)}
function show(next){state=next;const f=state.current,p=state.previous,key=f.files.original;if(key!==lastKey){lastKey=key;setImage('world',f.files.world||f.files.original);setImage('currentMini',f.files.minimap);setImage('previousMini',p?.files.minimap);setImage('previousWorld',p?.files.world||p?.files.original);el('worldWarning').textContent=f.crops_available?'':'裁剪暂停，下方显示原图；'+f.crop_pause_reason;el('currentStamp').textContent=stamp(f);el('previousStamp').textContent=stamp(p);el('originalLink').href=f.files.original;el('previousOriginal').classList.toggle('hidden',!p);if(p)el('previousOriginal').href=p.files.original;original.onload=()=>{if(!editing){el('worldROI').value=f.calibration.world.join(',');el('miniROI').value=f.calibration.minimap.join(',')}preview()};original.src=f.files.original;el('metadata').textContent=JSON.stringify(state,null,2);el('tracker').classList.toggle('hidden',!state.tracker_url);if(state.tracker_url){el('tracker').href=state.tracker_url;el('trackerNote').textContent=state.tracker_url.startsWith('file:')?' 本地 file 链接可能被浏览器拦截；可在 Codex 中直接打开该文件。':''}el('applyCommand').textContent='应用导出配置：python scripts/exploration-observer.py calibrate --config "下载后的 calibration.json 路径" --output "'+state.output_dir+'"。应用后必须处理一张新帧。'}status()}
function roi(id){const value=el(id).value.split(',').map(s=>s.trim());if(value.length!==4||value.some(s=>!/^\d+$/.test(s)))throw Error('ROI 必须是四个非负整数');const r=value.map(Number),[x,y,w,h]=r;if(w<1||h<1||x+w>original.naturalWidth||y+h>original.naturalHeight)throw Error('ROI 超出原图或宽高为零');return r}
function drawCrop(id,r){const c=el(id),[x,y,w,h]=r;c.width=w;c.height=h;c.getContext('2d').drawImage(original,x,y,w,h,0,0,w,h)}
function preview(){if(!original.complete||!original.naturalWidth)return;const c=el('originalCanvas');c.width=original.naturalWidth;c.height=original.naturalHeight;const ctx=c.getContext('2d');ctx.drawImage(original,0,0);try{const w=roi('worldROI'),m=roi('miniROI');ctx.lineWidth=2;ctx.strokeStyle='#58d29c';ctx.strokeRect(...w);ctx.strokeStyle='#ffbd69';ctx.strokeRect(...m);drawCrop('worldPreview',w);drawCrop('miniPreview',m);el('roiMessage').textContent='绿色：世界；橙色：小地图。预览有效，尚未应用到 feed。'}catch(e){el('roiMessage').textContent=e.message}}
el('worldROI').oninput=el('miniROI').oninput=()=>{editing=true};el('preview').onclick=preview;el('maxAge').oninput=status;
el('download').onclick=()=>{try{const config={schema_version:1,image_size:[original.naturalWidth,original.naturalHeight],world:roi('worldROI'),minimap:roi('miniROI')};const url=URL.createObjectURL(new Blob([JSON.stringify(config,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='calibration.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}catch(e){el('roiMessage').textContent=e.message}};
async function poll(){try{const response=await fetch('state.json?t='+Date.now(),{cache:'no-store'});if(!response.ok)throw Error('HTTP '+response.status);const next=await response.json();lastPollError='';show(next)}catch(e){lastPollError=e.message;if(state)status();else el('status').textContent='读取失败：'+e.message+'。请使用 loopback 只读 server 打开观察台。'}finally{setTimeout(poll,1000)}}poll();setInterval(status,500);
</script></html>'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    calibration = commands.add_parser("calibrate", help="explicitly set pixel ROIs for a resolution")
    calibration.add_argument("--output", required=True)
    calibration.add_argument("--config")
    calibration.add_argument("--size")
    calibration.add_argument("--world")
    calibration.add_argument("--minimap")
    one = commands.add_parser("update", help="process one screenshot and publish current/previous")
    one.add_argument("--output", required=True)
    one.add_argument("--input", required=True, help="PNG/JPEG screenshot; actual format is decoded, not guessed from extension")
    one.add_argument("--sidecar", help="caller-supplied capture metadata; image must match input filename")
    one.add_argument("--frame-id", help="history mode ID when no sidecar; default input stem")
    one.add_argument("--scene-mode", default="unknown", choices=("world", "map", "menu", "dialogue", "battle", "puzzle", "unknown"), help="manual scene assertion for historical input without sidecar")
    one.add_argument("--tracker-url")
    watch = commands.add_parser("watch", help="consume ready JSON sidecars; no capture or game connection")
    watch.add_argument("--output", required=True)
    watch.add_argument("--feed", required=True)
    watch.add_argument("--poll-ms", type=int, default=500)
    watch.add_argument("--once", action="store_true", help="process pending files once and exit")
    watch.add_argument("--tracker-url")
    args = parser.parse_args()
    try:
        if args.command == "calibrate":
            if not args.config and not all((args.size, args.world, args.minimap)):
                raise ValueError("provide --config or all of --size, --world, --minimap")
            if args.config and any((args.size, args.world, args.minimap)):
                raise ValueError("--config cannot be mixed with ROI flags")
            result = calibrate(args.output, numbers(args.size, 2) if args.size else None,
                               numbers(args.world, 4) if args.world else None,
                               numbers(args.minimap, 4) if args.minimap else None, args.config)
            print(json.dumps(result, ensure_ascii=False))
        elif args.command == "update":
            frame_id = args.frame_id or Path(args.input).stem
            source = read_json(args.sidecar) if args.sidecar else {
                "schema_version": 1, "frame_id": frame_id, "image": Path(args.input).name,
                "source_mode": "history", "capture_time": None, "session_label": "historical file; capture time unknown",
                "scene_mode": args.scene_mode,
            }
            result = update(args.input, args.output, source, args.tracker_url)
            print(json.dumps({"current": result["current"]["frame_id"], "calibration_valid": result["current"]["calibration"]["valid"]}))
        else:
            if not 100 <= args.poll_ms <= 60000:
                raise ValueError("poll-ms must be 100..60000")
            tracker_url(args.tracker_url)
            validate_calibration(read_json(Path(args.output) / "calibration.json"))
            while True:
                process_feed(args.feed, args.output, args.tracker_url)
                if args.once:
                    break
                time.sleep(args.poll_ms / 1000)
    except (ValueError, OSError, KeyError) as error:
        parser.exit(2, f"error: {error}\n")
    except KeyboardInterrupt:
        print("observer stopped; no game session was opened or closed")


if __name__ == "__main__":
    main()
