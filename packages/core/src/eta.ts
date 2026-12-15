import type { Eta, TurnRecord } from './types';

const MIN_SAMPLES = 3;
const MIN_GLOBAL_SAMPLES = 5;
const MAX_SAMPLES = 50;
const MIN_TURN_MS = 3000;
const TRIVIAL_MAX_MS = 60_000;

/** A short reply with no tool calls (e.g. answering "done yet?") says nothing about how long real work takes. */
export function isTrivialTurn(t: Pick<TurnRecord, 'durationMs' | 'toolCount'>): boolean {
  return t.toolCount === 0 && t.durationMs < TRIVIAL_MAX_MS;
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

/** Statistical estimate for a turn in `cwd`, from completed turns of the same project (fallback: all projects). */
export function computeEta(turns: readonly TurnRecord[], cwd: string): Eta | undefined {
  const usable = (t: TurnRecord) => t.kind !== 'error' && t.durationMs >= MIN_TURN_MS && !isTrivialTurn(t);
  let pool = turns.filter(t => t.cwd === cwd && usable(t));
  if (pool.length < MIN_SAMPLES) { pool = turns.filter(usable); if (pool.length < MIN_GLOBAL_SAMPLES) return undefined; }
  const recent = pool.slice(-MAX_SAMPLES).map(t => t.durationMs).sort((a, b) => a - b);
  return { p50Ms: percentile(recent, 0.5), p90Ms: percentile(recent, 0.9), n: recent.length };
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, '0')}m`;
}

/** Coarse duration for estimates: "40s", "4m", "1h05m". */
export function formatCoarse(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, '0')}m`;
}

export function formatEta(eta: Eta | undefined, elapsedMs?: number): string {
  if (!eta) return '—';
  const base = `~${formatCoarse(eta.p50Ms)} (${formatCoarse(eta.p50Ms * 0.5)}–${formatCoarse(eta.p90Ms)})`;
  if (elapsedMs !== undefined && elapsedMs > eta.p90Ms) return `${base} · lâu hơn thường lệ`;
  return base;
}
