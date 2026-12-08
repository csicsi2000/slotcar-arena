/**
 * Wire messages of the social features (predictions, reactions, Driver of
 * the Day, head-to-head identities). Part of `NetMessage`; validated in
 * `validate.ts` like every other message.
 */

/** Car ids per prediction category. */
export interface WirePicks {
  winner?: number;
  deslot?: number;
  fastest?: number;
}

export type SocialMessage =
  /** Guest → host: a (partial) prediction for the next race. */
  | ({ type: 'predict' } & WirePicks)
  /** Host → guest: the predictions as they stand. `open` while picks are
   * taken; `mine` is the receiving peer's own picks; `last` is the race
   * just resolved (names, '' for nobody) with everyone's points. */
  | {
    type: 'predict-state';
    open: boolean;
    round: number;
    picks: ({ name: string } & WirePicks)[];
    board: { name: string; points: number; races: number }[];
    mine?: WirePicks;
    last?: { winner: string; deslot: string; fastest: string; scores: { name: string; points: number }[] };
  }
  /** Guest → host: an emoji reaction from the fixed set. */
  | { type: 'react'; id: string }
  /** Host → guest: a reaction the host accepted, to float over the screen. */
  | { type: 'reaction'; id: string; name: string; colorIndex?: number }
  /** Guest → host: a Driver of the Day vote. */
  | { type: 'dotd-vote'; carId: number }
  /** Host → guest: the Driver of the Day vote. `endsIn` seconds while open;
   * `mine` is the receiving peer's vote; `winner`/`tally` once closed. */
  | {
    type: 'dotd';
    open: boolean;
    endsIn: number;
    candidates: { carId: number; name: string; colorIndex: number }[];
    mine?: number;
    winner?: number;
    tally?: { carId: number; votes: number }[];
  }
  /** Host → guest: the persistent driver id behind each human car, so every
   * driver can keep head-to-head records against the others. */
  | { type: 'drivers'; list: { carId: number; pid: string; name: string }[] };

export type SocialMessageType = SocialMessage['type'];

export const SOCIAL_MESSAGE_TYPES: readonly SocialMessageType[] = [
  'predict', 'predict-state', 'react', 'reaction', 'dotd-vote', 'dotd', 'drivers',
];

export function isSocialMessage(msg: { type: string }): msg is SocialMessage {
  return (SOCIAL_MESSAGE_TYPES as readonly string[]).includes(msg.type);
}
