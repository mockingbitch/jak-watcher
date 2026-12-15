import fs from 'node:fs';
import path from 'node:path';
import type { TurnRecord } from './types';

const MAX_TURNS = 2000;

/** Append-only turn history in a JSON file (no native modules, works inside Electron unchanged). */
export class HistoryStore {
  private turns: TurnRecord[] = [];
  private file: string;
  private timer?: NodeJS.Timeout;
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'history.json');
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(d.turns)) this.turns = d.turns.filter(isTurn);
    } catch { /* fresh */ }
  }
  all(): readonly TurnRecord[] { return this.turns; }
  add(t: TurnRecord): void {
    this.turns.push(t);
    if (this.turns.length > MAX_TURNS) this.turns = this.turns.slice(-MAX_TURNS);
    this.scheduleFlush();
  }
  private scheduleFlush() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; this.flush(); }, 1000);
  }
  flush(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, turns: this.turns }));
      fs.renameSync(tmp, this.file);
    } catch { /* non-fatal */ }
  }
}

function isTurn(t: any): t is TurnRecord {
  return t && typeof t.cwd === 'string' && Number.isFinite(t.durationMs) && Number.isFinite(t.endedAt);
}
