import fs from 'node:fs';
import path from 'node:path';
import { defaultDataDir, DEFAULT_HOOK_PORT } from '@jakwatcher/core';

export interface AppConfig {
  hookPort: number;
  hideIdleMinutes: number;
  opacity: number;
  alwaysOnTop: boolean;
  notifications: boolean;
  sound: boolean;
  compact: boolean;
  startExpanded: boolean;
  speech: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  bubblePos?: { x: number; y: number };
  /** where the user last left the panel, relative to the bubble */
  panelOffset?: { dx: number; dy: number };
}

const DEFAULTS: AppConfig = {
  hookPort: DEFAULT_HOOK_PORT, hideIdleMinutes: 30, opacity: 0.96, alwaysOnTop: true,
  notifications: true, sound: false, compact: false, startExpanded: false, speech: true,
};

export class ConfigStore {
  private file = path.join(defaultDataDir(), 'config.json');
  data: AppConfig;
  constructor() {
    let loaded: Partial<AppConfig> = {};
    try { loaded = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* defaults */ }
    this.data = { ...DEFAULTS, ...loaded };
  }
  set<K extends keyof AppConfig>(k: K, v: AppConfig[K]): void { this.data[k] = v; this.save(); }
  save(): void {
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch { /* ignore */ }
  }
}
