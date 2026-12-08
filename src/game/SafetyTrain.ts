import type { CarState, SafetyCarState } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

/**
 * The safety-car train: who queues where behind the safety car and how fast
 * each car may go, recomputed by the host every frame.
 *
 *  - Delta time: as soon as the safety car is called every car is held to
 *    `SC_DELTA` — slower than racing, but quicker than the safety car, so
 *    the field closes up on it.
 *  - Pickup: the safety car waits in its bay until the race leader is about
 *    to pass, then pulls out just ahead of it (see RaceManager).
 *  - Queue: behind the safety car the cars line up in road order. Each one
 *    may only close on the car in front to `TRAIN_GAP`, so nobody overtakes.
 *  - Wave-by: cars caught between the safety car and the leader are a lap
 *    down on it (they are ahead on the road, behind in the race), so they
 *    are waved past to unlap themselves and rejoin at the back of the queue.
 *    That keeps the queue in race order.
 *  - Restart: once the safety car is in, the leader sets the pace (still
 *    under delta) and the queue holds until the leader crosses the line.
 */

/** Delta-time speed for every car under the safety car, m/s. */
export const SC_DELTA = 32;
/** A waved-by car may run this fast to unlap itself, m/s. */
export const SC_WAVE_SPEED = 40;
/** Centre-to-centre spacing a car keeps to the one in front in the queue, m. */
export const TRAIN_GAP = 8;
/** How hard the queue closes a gap: extra m/s per metre of spare gap. */
const CLOSE_RATE = 0.8;
/** Under this many metres to the car in front, a car must drop back. */
const TOO_CLOSE = 5.5;

export type TrainRole = 'delta' | 'train' | 'wave' | 'restart';

export interface TrainSlot {
  /** Highest speed allowed this frame, m/s. */
  limit: number;
  role: TrainRole;
  /** 1-based place in the queue behind the safety car (0: not queued). */
  place: number;
}

/** Cars the train rules apply to: on the circuit, in the slot, racing. */
function racing(car: CarState): boolean {
  return !car.finished && !car.parked && !car.deslotted && !car.inPit && car.pitTimer <= 0;
}

/** Laps covered, as a fraction: the order the classification uses. */
function distance(car: CarState, length: number): number {
  return car.lap + car.s / length;
}

/** The race leader among the cars still running. */
export function trainLeader(cars: CarState[], length: number): CarState | undefined {
  let best: CarState | undefined;
  for (const car of cars) {
    if (car.finished || car.parked) continue;
    if (!best || distance(car, length) > distance(best, length)) best = car;
  }
  return best;
}

/** True when the leader has already lapped `car` (passed it on the road). */
export function isLapped(car: CarState, leader: CarState, track: TrackModel): boolean {
  if (car === leader) return false;
  const L = track.length;
  const behindOnRoad = track.forwardDistance(car.s, leader.s);
  const deficit = (distance(leader, L) - distance(car, L)) * L;
  return deficit - behindOnRoad > L / 2;
}

/**
 * The speed limit and role of every car while the safety car is out.
 * Returns an empty map when the safety car is not active.
 */
export function safetyTrain(track: TrackModel, cars: CarState[], sc: SafetyCarState): Map<number, TrainSlot> {
  const slots = new Map<number, TrainSlot>();
  if (!sc.active) return slots;
  const running = cars.filter(racing);
  const leader = trainLeader(cars, track.length);

  // Waiting for the pickup, or the safety car still rolling out of its lane:
  // delta time only, nobody is queued yet.
  const onTrack = sc.phase === 'pacing' || (sc.phase === 'returning' && !!sc.restart);
  if (!onTrack || !leader) {
    for (const car of running) slots.set(car.id, { limit: SC_DELTA, role: 'delta', place: 0 });
    return slots;
  }

  // The queue in road order behind its head: the safety car, or the leader
  // once the safety car has peeled off for the restart.
  const restart = sc.phase === 'returning';
  const headS = restart ? track.wrapS(leader.s + 0.01) : sc.s;
  const queue = [...running].sort((a, b) => track.forwardDistance(a.s, headS) - track.forwardDistance(b.s, headS));
  const leaderAt = queue.indexOf(leader);

  let ahead: { s: number; speed: number } | null = restart ? null : { s: sc.s, speed: sc.speed };
  let place = 0;
  queue.forEach((car, i) => {
    // Cars between the safety car and the leader unlap themselves.
    if (!restart && i < leaderAt) {
      slots.set(car.id, { limit: SC_WAVE_SPEED, role: 'wave', place: 0 });
      return;
    }
    place++;
    let limit = SC_DELTA;
    if (ahead) {
      const gap = track.forwardDistance(car.s, ahead.s);
      limit = Math.min(SC_DELTA, Math.max(0, ahead.speed + (gap - TRAIN_GAP) * CLOSE_RATE));
      if (gap < TOO_CLOSE) limit = Math.min(limit, ahead.speed * 0.8);
    }
    slots.set(car.id, { limit, role: restart ? 'restart' : 'train', place });
    ahead = { s: car.s, speed: Math.min(car.speed, limit) };
  });
  return slots;
}

/** Tyres cool off behind the safety car (to this floor) and need about a lap
 * of racing to come back in. Grip drops by up to `TYRE_COLD_GRIP` when cold. */
export const TYRE_COLD_FLOOR = 0.35;
export const TYRE_COLD_GRIP = 0.07;
const TYRE_COOL_TIME = 25;
const TYRE_WARM_TIME = 14;

/** Step a car's tyre temperature (0 cold … 1 working temperature). */
export function stepTyreTemp(temp: number, underSafety: boolean, speedRatio: number, slide: number, dt: number): number {
  if (underSafety) return Math.max(TYRE_COLD_FLOOR, temp - dt / TYRE_COOL_TIME);
  return Math.min(1, temp + dt * (Math.max(0, speedRatio) + slide) / TYRE_WARM_TIME);
}

/** Grip multiplier for a tyre temperature. */
export function tyreTempGrip(temp: number | undefined): number {
  return 1 - TYRE_COLD_GRIP * (1 - Math.max(0, Math.min(1, temp ?? 1)));
}
