/**
 * Where is the fastest way round? Drives solo laps with the Hard AI planning
 * its corners at a range of grip fractions and prints the best lap for each,
 * relative to the quickest. After a handling change the optimum should sit
 * at the slide threshold (PHYSICS.slideRatio), not far past it:
 *   npx vite-node scripts/grip-sweep.ts
 * Try other values without editing the physics:
 *   PHYS='{"slideScrub":60}' npx vite-node scripts/grip-sweep.ts
 */
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { RaceManager } from '../src/game/RaceManager';
import { PHYSICS } from '../src/physics/CarPhysics';
import { AI_PROFILES, AIDriver } from '../src/game/AIDriver';

const USES = [0.85, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.3, 1.4, 1.55, 1.7];
const DT = 1 / 60;
Object.assign(PHYSICS, JSON.parse(process.env.PHYS ?? '{}'));
const profile = AI_PROFILES.hard;
Object.assign(profile, { mistakeRate: 0, talentSpread: 0, formSwing: 0 });

console.log(`${'circuit'.padEnd(22)}${USES.map((u) => String(u).padStart(12)).join('')}`);
for (const map of BUILTIN_MAPS.filter((_, i) => i % 4 === 0)) {
  const cells = USES.map((use) => {
    profile.gripUse = use;
    const race = new RaceManager(new TrackModel(map));
    race.addCar(100, 'AI', 0, true);
    race.startSession('practice');
    const driver = new AIDriver(100, 'hard');
    const car = race.cars[0];
    for (let t = 0; car.laps.length < 3 && t < 150; t += DT) {
      race.update(DT, new Map([[100, driver.update(car, race.track, race.cars, DT, race.session)]]));
      race.session.clock = 0;
      // Measure handling, not strategy.
      car.wear = 0;
      car.fuel = 1;
    }
    return { best: Math.min(...car.laps), offs: car.offCount };
  });
  const quickest = Math.min(...cells.map((c) => c.best));
  console.log(map.name.padEnd(22) + cells.map((c) => (`${((c.best / quickest - 1) * 100).toFixed(1)}%${c.offs ? ` ${c.offs}off` : ''}`).padStart(12)).join('')
    + `   best ${quickest.toFixed(2)} s`);
}
