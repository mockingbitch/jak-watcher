export type SessionState = 'starting' | 'busy' | 'needs_you' | 'idle' | 'error' | 'ended';
export type TurnKind = 'done' | 'needs_you' | 'error';

export interface TurnRecord {
  cwd: string;
  sessionId: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  toolCount: number;
  kind: TurnKind;
}

export interface Eta {
  p50Ms: number;
  p90Ms: number;
  n: number;
}

export interface SessionSnapshot {
  key: string;
  pid: number;
  sessionId: string;
  cwd: string;
  project: string;
  branch?: string;
  name: string;
  entrypoint: string;
  version?: string;
  state: SessionState;
  /** Human readable detail: "thinking", "tool: Bash", "permission", "question", "API error" */
  detail: string;
  sessionStartedAt: number;
  turnStartedAt?: number;
  turnToolCount: number;
  lastTurn?: { endedAt: number; durationMs: number; toolCount: number; kind: TurnKind };
  subagentsActive: number;
  costUSD?: number;
  linesAdded?: number;
  linesRemoved?: number;
  eta?: Eta;
  lastActivityAt: number;
  hooksSeen: boolean;
  source: 'hook' | 'registry' | 'transcript';
}

export interface WatcherOptions {
  claudeDir?: string;
  dataDir?: string;
  pollIntervalMs?: number;
  hookPort?: number | null;
  /** keep ended sessions visible for this long */
  endedRetentionMs?: number;
}

export type HookEventName =
  | 'SessionStart' | 'SessionEnd' | 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse'
  | 'Notification' | 'Stop' | 'SubagentStop' | 'PreCompact' | string;

export interface HookPayload {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: HookEventName;
  tool_name?: string;
  notification_type?: string;
  message?: string;
  stop_hook_active?: boolean;
  [k: string]: unknown;
}
