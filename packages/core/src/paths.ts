import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function claudeDir(override?: string): string {
  return override || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}
export function sessionsDir(base?: string): string { return path.join(claudeDir(base), 'sessions'); }
export function projectsDir(base?: string): string { return path.join(claudeDir(base), 'projects'); }

/** Claude Code encodes a cwd as a directory name by replacing path separators (and other punctuation) with '-'. */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9-]/g, '-');
}

/** Locate the transcript for a session: try the encoded cwd first, then scan all project dirs. */
export function findTranscript(cwd: string, sessionId: string, base?: string): string | undefined {
  const root = projectsDir(base);
  const direct = path.join(root, encodeCwd(cwd), `${sessionId}.jsonl`);
  if (fs.existsSync(direct)) return direct;
  let dirs: string[] = [];
  try { dirs = fs.readdirSync(root); } catch { return undefined; }
  for (const d of dirs) {
    const p = path.join(root, d, `${sessionId}.jsonl`);
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

export function defaultDataDir(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'jakwatcher');
  }
  if (process.platform === 'win32') {
    // Same folder Electron uses for the app's userData, so config, history and Chromium state stay together.
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'jakwatcher');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(xdg, 'jakwatcher');
}
