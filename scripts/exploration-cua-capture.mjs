// Caller-bound, read-only CUA screenshot bridge. No connection or input.
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const scenes = new Set(['world', 'map', 'menu', 'dialogue', 'battle', 'puzzle', 'unknown']);
const phases = new Set(['standalone', 'before', 'during', 'after']);
const issuedFrames = new WeakSet();

// Only a still-held frame object issued in this runtime can authorize reuse.
// Re-reading old JSON or inventing capture timestamps is not a receipt.
export function assertCaptureReceipt(tab, frame, { sessionLabel, sceneMode } = {}) {
  if (!frame || !issuedFrames.has(frame)) throw new Error('Current runtime capture receipt required; serialized/history frames cannot authorize input');
  if (frame.metadata.tab_id !== String(tab.id) || frame.metadata.session_label !== sessionLabel
      || frame.metadata.scene_mode !== sceneMode) throw new Error('Capture receipt tab/session/declared scene mismatch');
  return frame;
}
export async function captureFrame(tab, {
  feedDir, sessionLabel, sceneMode = 'unknown', phase = 'standalone', intentLabel = null, previousFrame = null, actionContext = null,
} = {}) {
  if (!tab || typeof tab.getScreenshot !== 'function' || tab.id == null) throw new Error('A bound CUA screenshot tab is required');
  if (typeof feedDir !== 'string' || !feedDir.trim()) throw new Error('feedDir is required');
  if (typeof sessionLabel !== 'string' || !sessionLabel.trim() || sessionLabel.length > 300) throw new Error('sessionLabel is required (1..300 characters)');
  if (!scenes.has(sceneMode)) throw new Error('Invalid sceneMode');
  if (!phases.has(phase)) throw new Error('Invalid neutral capture phase');
  if (intentLabel != null && (typeof intentLabel !== 'string' || !intentLabel.trim() || intentLabel.length > 300)) throw new Error('intentLabel must be text (1..300 characters)');
  if (actionContext != null && (phase !== 'after' || !Number.isInteger(actionContext.stepIndex)
      || actionContext.stepIndex < 0 || !Number.isFinite(Date.parse(actionContext.inputReturnedAt))
      || !['key', 'click', 'release'].includes(actionContext.actionType)
      || !/^[a-f0-9]{64}$/.test(actionContext.beforeContentSha256))) throw new Error('Invalid after-action context');
  const prior = previousFrame?.metadata ?? previousFrame;
  if (prior && (prior.tab_id !== String(tab.id) || prior.session_label !== sessionLabel)) throw new Error('Previous frame tab/session mismatch');
  await mkdir(feedDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const captureStart = performance.now();
  const captured = await tab.getScreenshot({ emit: false });
  const captureEnd = performance.now();
  const receivedAt = new Date().toISOString();
  if (!(captured instanceof Uint8Array)) throw new Error('Screenshot must be byte data');
  const bytes = Buffer.from(captured);
  const frameId = `${receivedAt.replace(/[-:.]/g, '')}-${randomUUID()}`;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!png && !jpeg) throw new Error('Unsupported screenshot format; expected PNG or JPEG');
  const imageName = `${frameId}.${png ? 'png' : 'jpg'}`;
  const digest = createHash('sha256').update(bytes).digest('hex');
  const metadata = {
    schema_version: 1, frame_id: frameId, image: imageName,
    capture_time: receivedAt, capture_started_at: startedAt,
    capture_elapsed_ms: Math.round(captureEnd - captureStart),
    capture_time_basis: 'CUA screenshot returned; exact cloud video frame time unknown',
    source_mode: 'observed', source_authority: 'bytes from caller-supplied tab; account/session identity not independently verified',
    session_label: sessionLabel, session_label_authority: 'caller-declared, unverified by capture tool',
    // Keep schema-v1 routing for existing observers. This field is a declaration.
    scene_mode: sceneMode, scene_mode_authority: 'caller-declared, not image-classified',
    tab_id: String(tab.id), phase, intent_label: intentLabel,
    action_context: actionContext == null ? null : Object.freeze({ step_index: actionContext.stepIndex,
      input_returned_at: actionContext.inputReturnedAt, action_type: actionContext.actionType,
      before_content_sha256: actionContext.beforeContentSha256 }),
    label_authority: 'caller-declared intent; phase is neutral; no result claim',
    observation_result: 'unreviewed', verified_result: null,
    content_sha256: digest, screenshot_bytes: bytes.length,
    content_identity_basis: 'exact encoded screenshot bytes; not a cloud frame id or pixel/position comparison',
    previous_frame_id: prior?.frame_id ?? null,
    same_content_as_previous: prior?.content_sha256 ? prior.content_sha256 === digest : null,
    cloud_frame_freshness: 'unknown',
  };
  const imagePath = join(feedDir, imageName);
  const sidecarPath = join(feedDir, `${frameId}.json`);
  const persistStart = performance.now();
  await writeFile(`${imagePath}.tmp`, bytes);
  await rename(`${imagePath}.tmp`, imagePath);
  metadata.image_persist_elapsed_ms = Math.round(performance.now() - persistStart);
  // JSON remains the ready marker; never claim a fresh/unique cloud frame from a new file.
  await writeFile(`${sidecarPath}.tmp`, JSON.stringify(metadata, null, 2), 'utf8');
  await rename(`${sidecarPath}.tmp`, sidecarPath);
  const frame = Object.freeze({ frameId, imagePath, sidecarPath, metadata: Object.freeze(metadata) });
  issuedFrames.add(frame);
  return frame;
}

export async function captureBurst(tab, options, count = 3) {
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error('count must be 1..20');
  const frames = [];
  for (let index = 0; index < count; index++) {
    frames.push(await captureFrame(tab, { ...options, previousFrame: frames.at(-1) ?? options?.previousFrame }));
  }
  return frames;
}
