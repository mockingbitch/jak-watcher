import fs from 'node:fs';
import path from 'node:path';
import { pidAlive } from './procs';

export interface RegistryEntry {
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  status?: string; // 'idle' | 'busy' (internal, may change)
  statusUpdatedAt?: number;
  startedAt?: number;
  updatedAt?: number;
  entrypoint?: string;
  kind?: string;
  version?: string;
  alive: boolean;
}

let warned = false;

/** Read ~/.claude/sessions/<pid>.json files. Tolerant of unknown or changed formats. */
export function readRegistry(dir: string, log: (m: string) => void = () => {}): RegistryEntry[] {
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return []; }
  const out: RegistryEntry[] = [];
  for (const f of files) {
    try {
      const raw = fs.readFileSync(path.join(dir, f), 'utf8');
      const d = JSON.parse(raw);
      const pid = Number(d.pid ?? path.basename(f, '.json'));
      if (!d.sessionId || !d.cwd || !Number.isFinite(pid)) {
        if (!warned) { warned = true; log(`registry: unexpected format in ${f}; falling back to transcript heuristics`); }
        continue;
      }
      out.push({
        pid, sessionId: String(d.sessionId), cwd: String(d.cwd), name: d.name ? String(d.name) : undefined,
        status: typeof d.status === 'string' ? d.status : undefined,
        statusUpdatedAt: num(d.statusUpdatedAt), startedAt: num(d.startedAt), updatedAt: num(d.updatedAt),
        entrypoint: d.entrypoint ? String(d.entrypoint) : undefined, kind: d.kind ? String(d.kind) : undefined,
        version: d.version ? String(d.version) : undefined,
        alive: pidAlive(pid),
      });
    } catch {
      /* partial write or junk file: skip this tick */
    }
  }
  return out;
}

function num(v: unknown): number | undefined { const n = Number(v); return Number.isFinite(n) ? n : undefined; }
