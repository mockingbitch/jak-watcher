import { BrowserWindow, nativeImage, NativeImage } from 'electron';
import zlib from 'node:zlib';

export const STATE_COLORS: Record<string, string> = {
  busy: '#4f8cff', needs_you: '#ffc233', error: '#ff5c5c', idle: '#8089a0', done: '#3ddc84',
};

/** Owl silhouette used for the tray and the panel logo; eyes carry the state color. */
export function owlSvg(size: number, eye: string, body = '#eef1f7', closed = false): string {
  const eyes = closed
    ? `<path d="M12 28 Q20 23 28 28" fill="none" stroke="${eye}" stroke-width="4" stroke-linecap="round"/><path d="M28 28 Q36 23 44 28" fill="none" stroke="${eye}" stroke-width="4" stroke-linecap="round"/>`
    : `<circle cx="20" cy="28" r="6.5" fill="${eye}"/><circle cx="36" cy="28" r="6.5" fill="${eye}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 56 56">
    <path d="M8 20 L14 6 L22 14 H34 L42 6 L48 20 V36 A20 20 0 0 1 8 36 Z" fill="${body}"/>${eyes}
    <path d="M25 37 L28 42 L31 37 Z" fill="${eye}"/></svg>`;
}

const cache = new Map<string, NativeImage>();

/** Rasterize an SVG string into a NativeImage with a hidden offscreen window (nativeImage has no SVG support). */
export async function svgToImage(svg: string, size: number, scale = 2): Promise<NativeImage> {
  const key = `${size}:${scale}:${svg}`;
  const hit = cache.get(key);
  if (hit) return hit;
  // A throwaway offscreen window per render: a lingering one keeps the app from quitting cleanly.
  const renderer = new BrowserWindow({ width: size * scale, height: size * scale, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  try {
    const html = `<html><body style="margin:0;background:transparent;width:${size * scale}px;height:${size * scale}px">${svg.replace(`width="${size}" height="${size}"`, `width="${size * scale}" height="${size * scale}"`)}</body></html>`;
    const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('svg render timeout')), 3000));
    await Promise.race([renderer.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)), timeout]);
    await new Promise(r => setTimeout(r, 60));
    const shot = await Promise.race([renderer.webContents.capturePage(), timeout]);
    const img = nativeImage.createFromBuffer(shot.toPNG(), { scaleFactor: scale });
    cache.set(key, img);
    return img;
  } finally { renderer.destroy(); }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Owl tray icon; the GPU-backed rasterizer can fail right after startup, so retry, then fall back to a plain dot. */
export async function trayIcon(state: string, log: (m: string) => void = () => {}): Promise<NativeImage> {
  const size = process.platform === 'darwin' ? 18 : process.platform === 'win32' ? 16 : 22;
  const color = STATE_COLORS[state] ?? STATE_COLORS.idle;
  const svg = owlSvg(size, color, '#eef1f7', state === 'idle');
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await svgToImage(svg, size); }
    catch (e: any) { log(`tray render attempt ${attempt}: ${e?.message ?? e}`); await sleep(1000 * attempt); }
  }
  return dotIcon(size, color);
}

// ---- pixel fallback (no GPU involved) ----
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf: Buffer): number { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w: number, h: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
export function dotIcon(size: number, hex: string): NativeImage {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const px = new Uint8Array(size * size * 4);
  const rad = size / 2 - 1, cx = size / 2 - 0.5, cy = size / 2 - 0.5;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x - cx, y - cy); const i = (y * size + x) * 4;
    const a = Math.max(0, Math.min(1, rad - d + 0.5));
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = Math.round(a * 255);
  }
  return nativeImage.createFromBuffer(encodePng(size, size, px));
}
