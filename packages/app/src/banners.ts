/** The part of Electron's Notification used here. */
export interface Banner { show(): void; close(): void }

/**
 * Shows system notifications one at a time and closes each after `ms`.
 * For Linux: GNOME ignores the timeout an app asks for, keeps `critical` notifications until they are dismissed, and
 * keeps the others while the user is not touching the mouse or keyboard. One at a time, because GNOME also shows one
 * at a time: a banner waiting behind another would be closed before it was ever seen.
 */
export class BannerQueue {
  private current?: Banner;
  private timer?: NodeJS.Timeout;
  private waiting: Banner[] = [];
  constructor(private ms = 5000) {}

  add(b: Banner): void {
    this.waiting.push(b);
    if (!this.current) this.next();
  }

  /** Call when a banner was clicked or dismissed, so the next one does not wait for the rest of its time. */
  gone(b: Banner): void {
    if (b !== this.current) return;
    clearTimeout(this.timer);
    this.current = undefined;
    this.next();
  }

  private next(): void {
    const b = this.waiting.shift();
    if (!b) return;
    this.current = b;
    b.show();
    this.timer = setTimeout(() => { b.close(); this.gone(b); }, this.ms);
  }
}
