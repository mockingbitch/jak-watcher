#!/usr/bin/env node
import { Watcher, hookSettingsSnippet, formatDuration, formatEta, DEFAULT_HOOK_PORT } from '@jakwatcher/core';
import type { SessionSnapshot } from '@jakwatcher/core';

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const opt = (n: string, d: string) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

if (flag('--help') || flag('-h')) {
  console.log(`jakwatcher [--once] [--json] [--hook-snippet] [--port N] [--no-hooks] [--hide-idle MIN]
  (no flags)      live TUI, press q to quit
  --once          print one snapshot as JSON and exit
  --json          stream a JSON snapshot per line (for piping)
  --hook-snippet  print the "hooks" block to merge into ~/.claude/settings.json
  --port N        hook receiver port (default ${DEFAULT_HOOK_PORT})
  --no-hooks      do not start the hook receiver
  --hide-idle MIN hide sessions idle longer than MIN minutes (default 30)`);
  process.exit(0);
}
const port = Number(opt('--port', String(DEFAULT_HOOK_PORT)));
if (flag('--hook-snippet')) { console.log(JSON.stringify(hookSettingsSnippet(port), null, 2)); process.exit(0); }
const hideIdleMs = Number(opt('--hide-idle', '30')) * 60_000;

const C = {
  reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m', blue: '\x1b[34m', green: '\x1b[32m', yellow: '\x1b[33m',
  red: '\x1b[31m', gray: '\x1b[90m', cyan: '\x1b[36m', magenta: '\x1b[35m',
};
const stateStyle: Record<string, [string, string]> = {
  busy: [C.blue, '●'], needs_you: [C.yellow, '◆'], idle: [C.gray, '○'], error: [C.red, '✖'], ended: [C.gray, '─'], starting: [C.cyan, '◌'],
};

function stateLabel(s: SessionSnapshot, now: number): string {
  if (s.state === 'idle' && s.lastTurn && now - s.lastTurn.endedAt < 10_000) return 'DONE';
  return s.state.replace('_', ' ');
}

function visible(s: SessionSnapshot, now: number): boolean {
  if (s.state === 'idle' && hideIdleMs > 0 && now - s.lastActivityAt > hideIdleMs) return false;
  return true;
}

function render(sessions: SessionSnapshot[], hooksActive: boolean): string {
  const now = Date.now();
  const cols = process.stdout.columns || 100;
  const list = sessions.filter(s => visible(s, now));
  const busy = list.filter(s => s.state === 'busy').length;
  const needs = list.filter(s => s.state === 'needs_you').length;
  const lines: string[] = [];
  const clock = new Date(now).toLocaleTimeString();
  lines.push(`${C.bold}jakwatcher${C.reset}  ${list.length} sessions · ${C.blue}${busy} busy${C.reset}${needs ? ` · ${C.yellow}${needs} need you${C.reset}` : ''}  ${C.dim}hooks:${hooksActive ? 'on' : 'off'}  ${clock}  q=quit${C.reset}`);
  lines.push('');
  const byProject = new Map<string, SessionSnapshot[]>();
  for (const s of list) { const k = s.cwd; (byProject.get(k) ?? byProject.set(k, []).get(k)!).push(s); }
  const projects = [...byProject.entries()].sort((a, b) => rank(a[1]) - rank(b[1]));
  for (const [cwd, ss] of projects) {
    const branch = ss.find(x => x.branch)?.branch;
    lines.push(`${C.bold}${C.cyan}▌ ${ss[0].project}${C.reset}${branch ? ` ${C.dim}(${branch})${C.reset}` : ''}  ${C.gray}${cwd}${C.reset}`);
    for (const s of ss.sort((a, b) => rank([a]) - rank([b]))) {
      const [color, dot] = stateStyle[s.state] ?? [C.gray, '?'];
      const label = stateLabel(s, now);
      const lblColor = label === 'DONE' ? C.green : color;
      const elapsed = s.turnStartedAt ? formatDuration(now - s.turnStartedAt) : s.lastTurn ? `${C.dim}last ${formatDuration(s.lastTurn.durationMs)}${C.reset}` : '';
      const detail = s.state === 'busy' || s.state === 'needs_you' ? s.detail : s.state === 'error' ? s.detail : '';
      const eta = s.state === 'busy' ? `ETA ${formatEta(s.eta, s.turnStartedAt ? now - s.turnStartedAt : undefined)}` : '';
      const extras = [
        s.turnToolCount ? `${s.turnToolCount} tools` : '',
        s.subagentsActive ? `${C.magenta}${s.subagentsActive} subagent${C.reset}` : '',
        s.costUSD !== undefined ? `$${s.costUSD.toFixed(2)}` : '',
        `${C.dim}${s.entrypoint}${C.reset}`,
      ].filter(Boolean).join('  ');
      const name = truncate(s.name, Math.max(16, Math.min(40, cols - 70)));
      lines.push(`  ${color}${dot}${C.reset} ${lblColor}${label.padEnd(9)}${C.reset} ${name.padEnd(Math.max(16, Math.min(40, cols - 70)))} ${elapsed.padEnd(9)} ${detail.padEnd(16)} ${eta}  ${extras}`);
    }
    lines.push('');
  }
  if (!list.length) lines.push(`${C.dim}  (no live Claude Code sessions found in ~/.claude/sessions)${C.reset}`);
  return lines.map(l => l.length > cols * 3 ? l.slice(0, cols * 3) : l).join('\n');
}
function rank(ss: SessionSnapshot[]): number {
  const r: Record<string, number> = { needs_you: 0, busy: 1, error: 2, starting: 3, idle: 4, ended: 5 };
  return Math.min(...ss.map(s => r[s.state] ?? 9));
}
function truncate(s: string, n: number): string { return s.length > n ? s.slice(0, n - 1) + '…' : s; }

async function main() {
  const w = new Watcher({ hookPort: flag('--no-hooks') ? null : port });
  w.on('log', m => { if (flag('--json') || flag('--once')) console.error(m); });
  await w.start();
  if (flag('--once')) { w.tick(); console.log(JSON.stringify(w.snapshot(), null, 2)); w.stop(); return; }
  if (flag('--json')) { w.on('update', s => console.log(JSON.stringify(s))); return; }
  const out = process.stdout;
  out.write('\x1b[?1049h\x1b[?25l');
  const draw = () => out.write('\x1b[H\x1b[2J' + render(w.snapshot(), w.hookServerActive) + '\n');
  w.on('update', draw);
  const iv = setInterval(draw, 1000);
  const quit = () => { clearInterval(iv); w.stop(); out.write('\x1b[?25h\x1b[?1049l'); process.exit(0); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true); process.stdin.resume();
    process.stdin.on('data', (b) => { const k = b.toString(); if (k === 'q' || k === '\x03') quit(); });
  }
  draw();
}
main().catch(e => { console.error(e); process.exit(1); });
