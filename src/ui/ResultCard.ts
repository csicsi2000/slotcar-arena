import { CAR_COLORS, formatTime, type MapDefinition, type ResultRow, type SessionType } from '../core/types';
import type { RaceAward } from '../game/Awards';
import { mapOutline } from './MapThumb';

/**
 * The shareable result card: classification, awards and a thumbnail of the
 * circuit drawn into one PNG, handed to the Web Share API (as a file) or
 * downloaded where sharing files is not supported.
 */

export interface ResultCardData {
  circuit: MapDefinition | null;
  sessionType: SessionType;
  rows: ResultRow[];
  awards: RaceAward[];
  /** The player's own car, highlighted. */
  localId: number;
  date?: Date;
  /** Footer line (where to play). */
  footer?: string;
}

export const CARD_W = 1080;
export const CARD_H = 1350;

const hexOf = (colorIndex: number) => `#${CAR_COLORS[colorIndex % CAR_COLORS.length].toString(16).padStart(6, '0')}`;

/** The gap column: race gap / laps down, or the best-lap gap. */
export function cardGap(rows: ResultRow[], r: ResultRow, race: boolean): string {
  const winner = rows[0];
  if (!winner) return '';
  if (!race) {
    if (r === winner) return r.bestLap > 0 ? formatTime(r.bestLap) : 'No time';
    return r.bestLap > 0 && winner.bestLap > 0 ? `+${(r.bestLap - winner.bestLap).toFixed(3)}` : 'No time';
  }
  if (r === winner) return r.finished ? formatTime(r.totalTime + r.penaltyTime) : `${r.laps} laps`;
  const down = winner.laps - r.laps;
  if (down > 0) return `+${down} lap${down > 1 ? 's' : ''}`;
  if (!r.finished) return 'DNF';
  return `+${(r.finishTime - winner.finishTime).toFixed(3)}`;
}

function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** The circuit outline (the same smoothed centreline as the menu's MapThumb). */
function drawCircuit(ctx: CanvasRenderingContext2D, map: MapDefinition, x: number, y: number, size: number): void {
  const o = mapOutline(map);
  if (!o) return;
  const span = Math.max(o.maxX - o.minX, o.maxZ - o.minZ, 20);
  const scale = (size * 0.86) / span;
  const cx = (o.minX + o.maxX) / 2;
  const cz = (o.minZ + o.maxZ) / 2;
  const px = (p: { x: number; z: number }) => [x + size / 2 + (p.x - cx) * scale, y + size / 2 + (p.z - cz) * scale] as const;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const levels = [...new Set(o.runs.map((r) => r.level))].sort((a, b) => a - b);
  for (const level of levels) {
    for (const pass of [0, 1]) {
      for (const run of o.runs.filter((r) => r.level === level)) {
        ctx.beginPath();
        run.points.forEach((p, i) => { const [a, b] = px(p); if (i === 0) ctx.moveTo(a, b); else ctx.lineTo(a, b); });
        ctx.strokeStyle = pass === 0 ? (level === 0 ? 'rgba(46,230,255,0.25)' : 'rgba(6,9,16,0.95)') : level === 0 ? '#6a7890' : '#8d9ab0';
        ctx.lineWidth = pass === 0 ? 20 : 10;
        ctx.stroke();
      }
    }
  }
  const [sx, sy] = px(o.start);
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(sx, sy, 8, 0, Math.PI * 2);
  ctx.fill();
}

/** Draw the whole card into a 2D context of CARD_W x CARD_H. */
export function drawResultCard(ctx: CanvasRenderingContext2D, data: ResultCardData): void {
  const race = data.sessionType === 'race';
  const rows = [...data.rows].sort((a, b) => a.position - b.position);
  const bg = ctx.createLinearGradient(0, 0, CARD_W, CARD_H);
  bg.addColorStop(0, '#111a2b');
  bg.addColorStop(1, '#05070d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  // A chequered strip along the top.
  for (let i = 0; i < CARD_W / 30; i++) {
    for (let j = 0; j < 2; j++) {
      ctx.fillStyle = (i + j) % 2 ? '#e8eef8' : '#0b0f18';
      ctx.fillRect(i * 30, j * 15, 30, 15);
    }
  }
  const pad = 64;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#2ee6ff';
  ctx.font = '700 30px Rajdhani, Inter, sans-serif';
  ctx.fillText('SLOTCAR ARENA', pad, 96);
  ctx.fillStyle = '#e8eef8';
  ctx.font = '700 64px Rajdhani, Inter, sans-serif';
  ctx.fillText(fitText(ctx, data.circuit?.name ?? 'Race result', 640), pad, 166);
  ctx.fillStyle = '#8d9ab1';
  ctx.font = '500 28px Inter, sans-serif';
  const when = (data.date ?? new Date()).toLocaleDateString();
  const label = race ? 'Race result' : data.sessionType === 'qualifying' ? 'Qualifying' : 'Practice';
  ctx.fillText(`${label} · ${when}`, pad, 210);
  if (data.circuit) {
    ctx.save();
    roundRect(ctx, CARD_W - pad - 260, 52, 260, 260, 24);
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.fill();
    ctx.restore();
    drawCircuit(ctx, data.circuit, CARD_W - pad - 260, 52, 260);
  }

  // Classification.
  let y = 340;
  ctx.font = '600 22px Inter, sans-serif';
  ctx.fillStyle = '#8d9ab1';
  ctx.fillText('POS', pad, y);
  ctx.fillText('DRIVER', pad + 110, y);
  ctx.textAlign = 'right';
  ctx.fillText(race ? 'TIME / GAP' : 'BEST LAP', CARD_W - pad, y);
  ctx.textAlign = 'left';
  y += 20;
  const shown = rows.slice(0, data.awards.length > 4 ? 8 : 10);
  for (const r of shown) {
    const me = r.carId === data.localId;
    if (me) {
      roundRect(ctx, pad - 16, y + 4, CARD_W - pad * 2 + 32, 54, 12);
      ctx.fillStyle = 'rgba(46,230,255,0.12)';
      ctx.fill();
    }
    ctx.fillStyle = r.position <= 3 ? ['#ffd23b', '#d8dee9', '#e0995a'][r.position - 1] : '#e8eef8';
    ctx.font = '700 34px Rajdhani, Inter, sans-serif';
    ctx.fillText(`P${r.position}`, pad, y + 44);
    ctx.fillStyle = hexOf(r.colorIndex);
    roundRect(ctx, pad + 110, y + 18, 18, 26, 5);
    ctx.fill();
    ctx.fillStyle = '#e8eef8';
    ctx.font = `${me ? 700 : 500} 32px Inter, sans-serif`;
    ctx.fillText(fitText(ctx, r.name, 560), pad + 146, y + 43);
    ctx.textAlign = 'right';
    ctx.font = '600 30px Rajdhani, Inter, sans-serif';
    ctx.fillStyle = '#c9d3e3';
    ctx.fillText(cardGap(rows, r, race), CARD_W - pad, y + 43);
    ctx.textAlign = 'left';
    y += 60;
  }
  if (rows.length > shown.length) {
    ctx.fillStyle = '#8d9ab1';
    ctx.font = '500 22px Inter, sans-serif';
    ctx.fillText(`+ ${rows.length - shown.length} more`, pad + 146, y + 26);
    y += 36;
  }

  // Awards, two to a row.
  const awards = data.awards.slice(0, 6);
  if (awards.length) {
    y += 30;
    ctx.fillStyle = '#8d9ab1';
    ctx.font = '600 22px Inter, sans-serif';
    ctx.fillText('AWARDS', pad, y);
    y += 16;
    const colW = (CARD_W - pad * 2 - 20) / 2;
    awards.forEach((a, i) => {
      const x = pad + (i % 2) * (colW + 20);
      const top = y + Math.floor(i / 2) * 104;
      roundRect(ctx, x, top, colW, 92, 16);
      ctx.fillStyle = a.id === 'driverOfTheDay' ? 'rgba(255,210,59,0.12)' : 'rgba(255,255,255,0.05)';
      ctx.fill();
      ctx.font = '40px sans-serif';
      ctx.fillStyle = '#fff';
      ctx.fillText(a.icon, x + 18, top + 60);
      ctx.fillStyle = '#8d9ab1';
      ctx.font = '600 19px Inter, sans-serif';
      ctx.fillText(a.title.toUpperCase(), x + 82, top + 34);
      ctx.fillStyle = '#e8eef8';
      ctx.font = '700 26px Inter, sans-serif';
      ctx.fillText(fitText(ctx, a.name, colW - 100), x + 82, top + 64);
      ctx.fillStyle = '#2ee6ff';
      ctx.font = '500 18px Inter, sans-serif';
      ctx.fillText(fitText(ctx, a.value, colW - 100), x + 82, top + 84);
    });
  }

  ctx.fillStyle = '#5d6b82';
  ctx.font = '500 22px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(data.footer ?? 'Raced in SlotCar Arena — no server, no downloads', CARD_W / 2, CARD_H - 40);
  ctx.textAlign = 'left';
}

export function renderResultCard(data: ResultCardData): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  if (ctx) drawResultCard(ctx, data);
  return canvas;
}

export type ShareOutcome = 'shared' | 'downloaded' | 'cancelled' | 'failed';

/** What sharing needs from the browser (navigator / document in the game,
 * stubs in tests). */
export interface ShareEnv {
  canShare?: (data: { files: File[] }) => boolean;
  share?: (data: { files: File[]; title?: string; text?: string }) => Promise<void>;
  download: (blob: Blob, filename: string) => void;
  makeFile?: (blob: Blob, filename: string) => File;
}

/** Share an image file where the platform can, else download it. */
export async function shareBlob(blob: Blob, filename: string, title: string, env: ShareEnv): Promise<ShareOutcome> {
  try {
    const file = env.makeFile ? env.makeFile(blob, filename) : new File([blob], filename, { type: blob.type || 'image/png' });
    if (env.share && env.canShare?.({ files: [file] })) {
      try {
        await env.share({ files: [file], title, text: title });
        return 'shared';
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return 'cancelled';
        // A refused share (permissions, a busy share sheet) falls through to the download.
      }
    }
  } catch { /* no File constructor: download instead */ }
  try {
    env.download(blob, filename);
    return 'downloaded';
  } catch {
    return 'failed';
  }
}

function browserEnv(): ShareEnv {
  const nav = typeof navigator !== 'undefined' ? navigator as Navigator & {
    canShare?: (data: { files: File[] }) => boolean;
  } : undefined;
  return {
    canShare: nav?.canShare ? (d) => nav.canShare!(d) : undefined,
    share: nav?.share ? (d) => nav.share(d) : undefined,
    download: (blob, filename) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    },
  };
}

/** Render the card and share or download it. */
export async function shareResultCard(data: ResultCardData, env: ShareEnv = browserEnv()): Promise<ShareOutcome> {
  const canvas = renderResultCard(data);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) return 'failed';
  const name = (data.circuit?.name ?? 'race').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'race';
  const title = `${data.circuit?.name ?? 'SlotCar Arena'} — ${data.sessionType} result`;
  return shareBlob(blob, `slotcar-${name}-result.png`, title, env);
}
