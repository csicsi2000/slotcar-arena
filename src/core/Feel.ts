import { clamp, smoothstep } from './types';

/** Follow-camera pace, 0 (standing) … 1 (flat out). Eased so the first half
 * of the speed range barely moves the lens and the top end really opens it. */
export function paceOf(speed: number, maxSpeed: number): number {
  const v = clamp(speed / maxSpeed, 0, 1);
  return v * v * (3 - 2 * v);
}

/** How hard the pad shakes for a grip load: nothing until the tyres work,
 * full strength where the car starts to slide. */
export function gripRumble(gripLoad: number, slide: number, speed: number): number {
  if (speed < 6) return 0;
  return clamp(smoothstep((gripLoad - 0.72) / 0.4) * 0.55 + slide * 0.6, 0, 1);
}

/** What the grip gauge shows. */
export type GripZone = 'easy' | 'sweet' | 'slide' | 'danger';

export function gripZone(gripLoad: number, slideRatio: number, deslotRatio: number): GripZone {
  if (gripLoad > slideRatio + (deslotRatio - slideRatio) * 0.45) return 'danger';
  if (gripLoad > slideRatio) return 'slide';
  return gripLoad >= 0.8 ? 'sweet' : 'easy';
}
