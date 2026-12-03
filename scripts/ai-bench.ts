/**
 * Benchmarks the AI drivers: every difficulty drives a few solo laps on
 * every built-in circuit, and a full race against each other, and the
 * script prints lap times, deslots and pit stops. Use it when tuning
 * AIDriver so a change is measured, not guessed. Run with
 *   npx vite-node scripts/ai-bench.ts
 */
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { RaceManager } from '../src/game/RaceManager';
import { AIDriver } from '../src/game/AIDriver';
import type { CarInput, Difficulty } from '../src/core/types';

const DIFFS: Difficulty[] = ['easy', 'medium', 'hard'];
const DT = 1 / 60;

function soloLaps(map: (typeof BUILTIN_MAPS)[number], difficulty: Difficulty, laps = 4) {
  const track = new TrackModel(map);
  const race = new RaceManager(track);
  race.addCar(100, 'AI', 0, true);
  race.startSession('practice');
  const driver = new AIDriver(100, difficulty);
  const car = race.cars[0];
  let t = 0;
  while (car.laps.length < laps && t < 400) {
    const inputs = new Map<number, CarInput>([[100, driver.update(car, track, race.cars, DT, race.session)]]);
    race.update(DT, inputs);
    t += DT;
    // Practice ends at its time limit; keep it running.
    race.session.clock = 0;
  }
  return { best: Math.min(...car.laps), avg: car.laps.reduce((a, b) => a + b, 0) / Math.max(1, car.laps.length), offs: car.offCount };
}

function raceAll(map: (typeof BUILTIN_MAPS)[number]) {
  const track = new TrackModel(map);
  const race = new RaceManager(track);
  const drivers = new Map<number, AIDriver>();
  let id = 100;
  for (const d of DIFFS) {
    for (let i = 0; i < 2; i++) {
      race.addCar(id, `${d}-${i}`, id % 8, true);
      drivers.set(id, new AIDriver(id, d));
      id++;
    }
  }
  race.startSession('race');
  let t = 0;
  let stops = 0;
  const pitting = new Set<number>();
  while (race.session.phase !== 'finished' && t < 900) {
    const inputs = new Map<number, CarInput>();
    for (const [cid, drv] of drivers) {
      const car = race.getCar(cid)!;
      inputs.set(cid, drv.update(car, track, race.cars, DT, race.session));
    }
    race.update(DT, inputs);
    for (const car of race.cars) {
      if (car.pitTimer > 0 && !pitting.has(car.id)) { pitting.add(car.id); stops++; }
      if (car.pitTimer <= 0) pitting.delete(car.id);
    }
    t += DT;
  }
  return { order: race.session.results.map((r) => `${r.name}${r.finished ? '' : '(dnf)'}`).join(' > '), stops, time: t };
}

const totals: Record<string, { lap: number; offs: number }> = {};
for (const map of BUILTIN_MAPS) {
  const row = DIFFS.map((d) => {
    const r = soloLaps(map, d);
    totals[d] = totals[d] ?? { lap: 0, offs: 0 };
    totals[d].lap += r.best;
    totals[d].offs += r.offs;
    return `${d}: ${r.best.toFixed(2)}s (${r.offs} off)`;
  });
  console.log(`${map.name.padEnd(22)} ${row.join('  ')}`);
}
console.log('TOTAL', Object.entries(totals).map(([d, v]) => `${d}: ${v.lap.toFixed(1)}s ${v.offs} offs`).join('  '));
if (!process.argv.includes('--solo')) {
  for (const map of BUILTIN_MAPS.slice(0, 4)) {
    const r = raceAll(map);
    console.log(`RACE ${map.name}: ${r.order} · ${r.stops} stops · ${r.time.toFixed(0)}s`);
  }
}
