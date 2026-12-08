/**
 * Prints how the three AI levels (neutral profile, neutral setup, no wear)
 * compare with the medal reference lap, to sanity-check MEDAL_GAPS:
 *   npx vite-node scripts/medal-calibrate.ts
 */
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { RaceManager } from '../src/game/RaceManager';
import { AIDriver } from '../src/game/AIDriver';
import { DEFAULT_SETUP, type CarInput, type Difficulty } from '../src/core/types';

const DT = 1 / 60;

function flying(map: (typeof BUILTIN_MAPS)[number], difficulty: Difficulty): { best: number; offs: number } {
  const track = new TrackModel(map);
  const race = new RaceManager(track);
  race.timeTrial = true;
  race.addCar(0, 'AI', 0, true, 0, { ...DEFAULT_SETUP });
  race.startSession('practice');
  const driver = new AIDriver(0, difficulty, { neutral: true });
  const car = race.cars[0];
  let t = 0;
  while (car.laps.length < 3 && t < 900) {
    race.update(DT, new Map<number, CarInput>([[0, driver.update(car, track, race.cars, DT, race.session)]]));
    t += DT;
  }
  return { best: Math.min(...car.laps.slice(1)), offs: car.offCount };
}

const sums = { easy: 0, medium: 0 };
for (const map of BUILTIN_MAPS) {
  const hard = flying(map, 'hard');
  const medium = flying(map, 'medium');
  const easy = flying(map, 'easy');
  sums.medium += medium.best / hard.best;
  sums.easy += easy.best / hard.best;
  console.log(`${map.name.padEnd(22)} hard ${hard.best.toFixed(2)} (${hard.offs} off)  medium ×${(medium.best / hard.best).toFixed(3)}  easy ×${(easy.best / hard.best).toFixed(3)}`);
}
console.log(`mean: medium ×${(sums.medium / BUILTIN_MAPS.length).toFixed(3)}  easy ×${(sums.easy / BUILTIN_MAPS.length).toFixed(3)}`);
