'use strict';

// Local, read-only input diagnostic. No game connection and no external assets.
// Usage: node scripts/camera-probe-server.cjs [port]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const portText = process.argv[2] || '8767';
if (process.argv.length > 3 || !/^\d+$/.test(portText)) {
  throw new Error('Usage: node scripts/camera-probe-server.cjs [port]');
}
const port = Number(portText);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Port must be an integer between 1 and 65535.');
}

const pagePath = path.resolve(__dirname, '../tests/fixtures/camera-pointer-lock.html');
const page = fs.readFileSync(pagePath);
const server = http.createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': '0' });
    response.end();
    return;
  }

  // Match the raw path against a fixed allowlist before any URL normalization.
  // Encoded paths, traversal, and every other file are intentionally unavailable.
  const requestPath = (request.url || '').split('?')[0];
  if (requestPath !== '/' && requestPath !== '/index.html') {
    response.writeHead(404, { 'Content-Length': '0' });
    response.end();
    return;
  }
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': page.length
  });
  response.end(request.method === 'HEAD' ? undefined : page);
});

server.on('error', error => {
  console.error('Camera probe server:', error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`Camera probe: http://127.0.0.1:${port}/ (GET/HEAD only; Ctrl+C to stop)`);
});
