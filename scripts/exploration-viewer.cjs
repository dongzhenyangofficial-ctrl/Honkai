#!/usr/bin/env node
'use strict';
// HTTP reads only; no browser automation, game connection, or write endpoint.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

function createViewer(output) {
  const root = fs.realpathSync(output);
  return http.createServer((request, response) => {
    const fail = (status, message) => { response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }); response.end(message); };
    if (!['GET', 'HEAD'].includes(request.method)) return fail(405, 'Read-only server');
    let pathname;
    try {
      // Decode raw request path before URL normalization can erase traversal segments.
      pathname = decodeURIComponent((request.url || '/').split('?')[0]);
    } catch { return fail(400, 'Invalid path encoding'); }
    if (pathname.includes('\\') || pathname.includes('\0') || pathname.split('/').some(part => part === '..' || part === '.')) return fail(403, 'Path traversal rejected');
    if (pathname === '/') pathname = '/index.html';
    const relative = pathname.slice(1);
    // Keep feed, journals, unrelated files and executable source outside the HTTP surface.
    if (!/^(index\.html|state\.json|calibration\.json|frames\/[A-Za-z0-9_-]+\/(original\.(png|jpg)|world\.png|minimap\.png|metadata\.json))$/.test(relative)) return fail(403, 'File is not an observer output');
    let target;
    try { target = fs.realpathSync(path.join(root, relative)); } catch { return fail(404, 'Not found'); }
    const within = path.relative(root, target);
    if (within === '..' || within.startsWith('..' + path.sep) || path.isAbsolute(within)) return fail(403, 'Path escapes output directory');
    let stat;
    try { stat = fs.statSync(target); } catch { return fail(404, 'Not found'); }
    if (!stat.isFile()) return fail(403, 'Only regular files');
    const type = target.endsWith('.png') ? 'image/png' : target.endsWith('.jpg') ? 'image/jpeg' : target.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8';
    // Mutable metadata/HTML use one snapshot so an atomic replacement cannot
    // change the size between stat and stream open. Frame images are immutable.
    if (!target.endsWith('.png') && !target.endsWith('.jpg')) {
      let bytes;
      try { bytes = fs.readFileSync(target); } catch { return fail(404, 'Not found'); }
      response.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      return response.end(request.method === 'HEAD' ? undefined : bytes);
    }
    response.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    if (request.method === 'HEAD') return response.end();
    const stream = fs.createReadStream(target);
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const usage = 'node scripts/exploration-viewer.cjs --output <observer-dir> [--port 8766]';
  let output, port = 8766;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--output') output = args[++i];
    else if (args[i] === '--port') port = Number(args[++i]);
    else { console.error(usage); process.exit(2); }
  }
  if (!output || !Number.isInteger(port) || port < 0 || port > 65535) { console.error(usage); process.exit(2); }
  try {
    const server = createViewer(output);
    server.on('error', error => { console.error(error.message); process.exitCode = 1; });
    server.listen(port, '127.0.0.1', () => console.log(`Read-only observer: http://127.0.0.1:${server.address().port}/`));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { createViewer };
