import { EventEmitter } from 'node:events';
import path from 'node:path';
import fs from 'node:fs';
import { readRegistry, RegistryEntry } from './registry';
import { TranscriptTailer, TranscriptEvent, endsWithQuestion } from './transcript';
import { SubagentTracker, SubagentInfo } from './subagents';
import { HookServer, DEFAULT_HOOK_PORT } from './hooks';
import { HistoryStore } from './history';
import { claudeDir, sessionsDir, findTranscript, defaultDataDir } from './paths';
import type { HookPayload, SessionSnapshot, SessionState, TurnKind, TurnRecord, WatcherOptions } from './types';

const SUBAGENT_ACTIVE_MS = 20_000;
const HOOK_TRUST_MS = 10 * 60_000;      // trust hook-derived state only if a hook was seen this recently
const MTIME_BUSY_MS = 5_000;            // fallback: transcript changed within 5s => busy
const REGISTRY_IDLE_GRACE_MS = 2_000;   // registry says idle but transcript still moving => wait before ending the turn
const HOOK_REORDER_MS = 2_000;           // async hooks may arrive out of order: a tool result this soon after the stop is a late one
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
  agentPermission: Set<string>;                // subagents waiting for a permission
  openQuestions: Set<string>;                  // AskUserQuestion calls (tool_use ids) waiting for an answer
  answeredQuestions: Set<string>;              // closed ones: the transcript may report the call after the hook reported the answer
  endsWithQuestion: boolean;
  apiError: boolean;
  interrupted: boolean;
  lastTurn?: SessionSnapshot['lastTurn'];
  /** the user said they have seen how the last turn ended */
  dismissed: boolean;
  // hooks
  hookSeenAt?: number;
  hookBusy?: boolean;
  hookBusyAt?: number;                         // last hook that said the main agent works
  mainStoppedAt?: number;                      // last Stop / StopFailure / Interrupt
  // subagents
  subagents: Map<string, number>;              // sidechain lines in the main transcript (older Claude Code)
  agents?: SubagentTracker;                    // subagents/*.meta.json (current Claude Code)
  running: SubagentInfo[];
  agentsSeenAt?: number;
  taskDoneAt: Map<string, number>;             // task-id -> latest <task-notification>
  tasks: Array<{ id: string; seenAt: number }>; // other background work (shells, monitors...) listed by the last Stop
  /** the main agent's own turn, from hooks/registry/transcript (s.busy also covers its background agents) */
  mainBusy: boolean;
  /** the main agent stopped to ask the user while background agents still run: those must not restart the turn */
  waitingOnUser: boolean;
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
      this.hookServerActive = await this.hookServer.start();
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

  /** "I have seen it": a session left on "needs you" / "error" by its last turn goes back to idle. */
  dismiss(sessionId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s || !this.toSnapshot(s).canDismiss) return false;
    s.dismissed = true;
    this.emit('update', this.snapshot());
    return true;
  }

  /** One polling pass: registry -> transcripts -> state derivation. Public for tests. */
  tick(now: number = Date.now()): void {
    const entries = pickPerSession(readRegistry(sessionsDir(this.opts.claudeDir), m => this.emit('log', m)));
    const seen = new Set<string>();
    for (const reg of entries) {
      const key = reg.sessionId;
      seen.add(key);
      let s = this.sessions.get(key);
      if (!s) {
        s = newSession(reg, reg.updatedAt ?? now, 'registry');
        this.sessions.set(key, s);
      }
      // Same session resumed by a new process (VS Code reload, --resume) after the old one ended: live again.
      if (reg.alive && s.endedAt && reg.pid !== s.reg.pid) s.endedAt = undefined;
      s.reg = reg;
      if (!reg.alive) { this.endSession(s, now); continue; }
      if (!s.tailer) this.openTranscript(s, findTranscript(reg.cwd, reg.sessionId, this.opts.claudeDir), now);
      this.readTranscript(s, now);
      this.deriveState(s, now);
    }
    // sessions that vanished from registry
    for (const [key, s] of this.sessions) {
      if (!seen.has(key)) this.endSession(s, now);
      if (s.endedAt && now - s.endedAt > this.opts.endedRetentionMs) this.sessions.delete(key);
    }
    this.emit('update', this.snapshot());
  }

  private openTranscript(s: Internal, file: string | undefined, now: number): void {
    if (!file) return;
    s.transcript = file;
    s.tailer = new TranscriptTailer(file);
    s.agents = new SubagentTracker(file);
    // Seed pass: history already in the file must not replay as a live turn.
    for (const ev of s.tailer.poll()) this.applyTranscript(s, ev, now, true);
  }

  private readTranscript(s: Internal, now: number): void {
    if (s.tailer) for (const ev of s.tailer.poll()) this.applyTranscript(s, ev, now);
  }

  private applyTranscript(s: Internal, ev: TranscriptEvent, now: number, seeding = false): void {
    if (ev.kind === 'task_done') {
      const ts = Number.isFinite(ev.ts) ? ev.ts : now;
      for (const id of ev.ids) s.taskDoneAt.set(id, Math.max(s.taskDoneAt.get(id) ?? 0, ts));
      return;
    }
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
        this.resetTurnFlags(s);
        s.turnToolCount = 0; s.subagents.clear();
        if (!s.busy) this.startTurn(s, ts);
        s.detail = 'thinking';
        break;
      case 'interrupted':
        // Esc: there is no Stop hook, and no Interrupt hook before 2.1.335 or with an older snippet. Not when a newer
        // prompt already started the next turn, nor for a marker written while nothing runs.
        if ((s.busy || s.mainBusy) && ts >= (s.hookBusyAt ?? 0)) this.mainStopped(s, now, { interrupted: true });
        break;
      case 'tool_result':
        s.pendingPermission = false;
        closeQuestions(s, ev.ids);
        s.detail = 'thinking';
        break;
      case 'assistant':
        if (ev.branch) s.branch = ev.branch;
        if (ev.tools.length) {
          s.turnToolCount += ev.tools.length;
          s.detail = `tool: ${ev.tools[ev.tools.length - 1]}`;
          for (const id of ev.questionIds) if (!s.answeredQuestions.has(id)) s.openQuestions.add(id);
        } else if (ev.thinking && !ev.hasText) {
          s.detail = 'thinking';
        } else if (ev.hasText) {
          s.detail = 'responding';
        }
        s.endsWithQuestion = ev.hasText ? ev.endsWithQuestion : s.endsWithQuestion;
        s.apiError = ev.apiError;   // Claude Code retries: anything after the error means it recovered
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
      s = newSession({ pid: 0, sessionId: id, cwd, alive: true, startedAt: now, name: path.basename(cwd) }, now, 'hook');
      if (p.transcript_path && fs.existsSync(p.transcript_path)) this.openTranscript(s, p.transcript_path, now);
      this.sessions.set(id, s);
    }
    s.lastActivityAt = now;
    const asksPermission = p.hook_event_name === 'Notification' && /permission/i.test(`${p.notification_type ?? ''} ${p.message ?? ''}`);
    // Events from inside a subagent carry agent_id. They say nothing about the main agent's own turn (a background
    // agent keeps calling tools after the main agent's Stop), so only its permission requests are taken from them.
    if (typeof p.agent_id === 'string' && p.agent_id) {
      if (asksPermission) s.agentPermission.add(p.agent_id); else s.agentPermission.delete(p.agent_id);
      this.deriveState(s, now);
      this.emit('update', this.snapshot());
      return;
    }
    s.hookSeenAt = now;
    switch (p.hook_event_name) {
      case 'SessionStart':
        // Also sent when the context is compacted, which happens in the middle of a turn.
        if (p.source !== 'compact') s.hookBusy = false;
        break;
      case 'UserPromptSubmit':
        this.resetTurnFlags(s);
        s.hookBusy = true; s.hookBusyAt = now; if (!s.busy) this.startTurn(s, now); s.detail = 'thinking'; break;
      case 'PreToolUse':
        s.hookBusy = true; s.hookBusyAt = now; s.pendingPermission = false; s.apiError = false; s.interrupted = false;
        s.detail = `tool: ${p.tool_name ?? '?'}`;
        if (p.tool_name === 'AskUserQuestion') s.openQuestions.add(p.tool_use_id ?? 'question');
        break;
      case 'PostToolUse':
        s.pendingPermission = false; s.detail = 'thinking';
        if (p.tool_name === 'AskUserQuestion') closeQuestions(s, p.tool_use_id ? [p.tool_use_id] : []);
        if (now - (s.mainStoppedAt ?? -Infinity) > HOOK_REORDER_MS) { s.hookBusy = true; s.hookBusyAt = now; }
        break;
      case 'Notification':
        // The question dialog is reported as a permission prompt too: keep calling it a question.
        if (asksPermission && !s.openQuestions.size) s.pendingPermission = true;
        break;
      case 'Stop': {
        this.readTranscript(s, now);   // tool count, and the last text when the hook does not carry it
        const text = typeof p.last_assistant_message === 'string' ? p.last_assistant_message.trim() : '';
        if (text) { s.endsWithQuestion = endsWithQuestion(text); s.apiError = /^API Error/i.test(text); }
        if (Array.isArray(p.background_tasks)) this.setBackgroundTasks(s, p.background_tasks, now);
        this.mainStopped(s, now);
        break;
      }
      case 'StopFailure':
        this.readTranscript(s, now);
        this.mainStopped(s, now, { apiError: true });
        break;
      case 'Interrupt':
        this.readTranscript(s, now);
        this.mainStopped(s, now, { interrupted: true });
        break;
      case 'SubagentStop': break;
      case 'SessionEnd': this.endSession(s, now); break;
    }
    this.deriveState(s, now);
    this.emit('update', this.snapshot());
  }

  private resetTurnFlags(s: Internal): void {
    s.pendingPermission = false; s.endsWithQuestion = false; s.apiError = false; s.interrupted = false;
    closeQuestions(s);
  }

  /** The main agent is certainly not working any more. How the turn ends is decided in deriveState / endTurn. */
  private mainStopped(s: Internal, now: number, how: { interrupted?: boolean; apiError?: boolean } = {}): void {
    if (s.hookBusy !== undefined) s.hookBusy = false;
    s.mainStoppedAt = now;
    s.pendingPermission = false;
    closeQuestions(s);
    if (how.interrupted) s.interrupted = true;
    if (how.apiError) s.apiError = true;
    if (how.interrupted || how.apiError) s.endsWithQuestion = false;
  }

  /**
   * Stop lists the work still in flight. Subagents are followed through their own files; an agent that is not listed
   * is over even if its file does not say so. The rest (shells, monitors...) cannot keep the turn open, because a dev
   * server never ends: it is only shown, and mentioned when the turn ends.
   */
  private setBackgroundTasks(s: Internal, list: NonNullable<HookPayload['background_tasks']>, now: number): void {
    const ids = new Set(list.map(t => String(t?.id ?? '')));
    if (s.agents) for (const a of s.agents.poll(now, s.reg.startedAt, s.taskDoneAt, true)) if (a.background && !ids.has(a.id)) s.taskDoneAt.set(a.id, now);
    s.tasks = list.filter(t => t?.id && (t.type !== 'subagent' || !s.agents)).map(t => ({ id: String(t.id), seenAt: now }));
  }

  /** The process is gone. A turn it was in was cut short: not "done", and nothing to announce. */
  private endSession(s: Internal, now: number): void {
    if (s.endedAt) return;
    s.endedAt = now;
    s.busy = false; s.mainBusy = false; s.hookBusy = undefined; s.turnToolCount = 0;
    s.waitingOnUser = false; s.tasks = []; s.running = []; s.agentPermission.clear();
    this.resetTurnFlags(s);
  }

  private startTurn(s: Internal, at: number): void {
    // Counters are reset at endTurn / user_prompt, not here: transcript events often arrive before the registry flips to busy.
    s.busy = true; s.turnStartedAt = at; s.dismissed = false;
  }

  private endTurn(s: Internal, at: number): void {
    const kind: TurnKind = s.interrupted ? 'interrupted' : needsAnswer(s) ? 'needs_you' : s.apiError ? 'error' : 'done';
    const startedAt = s.turnStartedAt ?? at;
    const turn: TurnRecord = {
      cwd: s.reg.cwd, sessionId: s.reg.sessionId, startedAt, endedAt: at,
      durationMs: Math.max(0, at - startedAt), toolCount: s.turnToolCount, kind,
    };
    s.busy = false; s.turnToolCount = 0; s.subagents.clear(); s.interrupted = false; s.dismissed = false;
    s.lastTurn = { endedAt: at, durationMs: turn.durationMs, toolCount: turn.toolCount, kind };
    s.detail = kind === 'needs_you' ? (s.pendingPermission ? 'permission' : 'question') : kind === 'error' ? 'API error' : '';
    if (turn.durationMs <= MAX_SANE_TURN_MS) this.history.add(turn);
    const snap = this.toSnapshot(s);
    this.emit('turn-ended', { session: snap, turn });
    if (kind === 'needs_you') this.emit('needs-you', snap);
  }

  /**
   * Merge sources (hook > registry > transcript mtime) into the main agent's busy/idle, add its background agents,
   * and fire turn transitions. A turn lasts until the main agent AND the background agents it started are done, so
   * "main agent hands work to agents and waits" is not reported as done.
   */
  private deriveState(s: Internal, now: number): void {
    if (s.endedAt) return;
    let mainBusy: boolean;
    // Hooks are exact, but can be removed from settings mid-session: trust them while recent, or while the registry
    // has nothing newer (it may keep saying "busy" from long before while background agents run).
    const hookFresh = s.hookSeenAt !== undefined && s.hookBusy !== undefined
      && (now - s.hookSeenAt < HOOK_TRUST_MS || (s.reg.statusUpdatedAt !== undefined && s.hookSeenAt >= s.reg.statusUpdatedAt));
    // ...except when the registry went idle well after the last hook: an end of turn that sent no hook (an API error
    // with an older snippet). Not while a dialog is open: no hook is due then.
    const missedStop = s.hookBusy && s.reg.status === 'idle' && (s.reg.statusUpdatedAt ?? 0) > (s.hookSeenAt ?? 0) + REGISTRY_IDLE_GRACE_MS
      && now - s.lastActivityAt >= REGISTRY_IDLE_GRACE_MS && !s.pendingPermission && !s.openQuestions.size;
    if (hookFresh && !missedStop) { mainBusy = s.hookBusy!; s.source = 'hook'; }
    else if (s.reg.status === 'busy' || s.reg.status === 'idle') {
      mainBusy = s.reg.status === 'busy' || (s.busy && now - s.lastActivityAt < REGISTRY_IDLE_GRACE_MS);
      s.source = 'registry';
    }
    else {
      s.source = 'transcript';
      let mtime = 0;
      try { if (s.transcript) mtime = fs.statSync(s.transcript).mtimeMs; } catch { /* ignore */ }
      mainBusy = now - mtime < MTIME_BUSY_MS;
    }

    s.running = s.agents ? s.agents.poll(now, s.reg.startedAt, s.taskDoneAt) : [];
    // Foreground agents cannot outlive the main agent's turn (and one interrupted with Esc may never be marked
    // finished), so only background agents keep a turn open.
    const background = s.running.filter(a => a.background).length;
    if (background) s.agentsSeenAt = now;
    if (!s.running.length) s.agentPermission.clear();
    const mainStopped = s.mainBusy && !mainBusy;
    s.mainBusy = mainBusy;
    if (mainBusy) s.waitingOnUser = false;
    const agentsBusy = background > 0 && !s.waitingOnUser;
    const busyNow = mainBusy || agentsBusy;

    if (busyNow && !s.busy) {
      let at = mainBusy && s.source === 'registry' && s.reg.statusUpdatedAt ? s.reg.statusUpdatedAt : now;
      // A registry timestamp older than the process itself (or absurdly old) is stale: start the turn from the session start.
      if (s.reg.startedAt && at < s.reg.startedAt) at = s.reg.startedAt;
      if (now - at > MAX_SANE_TURN_MS) at = now;
      this.startTurn(s, at);
      if (!s.detail) s.detail = 'thinking';
    } else if (s.busy && agentsBusy && mainStopped && (s.interrupted || needsAnswer(s))) {
      // The main agent asks the user something while its agents keep working: the user must hear about it now.
      // Or the user stopped it: they know where it is.
      s.waitingOnUser = true;
      this.endTurn(s, now);
    } else if (!busyNow && s.busy) {
      let at = s.source === 'registry' && s.reg.statusUpdatedAt ? s.reg.statusUpdatedAt : now;
      if (s.agentsSeenAt && s.agentsSeenAt > at) at = s.agentsSeenAt;   // ended when the last agent did
      this.endTurn(s, Math.min(at, now));
    }
  }

  private toSnapshot(s: Internal, now: number = Date.now()): SessionSnapshot {
    let state: SessionState;
    const permission = s.pendingPermission || s.agentPermission.size > 0;
    const waiting = s.busy ? (permission ? 'permission' : s.openQuestions.size ? 'question' : undefined) : undefined;
    let canDismiss = false;
    if (s.endedAt) state = 'ended';
    else if (s.busy) state = waiting ? 'needs_you' : 'busy';
    else if ((s.lastTurn?.kind === 'needs_you' || s.lastTurn?.kind === 'error') && !s.dismissed) { state = s.lastTurn.kind; canDismiss = true; }
    else if (!s.lastTurn && now - (s.reg.startedAt ?? now) < 15_000 && !s.transcript) state = 'starting';
    else state = 'idle';
    let subagentsActive = 0;
    for (const t of s.subagents.values()) if (now - t < SUBAGENT_ACTIVE_MS) subagentsActive++;
    subagentsActive = Math.max(subagentsActive, s.running.length);
    const bg = s.running.filter(a => a.background).length;
    const cwd = s.reg.cwd;
    return {
      key: s.key, pid: s.reg.pid, sessionId: s.reg.sessionId, cwd, project: path.basename(cwd) || cwd, branch: s.branch,
      name: s.reg.name || path.basename(cwd), entrypoint: s.reg.entrypoint ?? 'unknown', version: s.reg.version,
      state, detail: s.busy ? (waiting ?? (!s.mainBusy && bg ? `chờ ${bg} agent` : s.detail)) : s.detail,
      sessionStartedAt: s.reg.startedAt ?? s.lastActivityAt,
      turnStartedAt: s.busy ? s.turnStartedAt : undefined, turnToolCount: s.turnToolCount,
      lastTurn: s.lastTurn, subagentsActive: s.busy || bg ? subagentsActive : 0,
      backgroundTasks: s.tasks.filter(t => (s.taskDoneAt.get(t.id) ?? -Infinity) < t.seenAt - 1_000).length, canDismiss,
      costUSD: s.costUSD, linesAdded: s.linesAdded, linesRemoved: s.linesRemoved,
      lastActivityAt: s.lastActivityAt, hooksSeen: s.hookSeenAt !== undefined, source: s.source,
    };
  }
}

function newSession(reg: RegistryEntry, at: number, source: Internal['source']): Internal {
  return {
    key: reg.sessionId, reg, busy: false, turnToolCount: 0, detail: '', pendingPermission: false, agentPermission: new Set(),
    openQuestions: new Set(), answeredQuestions: new Set(), endsWithQuestion: false, apiError: false, interrupted: false,
    dismissed: false, subagents: new Map(), running: [], taskDoneAt: new Map(), tasks: [], mainBusy: false, waitingOnUser: false,
    lastActivityAt: at, source,
  };
}

function needsAnswer(s: Internal): boolean { return s.pendingPermission || s.openQuestions.size > 0 || s.endsWithQuestion; }

/** Mark questions as answered; all open ones when no id is known. */
function closeQuestions(s: Internal, ids: readonly string[] = []): void {
  for (const id of ids.length ? ids : [...s.openQuestions]) { s.openQuestions.delete(id); s.answeredQuestions.add(id); }
}

/**
 * One registry entry per session. A session resumed in a new process (VS Code reload, --resume, a fork) can leave
 * the old process's file behind with the same sessionId; mixing the two made a busy session look ended.
 * Prefer the live process, then the newest.
 */
function pickPerSession(entries: RegistryEntry[]): RegistryEntry[] {
  const by = new Map<string, RegistryEntry>();
  for (const e of entries) {
    const cur = by.get(e.sessionId);
    if (!cur || (e.alive !== cur.alive ? e.alive : (e.startedAt ?? 0) > (cur.startedAt ?? 0))) by.set(e.sessionId, e);
  }
  return [...by.values()];
}
