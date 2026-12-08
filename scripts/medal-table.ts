/**
 * Regenerates src/game/medalTable.ts: drives the medal reference lap (Hard
 * AI, neutral profile and setup, no wear) on every built-in circuit and
 * pins the times. Run after any physics, AI or circuit change that moves
 * them (tests/medals.test.ts fails and says so):
 *   npx vite-node scripts/medal-table.ts
 * Add --check to only print the times and the drift against the pinned table.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { computeReferenceLap, mapLayoutHash, medalTimesFromReference } from '../src/game/Medals';
import { PINNED_MEDALS } from '../src/game/medalTable';

const check = process.argv.includes('--check');
const rows: string[] = [];
for (const map of BUILTIN_MAPS) {
  const t0 = Date.now();
  const ref = computeReferenceLap(map);
  if (!ref) {
    console.warn(`${map.name}: no reference lap`);
    continue;
  }
  const reference = Math.round(ref.lapTime * 1000) / 1000;
  const old = PINNED_MEDALS[map.id]?.reference;
  const m = medalTimesFromReference(reference);
  console.log(`${map.name.padEnd(22)} ref ${reference.toFixed(3)}  gold ${m.gold.toFixed(1)}  silver ${m.silver.toFixed(1)}  bronze ${m.bronze.toFixed(1)}`
    + `${old ? `  (pinned ${old.toFixed(3)}, ${reference - old >= 0 ? '+' : ''}${(reference - old).toFixed(3)})` : '  (new)'}`
    + `${ref.frames ? '' : '  [no clean lap]'}  ${Date.now() - t0} ms`);
  rows.push(`  ${JSON.stringify(map.id)}: { reference: ${reference.toFixed(3)}, hash: '${mapLayoutHash(map)}' },`);
}
if (!check) {
  const file = fileURLToPath(new URL('../src/game/medalTable.ts', import.meta.url));
  writeFileSync(file, `/**
 * Pinned medal reference laps of the built-in circuits. GENERATED — do not
 * edit by hand: run \`npx vite-node scripts/medal-table.ts\` to rewrite it
 * after a physics, AI or circuit change (tests/medals.test.ts tells you
 * when). \`hash\` is the layout hash the value belongs to (mapLayoutHash); a
 * circuit whose layout no longer matches falls back to simulating.
 */
export const PINNED_MEDALS: Record<string, { reference: number; hash: string }> = {
${rows.join('\n')}
};
`);
  console.log(`Wrote ${rows.length} circuits to src/game/medalTable.ts`);
}
