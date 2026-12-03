/**
 * Races a field of identical-difficulty AI and counts position changes and
 * deslots, to check the drivers differ enough to overtake. Run with
 *   npx vite-node scripts/ai-overtakes.ts
 */
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { RaceManager } from '../src/game/RaceManager';
import { AIDriver } from '../src/game/AIDriver';
import type { CarInput, Difficulty } from '../src/core/types';

const DT = 1 / 60;
for (const difficulty of ['easy', 'medium', 'hard'] as Difficulty[]) {
  let swaps = 0; let offs = 0; let spreadSum = 0;
  for (const map of BUILTIN_MAPS.slice(0, 4)) {
    const track = new TrackModel(map);
    const race = new RaceManager(track);
    const drivers = new Map<number, AIDriver>();
    for (let i = 0; i < 6; i++) { race.addCar(100 + i, `ai${i}`, i, true); drivers.set(100 + i, new AIDriver(100 + i, difficulty)); }
    race.startSession('race');
    let prev = '';
    let t = 0;
    while (race.session.phase !== 'finished' && t < 900) {
      const inputs = new Map<number, CarInput>();
      for (const [id, d] of drivers) inputs.set(id, d.update(race.getCar(id)!, track, race.cars, DT, race.session));
      race.update(DT, inputs);
      t += DT;
      if (Math.round(t / DT) % 30 === 0 && race.session.phase === 'running') {
        // On-track passes only: ignore the opening lap and cars in the pits.
        const field = race.cars.filter((c) => !c.inPit && c.lap >= 1);
        const order = field.sort((a, b) => (b.lap + b.s / track.length) - (a.lap + a.s / track.length)).map((c) => c.id);
        const key = order.join(',');
        if (prev && field.length === race.cars.length && prev.split(',').length === order.length) {
          const p = prev.split(',');
          order.forEach((id, i) => { if (p[i] !== String(id)) swaps += 0.5; });
        }
        prev = field.length === race.cars.length ? key : '';
      }
    }
    offs += race.cars.reduce((a, c) => a + c.offCount, 0);
    const bests = race.cars.map((c) => Math.min(...c.laps)).filter(isFinite);
    spreadSum += (Math.max(...bests) - Math.min(...bests)) / Math.min(...bests);
  }
  console.log(`${difficulty}: ~${swaps.toFixed(0)} position changes, ${offs} offs, best-lap spread ${(spreadSum / 4 * 100).toFixed(1)}%`);
}
