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
  /** check GitHub Releases for a newer version at startup and every few hours */
  checkUpdates: boolean;
  /** last version we already told the user about, so each release is announced once */
  notifiedVersion?: string;
  /** start with the OS session. The OS is asked at startup (the user may remove the entry outside the app) */
  launchAtLogin: boolean;
  /** Windows only: always run elevated (UAC at launch; a highest-privilege logon task when launchAtLogin) */
  runAsAdmin: boolean;
  /** Windows: an admin logon task is registered (so turning it off knows it must be removed) */
  adminTask?: boolean;
  /** the program the autostart entry starts, to re-point it if that file was moved or deleted */
  autostartExe?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  bubblePos?: { x: number; y: number };
  /** where the user last left the panel, relative to the bubble */
  panelOffset?: { dx: number; dy: number };
}

const DEFAULTS: AppConfig = {
  hookPort: DEFAULT_HOOK_PORT, hideIdleMinutes: 30, opacity: 0.96, alwaysOnTop: true,
  notifications: true, sound: false, compact: false, startExpanded: false, speech: true, checkUpdates: true,
  launchAtLogin: false, runAsAdmin: false,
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
