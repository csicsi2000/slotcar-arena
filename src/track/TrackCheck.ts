import type { MapDefinition } from '../core/types';
import { validateMap } from './MapFormat';
import { PIT_BRANCH_LENGTH, SAFETY_LANE_LENGTH, TrackModel } from './TrackModel';

export interface TrackIssues {
  /** Hard problems: the track cannot be saved or raced as drawn. */
  errors: string[];
  /** Usability concerns the author should know about, but may accept. */
  warnings: string[];
}

/** Hard floor for a drivable lap, in metres. */
const MIN_LAP = 60;
/** Below this corner radius (m) the spline is unusable; just above it is merely brutal. */
const MIN_RADIUS_HARD = 2.2;
const MIN_RADIUS_WARN = 3.4;

/**
 * Full usability check of a custom map: the portable-format validation of
 * `validateMap` plus everything the spline only reveals once it is built —
 * lap length, corner radii, sections that would clip into each other and the
 * clearance of the box and safety-car lanes. The track editor runs this live
 * and refuses to save or race a track with errors.
 */
export function checkTrack(map: MapDefinition): TrackIssues {
  const result = validateMap(map);
  if (!result.ok || !result.map) return { errors: result.errors, warnings: [] };

  let track: TrackModel;
  try {
    track = new TrackModel(result.map);
  } catch (err) {
    return { errors: [...result.errors, (err as Error).message], warnings: [] };
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const half = result.map.width / 2;

  if (track.length < MIN_LAP) {
    errors.push(`Lap is too short (${Math.round(track.length)} m) — give the track more room`);
  }

  let maxK = 0;
  for (const sample of track.samples) maxK = Math.max(maxK, Math.abs(sample.curvature));
  if (maxK > 1e-4) {
    const radius = 1 / maxK;
    if (radius < MIN_RADIUS_HARD) {
      errors.push(`A corner is impossibly tight (radius ${radius.toFixed(1)} m) — spread the control points`);
    } else if (radius < MIN_RADIUS_WARN) {
      warnings.push(`Very tight hairpin (radius ${radius.toFixed(1)} m) — cars must crawl through it`);
    }
  }

  // Sections that would clip into each other. Coarse sampling keeps the
  // pairwise scan quick in the editor: an overlap is at least one track
  // width wide, far wider than the coarse step.
  const samples = track.samples;
  const step = Math.max(1, Math.floor(samples.length / 600));
  const coarse = samples.filter((_, i) => i % step === 0);
  // 0 = fine, 1 = uncomfortably close (warning), 2 = overlapping (error).
  let severity = 0;
  for (let i = 0; i < coarse.length && severity < 2; i++) {
    const a = coarse[i];
    for (let j = i + 1; j < coarse.length; j++) {
      const b = coarse[j];
      // Same stretch of road (or a legitimate hairpin) — not an overlap.
      if (Math.abs(track.signedDistance(a.s, b.s)) < Math.max(15, result.map.width * 1.5)) continue;
      const d = Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
      // Further apart than the two road surfaces reach: nothing to say.
      if (d > result.map.width * 1.7) continue;
      // A bridge over the spot is fine; anything between levels clips.
      const rise = Math.abs(a.y - b.y);
      if (rise > 3) continue;
      if (d < result.map.width * 0.9 || rise > 0.6) {
        severity = 2;
        break;
      }
      severity = 1;
    }
  }
  if (severity === 2) {
    errors.push('Two sections of the track overlap on the same level — bridge them or move them apart');
  } else if (severity === 1) {
    warnings.push('Two sections of the track pass very close together — cars and scenery may clip');
  }

  /** Nearest distance from (s, lateral) to any centreline sample not part of that stretch. */
  const clearance = (s: number, lateral: number, own: number): number => {
    const p = track.pointAt(s, lateral);
    let best = Infinity;
    for (let k = 0; k < samples.length; k += step) {
      const t = samples[k];
      if (Math.abs(track.signedDistance(s, t.s)) < own) continue;
      best = Math.min(best, Math.hypot(t.pos.x - p.x, t.pos.z - p.z));
    }
    return best;
  };

  // The box lane runs along the outside; another pass of the track must not
  // sit on top of it (or the queue in the lane would drive through a road).
  const pitLen = track.forwardDistance(track.pitEntryS, track.pitExitS);
  if (pitLen < PIT_BRANCH_LENGTH * 2 + 8) {
    warnings.push('The box lane is very short — make the pit start/end further apart');
  }
  for (let d = 0; d <= pitLen; d += 3) {
    const s = track.wrapS(track.pitEntryS + d);
    const clear = clearance(s, track.pitOffset2 + 1.2, 35);
    if (clear < half) {
      errors.push('Another section of the track crosses the box lane — move the pit zone or the track');
      break;
    }
    if (clear < half + 1) {
      warnings.push('The box lane passes very close to another section of the track');
      break;
    }
  }

  // The safety car waits on the inside of the track; a pass over its lane at
  // ground level would be a collision every deployment. Only the middle of
  // the lane is checked — its entry and exit branches are on the road by
  // design.
  for (let d = PIT_BRANCH_LENGTH; d <= SAFETY_LANE_LENGTH - PIT_BRANCH_LENGTH; d += 3) {
    const s = track.wrapS(track.safetyLaneStartS + d);
    if (track.sampleAt(s).y > 0.4) continue;
    const clear = clearance(s, track.safetyLaneLateral(s) - 1.2, 35);
    if (clear < half) {
      errors.push('Another section of the track crosses the safety-car lane');
      break;
    }
    if (clear < half + 1) {
      warnings.push('The safety-car lane passes very close to another section of the track');
      break;
    }
  }

  // The starting grid and the race lights assume table level.
  if (track.sampleAt(0).y > 0.6) {
    warnings.push('The start line is up on a bridge — the grid will form in the air');
  }

  return { errors, warnings };
}
