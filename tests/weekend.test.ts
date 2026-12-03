import { describe, expect, it } from 'vitest';
import { emptyInput } from '../src/core/types';
import { RaceManager } from '../src/game/RaceManager';
import { penaltyTime } from '../src/physics/CarPhysics';
import { disableDeslots, makeTrack } from './helpers';

const noInput = new Map<number, ReturnType<typeof emptyInput>>();

describe('F1 start lights', () => {
  it('runs the five-light sequence with a random hold inside the F1 window', () => {
    disableDeslots();
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'P1', 0);
    race.startSession('race');
    expect(race.session.phase).toBe('countdown');
    // Five lights at 1 s intervals, then a hold of 0.3–3 s before lights out.
    expect(race.session.countdown).toBeGreaterThanOrEqual(4.3 - 1e-9);
    expect(race.session.countdown).toBeLessThanOrEqual(7.0 + 1e-9);

    // Light k switches on after (k - 1) seconds, regardless of the hold.
    for (let k = 1; k <= 5; k++) {
      while (race.time < (k - 1) * 1.0 + 0.05) race.update(0.01, noInput);
      expect(race.session.startLights).toBe(k);
      expect(race.session.phase).toBe('countdown');
    }

    // The lights then go out after the random hold.
    while (race.session.phase === 'countdown') race.update(0.01, noInput);
    expect(race.session.startLights).toBe(0);
    expect(race.session.phase).toBe('running');
    // A staged car never moved: it was given no throttle.
    expect(race.getCar(0)!.speed).toBe(0);
  });

  it('sends a false starter to the back of the grid but lets a perfect anticipation start clean', () => {
    disableDeslots();
    const track = makeTrack();
    const race = new RaceManager(track);
    const human = race.addCar(0, 'H', 0);
    const robot = race.addCar(1, 'AI', 1, true);
    race.startSession('race');
    // With no qualifying behind it, the grid is the join order: the human on
    // pole, the AI in the second box behind.
    expect(track.forwardDistance(robot.s, human.s)).toBeCloseTo(7.5, 4);

    // The human floors it while the lights are still coming on.
    const full = new Map<number, ReturnType<typeof emptyInput>>([
      [0, { ...emptyInput(), throttle: 1 }],
      [1, { ...emptyInput(), throttle: 1 }],
    ]);
    let jumped = false;
    while (race.session.phase === 'countdown') {
      race.update(0.02, full);
      if (!jumped && human.jumpStart) jumped = true;
    }
    // Moved before lights out → demoted behind everyone else, exactly once,
    // with no time penalty on the result.
    expect(jumped).toBe(true);
    expect(human.jumpStart).toBe(true);
    expect(human.penalties).toHaveLength(0);
    expect(penaltyTime(human)).toBe(0);
    expect(race.events.some((e) => e.kind === 'penalty' && e.text.includes('jump start'))).toBe(true);
    // The snapshot carries the verdict, so the offender's own HUD can say
    // why they suddenly sit at the back.
    expect(race.snapshot().cars.find((c) => c.id === 0)!.jumpStart).toBe(true);
    expect(race.snapshot().cars.find((c) => c.id === 1)!.jumpStart).toBe(false);
    // The offender is restaged on the rearmost box and held there: its
    // throttle is ignored until lights out.
    expect(track.forwardDistance(human.s, robot.s)).toBeCloseTo(7.5, 4);
    expect(human.speed).toBe(0);
    // The AI was given the same throttle but waits for lights out.
    expect(robot.jumpStart).toBe(false);
    expect(robot.penalties).toHaveLength(0);
    // Robots only start moving after their human-like launch delay.
    const before = robot.speed;
    race.update(0.01, full);
    expect(robot.speed).toBeGreaterThanOrEqual(before);
  });

  it('keeps a light practice countdown for non-race sessions', () => {
    const race = new RaceManager(makeTrack());
    race.addCar(0, 'P1', 0);
    race.startSession('qualifying');
    expect(race.session.countdown).toBeCloseTo(3.2, 6);
    race.update(3.3, noInput);
    expect(race.session.phase).toBe('running');
    expect(race.session.startLights).toBe(0);
  });
});

describe('race weekend flow', () => {
  function weekendWithTwoHumansAndOneAI() {
    const track = makeTrack();
    const race = new RaceManager(track);
    race.addCar(0, 'A', 0);
    race.addCar(1, 'B', 1);
    race.addCar(2, 'AI 1', 0, true);
    race.startWeekend();
    return { track, race };
  }

  it('starts in practice and switches to qualifying once every human readies', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    expect(race.weekendActive).toBe(true);
    expect(race.weekendStage).toBe('practice');
    expect(race.session.type).toBe('practice');

    // One of two humans ready is not enough — and AI never readies.
    race.setReady(2, true); // robots are ignored
    race.setReady(0, true);
    expect(race.weekendStage).toBe('practice');
    expect(race.readyCarIds).toEqual([0]);

    race.setReady(1, true);
    expect(race.weekendStage).toBe('qualifying');
    expect(race.session.type).toBe('qualifying');
    expect(race.readyCarIds).toEqual([]);
  });

  it('lets a driver take their ready back before everyone is set', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    race.setReady(0, true);
    race.setReady(0, false);
    expect(race.weekendStage).toBe('practice');
    expect(race.readyCarIds).toEqual([]);
  });

  it('flows practice into qualifying when practice time runs out', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    race.update(3.3, noInput);
    expect(race.session.phase).toBe('running');
    race.session.clock = race.session.timeLimit;
    race.update(0.01, noInput);
    expect(race.weekendStage).toBe('qualifying');
    expect(race.session.type).toBe('qualifying');
  });

  it('forms the grid from qualifying results and stages the cars on it', () => {
    const { track, race } = weekendWithTwoHumansAndOneAI();
    race.setReady(0, true);
    race.setReady(1, true);
    expect(race.weekendStage).toBe('qualifying');
    race.update(3.3, noInput);

    // Hot laps: the AI is fastest, B slowest.
    race.getCar(0)!.bestLap = 10;
    race.getCar(1)!.bestLap = 12;
    race.getCar(2)!.bestLap = 8;
    race.session.clock = race.session.timeLimit;
    race.update(0.01, noInput);

    expect(race.weekendStage).toBe('grid');
    expect(race.session.phase).toBe('finished');
    expect(race.grid).toEqual([2, 0, 1]);
    expect(race.session.results.map((r) => r.carId)).toEqual([2, 0, 1]);

    // The field is parked on its grid boxes, pole ahead of second place.
    const pole = race.getCar(2)!;
    const second = race.getCar(0)!;
    expect(pole.position).toBe(1);
    expect(second.position).toBe(2);
    expect(track.forwardDistance(second.s, pole.s)).toBeCloseTo(7.5, 4);
  });

  it('starts the race with grid order preserved once everyone readies up', () => {
    const { track, race } = weekendWithTwoHumansAndOneAI();
    race.setReady(0, true);
    race.setReady(1, true);
    race.update(3.3, noInput);
    race.getCar(0)!.bestLap = 10;
    race.getCar(1)!.bestLap = 12;
    race.getCar(2)!.bestLap = 8;
    race.session.clock = race.session.timeLimit;
    race.update(0.01, noInput);
    expect(race.weekendStage).toBe('grid');

    // Ready up through the grid gate.
    race.setReady(0, true);
    expect(race.weekendStage).toBe('grid');
    race.setReady(1, true);

    expect(race.weekendStage).toBe('race');
    expect(race.session.type).toBe('race');
    expect(race.session.phase).toBe('countdown');
    expect(race.session.countdown).toBeGreaterThanOrEqual(4.3 - 1e-9);
    expect(race.session.countdown).toBeLessThanOrEqual(7.0 + 1e-9);

    // The qualifying order is the starting order on track.
    expect(track.forwardDistance(race.getCar(0)!.s, race.getCar(2)!.s)).toBeCloseTo(7.5, 4);
    expect(track.forwardDistance(race.getCar(1)!.s, race.getCar(0)!.s)).toBeCloseTo(7.5, 4);
  });

  /** Weekend driven into its grid stage with both humans having set a lap. */
  function toGrid() {
    const setup = weekendWithTwoHumansAndOneAI();
    const { race } = setup;
    race.setReady(0, true);
    race.setReady(1, true);
    race.update(3.3, noInput);
    race.getCar(0)!.bestLap = 10;
    race.getCar(1)!.bestLap = 12;
    race.session.clock = race.session.timeLimit;
    race.update(0.01, noInput);
    expect(race.weekendStage).toBe('grid');
    return setup;
  }

  function runGridClock(race: RaceManager, seconds: number) {
    for (let t = 0; t < seconds && race.weekendStage === 'grid'; t += 0.05) race.update(0.05, noInput);
  }

  it('starts the race on the grid timer with only the drivers who pressed READY', () => {
    const { race } = toGrid();
    race.setReady(0, true); // P2 (car 1) never readies up
    runGridClock(race, 40);
    expect(race.weekendStage).toBe('race');
    expect(race.session.type).toBe('race');
    // The absent driver does not take the start: their car is off the grid.
    expect(race.getCar(1)).toBeUndefined();
    expect(race.benchedCarIds).toEqual([1]);
    expect(race.cars.map((c) => c.id).sort()).toEqual([0, 2]);
    expect(race.events.some((e) => e.text.includes('sitting this race out'))).toBe(true);
  });

  it('never starts the race when nobody is ready — the grid just waits', () => {
    const { race } = toGrid();
    runGridClock(race, 120);
    expect(race.weekendStage).toBe('grid');
    // A driver finally readies up: the next expiry (or full READY) starts it.
    race.setReady(1, true);
    runGridClock(race, 40);
    expect(race.weekendStage).toBe('race');
    expect(race.getCar(0)).toBeUndefined();
    expect(race.getCar(1)).toBeDefined();
  });

  it('brings a benched driver back for the next session', () => {
    const { race } = toGrid();
    race.setReady(0, true);
    runGridClock(race, 40);
    expect(race.getCar(1)).toBeUndefined();
    race.cancelWeekend();
    race.startSession('practice');
    expect(race.getCar(1)).toBeDefined();
    expect(race.benchedCarIds).toEqual([]);
  });

  it('lets the host skip through the weekend stages', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    race.skipSession();
    expect(race.weekendStage).toBe('qualifying');
    race.skipSession();
    expect(race.weekendStage).toBe('grid');
    expect(race.session.phase).toBe('finished');
    race.skipSession();
    expect(race.weekendStage).toBe('race');
    expect(race.session.type).toBe('race');
    expect(race.session.phase).toBe('countdown');
  });

  it('ends the weekend when the race is done', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    race.skipSession();
    race.skipSession();
    race.skipSession();
    race.update(8, noInput);
    // Force the finish: everyone crosses the line on the last lap.
    for (const car of race.cars) {
      car.lap = race.session.totalLaps + 1;
      car.finished = true;
      car.finishTime = race.time + car.id;
    }
    race.update(0.01, noInput);
    expect(race.session.phase).toBe('finished');
    expect(race.weekendActive).toBe(false);
    expect(race.weekendStage).toBe('done');
  });

  it('ignores ready toggles outside the gated stages', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    race.skipSession(); // qualifying
    race.setReady(0, true);
    expect(race.readyCarIds).toEqual([]);
    expect(race.weekendStage).toBe('qualifying');
  });

  it('broadcasts weekend progress in the snapshot', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    race.setReady(0, true);
    const snap = race.snapshot();
    expect(snap.weekend.active).toBe(true);
    expect(snap.weekend.stage).toBe('practice');
    expect(snap.weekend.humanCarIds).toEqual([0, 1]);
    expect(snap.weekend.readyCarIds).toEqual([0]);
    expect(snap.weekend.autoIn).toBeNull();
  });

  it('reverts to single sessions when the weekend is cancelled', () => {
    const { race } = weekendWithTwoHumansAndOneAI();
    race.cancelWeekend();
    expect(race.weekendActive).toBe(false);
    race.setReady(0, true);
    expect(race.readyCarIds).toEqual([]);
  });
});
