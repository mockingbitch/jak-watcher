export type SessionState = 'starting' | 'busy' | 'needs_you' | 'idle' | 'error' | 'ended';
/** interrupted: the user stopped it (Esc), so there is nothing to tell them */
export type TurnKind = 'done' | 'needs_you' | 'error' | 'interrupted';

export interface TurnRecord {
  cwd: string;
  sessionId: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  toolCount: number;
  kind: TurnKind;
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
  /** background shells, monitors... still running after the main agent stopped (they may wake it up again) */
  backgroundTasks: number;
  /** the state is a leftover of the last turn (question, API error) that Watcher.dismiss() can clear */
  canDismiss: boolean;
  costUSD?: number;
  linesAdded?: number;
  linesRemoved?: number;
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
  | 'Notification' | 'Stop' | 'StopFailure' | 'Interrupt' | 'SubagentStop' | string;

export interface HookPayload {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  hook_event_name?: HookEventName;
  tool_name?: string;
  tool_use_id?: string;
  /** present only when the event comes from inside a subagent */
  agent_id?: string;
  /** Stop: Claude's final text. StopFailure: the error text */
  last_assistant_message?: string;
  /** Stop: work still in flight. Ids are the same as agent ids and the ids in <task-notification> */
  background_tasks?: Array<{ id?: string; type?: string; status?: string }>;
  /** SessionStart: 'startup' | 'resume' | 'clear' | 'compact' */
  source?: string;
  notification_type?: string;
  message?: string;
  stop_hook_active?: boolean;
  [k: string]: unknown;
}
