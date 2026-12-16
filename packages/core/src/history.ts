import fs from 'node:fs';
import path from 'node:path';
import type { TurnRecord } from './types';

const MAX_TURNS = 2000;
const VERSION = 2;
const OVERLAP_TOLERANCE_MS = 1000;

/**
 * Drop records that overlap another turn of the same session: one session runs one turn at a time, so an overlap is
 * either a repeat (v0.1.0 recorded the same turn every minute while it ran) or the same turn seen by a second
 * JakWatcher process (app + TUI). Of two overlapping records the one with more tool calls is the real one; on a tie,
 * the earlier one.
 */
export function dropOverlaps(turns: readonly TurnRecord[]): TurnRecord[] {
  const bySession = new Map<string, TurnRecord[]>();
  for (const t of [...turns].sort((a, b) => a.endedAt - b.endedAt)) {
    let kept = bySession.get(t.sessionId);
    if (!kept) bySession.set(t.sessionId, kept = []);
    const overlaps = (prev: TurnRecord | undefined) => !!prev && t.startedAt < prev.endedAt - OVERLAP_TOLERANCE_MS;
    const last = kept[kept.length - 1];
    if (!overlaps(last) && !(last && last.startedAt === t.startedAt && last.endedAt === t.endedAt)) kept.push(t);
    else if (t.toolCount > last.toolCount && !overlaps(kept[kept.length - 2])) kept[kept.length - 1] = t;
  }
  return [...bySession.values()].flat().sort((a, b) => a.endedAt - b.endedAt);
}

/** Turn history in a JSON file (no native modules, works inside Electron unchanged). */
export class HistoryStore {
  private turns: TurnRecord[] = [];
  private readonly file: string;
  private timer?: NodeJS.Timeout;
  private dirty = false;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'history.json');
    const disk = this.read();
    this.turns = disk.turns;
    if (disk.version < VERSION && disk.turns.length) this.cleanOldFile();
  }

  all(): readonly TurnRecord[] { return this.turns; }

  add(t: TurnRecord): void {
    this.turns.push(t);
    if (this.turns.length > MAX_TURNS) this.turns = this.turns.slice(-MAX_TURNS);
    this.dirty = true;
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 1000);
  }

  /** Write pending turns, merged with what another JakWatcher process may have written meanwhile. */
  flush(): void {
    clearTimeout(this.timer); this.timer = undefined;
    if (!this.dirty) return;
    this.turns = dropOverlaps([...this.read().turns, ...this.turns]).slice(-MAX_TURNS);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, turns: this.turns }));
      fs.renameSync(tmp, this.file);
      this.dirty = false;
    } catch { /* non-fatal: tried again with the next turn */ }
  }

  private read(): { version: number; turns: TurnRecord[] } {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(d.turns)) return { version: Number(d.version) || 1, turns: d.turns.filter(isTurn) };
    } catch { /* fresh */ }
    return { version: VERSION, turns: [] };
  }

  /** Files written before v0.3.0 hold repeated turns. Clean them once, and only after the original is backed up. */
  private cleanOldFile(): void {
    const clean = dropOverlaps(this.turns);
    if (clean.length !== this.turns.length) {
      const backup = path.join(path.dirname(this.file), 'history.before-v0.3.0.json');
      try { fs.copyFileSync(this.file, fs.existsSync(backup) ? backup.replace(/json$/, `${Date.now()}.json`) : backup, fs.constants.COPYFILE_EXCL); }
      catch { return; }
      this.turns = clean;
    }
    this.dirty = true;
    this.flush();
  }
}

function isTurn(t: any): t is TurnRecord {
  return t && typeof t.cwd === 'string' && Number.isFinite(t.durationMs) && Number.isFinite(t.endedAt);
}
