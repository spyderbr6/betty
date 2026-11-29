import { expect, test, type Page } from '@playwright/test';
import { mockAppSync } from './fixtures/appsync';
import { OTHER_USER, baseHandlers, joinableBet } from './fixtures/data';
import { TEST_USER, signInAs } from './fixtures/session';

/**
 * Joining a bet, as the UI actually does it.
 *
 * The join is one call: the server's joinBet mutation checks it and writes the
 * participant row, the stake and the bet's counts in one transaction
 * (amplify/shared/joinLogic.ts). The app used to make those writes itself, so
 * these tests now pin that it makes none of them: whatever joinBet answers, the
 * card shows it, and no Participant, Transaction, User or Bet write leaves the
 * phone.
 *
 * Joinable bets live on the Live tab, which defaults to a friends-only view, so
 * the fixture has to supply a friendship or the list renders empty.
 */

/** The writes the app used to make itself; none may happen now. */
const CLIENT_MONEY_WRITES = ['createParticipant', 'createTransaction', 'updateUser', 'updateBet', 'deleteParticipant'];

/** joinBet returns AWSJSON: the answer arrives as JSON text. */
const joinAnswer = (answer: Record<string, unknown>) => () => JSON.stringify(answer);

const friendship = {
  id: 'friendship-1',
  user1Id: TEST_USER.userId,
  user2Id: OTHER_USER.id,
  createdAt: new Date().toISOString(),
};

/**
 * The context queries friendships twice — once by user1Id, once by user2Id.
 * Answering both with the same record would make the current user their own
 * friend, so key off which side the filter asked about.
 */
const friendships = (variables: Record<string, unknown>) => {
  const filter = variables.filter as { user1Id?: unknown } | undefined;
  return { items: filter?.user1Id ? [friendship] : [], nextToken: null };
};

const openLiveTab = async (page: Page) => {
  await page.goto('/');
  await expect(page.getByTestId('screen-bets')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-live').dispatchEvent('click');
  await expect(page.getByTestId('screen-live')).toBeVisible({ timeout: 15_000 });
};

const withOpenBet = (over: Record<string, unknown> = {}, me: Record<string, unknown> = {}) =>
  baseHandlers(
    {
      // Indexed query; the friendships Scan is gone. The handler keys off which
      // side the filter asked about, so the user does not become their own friend.
      friendshipsByUser1: () => ({ items: [friendship], nextToken: null }),
      friendshipsByUser2: () => ({ items: [], nextToken: null }),
      betsByStatus: (variables) => ({
        items: variables.status === 'ACTIVE' ? [joinableBet(over)] : [],
        nextToken: null,
      }),
    },
    me
  );

test("a friend's open bet is offered with join controls", async ({ page }) => {
  await signInAs(page);
  await mockAppSync(page, withOpenBet());
  await openLiveTab(page);

  await expect(page.getByTestId('bet-card-bet-open')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('join-side-a')).toBeVisible();
});

test('refuses the join when the balance will not cover the stake', async ({ page }) => {
  await signInAs(page);
  const { calls } = await mockAppSync(page, {
    ...withOpenBet({ betAmount: 25 }, { balance: 5 }),
    // The server checks the balance; the answer carries what it found
    joinBet: joinAnswer({ status: 'refused', reason: 'INSUFFICIENT_FUNDS', balance: 5, required: 25 }),
  });
  await openLiveTab(page);

  await expect(page.getByTestId('join-side-a')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('join-side-a').dispatchEvent('click');

  // Joining is confirmed first — the sheet states the stake and the side, and
  // nothing reaches the server until it is accepted.
  await expect(page.getByTestId('alert-title')).toHaveText('Join Bet');
  await expect(page.getByTestId('alert-message')).toContainText('$25');
  await expect(page.getByTestId('alert-message')).toContainText('Chiefs');
  await page.getByTestId('alert-button-join').dispatchEvent('click');

  await expect(page.getByTestId('alert-title')).toHaveText('Insufficient Balance');
  await expect(page.getByTestId('alert-message')).toContainText('You need $25');
  await expect(page.getByTestId('alert-message')).toContainText('$5.00');

  // Nothing was committed: the card is still joinable, and the only write the
  // app attempted was the join request itself.
  await expect(page.getByTestId('join-side-a')).toBeVisible();
  expect(calls).toContain('joinBet');
  for (const write of CLIENT_MONEY_WRITES) expect(calls).not.toContain(write);
});

const confirmJoin = async (page: Page) => {
  await expect(page.getByTestId('join-side-a')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('join-side-a').dispatchEvent('click');
  await expect(page.getByTestId('alert-title')).toHaveText('Join Bet');
  await page.getByTestId('alert-button-join').dispatchEvent('click');
};

test('a successful join takes the stake and marks the bet joined', async ({ page }) => {
  await signInAs(page);
  const { calls } = await mockAppSync(page, {
    ...withOpenBet({ betAmount: 25 }, { balance: 250 }),
    joinBet: joinAnswer({ status: 'joined', participantId: 'bet-open#user', amount: 25, balance: 225 }),
  });
  await openLiveTab(page);

  await confirmJoin(page);

  await expect(page.getByTestId('alert-title')).toHaveText('Joined Successfully!');
  // The confirmation quotes the balance the server reports after the debit, so
  // it is worth pinning: a wrong figure here means the wrong amount left.
  await expect(page.getByTestId('alert-message')).toContainText('$225.00');

  // One request; the server wrote the participant, the stake and the counts
  expect(calls).toContain('joinBet');
  for (const write of CLIENT_MONEY_WRITES) expect(calls).not.toContain(write);

  // The lists follow at once from the server's answer, with no live update (these tests
  // have none): the bet leaves Join and is on Active, marked joined. They used to wait for
  // a Bet.onUpdate that a phone back from the background could miss, until a reload.
  await page.getByTestId('alert-button-ok').dispatchEvent('click');
  await expect(page.getByTestId('screen-live').getByTestId('bet-card-bet-open')).toHaveCount(0);
  await page.getByTestId('tab-bets').dispatchEvent('click');
  await expect(page.getByTestId('screen-bets').getByTestId('bet-card-bet-open')).toBeVisible({ timeout: 15_000 });
});

test('coming back to the app after a while reloads what live updates missed', async ({ page }) => {
  await signInAs(page);
  // A friend opens a second bet while the app is away; only a reload can find it here
  let reloaded = false;
  const handlers = withOpenBet();
  await mockAppSync(page, {
    ...handlers,
    betsByStatus: (variables) => ({
      items: variables.status === 'ACTIVE'
        ? [joinableBet(), ...(reloaded ? [joinableBet({ id: 'bet-while-away', title: 'Opened while you were away' })] : [])]
        : [],
      nextToken: null,
    }),
  });
  await openLiveTab(page);
  await expect(page.getByTestId('bet-card-bet-open')).toBeVisible({ timeout: 15_000 });
  reloaded = true;

  // Away for a minute: React Native Web's AppState follows document visibility, and the
  // clock moves on while hidden
  const setVisibility = (state: 'hidden' | 'visible', skipMs = 0) =>
    page.evaluate(([s, skip]) => {
      if (skip) {
        const realNow = Date.now.bind(Date);
        Date.now = () => realNow() + (skip as number);
      }
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => s === 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    }, [state, skipMs] as const);
  await setVisibility('hidden');
  await setVisibility('visible', 60_000);

  await expect(page.getByTestId('screen-live').getByTestId('bet-card-bet-while-away')).toBeVisible({ timeout: 15_000 });
});

test('a join the server refuses explains why and leaves the bet joinable', async ({ page }) => {
  await signInAs(page);
  await mockAppSync(page, {
    ...withOpenBet({ betAmount: 25 }, { balance: 250 }),
    // The card was on screen past the deadline: the server, not the card, says no
    joinBet: joinAnswer({ status: 'refused', reason: 'EXPIRED' }),
  });
  await openLiveTab(page);

  await confirmJoin(page);

  await expect(page.getByTestId('alert-title')).toHaveText('Bet Closed');
  await expect(page.getByTestId('join-side-a')).toBeVisible();
});

test('a join request that fails outright says so and changes nothing', async ({ page }) => {
  await signInAs(page);
  const { calls } = await mockAppSync(page, {
    ...withOpenBet({ betAmount: 25 }, { balance: 250 }),
    joinBet: () => null,
  });
  await openLiveTab(page);

  await confirmJoin(page);

  await expect(page.getByTestId('alert-title')).toHaveText('Error');
  await expect(page.getByTestId('join-side-a')).toBeVisible();
  for (const write of CLIENT_MONEY_WRITES) expect(calls).not.toContain(write);
});

const POOL_ODDS = JSON.stringify({ sideAName: 'Chiefs', sideBName: 'Bills', options: ['Chiefs', 'Bills', 'Eagles'] });

test('a pool offers every option, and joining sends the one picked', async ({ page }) => {
  await signInAs(page);
  const sent: Record<string, unknown>[] = [];
  await mockAppSync(page, {
    ...withOpenBet({ odds: POOL_ODDS, sideACount: 1, sideCCount: 0, totalPot: 25 }),
    joinBet: (variables) => {
      sent.push(variables);
      return JSON.stringify({ status: 'joined', participantId: 'bet-open#user', amount: 25, balance: 225 });
    },
  });
  await openLiveTab(page);

  await expect(page.getByTestId('join-side-a')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('join-side-b')).toBeVisible();
  await expect(page.getByTestId('bet-card-bet-open')).toContainText('Eagles');

  await page.getByTestId('join-side-c').dispatchEvent('click');
  await expect(page.getByTestId('alert-message')).toContainText('Eagles');
  await page.getByTestId('alert-button-join').dispatchEvent('click');

  await expect(page.getByTestId('alert-title')).toHaveText('Joined Successfully!');
  expect(sent).toEqual([{ betId: 'bet-open', side: 'C', amount: 25 }]);
  await expect(page.getByTestId('join-side-c')).toBeHidden();
});

test('a head-to-head bet can only be joined on the side left open', async ({ page }) => {
  await signInAs(page);
  await mockAppSync(page, {
    ...withOpenBet({ maxParticipants: 2, sideACount: 1, participantUserIds: [OTHER_USER.id], totalPot: 25 }),
    // Someone else got there first: the server, not the card, says no
    joinBet: joinAnswer({ status: 'refused', reason: 'FULL' }),
  });
  await openLiveTab(page);

  // toContainText: the row's icon is a font glyph, which is text too
  await expect(page.getByTestId('bet-card-bet-open-head-to-head')).toContainText('1 v 1', { timeout: 15_000 });
  await expect(page.getByTestId('bet-card-bet-open-head-to-head')).not.toContainText('Full');
  await expect(page.getByTestId('join-side-b')).toBeVisible();
  await expect(page.getByTestId('join-side-a')).toBeHidden();

  await page.getByTestId('join-side-b').dispatchEvent('click');
  await page.getByTestId('alert-button-join').dispatchEvent('click');
  await expect(page.getByTestId('alert-title')).toHaveText('Bet Full');
});

test('a full head-to-head bet offers no way in', async ({ page }) => {
  await signInAs(page);
  await mockAppSync(
    page,
    withOpenBet({
      maxParticipants: 2,
      sideACount: 1,
      sideBCount: 1,
      participantUserIds: [OTHER_USER.id, 'someone-else'],
      totalPot: 50,
    })
  );
  await openLiveTab(page);

  await expect(page.getByTestId('bet-card-bet-open-head-to-head')).toContainText('Full', { timeout: 15_000 });
  await expect(page.getByTestId('join-side-a')).toBeHidden();
  await expect(page.getByTestId('join-side-b')).toBeHidden();
});
