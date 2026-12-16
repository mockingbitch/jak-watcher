import fs from 'node:fs';
import path from 'node:path';

// Claude Code writes each subagent's transcript to <transcript-dir>/<sessionId>/subagents/agent-<id>.jsonl, next to
// agent-<id>.meta.json ({ agentType, description, requestShape: 'background' | 'foreground', finished?: true, ... }).
// "finished" is added when the agent ends and removed again when the main agent resumes it (SendMessage), so the
// meta file is the live state. Internal and undocumented: everything here is best effort.
//
// Caveats seen in real data, handled by the caller-supplied bounds:
// - an agent that was stopped/killed may never get "finished": the main transcript's <task-notification> for it
//   (passed in as doneAt) and a staleness limit cover that;
// - agents of an earlier process of the same session (crash, reload) never finish: ignored when their meta file is
//   older than the current process.

/** An agent whose files have not changed for this long is assumed dead (stopped without a trace). */
export const SUBAGENT_STALE_MS = 30 * 60_000;
const POLL_EVERY_MS = 2_000;

export interface SubagentInfo { id: string; agentType?: string; description?: string; background: boolean }

interface Cached { mtimeMs: number; size: number; finished: boolean; background: boolean; agentType?: string; description?: string }

export class SubagentTracker {
  private cache = new Map<string, Cached>();
  private lastPoll = -Infinity;
  private running: SubagentInfo[] = [];
  readonly dir: string;

  constructor(transcriptPath: string) {
    this.dir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  }

  /**
   * Agents running now. Re-reads the directory at most every 2 s (meta files are only re-parsed when they change).
   * @param processStartedAt start of the Claude Code process that owns the session (older agents are orphans)
   * @param doneAt task-id -> time of the latest <task-notification> seen for it in the main transcript
   * @param force read the directory even if it was read less than 2 s ago
   */
  poll(now: number, processStartedAt: number | undefined, doneAt: ReadonlyMap<string, number>, force = false): SubagentInfo[] {
    if (!force && now - this.lastPoll < POLL_EVERY_MS) return this.running;
    this.lastPoll = now;
    let names: string[];
    try { names = fs.readdirSync(this.dir); } catch { this.running = []; return this.running; }
    const out: SubagentInfo[] = [];
    const wallNow = Date.now();
    for (const name of names) {
      if (!name.endsWith('.meta.json')) continue;
      const id = name.slice('agent-'.length, -'.meta.json'.length);
      const file = path.join(this.dir, name);
      let st: fs.Stats;
      try { st = fs.statSync(file); } catch { continue; }
      let c = this.cache.get(id);
      if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
        try {
          const d = JSON.parse(fs.readFileSync(file, 'utf8'));
          c = {
            mtimeMs: st.mtimeMs, size: st.size, finished: d.finished === true, background: d.requestShape !== 'foreground',
            agentType: typeof d.agentType === 'string' ? d.agentType : undefined,
            description: typeof d.description === 'string' ? d.description : undefined,
          };
          this.cache.set(id, c);
        } catch { continue; } // being written: try again next poll
      }
      if (c.finished) continue;
      if (processStartedAt && c.mtimeMs < processStartedAt - 5_000) continue;
      // Notified (completed / failed / stopped / killed) after its latest (re)start: over.
      const notified = doneAt.get(id);
      if (notified !== undefined && notified >= c.mtimeMs - 1_000) continue;
      // Still writing its transcript (or just (re)started)?
      let lastWrite = c.mtimeMs;
      try { lastWrite = Math.max(lastWrite, fs.statSync(path.join(this.dir, `agent-${id}.jsonl`)).mtimeMs); } catch { /* not created yet */ }
      if (wallNow - lastWrite > SUBAGENT_STALE_MS) continue;
      out.push({ id, agentType: c.agentType, description: c.description, background: c.background });
    }
    this.running = out;
    return out;
  }
}
