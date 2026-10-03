const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');

class OcrClient {
  constructor(script='ocr.py') { this.script=script;this.pending = null; this.proc = null; }
  start() {
    if (this.proc) return;
    const bundled=this.script==='relic-vision.py'&&process.env.HONKAI_DEV==='1'?null:process.env.OCR_EXE;
    this.proc = spawn(bundled||process.env.PYTHON || 'python', bundled?(this.script==='relic-vision.py'?['--vision']:[]):['-u', path.resolve(__dirname, '../scripts',this.script)], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    this.proc.stderr.on('data', b => { stderr = (stderr + b.toString()).slice(-1500); });
    this.proc.on('error', error => this.pending?.reject(error));
    this.proc.on('exit', () => { this.pending?.reject(new Error('OCR_EXIT:' + stderr)); this.proc = null; });
    readline.createInterface({ input: this.proc.stdout }).on('line', line => {
      try { const result = JSON.parse(line); if (result.error) this.pending?.reject(new Error(result.error)); else this.pending?.resolve(result.items); }
      catch (error) { this.pending?.reject(error); }
    });
  }
  async read(file, options = {}) {
    if (this.pending) throw new Error('OCR_ALREADY_RUNNING');
    this.start();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.close(); reject(new Error('OCR_TIMEOUT')); }, 45000);
      const settle = fn => value => { clearTimeout(timer); this.pending = null; fn(value); };
      this.pending = { resolve: settle(resolve), reject: settle(reject) };
      this.proc.stdin.write(JSON.stringify({ ...options, path: file }) + '\n');
    });
  }
  close() { this.proc?.kill(); }
}
module.exports = { OcrClient };
