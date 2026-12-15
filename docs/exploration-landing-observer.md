# 离线着陆几何观察器

`scripts/exploration-landing-observer.py` 读取已保存图片和人工 JSON 标注，输出标注 PNG 及 `report.json`。依赖 Python 3 与 Pillow；不连接浏览器、采集画面或发送游戏输入。用于 Q25/D10 等平台跳跃前后核对脚点、顶面与边缘，不能检测角色或证明精确碰撞体、真正支撑、跳跃余量恢复机制、机关或奖励完成。

```powershell
python scripts/exploration-landing-observer.py artifacts/exploration-landing/manual-demo.json --output artifacts/exploration-landing/manual-demo
python tests/exploration-landing-observer.py
```

标注以原始图片左上角为原点，x 向右、y 向下，单位原图像素。图像路径相对 JSON。每帧重新标注可见的同一平台顶边端点与角色脚点；不要沿用上一帧屏幕坐标。顶边必须有非零水平跨度。所选线只表示人工近似的可见顶边，存在厚度、透视或遮挡时不能将它当作真实支撑面。

```json
{
  "schema_version": 1,
  "frames": [{
    "image": "../chest-planarcadia/live-jump-double-landed.jpg",
    "image_size": [1440, 900],
    "capture_time": null,
    "capture_time_basis": "unknown",
    "session_id": "historical-Q25-D10",
    "view_id": "1440x900-original",
    "foot": {"point": [810, 616], "width_px": 18},
    "platform": {
      "id": "Q25-button-platform",
      "top": [[460, 616], [858, 616]],
      "bottom": [[450, 670], [868, 670]],
      "safe_inset_px": 8
    },
    "obstacles": [{
      "id": "floating-yellow-block-bottom",
      "kind": "platform_bottom",
      "boundary": [[640, 415], [685, 415]]
    }],
    "jump_remaining": null
  }]
}
```

`image_size` 是标注时原图尺寸，实际尺寸不一致会使本帧几何失效，必须重新标注。点及脚宽越界、NaN、无穷、零长度边界会拒绝执行。可在标注中添加 `expected_pixel_sha256`，使用首次报告的像素 hash 将标注绑定到图片；图片被同尺寸替换时几何也会失效。hash 是 RGB 解码像素及尺寸的 SHA-256，重编码相同像素不会变成新帧。工具不修改输入图片；输出路径与输入重合时拒绝写入。

`obstacles` 必须由调用方检查；显式空数组表示所检查画面没有需标注的邻近障碍。遗漏字段会阻止稳定着陆候选。`platform.bottom` 可选，供所选平台底面风险检查；其他可见顶/底面或障碍边界放在 `obstacles`。边界只是二维线段，脚宽也只是屏幕近似宽度。工具计算两者最短距离和阈值内的邻近风险，不推断碰撞、角色头部/身体空间或真实深度；未标注的障碍仍可能存在。

报告的 `gap_above_top_px` 大于零表示脚点在所选顶线之上，小于零表示在顶线之下。超出平台水平范围时该值属于顶线延伸上的参考值。`left_safe_margin_px` / `right_safe_margin_px` 是脚宽边缘距安全区边缘的余量，负数表示越界。安全区由顶边 x 范围向内缩 `safe_inset_px` 得到，不是物理安全保证。斜顶边检查脚宽两端的垂直差，避免只检查脚中心。

多帧判据使用最后 `min_frames` 帧，不跨越窗口内无效帧。默认至少 3 帧、采集跨度 0.2 秒、邻帧间隔最多 3 秒、顶面容差 4 像素、相对稳定容差 3 像素、安全缩进 4 像素、邻近边界风险 12 像素、平台跨度变化容差 3%。这些是初始观察参数，可在顶层 `settings` 中以同名字段调整；最少帧数不得小于 3。实际像素阈值应依据画质与人工标注误差校准，不将它们当跨场景的距离或动作常量。

`evidence.status` 只返回以下三种结果：

- `landed_candidate`：同会话、同视图、同平台语义 id 的至少 3 张不同像素图片；调用方提供可用且递增的采集时间；各帧脚宽均在安全区、贴近顶线且相对平台坐标稳定；没有已标注邻近边界风险。
- `airborne`：多帧的来源、时间与标注有效，最新脚宽位于目标平台水平安全区内，脚宽两端都明显高于目标顶线。这只是相对所选目标平台的屏幕几何提示；角色也可能站在未标注的另一个平台上。
- `unknown`：帧不足、重复像素、时间未知或间隔过大、标注缺失、边缘外、脚点低于顶线、相对位移、尺寸/投影变化等。不得把 `unknown` 当已着陆。

相机平移补偿来自同平台顶边与脚点的共同屏幕平移：相对 x 按平台跨度归一化，相对 y 使用脚点与顶线差。报告列出 `camera_translation_approx_px` 与 `foot_relative_delta_px`，仍需人工核对同平台认定。尺寸变化、平台跨度或顶线方向变化会阻止候选，归一化不会掩盖缩放。此方法不能验证相机旋转、视差或深度变化。

`capture_time` 只接受带时区 ISO8601 或 null；可用的 `capture_time_basis` 为 `caller_screenshot_completion` / `caller_capture_start`。必须来自实际截图调用记录，不能使用文件修改时间、整理时间或虚构的游戏视频时间。即使值有效，工具也无法证明图片实时；输出仅证明声明时间内的人工几何证据符合条件。

`jump_remaining` 可选，必须是人工读取的非负整数。完整、有效窗口中发生增加时输出 `increase_observed`，未增加时输出 `no_increase_observed`，缺失或来源不可用则为 `unknown`。增加不等于因着陆恢复，也不提升着陆判据；现场要另看落点支撑、余量显示与实际奖励。

历史演示文件只含一张已保存截图，顶边/脚点为人工近似，采集时间未知。结果应为 `unknown`；图片文件名中的 landed 不是验收证据。当前验证范围为离线合成测试与历史图片标注显示，尚未现场验收。后续唯一游戏操作方可先保存新帧、按原尺寸标注并核对多帧候选，再用实际游戏反馈确认稳定着陆、余量恢复、机关和领取。
