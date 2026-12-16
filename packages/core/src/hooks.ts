import http from 'node:http';
import { EventEmitter } from 'node:events';
import type { HookPayload } from './types';

export const DEFAULT_HOOK_PORT = 48763;
const HOOK_EVENTS = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'StopFailure', 'Interrupt', 'SubagentStop'];

/** Local-only HTTP receiver for Claude Code hook payloads. Emits 'hook' with the parsed JSON. */
export class HookServer extends EventEmitter {
  private server?: http.Server;
  constructor(public readonly port: number = DEFAULT_HOOK_PORT) { super(); }

  /** Resolves true when listening, false when the port could not be opened (another JakWatcher has it). */
  start(): Promise<boolean> {
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        // Hooks come from curl, which sends no Origin. A browser always sends one with a POST: a web page must not
        // be able to make up sessions.
        if (req.headers.origin !== undefined) { res.writeHead(403); res.end(); return; }
        if (req.method === 'GET' && req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
        if (req.method !== 'POST' || !req.url?.startsWith('/hook')) { res.writeHead(404); res.end(); return; }
        let body = '';
        req.setEncoding('utf8');
        req.on('data', c => { body += c; if (body.length > 1_000_000) req.destroy(); });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{}');
          try {
            const p = JSON.parse(body) as HookPayload;
            if (p && typeof p === 'object') this.emit('hook', p);
          } catch { /* ignore */ }
        });
      });
      srv.on('error', (e) => { this.emit('error', e); resolve(false); });
      srv.listen(this.port, '127.0.0.1', () => resolve(true));
      this.server = srv;
    });
  }

  stop(): void { this.server?.close(); this.server = undefined; }
}

/** The shell command a hook runs: POST the hook's stdin JSON to the app, discard the reply, always exit 0. */
export function hookCommand(port: number = DEFAULT_HOOK_PORT, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    // Claude Code runs Windows hooks in Git Bash, or PowerShell when Git Bash is missing. Written to parse in both:
    // `curl.exe` (PowerShell 5 aliases bare `curl` to Invoke-WebRequest), output to the NUL device, double quotes
    // only, and `;` rather than `||`/`2>&1`. Discarding stdout matters: JSON on stdout would be read as a hook decision.
    return `curl.exe -s -m 2 -o NUL -X POST -H "Content-Type: application/json" --data-binary "@-" http://127.0.0.1:${port}/hook; exit 0`;
  }
  return `curl -s -m 2 -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:${port}/hook >/dev/null 2>&1; exit 0`;
}

/** The `hooks` block the user pastes into ~/.claude/settings.json. Always exits 0 so Claude is never blocked. */
export function hookSettingsSnippet(port: number = DEFAULT_HOOK_PORT, platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  const command = hookCommand(port, platform);
  const hooks: Record<string, unknown> = {};
  for (const ev of HOOK_EVENTS) {
    const entry: Record<string, unknown> = { hooks: [{ type: 'command', command, timeout: 5 }] };
    if (ev === 'PreToolUse' || ev === 'PostToolUse') entry.matcher = '';
    hooks[ev] = [entry];
  }
  return { hooks };
}
