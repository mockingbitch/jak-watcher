import { EventEmitter } from 'node:events';
import path from 'node:path';
import fs from 'node:fs';
import { readRegistry, RegistryEntry } from './registry';
import { TranscriptTailer, TranscriptEvent } from './transcript';
import { HookServer, DEFAULT_HOOK_PORT } from './hooks';
import { HistoryStore } from './history';
import { computeEta } from './eta';
import { claudeDir, sessionsDir, findTranscript, defaultDataDir } from './paths';
import type { HookPayload, SessionSnapshot, SessionState, TurnKind, TurnRecord, WatcherOptions } from './types';

const SUBAGENT_ACTIVE_MS = 20_000;
const HOOK_TRUST_MS = 10 * 60_000;      // trust hook-derived state only if a hook was seen this recently
const MTIME_BUSY_MS = 5_000;            // fallback: transcript changed within 5s => busy
const REGISTRY_IDLE_GRACE_MS = 2_000;   // registry says idle but transcript still moving => wait before ending the turn
const MAX_SANE_TURN_MS = 12 * 3_600_000; // longer than this is a stale timestamp, not a real turn

interface Internal {
  key: string;
  reg: RegistryEntry;
  transcript?: string;
  tailer?: TranscriptTailer;
  branch?: string;
  // turn tracking
  busy: boolean;
  turnStartedAt?: number;
  turnToolCount: number;
  detail: string;
  pendingPermission: boolean;
  askedQuestion: boolean;
  endsWithQuestion: boolean;
  apiError: boolean;
  lastTurn?: SessionSnapshot['lastTurn'];
  // hooks
  hookSeenAt?: number;
  hookBusy?: boolean;
  hookEnded?: boolean;
  // subagents
  subagents: Map<string, number>;
  // cost
  costUSD?: number; linesAdded?: number; linesRemoved?: number;
  lastActivityAt: number;
  endedAt?: number;
  source: SessionSnapshot['source'];
}

export interface TurnEndedEvent { session: SessionSnapshot; turn: TurnRecord }

export declare interface Watcher {
  on(ev: 'update', l: (sessions: SessionSnapshot[]) => void): this;
  on(ev: 'turn-ended', l: (e: TurnEndedEvent) => void): this;
  on(ev: 'needs-you', l: (s: SessionSnapshot) => void): this;
  on(ev: 'log', l: (msg: string) => void): this;
}

export class Watcher extends EventEmitter {
  private sessions = new Map<string, Internal>();
  private timer?: NodeJS.Timeout;
  private hookServer?: HookServer;
  readonly history: HistoryStore;
  readonly opts: Required<Omit<WatcherOptions, 'hookPort'>> & { hookPort: number | null };
  hookServerActive = false;

  constructor(options: WatcherOptions = {}) {
    super();
    this.opts = {
      claudeDir: claudeDir(options.claudeDir),
      dataDir: options.dataDir ?? defaultDataDir(),
      pollIntervalMs: options.pollIntervalMs ?? 1000,
      hookPort: options.hookPort === undefined ? DEFAULT_HOOK_PORT : options.hookPort,
      endedRetentionMs: options.endedRetentionMs ?? 60_000,
    };
    this.history = new HistoryStore(this.opts.dataDir);
  }

  async start(): Promise<void> {
    if (this.opts.hookPort) {
      this.hookServer = new HookServer(this.opts.hookPort);
      this.hookServer.on('hook', (p: HookPayload) => this.onHook(p));
      this.hookServer.on('error', (e: Error) => this.emit('log', `hook server: ${e.message}`));
      await this.hookServer.start();
      this.hookServerActive = true;
    }
    this.tick();
    this.timer = setInterval(() => this.tick(), this.opts.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.hookServer?.stop();
    this.history.flush();
  }

  snapshot(): SessionSnapshot[] {
    return [...this.sessions.values()].map(s => this.toSnapshot(s));
  }

  /** One polling pass: registry -> transcripts -> state derivation. Public for tests. */
  tick(now: number = Date.now()): void {
    const entries = readRegistry(sessionsDir(this.opts.claudeDir), m => this.emit('log', m));
    const seen = new Set<string>();
    for (const reg of entries) {
      const key = reg.sessionId;
      seen.add(key);
      let s = this.sessions.get(key);
      if (!s) {
        s = {
          key, reg, busy: false, turnToolCount: 0, detail: '', pendingPermission: false, askedQuestion: false,
          endsWithQuestion: false, apiError: false, subagents: new Map(), lastActivityAt: reg.updatedAt ?? now, source: 'registry',
        };
        this.sessions.set(key, s);
      }
      s.reg = reg;
      if (!reg.alive) { if (!s.endedAt) s.endedAt = now; continue; }
      if (!s.tailer) {
        s.transcript = findTranscript(reg.cwd, reg.sessionId, this.opts.claudeDir);
        if (s.transcript) {
          s.tailer = new TranscriptTailer(s.transcript);
          // Seed pass: history already in the file must not replay as a live turn.
          for (const ev of s.tailer.poll()) this.applyTranscript(s, ev, now, true);
        }
      }
      if (s.tailer) for (const ev of s.tailer.poll()) this.applyTranscript(s, ev, now);
      this.deriveState(s, now);
    }
    // sessions that vanished from registry
    for (const [key, s] of this.sessions) {
      if (!seen.has(key) && !s.endedAt) s.endedAt = now;
      if (s.endedAt && now - s.endedAt > this.opts.endedRetentionMs) this.sessions.delete(key);
    }
    this.emit('update', this.snapshot());
  }

  private applyTranscript(s: Internal, ev: TranscriptEvent, now: number, seeding = false): void {
    if (seeding) {
      if (ev.kind === 'cost') { if (ev.costUSD !== undefined) s.costUSD = ev.costUSD; if (ev.linesAdded !== undefined) s.linesAdded = ev.linesAdded; if (ev.linesRemoved !== undefined) s.linesRemoved = ev.linesRemoved; }
      else if (ev.kind === 'assistant' && ev.branch) s.branch = ev.branch;
      return;
    }
    if (ev.kind === 'cost') {
      if (ev.costUSD !== undefined) s.costUSD = ev.costUSD;
      if (ev.linesAdded !== undefined) s.linesAdded = ev.linesAdded;
      if (ev.linesRemoved !== undefined) s.linesRemoved = ev.linesRemoved;
      return;
    }
    if (ev.kind === 'other') return;
    const ts = Number.isFinite(ev.ts) ? ev.ts : now;
    s.lastActivityAt = Math.max(s.lastActivityAt, ts);
    if (ev.sidechain) {
      s.subagents.set(ev.agentId ?? 'subagent', ts);
      return;
    }
    switch (ev.kind) {
      case 'user_prompt':
        // A new prompt always starts a turn and clears "needs you".
        s.pendingPermission = false; s.askedQuestion = false; s.endsWithQuestion = false; s.apiError = false;
        s.turnToolCount = 0; s.subagents.clear();
        if (!s.busy) this.startTurn(s, ts);
        s.detail = 'thinking';
        break;
      case 'tool_result':
        s.pendingPermission = false;
        s.detail = 'thinking';
        break;
      case 'assistant':
        if (ev.branch) s.branch = ev.branch;
        if (ev.tools.length) {
          s.turnToolCount += ev.tools.length;
          s.detail = `tool: ${ev.tools[ev.tools.length - 1]}`;
          if (ev.askedQuestion) s.askedQuestion = true;
        } else if (ev.thinking && !ev.hasText) {
          s.detail = 'thinking';
        } else if (ev.hasText) {
          s.detail = 'responding';
        }
        s.endsWithQuestion = ev.hasText ? ev.endsWithQuestion : s.endsWithQuestion;
        if (ev.apiError) s.apiError = true;
        break;
    }
  }

  private onHook(p: HookPayload): void {
    const now = Date.now();
    const id = p.session_id;
    if (!id) return;
    let s = this.sessions.get(id);
    if (!s) {
      // Hook arrived before the registry tick (or registry format changed): synthesize a session.
      const cwd = p.cwd || process.cwd();
      s = {
        key: id, busy: false, turnToolCount: 0, detail: '', pendingPermission: false, askedQuestion: false,
        endsWithQuestion: false, apiError: false, subagents: new Map(), lastActivityAt: now, source: 'hook',
        reg: { pid: 0, sessionId: id, cwd, alive: true, startedAt: now, name: path.basename(cwd) },
      };
      if (p.transcript_path && fs.existsSync(p.transcript_path)) { s.transcript = p.transcript_path; s.tailer = new TranscriptTailer(p.transcript_path); }
      this.sessions.set(id, s);
    }
    s.hookSeenAt = now; s.lastActivityAt = now;
    switch (p.hook_event_name) {
      case 'SessionStart': s.hookBusy = false; break;
      case 'UserPromptSubmit':
        s.pendingPermission = false; s.askedQuestion = false; s.endsWithQuestion = false; s.apiError = false;
        s.hookBusy = true; if (!s.busy) this.startTurn(s, now); s.detail = 'thinking'; break;
      case 'PreToolUse':
        s.hookBusy = true; s.pendingPermission = false; s.detail = `tool: ${p.tool_name ?? '?'}`;
        if (p.tool_name === 'AskUserQuestion') s.askedQuestion = true; break;
      case 'PostToolUse': s.hookBusy = true; s.pendingPermission = false; s.detail = 'thinking'; break;
      case 'Notification': {
        const t = String(p.notification_type ?? '') + ' ' + String(p.message ?? '');
        if (/permission/i.test(t)) s.pendingPermission = true;
        break;
      }
      case 'Stop': s.hookBusy = false; break;
      case 'SubagentStop': break;
      case 'SessionEnd': s.hookEnded = true; s.endedAt = now; break;
    }
    this.deriveState(s, now);
    this.emit('update', this.snapshot());
  }

  private startTurn(s: Internal, at: number): void {
    // Counters are reset at endTurn / user_prompt, not here: transcript events often arrive before the registry flips to busy.
    s.busy = true; s.turnStartedAt = at;
  }

  private endTurn(s: Internal, at: number): void {
    const kind: TurnKind = s.pendingPermission || s.askedQuestion || s.endsWithQuestion ? 'needs_you' : s.apiError ? 'error' : 'done';
    const startedAt = s.turnStartedAt ?? at;
    const turn: TurnRecord = {
      cwd: s.reg.cwd, sessionId: s.reg.sessionId, startedAt, endedAt: at,
      durationMs: Math.max(0, at - startedAt), toolCount: s.turnToolCount, kind,
    };
    s.busy = false; s.turnToolCount = 0; s.subagents.clear();
    s.lastTurn = { endedAt: at, durationMs: turn.durationMs, toolCount: turn.toolCount, kind };
    s.detail = kind === 'needs_you' ? (s.pendingPermission ? 'permission' : 'question') : kind === 'error' ? 'API error' : '';
    if (turn.durationMs <= MAX_SANE_TURN_MS) this.history.add(turn);
    const snap = this.toSnapshot(s);
    this.emit('turn-ended', { session: snap, turn });
    if (kind === 'needs_you') this.emit('needs-you', snap);
  }

  /** Merge sources (hook > registry > transcript mtime) into busy/idle, and fire turn transitions. */
  private deriveState(s: Internal, now: number): void {
    if (s.endedAt) { if (s.busy) this.endTurn(s, now); return; }
    let busyNow: boolean;
    const hookFresh = s.hookSeenAt !== undefined && now - s.hookSeenAt < HOOK_TRUST_MS && s.hookBusy !== undefined;
    if (hookFresh) { busyNow = s.hookBusy!; s.source = 'hook'; }
    else if (s.reg.status === 'busy' || s.reg.status === 'idle') {
      busyNow = s.reg.status === 'busy' || (s.busy && now - s.lastActivityAt < REGISTRY_IDLE_GRACE_MS);
      s.source = 'registry';
    }
    else {
      s.source = 'transcript';
      let mtime = 0;
      try { if (s.transcript) mtime = fs.statSync(s.transcript).mtimeMs; } catch { /* ignore */ }
      busyNow = now - mtime < MTIME_BUSY_MS;
    }
    if (busyNow && !s.busy) {
      let at = s.source === 'registry' && s.reg.statusUpdatedAt ? s.reg.statusUpdatedAt : now;
      // A registry timestamp older than the process itself (or absurdly old) is stale: start the turn from the session start.
      if (s.reg.startedAt && at < s.reg.startedAt) at = s.reg.startedAt;
      if (now - at > MAX_SANE_TURN_MS) at = now;
      this.startTurn(s, at);
      if (!s.detail) s.detail = 'thinking';
    } else if (!busyNow && s.busy) {
      const at = s.source === 'registry' && s.reg.statusUpdatedAt ? s.reg.statusUpdatedAt : now;
      this.endTurn(s, Math.min(at, now));
    }
  }

  private toSnapshot(s: Internal, now: number = Date.now()): SessionSnapshot {
    let state: SessionState;
    if (s.endedAt) state = 'ended';
    else if (s.busy) state = s.pendingPermission ? 'needs_you' : 'busy';
    else if (s.lastTurn?.kind === 'needs_you') state = 'needs_you';
    else if (s.lastTurn?.kind === 'error') state = 'error';
    else if (!s.lastTurn && now - (s.reg.startedAt ?? now) < 15_000 && !s.transcript) state = 'starting';
    else state = 'idle';
    let subagentsActive = 0;
    for (const t of s.subagents.values()) if (now - t < SUBAGENT_ACTIVE_MS) subagentsActive++;
    const cwd = s.reg.cwd;
    return {
      key: s.key, pid: s.reg.pid, sessionId: s.reg.sessionId, cwd, project: path.basename(cwd) || cwd, branch: s.branch,
      name: s.reg.name || path.basename(cwd), entrypoint: s.reg.entrypoint ?? 'unknown', version: s.reg.version,
      state, detail: s.busy ? (s.pendingPermission ? 'permission' : s.detail) : s.detail,
      sessionStartedAt: s.reg.startedAt ?? s.lastActivityAt,
      turnStartedAt: s.busy ? s.turnStartedAt : undefined, turnToolCount: s.turnToolCount,
      lastTurn: s.lastTurn, subagentsActive: s.busy ? subagentsActive : 0,
      costUSD: s.costUSD, linesAdded: s.linesAdded, linesRemoved: s.linesRemoved,
      eta: s.busy ? computeEta(this.history.all(), cwd) : undefined,
      lastActivityAt: s.lastActivityAt, hooksSeen: s.hookSeenAt !== undefined, source: s.source,
    };
  }
}
