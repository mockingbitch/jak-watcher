import { app } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

/**
 * Start a new copy of the app and let this one exit (the caller exits).
 * Not app.relaunch() on Linux: Chromium starts that copy with the kernel's no_new_privs flag, which everything it
 * starts inherits. setuid programs then stop working: pkexec fails at once (so .deb updates could not ask for the
 * password), and so does sudo in the terminals of an editor opened by the app.
 */
export function startCopy(execPath: string, args: string[]): void {
  if (process.platform !== 'linux') { app.relaunch({ execPath, args }); return; }
  spawn(execPath, args, { detached: true, stdio: 'inherit' }).unref();
}

/** True when setuid programs (pkexec, sudo) cannot work for this process and its children. */
export function noNewPrivileges(): boolean {
  try { return /^NoNewPrivs:\s*1/m.test(fs.readFileSync('/proc/self/status', 'utf8')); } catch { return false; }
}
