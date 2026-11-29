/**
 * Keeping the app's copy of bets current when live updates go missing.
 *
 * BetDataContext learns about changes from AppSync subscriptions. A phone that puts the app
 * (or a web app in Chrome) in the background can drop that connection without the app
 * noticing for minutes, and every change made meanwhile is lost until a full reload: a bet
 * just joined stayed on the Join tab and never reached Active (reported 2026-11-22).
 *
 * Plain logic, no React Native or Amplify imports, so it is unit tested.
 */

import { OPTION_KEYS, countField, type OptionKey } from '../../amplify/shared/betOptions';

export interface JoinableBet {
  participantUserIds?: string[] | null;
  totalPot?: number | null;
  sideACount?: number | null;
  sideBCount?: number | null;
  sideCCount?: number | null;
  sideDCount?: number | null;
  sideECount?: number | null;
  sideFCount?: number | null;
}

/**
 * The bet as the server has it after `userId` joined `side` for `amount`, from joinBet's
 * answer. Not optimistic: the server has already said "joined". Returns the bet unchanged
 * when the user is already counted, so a live update that arrived first is not counted twice.
 */
export function applyJoin<T extends JoinableBet>(bet: T, userId: string, side: string, amount: number): T {
  const ids = bet.participantUserIds ?? [];
  if (ids.includes(userId) || !(OPTION_KEYS as readonly string[]).includes(side)) return bet;
  const field = countField(side as OptionKey);
  return {
    ...bet,
    participantUserIds: [...ids, userId],
    [field]: (bet[field] ?? 0) + 1,
    totalPot: (bet.totalPot ?? 0) + amount,
  };
}

/** Time away after which coming back reloads the bets: shorter absences rarely drop the connection. */
export const RESYNC_AFTER_AWAY_MS = 30_000;

export function shouldResyncOnReturn(awayMs: number): boolean {
  return awayMs >= RESYNC_AFTER_AWAY_MS;
}

/**
 * Follows Amplify's subscription connection states (ConnectionState in aws-amplify/api) and
 * says when to reload: on reconnecting after a disruption, because changes made while it was
 * down never arrive. The first connection at startup reloads nothing; the initial load
 * covers it.
 */
export function connectionResyncTracker() {
  let disrupted = false;
  return (state: string): boolean => {
    if (state === 'ConnectionDisrupted' || state === 'ConnectionDisruptedPendingNetwork') {
      disrupted = true;
      return false;
    }
    if (state === 'Connected' && disrupted) {
      disrupted = false;
      return true;
    }
    return false;
  };
}
