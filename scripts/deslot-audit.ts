/**
 * Deslots a car at many points round every built-in circuit (both lanes,
 * fast and very fast) and reports where it ends up: off the table, far from
 * the road, stuck under a bridge deck, clipping into the road surface, or
 * reslotted somewhere other than where it came off. Run with
 *   npx vite-node scripts/deslot-audit.ts [name filter]
 */
import { emptyInput } from '../src/core/types';
import { createCar, deslot, PHYSICS, stepCar, type PhysicsContext } from '../src/physics/CarPhysics';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';

function ctxFor(track: TrackModel, cars: ReturnType<typeof createCar>[]): PhysicsContext {
  let seed = 7;
  return {
    track, cars, canDrive: true, safetyActive: false, safetySpeed: 20, time: 0,
    emit: () => {}, addPenalty: () => {},
    random: () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; },
  } as unknown as PhysicsContext;
}

const only = process.argv[2]?.toLowerCase();
let problems = 0;
for (const map of BUILTIN_MAPS.filter((m) => !only || m.name.toLowerCase().includes(only))) {
  const track = new TrackModel(map);
  const b = track.bounds();
  const table = { minX: b.minX - 20, maxX: b.maxX + 20, minZ: b.minZ - 20, maxZ: b.maxZ + 20 };
  const notes: Record<string, number> = {};
  const examples: Record<string, string> = {};
  let runs = 0;
  for (let s = 0; s < track.length; s += 7) {
    for (const lane of [0, 1]) {
      for (const mult of [1.6, 2.6]) {
        const car = createCar(0, 'A', lane, track, s, 0);
        const limit = Math.min(PHYSICS.maxSpeed, track.cornerSpeedLimit(s));
        car.speed = Math.min(PHYSICS.maxSpeed, limit * mult);
        const ctx = ctxFor(track, [car]);
        deslot(car, ctx, 'audit');
        runs++;
        let rest = { ...car.world }, restY = car.worldY, maxDist = 0;
        const flag = (k: string, why: string) => {
          notes[k] = (notes[k] ?? 0) + 1;
          examples[k] ??= `s=${s.toFixed(0)} lane=${lane} v=${car.speed.toFixed(0)} ${why}`;
        };
        for (let i = 0; i < 400 && car.deslotted; i++) {
          stepCar(car, emptyInput(), 1 / 60, ctx);
          if (!car.deslotted) break;
          rest = { ...car.world }; restY = car.worldY;
          const p = track.project(car.world);
          maxDist = Math.max(maxDist, Math.abs(p.lateral));
          // Inside a raised deck: in the slab of a road it is over (a car well
          // below it is on the road that passes underneath, which may itself
          // be raised on a hillside).
          const deckY = track.surfaceY(p.s, Math.max(-map.width / 2, Math.min(map.width / 2, p.lateral)));
          if (Math.abs(p.lateral) < map.width / 2 && deckY > 1 && car.worldY > Math.max(0.3, deckY - 1.6) && car.worldY < deckY - 0.4) {
            flag('inside-deck', `y=${car.worldY.toFixed(2)} deck=${deckY.toFixed(2)}`);
          }
          if (!car.falling && car.worldY > 0.15 && Math.abs(p.lateral) > map.width / 2 + 1.5 && deckY < car.worldY - 1) {
            flag('floating', `y=${car.worldY.toFixed(2)} lat=${p.lateral.toFixed(1)}`);
          }
        }
        if (car.deslotted) flag('never-reslotted', '');
        if (rest.x < table.minX || rest.x > table.maxX || rest.z < table.minZ || rest.z > table.maxZ) {
          flag('off-table', `rest=(${rest.x.toFixed(0)},${rest.z.toFixed(0)}) table x ${table.minX.toFixed(0)}..${table.maxX.toFixed(0)} z ${table.minZ.toFixed(0)}..${table.maxZ.toFixed(0)}`);
        }
        if (maxDist > 30) flag('far-from-road', `max ${maxDist.toFixed(0)} m from the road`);
        void restY;
      }
    }
  }
  const keys = Object.keys(notes);
  problems += keys.length;
  console.log(`${map.name.padEnd(20)} ${runs} deslots  bounds x ${b.minX.toFixed(0)}..${b.maxX.toFixed(0)} z ${b.minZ.toFixed(0)}..${b.maxZ.toFixed(0)}`);
  for (const k of keys) console.log(`   ${k}: ${notes[k]}  e.g. ${examples[k]}`);
}
console.log(problems ? `${problems} problem kinds found` : 'no problems');
