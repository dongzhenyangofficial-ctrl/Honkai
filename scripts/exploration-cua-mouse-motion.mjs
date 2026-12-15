// For use only inside CUA REPL with the current tab's documented CDP capability.
// Never creates a connection, presses buttons/keys, injects page code or retries.
// from is a caller observation, not established or verified by this helper.
// Locked game camera control belongs to exploration-cua-camera.mjs.
export async function movePointer(cdp, { from, to, viewport, steps = 8 } = {}) {
  if (!cdp || typeof cdp.send !== 'function') throw new Error('Documented tab CDP capability required');
  if (!Array.isArray(viewport) || viewport.length !== 2 || !viewport.every(v => Number.isFinite(v) && v > 0)) throw new Error('viewport required');
  for (const p of [from, to]) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) || p.some((v, i) => v < 0 || v >= viewport[i])) throw new Error('point outside observed viewport');
  }
  if (!Number.isInteger(steps) || steps < 1 || steps > 16) throw new Error('steps must be 1..16');
  if (Math.hypot(to[0]-from[0], to[1]-from[1]) > 400) throw new Error('motion limited to 400 CSS pixels');
  // Freeze the validated request before the first await; callers may reuse arrays.
  from = [...from];to = [...to];viewport = [...viewport];
  const trace = { startedAt: new Date().toISOString(), from, to, viewport,steps, calls: [], status: 'running',
    coordinateSpace:'viewport-css-pixels',cameraAngleKnown:false,fromVerifiedByTool:false,
    evidenceLimit: 'Absolute mouseMoved input returned only; no Pointer Lock, relative movement, or game camera effect is verified' };
  for (let i = 1; i <= steps; i++) {
    const params = { type: 'mouseMoved', x: from[0] + (to[0]-from[0])*i/steps, y: from[1] + (to[1]-from[1])*i/steps, button: 'none', buttons: 0 };
    const call = { ...params, startedAt: new Date().toISOString() };
    trace.calls.push(call);
    try { await cdp.send('Input.dispatchMouseEvent', params); }
    catch (error) {
      call.error = String(error);trace.status = 'failed_no_retry';trace.finishedAt = new Date().toISOString();
      const failure = new Error(String(error?.message || error),{cause:error});
      failure.trace = structuredClone(trace);
      throw failure;
    }
    call.returnedAt = new Date().toISOString();
  }
  trace.finishedAt = new Date().toISOString();
  if (trace.status === 'running') trace.status = 'returned';
  return trace;
}
