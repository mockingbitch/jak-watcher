import fs from 'node:fs';

/** Metadata-only events parsed from a transcript line. No message text is retained. */
export type TranscriptEvent =
  | { kind: 'user_prompt'; ts: number; sidechain: boolean; agentId?: string }
  | { kind: 'tool_result'; ts: number; sidechain: boolean; agentId?: string; ids: string[] }
  /** the user pressed Esc (or the process was shut down) in the middle of a turn */
  | { kind: 'interrupted'; ts: number; sidechain: boolean; agentId?: string }
  | {
      kind: 'assistant'; ts: number; sidechain: boolean; agentId?: string;
      tools: string[]; thinking: boolean; hasText: boolean; endsWithQuestion: boolean;
      /** tool_use ids of AskUserQuestion calls: open until their tool_result */
      questionIds: string[]; apiError: boolean; stopReason?: string; branch?: string;
    }
  /** background task(s) reported over (completed, failed, stopped, killed) through a <task-notification> */
  | { kind: 'task_done'; ts: number; ids: string[] }
  | { kind: 'cost'; costUSD?: number; apiDurationMs?: number; toolDurationMs?: number; linesAdded?: number; linesRemoved?: number }
  | { kind: 'other' };

/** Does this text leave the user with a question? Closing markdown, quotes and brackets after the "?" do not count. */
export function endsWithQuestion(text: string): boolean {
  return /[?？][\s*_`~"'”’»)\]]*$/.test(text);
}

export function parseLine(line: string): TranscriptEvent | null {
  const s = line.trim();
  if (!s) return null;
  let d: any;
  try { d = JSON.parse(s); } catch { return null; }
  if (!d || typeof d !== 'object') return null;
  const ts = d.timestamp ? Date.parse(d.timestamp) : NaN;
  const sidechain = d.isSidechain === true;
  const agentId = typeof d.agentId === 'string' ? d.agentId : undefined;

  if (d.type === 'queue-operation' && d.operation === 'enqueue' && typeof d.content === 'string' && d.content.includes('<task-notification>')) {
    const ids = [...d.content.matchAll(/<task-id>([^<\s]+)<\/task-id>/g)].map(m => m[1]);
    return ids.length ? { kind: 'task_done', ts, ids } : { kind: 'other' };
  }
  if (d.type === 'cost-state') {
    return {
      kind: 'cost', costUSD: num(d.totalCostUSD), apiDurationMs: num(d.totalAPIDuration),
      toolDurationMs: num(d.totalToolDuration), linesAdded: num(d.totalLinesAdded), linesRemoved: num(d.totalLinesRemoved),
    };
  }
  if (d.type === 'user') {
    const content = d.message?.content;
    if (Array.isArray(content) && content.some((c: any) => c?.type === 'tool_result')) {
      const ids = content.filter((c: any) => c?.type === 'tool_result' && typeof c.tool_use_id === 'string').map((c: any) => c.tool_use_id as string);
      return { kind: 'tool_result', ts, sidechain, agentId, ids };
    }
    // Attachments / hook outputs are not prompts.
    if (d.attachment || d.isMeta) return { kind: 'other' };
    const first = typeof content === 'string' ? content : Array.isArray(content) ? content.find((c: any) => c?.type === 'text')?.text : undefined;
    if (typeof first === 'string' && first.startsWith('[Request interrupted by user')) return { kind: 'interrupted', ts, sidechain, agentId };
    return { kind: 'user_prompt', ts, sidechain, agentId };
  }
  if (d.type === 'assistant') {
    const content = d.message?.content;
    const items: any[] = Array.isArray(content) ? content : [];
    const tools = items.filter(c => c?.type === 'tool_use' && typeof c.name === 'string').map(c => c.name as string);
    const texts = items.filter(c => c?.type === 'text' && typeof c.text === 'string').map(c => (c.text as string).trimEnd());
    const lastText = texts.length ? texts[texts.length - 1] : '';
    const apiError = d.isApiErrorMessage === true || /^API Error/i.test(lastText);
    return {
      kind: 'assistant', ts, sidechain, agentId, tools,
      thinking: items.some(c => c?.type === 'thinking'),
      hasText: texts.length > 0,
      endsWithQuestion: endsWithQuestion(lastText),
      questionIds: items.filter(c => c?.type === 'tool_use' && c.name === 'AskUserQuestion').map(c => String(c.id ?? 'question')),
      apiError,
      stopReason: typeof d.message?.stop_reason === 'string' ? d.message.stop_reason : undefined,
      branch: typeof d.gitBranch === 'string' ? d.gitBranch : undefined,
    };
  }
  return { kind: 'other' };
}

const SEED_BYTES = 256 * 1024;

/** Incrementally reads a growing JSONL file from a remembered byte offset. */
export class TranscriptTailer {
  private offset = 0;
  private remainder = '';
  private seeded = false;
  constructor(public readonly file: string) {}

  /** Returns new events since last poll. First call seeds from the tail of the file only. */
  poll(): TranscriptEvent[] {
    let st: fs.Stats;
    try { st = fs.statSync(this.file); } catch { return []; }
    if (!this.seeded) {
      this.seeded = true;
      this.offset = Math.max(0, st.size - SEED_BYTES);
      const evs = this.readFrom(st.size);
      // When seeding mid-file the first line is probably partial; parseLine already drops junk.
      return evs;
    }
    if (st.size < this.offset) { this.offset = 0; this.remainder = ''; } // truncated / rotated
    if (st.size === this.offset) return [];
    return this.readFrom(st.size);
  }

  private readFrom(end: number): TranscriptEvent[] {
    const len = end - this.offset;
    if (len <= 0) return [];
    const buf = Buffer.alloc(len);
    let fd: number | undefined;
    try {
      fd = fs.openSync(this.file, 'r');
      fs.readSync(fd, buf, 0, len, this.offset);
    } catch { return []; } finally { if (fd !== undefined) fs.closeSync(fd); }
    this.offset = end;
    const text = this.remainder + buf.toString('utf8');
    const lines = text.split('\n');
    this.remainder = lines.pop() ?? '';
    const out: TranscriptEvent[] = [];
    for (const l of lines) { const e = parseLine(l); if (e && e.kind !== 'other') out.push(e); }
    return out;
  }
}

function num(v: unknown): number | undefined { const n = Number(v); return Number.isFinite(n) ? n : undefined; }
