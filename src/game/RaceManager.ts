import type {
  CarInput, CarState, CarVisual, GameEvent, RaceSnapshot, ResultRow,
  SessionState, SessionType, SafetyCarState,
} from '../core/types';
import { emptyInput, formatTime } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import {
  createCar, nearestTrackPosition, penaltyTime, recoverDeslotted, resolveCarContacts, stepCar,
  type PhysicsContext,
} from '../physics/CarPhysics';
import type { Vec2 } from '../core/types';

const SESSION_CONFIG: Record<SessionType, { timeLimit: number; laps: number }> = {
  practice: { timeLimit: 75, laps: 0 },
  qualifying: { timeLimit: 100, laps: 0 },
  race: { timeLimit: 0, laps: 3 },
};

/** Authoritative race simulation. The host always owns one of these. */
export class RaceManager {
  readonly track: TrackModel;
  readonly cars: CarState[] = [];
  session: SessionState;
  safety: SafetyCarState;
  events: GameEvent[] = [];
  grid: number[] = [];
  time = 0;

  private eventId = 0;
  private recentDeslots: number[] = [];
  /** Wall-clock time of the last safety-car deployment, for the re-deploy cooldown. */
  private lastSafetyDeployAt = -Infinity;

  constructor(track: TrackModel) {
    this.track = track;
    this.session = {
      type: 'practice',
      phase: 'idle',
      countdown: 0,
      clock: 0,
      timeLimit: SESSION_CONFIG.practice.timeLimit,
      totalLaps: 0,
      results: [],
      startTime: 0,
    };
    this.safety = {
      active: false, s: track.safetySpotS, speed: 19, duration: 16,
      remaining: 0, reason: '', spotS: track.safetySpotS, deploying: false,
    };
  }

  addCar(id: number, name: string, colorIndex: number): CarState {
    const s = this.track.wrapS(this.track.length - 22 - this.cars.length * 7);
    const car = createCar(id, name, colorIndex, this.track, s, id % this.track.map.laneCount);
    this.cars.push(car);
    if (!this.grid.includes(id)) this.grid.push(id);
    return car;
  }

  getCar(id: number): CarState | undefined {
    return this.cars.find((c) => c.id === id);
  }

  /** Drop a deslotted car at a world position and try to place it back on the track. */
  recoverCar(id: number, pos: Vec2): boolean {
    const car = this.getCar(id);
    if (!car || !car.deslotted) return false;
    const result = recoverDeslotted(
      car, this.track, pos,
      (c, seconds, reason) => this.addPenalty(c, seconds, reason),
      (text, kind) => this.emit(text, kind),
    );
    this.updatePositions();
    return result;
  }

  /** One-tap recovery: snap the car to the nearest rail and rejoin the race. */
  reslotCar(id: number): boolean {
    const car = this.getCar(id);
    if (!car || !car.deslotted) return false;
    return this.recoverCar(id, nearestTrackPosition(this.track, car.world));
  }

  startSession(type: SessionType): void {
    const cfg = SESSION_CONFIG[type];
    this.session = {
      type,
      phase: 'countdown',
      countdown: 3.2,
      clock: 0,
      timeLimit: cfg.timeLimit,
      totalLaps: cfg.laps,
      results: [],
      startTime: 0,
    };
    this.safety = {
      active: false, s: this.track.safetySpotS, speed: 19, duration: 16,
      remaining: 0, reason: '', spotS: this.track.safetySpotS, deploying: false,
    };
    this.recentDeslots = [];
    this.lastSafetyDeployAt = -Infinity;
    this.events = [];
    this.eventId = 0;

    const order = type === 'race' && this.grid.length
      ? [...this.grid]
      : this.cars.map((c) => c.id);

    order.forEach((id, index) => {
      const car = this.getCar(id);
      if (!car) return;
      const gridS = this.track.wrapS(this.track.length - 7 - index * 7.5);
      car.s = gridS;
      car.prevS = gridS;
      car.speed = 0;
      car.lane = index % this.track.map.laneCount;
      car.targetLane = car.lane;
      car.laneT = 0;
      car.laneCooldown = 0;
      car.laneWish = 0;
      car.laneDir = 1;
      car.mergeCooldown = 0;
      car.recoverGrace = 0;
      car.lateral = this.track.laneOffset(car.lane);
      car.inPit = false;
      car.deslotted = false;
      car.dragging = false;
      car.world = this.track.pointAt(gridS, car.lateral);
      car.worldVel = { x: 0, z: 0 };
      car.worldAngle = this.track.headingAt(gridS);
      car.spin = 0;
      car.lap = 0;
      car.lapStartTime = 0;
      car.lastLap = 0;
      car.bestLap = 0;
      car.laps = [];
      car.wear = 0;
      car.gripPenalty = 0;
      car.slide = 0;
      car.deslotTime = 0;
      car.offCount = 0;
      car.totalTime = 0;
      car.penalties = [];
      car.finished = false;
      car.finishTime = 0;
      car.position = index + 1;
      car.contactCooldown = 0;
      car.inPit = false;
    });

    this.updatePositions();
    this.emit(`${type.toUpperCase()} starting — grid set`, 'info');
  }

  skipSession(): void {
    if (this.session.phase === 'idle') return;
    this.session.phase = 'finished';
    // Always publish a classification, otherwise the results modal is empty.
    this.buildResults();
  }

  triggerSafetyCar(reason = 'Incident on track'): void {
    if (this.safety.active || this.session.phase !== 'running') return;
    // Remember the deployment time in simulation time. Scanning `events` for
    // the old deployment message cannot work: events are pruned quickly.
    this.lastSafetyDeployAt = this.time;
    this.safety.active = true;
    this.safety.deploying = true;
    this.safety.s = this.track.safetySpotS;
    this.safety.speed = 18;
    this.safety.remaining = this.safety.duration;
    this.safety.reason = reason;
    this.emit(`SAFETY CAR DEPLOYED from its bay — ${reason}`, 'warn');
  }

  update(dt: number, inputs: Map<number, CarInput>): void {
    this.time += dt;

    if (this.session.phase === 'countdown') {
      this.session.countdown -= dt;
      if (this.session.countdown <= 0) {
        this.session.countdown = 0;
        this.session.phase = 'running';
        this.session.startTime = this.time;
        this.emit(this.session.type === 'race' ? 'LIGHTS OUT — GO!' : 'Session underway', 'good');
      }
    }

    const running = this.session.phase === 'running';

    if (running) {
      this.session.clock += dt;
      if (this.safety.active) {
        this.safety.s = this.track.wrapS(this.safety.s + this.safety.speed * dt);
        this.safety.remaining -= dt;
        if (this.safety.deploying && this.safety.remaining < this.safety.duration - 4) {
          this.safety.deploying = false;
        }
        if (this.safety.remaining <= 0) {
          this.safety.active = false;
          this.safety.deploying = false;
          this.safety.s = this.track.safetySpotS;
          this.emit('Safety car in — racing resumes', 'good');
        }
      }
    }

    const ctx: PhysicsContext = {
      track: this.track,
      cars: this.cars,
      canDrive: running && !this.safety.active ? true : running,
      safetyActive: this.safety.active,
      safetySpeed: this.safety.speed,
      addPenalty: (car, seconds, reason) => this.addPenalty(car, seconds, reason),
      emit: (text, kind) => this.emit(text, kind),
      random: Math.random,
    };

    for (const car of this.cars) {
      const wasDeslotted = car.deslotted;
      const input = inputs.get(car.id) ?? emptyInput();
      stepCar(car, input, dt, ctx);

      if (running && !wasDeslotted && car.deslotted) {
        this.recentDeslots.push(this.time);
        this.recentDeslots = this.recentDeslots.filter((t) => this.time - t < 6);
        const coolingDown = this.time - this.lastSafetyDeployAt < 24;
        if (this.session.type === 'race' && !coolingDown && (this.recentDeslots.length >= 1)) {
          this.triggerSafetyCar(this.recentDeslots.length >= 2 ? 'Multiple cars off track' : `${car.name} off track`);
        }
      }
    }

    // Resolve all car-to-car interaction after everyone moved. This is what
    // stops a faster car from driving through (and passing) a slower car in
    // the same lane, and applies unsafe lane-change penalties.
    resolveCarContacts(this.cars, ctx);

    if (running) {
      for (const car of this.cars) {
        if (!car.finished) this.checkLap(car);
      }
    }

    this.updatePositions();

    if (running) {
      if (this.session.type === 'practice' || this.session.type === 'qualifying') {
        if (this.session.clock >= this.session.timeLimit) {
          this.session.phase = 'finished';
          this.buildResults();
          this.emit('Session complete', 'good');
        }
      } else if (this.session.totalLaps > 0) {
        const leader = this.leader();
        const allDone = this.cars.length > 0 && this.cars.every((c) => c.finished);
        if (allDone || (leader?.finished && this.time - leader.finishTime > 18)) {
          this.session.phase = 'finished';
          this.buildResults();
          this.emit('Race complete!', 'good');
        }
      }
    }

    this.events = this.events.filter((e) => this.time - e.time < 9).slice(-8);
  }

  private checkLap(car: CarState): void {
    const L = this.track.length;
    if (car.recoverGrace <= 0 && !car.deslotted && car.speed > 1
        && car.prevS > L * 0.78 && car.s < L * 0.22
        && this.track.forwardDistance(car.prevS, car.s) < L * 0.4) {
      car.lap++;
      // The first crossing from the grid starts lap 1; it is not a lap time.
      if (car.lap === 1) {
        car.lapStartTime = this.time;
      } else {
        const lapTime = this.time - car.lapStartTime;
        car.lapStartTime = this.time;
        if (lapTime > 3) {
          car.lastLap = lapTime;
          car.laps.push(lapTime);
          if (car.bestLap <= 0 || lapTime < car.bestLap) {
            car.bestLap = lapTime;
            if (this.session.type === 'qualifying') this.emit(`${car.name} sets a ${formatTime(lapTime)} lap`, 'good');
          }
        }
      }

      if (this.session.type === 'race' && car.lap > this.session.totalLaps) {
        car.finished = true;
        // Use the same wall clock as the "leader finished" grace check below;
        // totalTime excludes countdown/safety time and is not comparable here.
        car.finishTime = this.time + penaltyTime(car);
        this.emit(`${car.name} finishes P${car.position}${penaltyTime(car) > 0 ? ` (+${penaltyTime(car)}s)` : ''}`, 'good');
      }
    }
  }

  private addPenalty(car: CarState, seconds: number, reason: string): void {
    car.penalties.push({ seconds, reason, lap: car.lap });
    this.emit(`${car.name}: +${seconds}s — ${reason}`, 'penalty');
  }

  private leader(): CarState | undefined {
    return [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return (b.lap + b.s / this.track.length) - (a.lap + a.s / this.track.length);
    })[0];
  }

  private updatePositions(): void {
    const order = [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return (b.lap + b.s / this.track.length) - (a.lap + a.s / this.track.length);
    });
    order.forEach((c, i) => { c.position = i + 1; });
  }

  private buildResults(): void {
    const session = this.session;
    const sortQualifying = session.type === 'qualifying';
    const rows: ResultRow[] = this.cars.map((c) => ({
      carId: c.id,
      name: c.name,
      colorIndex: c.colorIndex,
      position: c.position,
      bestLap: c.bestLap,
      totalTime: c.totalTime,
      penaltyTime: penaltyTime(c),
      finishTime: c.finishTime,
      finished: c.finished,
      laps: c.lap,
      lapTimes: [...c.laps],
    }));

    rows.sort((a, b) => {
      if (sortQualifying) {
        const av = a.bestLap > 0 ? a.bestLap : Infinity;
        const bv = b.bestLap > 0 ? b.bestLap : Infinity;
        return av - bv;
      }
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.laps - a.laps;
    });
    rows.forEach((r, i) => { r.position = i + 1; });
    session.results = rows;
    if (sortQualifying) this.grid = rows.map((r) => r.carId);
  }

  emit(text: string, kind: GameEvent['kind'] = 'info'): void {
    this.events.push({ id: ++this.eventId, text, kind, time: this.time });
    if (this.events.length > 12) this.events.shift();
  }

  toVisual(car: CarState): CarVisual {
    return {
      id: car.id,
      name: car.name,
      colorIndex: car.colorIndex,
      s: car.s,
      lateral: car.lateral,
      speed: car.speed,
      inPit: car.inPit,
      deslotted: car.deslotted,
      world: { ...car.world },
      worldAngle: car.worldAngle,
      lane: car.lane,
      lap: car.lap,
      position: car.position,
      bestLap: car.bestLap,
      lastLap: car.lastLap,
      laps: [...car.laps],
      penalties: penaltyTime(car),
      wear: car.wear,
      slide: car.slide,
      finished: car.finished,
    };
  }

  snapshot(): RaceSnapshot {
    return {
      t: this.time,
      cars: this.cars.map((c) => this.toVisual(c)),
      session: { ...this.session, results: this.session.results.map((r) => ({ ...r })) },
      safety: { ...this.safety },
      events: this.events.map((e) => ({ ...e })),
      grid: [...this.grid],
      mapId: this.track.map.id,
    };
  }
}
