const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');

function executable() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN;
  if (process.platform !== 'win32') return 'codex';
  const global = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-Command codex).Source'], { encoding: 'utf8', windowsHide: true }).trim();
  const base = path.join(path.dirname(global), 'node_modules', '@openai');
  const candidates = [
    path.join(base, 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'),
    path.join(base, 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe'),
    path.join(base, 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe'),
    path.join(base, 'codex', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe'),
  ];
  return candidates.find(p => require('node:fs').existsSync(p)) || (() => { throw new Error('Set CODEX_BIN to the installed native codex executable.'); })();
}

class CodexAgent {
  constructor(directory, options = {}) { this.directory = directory; this.options = options; }
  async decide(request) {
    await fs.mkdir(this.directory, { recursive: true });
    const id = crypto.randomUUID();
    request = structuredClone(request);
    if (request.observation.screenshot) {
      const frozen = path.join(this.directory, id + '.png');
      await fs.copyFile(request.observation.screenshot, frozen);
      request.observation.screenshot = frozen;
    }
    const output = path.join(this.directory, id + '.decision.json');
    const prompt = await fs.readFile(this.options.prompt || path.join(root, 'prompts', 'recovery.md'), 'utf8');
    let schema = path.join(root, 'prompts', 'decision.schema.json');
    if (this.options.dynamicActions) {
      const contract = JSON.parse(await fs.readFile(schema, 'utf8'));
      contract.properties.action.enum = [...new Set([...request.allowedActions, 'wait', 'stop'])];
      schema = path.join(this.directory, id + '.schema.json');
      await fs.writeFile(schema, JSON.stringify(contract));
    }
    const input = prompt + '\n\nWORKFLOW INPUT:\n' + JSON.stringify(request);
    await fs.writeFile(path.join(this.directory, id + '.request.json'), JSON.stringify(request, null, 2));
    // Recovery uses its own CLI-compatible model rather than inheriting an
    // app model alias from the user's global Codex configuration.
    const model=this.options.model||process.env.HONKAI_RECOVERY_MODEL||'gpt-6-sol';
    const args = ['exec', '--model', model, '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--color', 'never',
      '--output-schema', schema, '-o', output];
    if (request.observation.screenshot) args.push('-i', path.resolve(request.observation.screenshot));
    args.push('-');
    const bin = executable();
    await new Promise((resolve, reject) => {
      const proc = spawn(bin, args, { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      let log = '';
      proc.stdout.on('data', b => { log += b.toString(); });
      proc.stderr.on('data', b => { log += b.toString(); });
      const timer = setTimeout(() => { proc.kill(); reject(new Error('CODEX_RECOVERY_TIMEOUT')); }, 180000);
      proc.on('error', error => { clearTimeout(timer); reject(error); });
      proc.on('exit', async code => {
        clearTimeout(timer);
        await fs.writeFile(path.join(this.directory, id + '.log.txt'), log);
        if (code === 0) resolve(); else reject(new Error('CODEX_RECOVERY_FAILED:' + code));
      });
      proc.stdin.end(input);
    });
    const result = JSON.parse(await fs.readFile(output, 'utf8'));
    if (Object.keys(result).sort().join(',') !== 'action,expected,observationId,reason' || Object.values(result).some(v => typeof v !== 'string'))
      throw new Error('INVALID_AGENT_SCHEMA');
    return result;
  }
}
module.exports = { CodexAgent, executable };
