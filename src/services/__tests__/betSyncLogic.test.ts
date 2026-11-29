import { describe, expect, it } from 'vitest';
import { applyJoin, connectionResyncTracker, RESYNC_AFTER_AWAY_MS, shouldResyncOnReturn } from '../betSyncLogic';

const bet = { id: 'b', participantUserIds: ['creator'], totalPot: 5, sideACount: 1, sideBCount: 0 };

describe('applyJoin', () => {
  it('adds the joiner, their option count and their stake', () => {
    expect(applyJoin(bet, 'me', 'B', 5)).toEqual({ id: 'b', participantUserIds: ['creator', 'me'], totalPot: 10, sideACount: 1, sideBCount: 1 });
  });

  it('counts a pool option that had no count yet', () => {
    expect(applyJoin(bet, 'me', 'D', 5)).toMatchObject({ sideDCount: 1, totalPot: 10 });
  });

  it('changes nothing when a live update already counted the join', () => {
    const updated = { ...bet, participantUserIds: ['creator', 'me'], totalPot: 10, sideBCount: 1 };
    expect(applyJoin(updated, 'me', 'B', 5)).toBe(updated);
  });

  it('ignores an option that is not one', () => {
    expect(applyJoin(bet, 'me', 'Z', 5)).toBe(bet);
  });

  it('copies the bet rather than changing it', () => {
    applyJoin(bet, 'me', 'B', 5);
    expect(bet.participantUserIds).toEqual(['creator']);
  });
});

describe('shouldResyncOnReturn', () => {
  it('reloads after a real absence, not a glance away', () => {
    expect(shouldResyncOnReturn(RESYNC_AFTER_AWAY_MS)).toBe(true);
    expect(shouldResyncOnReturn(5 * 60_000)).toBe(true);
    expect(shouldResyncOnReturn(2_000)).toBe(false);
  });
});

describe('connectionResyncTracker', () => {
  it('does not reload for the first connection', () => {
    const next = connectionResyncTracker();
    expect(['Connecting', 'Connected'].map(next)).toEqual([false, false]);
  });

  it('reloads once on reconnecting after a disruption', () => {
    const next = connectionResyncTracker();
    expect(['Connected', 'ConnectionDisrupted', 'Connecting', 'Connected', 'Connected'].map(next)).toEqual([false, false, false, true, false]);
  });

  it('treats a disruption waiting on the network the same way', () => {
    const next = connectionResyncTracker();
    expect(['ConnectionDisruptedPendingNetwork', 'Connected'].map(next)).toEqual([false, true]);
  });
});
