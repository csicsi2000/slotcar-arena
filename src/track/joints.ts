/** Length of one plastic track piece in metres (a 34.5 cm piece at 1:32, near enough). */
export const JOINT_SPACING = 11;

/** Whole pieces round a lap, so the joints close up at the line. */
export function jointCount(length: number): number {
  return Math.max(1, Math.round(length / JOINT_SPACING));
}

/** Joints crossed driving forward from `from` to `to` (arc lengths on a lap). */
export function jointsCrossed(length: number, from: number, to: number): number {
  const spacing = length / jointCount(length);
  const travelled = ((to - from) % length + length) % length;
  // A jump (reslot, seek, new session) is not driving.
  if (travelled > 25) return 0;
  return Math.floor((from + travelled) / spacing) - Math.floor(from / spacing);
}
