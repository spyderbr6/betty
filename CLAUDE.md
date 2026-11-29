# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with the SideBet React Native app.

## Quick Commands

- **Development**: `npm start` - Start Expo development server
- **Android**: `npm run android` - Run on Android device/emulator
- **iOS**: `npm run ios` - Run on iOS device/simulator
- **TypeScript**: `npm run typecheck` - Check types (**src/ and App.tsx only**)
- **Backend types**: `npm run typecheck:backend` - Type-check `amplify/`. Amplify runs this on every deploy and **fails the build** on any error, so run it before pushing anything under `amplify/`.
- **Linting**: `npm run lint` - Run ESLint
- **Unit tests**: `npm run test:unit` - Vitest over Lambda logic (`amplify/**/__tests__`) and pure app helpers (`src/config`, `src/services` `__tests__`). `test:unit:watch` for iterating.
- **E2E tests**: `npm run test:e2e` - Build the web bundle and run the Playwright suite
- **E2E (no rebuild)**: `npm run test:e2e:fast` - Re-run against the existing `dist/`. **Only valid if no source changed since the last build** - it will silently test stale code otherwise.
- **EAS BUILD**: 'eas build -p android --profile production' - ASK FIRST DO NOT RUN YOURSELF

## Architecture Overview

SideBet is a peer-to-peer betting platform built with React Native + Expo for mobile deployment, using AWS Amplify Gen2 for backend services.

### Core Technology Stack
- **Frontend**: React Native 0.86 + Expo SDK 57 (React 19.2, Hermes, New Architecture)
- **Backend**: AWS Amplify Gen2 with GraphQL API
- **Database**: DynamoDB with real-time subscriptions
- **Authentication**: AWS Cognito
- **Storage**: AWS S3 for profile pictures
- **State Management**: React Context + useState/useEffect
- **Navigation**: Bottom tabs with native navigation

### Project Structure
```
src/
├── components/
│   ├── betting/          # BetCard, CreateBet components
│   ├── ui/              # Reusable UI components (Header, ModalHeader, modals)
│   ├── Login.tsx        # Authentication forms
│   └── SignUp.tsx
├── contexts/
│   ├── AuthContext.tsx   # User authentication state
│   └── BetDataContext.tsx # Centralized bet/squares state with real-time subscriptions
├── navigation/
│   └── AppNavigator.tsx # Bottom tab navigation
├── screens/             # Main app screens
├── services/            # API integrations (notifications, transactions, image upload)
├── styles/              # Design system tokens
├── types/               # TypeScript definitions
└── utils/               # Helper functions
```

### Key Documentation Files
- **CLAUDE.md** (this file): Main development guide and architecture overview
- **[MODAL_STANDARDS.md](./MODAL_STANDARDS.md)**: **REQUIRED** reading before creating/modifying modals
- **[PUSH_NOTIFICATION_GUIDE.md](./PUSH_NOTIFICATION_GUIDE.md)**: How notifications and push work now: flow, key files, devices, preferences, permissions, platform setup, testing, troubleshooting
- **[STRIPE_GUIDE.md](./STRIPE_GUIDE.md)**: Card deposits and Pro subscriptions — setup, test → production switchover, and payment troubleshooting
- **[docs/NOTIFICATIONS_PLAN.md](./docs/NOTIFICATIONS_PLAN.md)**: Notifications decisions, what's deliberately *not* done (read before "fixing" anything there), pre-launch checklist, on-device checks still to do
- **[SQUARES_GUIDE.md](./SQUARES_GUIDE.md)**: Betting squares — how a game runs, how winners are decided, and what automates it
- **docs/archive/**: Finished implementation plans and audits, kept for reasoning only. Assume they are out of date.
- **todo.md**: Current tasks and project roadmap
- **E2E Testing** (section below): Required reading before adding UI tests or changing auth screens

### UI Components & Alerts

#### CustomAlert System (Cross-Platform Alerts)
**CRITICAL: Always use `showAlert()` instead of `Alert.alert()`**

React Native's `Alert.alert()` uses native system popups that **do not work on web**. The app uses a custom alert system for cross-platform compatibility.

**❌ NEVER DO:**
```typescript
import { Alert } from 'react-native';
Alert.alert('Error', 'Something went wrong'); // Breaks on web!
```

**✅ ALWAYS DO:**
```typescript
import { showAlert } from '../components/ui/CustomAlert';
showAlert('Error', 'Something went wrong'); // Works everywhere!
```

**API Usage:**
```typescript
// Simple alert (single OK button)
showAlert('Title', 'Message');

// Alert with custom buttons
showAlert('Confirm Action', 'Are you sure?', [
  { text: 'Cancel', style: 'cancel' },
  { text: 'Delete', style: 'destructive', onPress: () => handleDelete() }
]);

// Button styles: 'default' | 'cancel' | 'destructive'
```

**Why CustomAlert:**
- ✅ Works on iOS, Android, **and Web**
- ✅ Consistent styling across platforms
- ✅ Supports multiple buttons with different styles
- ✅ Modal-based (not browser alerts that get blocked)
- ✅ Matches app design system

**Controller Setup:**
The `CustomAlertController` is already mounted in `App.tsx` - no additional setup needed.

### Backend Integration
- **GraphQL API**: Targeted `onCreate`/`onUpdate`/`onDelete` subscriptions for real-time updates
- **State Management**: Centralized `BetDataContext` with `useMemo` derived views for bets, squares, and invitations
- **Authentication**: AWS Cognito with secure token management
- **Database**: DynamoDB with GSI query patterns (`betsByStatus`, `squaresGamesByStatus`) and denormalized participant counts
- **File Storage**: S3 with entity-based access controls
- **Real-time**: Targeted GraphQL subscriptions (not `observeQuery`) for incremental state updates
- **Optimistic Updates**: None for bet joins. A join is one call to the server's `joinBet` mutation (`src/services/joinBetService.ts`); when it answers "joined", `recordJoin` applies that answer to the context at once (the bet leaves Join and reaches Active) rather than waiting for `Bet.onUpdate`.
- **Missed live updates**: a phone can drop the subscription connection while the app is in the background. BetDataContext reloads when the app comes back after 30 s or more, and when Amplify reports the subscriptions reconnected after a disruption (`src/services/betSyncLogic.ts`).

### Scheduled Lambda Functions
The app uses AWS Lambda functions with EventBridge schedules for automated background tasks:

#### Function Architecture Pattern
```typescript
// amplify/functions/{function-name}/resource.ts
import { defineFunction } from '@aws-amplify/backend';

export const functionName = defineFunction({
  name: 'function-name',
  entry: './handler.ts',
  environment: {
    AMPLIFY_DATA_GRAPHQL_ENDPOINT: process.env.AMPLIFY_DATA_GRAPHQL_ENDPOINT || '',
  },
  timeoutSeconds: 300, // 5 minutes timeout
  memoryMB: 512,
  schedule: [
    "*/5 * * * ? *"  // Cron expression for scheduling
  ]
});
```

#### Correct Handler Implementation Pattern
```typescript
// amplify/functions/{function-name}/handler.ts
import { EventBridgeHandler } from 'aws-lambda';
import { generateClient } from 'aws-amplify/api';  // IMPORTANT: Use 'aws-amplify/api', not 'aws-amplify/data'
import type { Schema } from '../../data/resource';
import { Amplify } from 'aws-amplify';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import { env } from '$amplify/env/{function-name}';  // Replace {function-name} with actual function name

// CRITICAL: Top-level await configuration - this is required for proper client initialization
const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);

const client = generateClient<Schema>();

// Use EventBridgeHandler type, not generic Handler
export const handler: EventBridgeHandler<"Scheduled Event", null, boolean> = async (event) => {
  console.log('Function triggered:', JSON.stringify(event, null, 2));

  try {
    // Your function logic here
    const result = await yourMainFunction();

    console.log('Function completed:', result);
    return true; // Return boolean for EventBridge

  } catch (error) {
    console.error('Function failed:', error);
    return false; // Return boolean for EventBridge
  }
};

async function yourMainFunction() {
  // Use client.models.ModelName.list/update/create as needed
  // The client is properly configured and ready to use
}
```

#### Required package.json for Functions
```json
{
  "name": "function-name",
  "version": "1.0.0",
  "type": "module",
  "dependencies": {
    "aws-amplify": "^6.15.4"
  },
  "devDependencies": {
    "@types/aws-lambda": "^8.10.152",
    "@types/node": "^24.4.0"
  }
}
```

#### Integration Steps for New Scheduled Functions:

1. **Create Function Directory**: `amplify/functions/{function-name}/`
   - `resource.ts` - Function definition with schedule
   - `handler.ts` - Function implementation
   - `package.json` - Dependencies

2. **Add to Backend** (`amplify/backend.ts`):
   ```typescript
   import { functionName } from './functions/function-name/resource';

   const backend = defineBackend({
     // ... other resources
     functionName,
   });


3. **Add to GraphQL Schema** (`amplify/data/resource.ts`):
   ```typescript
   import { functionName } from "../functions/function-name/resource";

   const schema = a.schema({
     // ... other models

     functionName: a
       .query()
       .arguments({
         triggerTime: a.string().required()  // ISO timestamp when triggered
       })
       .returns(a.boolean())
       .handler(a.handler.function(functionName))
       .authorization((allow) => [allow.authenticated()]),

   }).authorization((allow) => [
     // ... other authorizations
     allow.resource(functionName).to(["query", "listen", "mutate"])
   ]);
   ```

#### Current Scheduled Functions:
- **scheduledBetChecker**: Runs every 5 minutes - Checks for expired ACTIVE bets, moves them to PENDING_RESOLUTION (if participants) or CANCELLED (if no participants)

## Current App Features

### Core Betting System
- **Bet Creation**: Game first (`src/screens/CreateBetScreen.tsx`, pieces in `src/components/createBet/`, decisions in `src/services/createBetFlowLogic.ts`). Built to the Claude Design canvas "Create Bet Final" (https://claude.ai/artifact/7ipPu5NaJzsTxTuoGubDh5); its measurements live in `src/components/createBet/styles.ts`. The Create tab has its own title bar ("New bet", or "‹ Squares" with a back arrow, and the balance) instead of the app `Header`, and mounts the check-in banner and `EventDiscoveryModal` itself. "Bet sent" and "Squares created" are sheets drawn over the screen, not Modals. Tapping a selected suggestion again clears it. Checked in to a game, the screen opens on it: one-tap suggestions fill the question and sides, the teams are the default sides, and friends checked in to the same game start invited. Formats: 2 sides, Pool, 1 v 1 (head-to-head), and Squares (`SquaresSetup`: a list of the next 14 days' games first, with a friend's open grid pointed out; then price, payout preset, who can join and who to notify, which sends squares invitations; decisions in `src/services/squaresSetupLogic.ts`). Closing times are plain durations on purpose: game moments ("End of Q3") were dropped because a game clock cannot be turned into a dependable time; the creator closes a bet early instead ("Close betting now", `endBetEarly`). "Friends / Invited only" is the existing `isPrivate`: a non-private bet or squares game shows only on friends' Join tab (`LiveEventsScreen` reads the friends lists), though anyone with its link or QR code can still join, since `joinBet` checks invitations only on private bets. The server requires a description, so without details the game ("Bills @ Chiefs") or the question stands in. Submitting is one call to the server's `createBetWithStake` mutation (`amplify/shared/createBetLogic.ts`): it re-checks the form and the balance, then writes the bet, the creator's participant row and their stake in one transaction. The app picks the bet id (a UUID, kept across a retry whose outcome is unknown) so a lost answer cannot create a second bet. Invitations to friends are still sent from the app afterwards.
- **Bet Joining**: Confirmation sheet, then the server's `joinBet` mutation (money function; rules in `amplify/shared/joinLogic.ts`). The server checks the bet is open and before its deadline, the stake, the balance, a second join and private-bet invitations, then writes the participant row, the stake and the bet's counts in one ledger transaction. The app writes none of them. Used by `BetCard` and by accepting an invitation (which marks the invitation accepted only after the join succeeds).
- **Bet Types** (`amplify/shared/betOptions.ts`, shared by the server and the app): a bet has two to six options, keyed `'A'` to `'F'`. A two-sided bet has `A` and `B`, named by `odds.sideAName`/`sideBName`. A **pool** has three to six, named in `odds.options` (its first two repeat the side names), counted in `sideACount` … `sideFCount`; whoever picked the winning option splits the pot, and if nobody did every stake is returned. A **head-to-head** bet is two-sided with `maxParticipants: 2`: one opponent, on the side the creator left open (`joinBet` refuses `FULL` / `SIDE_TAKEN`, and the write is guarded on that side's count being 0). Never compare a side to `'A'`/`'B'` in new code: use `betOptions`, `optionName`, `optionCount` and `participantCount`.
- **Bet Resolution**: The creator picks the winner; the app sends that to the server's `resolveBet` mutation (`amplify/shared/resolveLogic.ts`), which checks the caller created the bet, computes every payout and fee from the stakes (Pro looked up on the server), and records the winner, `resolvedAt`, the 48-hour dispute window, each participant's outcome, PENDING winnings (what the wallet shows as pending payouts) and $0 loss records. No money moves until `payout-processor` settles after the window (`settleBet`, which recomputes the payouts). Re-resolving after an upheld dispute cancels the overturned records.
- **Real-time Updates**: Targeted subscriptions via BetDataContext with denormalized participant counts (`sideACount`, `sideBCount`, `participantUserIds`) on the Bet record
- **Bet Sorting**: Automatic sorting by creation time (newest first) with status priority (LIVE > ACTIVE > PENDING_RESOLUTION)
- **State Architecture**: Centralized BetDataContext provides derived views (`myBets`, `joinableBets`, etc.) consumed by BetsScreen and LiveEventsScreen

### Social Features
- **Friend Management**: Send/accept/decline friend requests
- **Friend Discovery**: Search by username, email, or display name
- **Bet Invitations**: Invite friends during bet creation with flexible side choice
- **Profile System**: Editable display names and profile pictures

### Payment Management System
- **Card deposits**: Stripe (see STRIPE_GUIDE.md); the webhook credits the balance through the server's ledger
- **Withdrawals**: to any active Venmo account of the user's. The server's `requestWithdrawal` takes the amount (and computes the 2% fee, waived for Pro) when requested; an admin sends the money and approves, or rejects, which returns it. The admin checks the Venmo handle when approving: accounts are not verified first (owner's decision, 2026-10-05)
- **Unified History**: Single screen showing deposits, withdrawals, bets, wins, refunds
- **Admin Dashboard**: pending deposits and withdrawals, approved or rejected through the server's `adminDecideTransaction`

### Admin Role System
- **Admins are the Cognito `admins` group**, checked by the server on every admin action (`amplify/shared/callerAuth.ts`). See the Admin Role System section below.
- **`User.role`** still drives what the app shows (the Admin Dashboard entry), but grants nothing: anyone could write it on their own record.

### User Experience
- **Authentication**: AWS Cognito with native UI components
- **Navigation**: Bottom tab navigation (Home, Create, My Bets, Friends, Account)
- **Notifications**: Multi-channel notification system with in-app toasts, push notifications, and notification center
- **Profile Pictures**: S3 upload with automatic cleanup

### Push Notification System
- **Provider**: Expo Push Notification Service. **Android FCM is configured**: `google-services.json` is committed and the FCM V1 service-account key is uploaded to EAS. Registration needs a device or emulator with Google Play services (a plain AOSP image fails with `E_REGISTRATION_FAILED`). iOS needs an APNs key once the Apple developer account exists. Web uses Web Push with VAPID keys.
- **Before changing anything notification-related**, read [PUSH_NOTIFICATION_GUIDE.md](./PUSH_NOTIFICATION_GUIDE.md) (how it works) and §3 of [docs/NOTIFICATIONS_PLAN.md](./docs/NOTIFICATIONS_PLAN.md) (what's deliberately left as is).
- **Backend**: `push-notification-sender` is the dispatcher: the Notification table's DynamoDB stream invokes it for every new row (from the app or any Lambda), it applies the recipient's preferences, and sends via Expo and Web Push. Raise a notification by writing the row with `notificationMeta(type)`; never call push directly
- **Platforms**: iOS (APNS) and Android (FCM) via Expo; web via Web Push. Android: one notification channel per category, monochrome icon `assets/notification-icon.png` (after changing it, run `npx expo prebuild --platform android` and commit the regenerated `android/app/src/main/res/drawable-*/` images, which are what EAS builds with; revert the other tracked files prebuild rewrites unless you meant to change them). iOS: badge = unread count, time-sensitive reminders. Web: `public/` holds the service worker, icons, manifest and page template
- **Devices**: one `PushDevice` row per installation, written only by the `device-registry` Lambda (`registerDevice` at sign-in, `unregisterDevice` at sign-out, `setDevicePush` for the per-device switch). Web never prompts for permission without a tap (the feed's soft-ask card, or Settings)
- **Deep Linking**: Taps on every platform go through `src/services/notificationTap.ts`, which holds a tap until the navigator is ready (cold start, or a web tab still signing in). On web the service worker messages an open tab or opens one with `?notification=` (`webPushBridge.ts`)
- **Retention**: DynamoDB TTL on `expiresAt` — notifications 90 days (180 for money/results/refunds), devices 120 days after last seen
- **Authorization**: recipients alone read/update their notifications; preferences and devices are owner-only
- **User Preferences**: Per-category alerts and feed visibility (money, results, refunds and disputes always stay in the feed), quiet hours in the user's timezone, per-device push switch. Logic in `amplify/shared/notificationPreferencesLogic.ts`
- **Testing**: Requires EAS development build on physical device. Server-raised notifications are checked end to end against the sandbox by `scripts/sandbox-notifications-check.mjs` (every type, its producer, recipient and tap: PUSH_NOTIFICATION_GUIDE.md §3). On a device, `scripts/sandbox-push-drive.mjs` sends one push per category to the signed-in sandbox user (PUSH_NOTIFICATION_GUIDE.md §8); it needs a device, so it is not part of `test:e2e`

### Technical Integrations
- **GitHub Feedback**: Automatic issue creation from in-app feedback
- **Environment Management**: Secure token storage with react-native-dotenv
- **Type Safety**: Full TypeScript coverage with proper type definitions

## Database Schema

### Core Models
```typescript
// User Profile
User {
  id: string
  email: string
  displayName?: string
  profilePictureUrl?: string
  role: 'USER' | 'ADMIN' | 'SUPER_ADMIN'  // User role for access control
  balance: number
  trustScore: number
  totalBets: number
  totalWinnings: number
  winRate: number
  createdAt: datetime
  updatedAt: datetime
}

// Betting System
Bet {
  id: string
  title: string
  description: string
  betAmount: number
  sideAName: string
  sideBName: string
  status: 'ACTIVE' | 'PENDING_RESOLUTION' | 'RESOLVED' | 'CANCELLED'
  creatorId: string
  winningSide?: string
  isPrivate: boolean
  // Denormalized participant data (avoids N+1 participant queries)
  sideACount: number          // Count of Side A participants
  sideBCount: number          // Count of Side B participants
  participantUserIds: string[] // User IDs of all participants
  totalPot: number
  createdAt: datetime
  expiresAt: datetime
}

BetParticipant {
  id: string
  betId: string
  userId: string
  side: string
  amount: number
  joinedAt: datetime
}

// Social Features
FriendRequest {
  fromUserId: string
  toUserId: string
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED'
  message?: string
  createdAt: datetime
}

Friendship {
  user1Id: string  // Lexicographically smaller ID
  user2Id: string  // Lexicographically larger ID
  createdAt: datetime
}

BetInvitation {
  betId: string
  fromUserId: string
  toUserId: string
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED'
  invitedSide: string
  expiresAt: datetime
}

// Notifications (types and categories: amplify/shared/notificationCatalog.ts)
Notification {
  userId: string            // recipient (Cognito sub); only they can read it
  type: NotificationType
  category: NotificationCategory  // from notificationMeta(type)
  expiresAt: number         // epoch seconds; DynamoDB TTL deletes the row after this
  title: string
  message: string
  isRead: boolean
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT'  // delivery urgency only; does not decide push
  relatedBetId?: string
  relatedUserId?: string
}

PushDevice {               // one per installation; id = `${userId}#${installationId}`
  userId: string
  installationId: string
  platform: 'IOS' | 'ANDROID' | 'WEB'
  token: string            // Expo token, or Web Push subscription JSON
  pushEnabled: boolean     // per-device switch
  isActive: boolean
  expiresAt: number        // TTL, pushed forward on every registration
}

NotificationPreferences {
  userId: string
  pushEnabled: boolean
  inAppEnabled: boolean
  alertMutedCategories: string[]
  feedMutedCategories: string[]   // ignored for money/results/refunds/disputes
  quietHoursEnabled: boolean
  quietStartMinute?: number       // minutes after local midnight
  quietEndMinute?: number
  timezone?: string               // IANA; copied from the device at registration
}

// Payment Management
PaymentMethod {
  id: string
  userId: string
  type: 'VENMO' | 'PAYPAL' | 'BANK_ACCOUNT' | 'CASH_APP'
  venmoUsername?: string
  venmoPhone?: string
  venmoEmail?: string
  isVerified: boolean
  verifiedAt?: datetime
  verificationMethod?: 'MANUAL' | 'MICRO_DEPOSIT' | 'TRANSACTION_ID'
  isDefault: boolean
  isActive: boolean
  displayName: string
  createdAt: datetime
}

Transaction {
  id: string
  userId: string
  type: 'DEPOSIT' | 'WITHDRAWAL' | 'BET_PLACED' | 'BET_WON' | 'BET_CANCELLED' | 'BET_REFUND' | 'ADMIN_ADJUSTMENT'
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
  amount: number
  balanceBefore: number
  balanceAfter: number
  paymentMethodId?: string
  venmoTransactionId?: string
  venmoUsername?: string
  relatedBetId?: string
  relatedParticipantId?: string
  notes?: string
  failureReason?: string
  processedBy?: string
  createdAt: datetime
  processedAt?: datetime
  completedAt?: datetime
}
```

## AWS Storage Configuration

### S3 Storage Setup
```typescript
// amplify/storage/resource.ts
defineStorage({
  name: 'sidebet-user-uploads',
  access: (allow) => ({
    'profile-pictures/{entity_id}/*': [
      allow.entity('identity').to(['read', 'write', 'delete'])
    ]
  })
})
```

### Image Upload Service
```typescript
// src/services/imageUploadService.ts
updateProfilePicture(userId, currentUrl?) -> {
  1. Request camera/photo permissions
  2. Launch image picker with square crop
  3. Upload to S3 with unique filename
  4. Generate public URL (1-year expiry)
  5. Delete old image (cleanup)
  6. Return new profile picture URL
}
```

### BetDataContext (Centralized Bet & Squares State)
```typescript
// src/contexts/BetDataContext.tsx
// Single source of truth for all bet and squares data across the app.
// Uses targeted GraphQL subscriptions instead of observeQuery to avoid
// full dataset refetches on every change.

// Architecture:
// 1. Initial bulk load: Parallel GSI queries for bets, squares, purchases, invitations, friendships
// 2. 11 targeted subscriptions: Bet/SquaresGame onCreate/onUpdate/onDelete,
//    BetInvitation/SquaresInvitation onCreate/onUpdate, Friendship/SquaresPurchase onCreate
// 3. Derived state via useMemo: Automatically recomputes filtered lists when underlying data changes

// Denormalized Bet Fields (eliminates participant queries for list views):
//   sideACount: number    — count of Side A participants
//   sideBCount: number    — count of Side B participants
//   participantUserIds: string[]  — user IDs of all participants

// Derived State (all via useMemo):
myBets: Bet[]                          // Bets where user is creator OR participant
joinableBets: Bet[]                    // ACTIVE bets user can join (respects isPrivate)
joinableFriendsBets: Bet[]             // Subset of joinableBets from friends
mySquaresGames: SquaresGame[]          // Games where user is creator OR has purchased
joinableSquaresGames: SquaresGame[]    // ACTIVE squares games user can join
joinableFriendsSquaresGames: SquaresGame[]
betInvitations: BetInvitation[]        // Pending bet invitations for user
squaresInvitations: SquaresInvitation[] // Pending squares invitations for user

// Actions:
acceptBetInvitation(invitation, side) -> Promise<boolean>  // joins via joinBet, then marks it accepted
recordJoin(bet, side, amount) -> void                // apply a join joinBet confirmed (BetCard and invitations call it)
declineBetInvitation(invitation) -> Promise<void>
refresh() -> Promise<void>                         // Force full reload

// Usage in screens:
const { myBets, joinableBets, betInvitations, refresh } = useBetData();
```

**Important:** `bulkLoadingService.ts` still exists but is **dead code** — no screens import from it. All data loading goes through BetDataContext.

### Money (server-side ledger)

**Balances change only on the server.** The `money` Lambda (`amplify/functions/money/`) is
the one place a balance or money record is written: each movement is a single DynamoDB
transaction (compare-and-swap on the balance, a fixed id per movement so retries cannot
double-pay, never below zero) built by `amplify/shared/ledgerLogic.ts`. The scheduled
Lambdas and the Stripe webhook reach it through `amplify/shared/moneyClient.ts`; the app
reaches it through user-facing mutations (`joinBet`, `createBetWithStake`, `resolveBet`,
`acceptBetResult`, `endBetEarly`, `fileDispute`, `buySquares`, `cancelSquaresGame`,
`requestWithdrawal`, `ensureMyUserRecord`, and the admin ones). **The data rules enforce
it** (step 5): the app cannot create or update Bet, Participant, Transaction, Dispute or the
squares purchase/payout rows, and on User it writes only its own profile fields (balance,
role, trust, stats, subscription and Stripe fields are read-only to every user). Lambdas
write through IAM. Builds older than `AppConfig` 'global'.minimumVersion see only an update
screen (`src/components/UpdateRequired.tsx`). The plan and its history are in
[docs/SECURITY_PLAN.md](./docs/SECURITY_PLAN.md). Do not add a new balance write anywhere
else, and do not loosen a model's rules to make a client write work: add a mutation. Sandbox checks: `scripts/sandbox-money-check.mjs` and
`scripts/sandbox-money-flows-check.mjs` (sandbox only; they refuse other endpoints).

### Transaction Service
```typescript
// src/services/transactionService.ts
// Complete transaction management with automatic balance updates

// Core Functions:
TransactionService.createTransaction(params) -> Promise<Transaction>
  - Creates transaction record with automatic balance calculation
  - Validates sufficient balance for debits
  - Updates user balance for COMPLETED transactions
  - Records balanceBefore and balanceAfter for audit trail

TransactionService.createDeposit(userId, amount, paymentMethodId, venmoTransactionId) -> Promise<Transaction>
  - Creates PENDING deposit (requires admin approval)
  - Does NOT update balance until admin approves

TransactionService.createWithdrawal(userId, amount, paymentMethodId, venmoUsername) -> Promise<Transaction>
  - Creates PENDING withdrawal (requires admin processing)
  - Validates sufficient balance before creating request

TransactionService.recordBetPlacement(userId, amount, betId, participantId) -> Promise<Transaction>
  - NO CALLERS (to be deleted, security plan step 3g): joining uses the joinBet mutation and
    creating a bet uses createBetWithStake, both of which take the stake on the server

TransactionService.recordBetWinnings / recordBetCancellation / recordBetLoss
  - NO CALLERS (to be deleted, step 3g). Winnings are paid by payout-processor through the
    money function; refunds by the scheduled checkers; losses are recorded by resolveBet

TransactionService.getUserTransactions(userId, options?) -> Promise<Transaction[]>
  - Get user's transaction history with filtering
  - Supports type filter (DEPOSIT, WITHDRAWAL, BET_PLACED, etc.)
  - Sorted by date (newest first)

TransactionService.updateTransactionStatus(transactionId, status, failureReason?, processedBy?) -> Promise<boolean>
  - Admin function to approve/reject transactions
  - Updates balance when deposit/withdrawal is COMPLETED
  - Sends notifications for status changes

// Usage Examples:
// User requests deposit (manual admin approval needed)
const deposit = await TransactionService.createDeposit(
  userId,
  100,
  paymentMethodId,
  'venmo-transaction-id-here'
);

// Admin approves deposit
await TransactionService.updateTransactionStatus(
  depositId,
  'COMPLETED',
  undefined,
  adminUserId
);
```

### Payment Method Service
```typescript
// src/services/paymentMethodService.ts
// Manage user payment methods (Venmo, PayPal, etc.)

// Core Functions:
PaymentMethodService.createPaymentMethod(params) -> Promise<PaymentMethod>
  - Add new Venmo/PayPal/Bank account
  - Validates Venmo username format
  - Automatically sets as default if first method

PaymentMethodService.getUserPaymentMethods(userId, activeOnly?) -> Promise<PaymentMethod[]>
  - Get all payment methods for user
  - Sorted by default first, then creation date

PaymentMethodService.verifyPaymentMethod(paymentMethodId, verificationMethod) -> Promise<boolean>
  - Admin function to verify payment method
  - Required before withdrawals allowed

PaymentMethodService.setDefaultPaymentMethod(userId, paymentMethodId) -> Promise<boolean>
  - Set payment method as default
  - Clears other defaults automatically

PaymentMethodService.removePaymentMethod(paymentMethodId) -> Promise<boolean>
  - Soft delete (marks as inactive)
  - Does not delete transaction history

PaymentMethodService.validateVenmoUsername(username) -> boolean
  - Validates format: 5-30 characters, alphanumeric, hyphens, underscores

// Usage Examples:
// User adds Venmo account
const method = await PaymentMethodService.createPaymentMethod({
  userId,
  type: 'VENMO',
  venmoUsername: '@johndoe',
  venmoEmail: 'john@example.com',
  isDefault: true
});

// Admin verifies payment method
await PaymentMethodService.verifyPaymentMethod(
  methodId,
  'MANUAL'
);
```

## Admin Role System

**Admin is the Cognito `admins` group** (`amplify/auth/resource.ts`), checked by the money
function on every admin action: approving or rejecting deposits and withdrawals
(`adminDecideTransaction`), releasing a stuck squares game (`cancelSquaresGame`) and, from
step 3e-2, resolving disputes. The caller's groups come from their Cognito token, which no user
can edit. It used to be the `User.role` field, checked on the phone; users could write their
own record, so anyone could make themselves an admin.

`User.role` (`USER` / `ADMIN` / `SUPER_ADMIN`) still decides what the app shows, such as the
Admin Dashboard entry on the Account screen, and grants nothing. An admin needs both: the role
to see the dashboard, and the group for the server to accept what they do there.

### Granting admin access

Owner's decision: the group holds only the owner's account.

1. **Group** (what the server checks): Cognito console, the user pool, Groups, `admins`, Add
   users. The user signs out and in again so their token carries the group.
2. **Role** (what the app shows): set `role` to `ADMIN` on their User row (DynamoDB console).

### What an admin decides

- **Withdrawals**: requested through `requestWithdrawal`, which took the amount already.
  Approving (after sending the money to the Venmo handle shown) completes it; rejecting returns
  the money. A withdrawal requested by an older app version took nothing when requested, so
  approving it takes the money then (and is refused if the balance no longer covers it).
- **Card deposits** Stripe has not confirmed (check the PaymentIntent in Stripe first; the
  approval asks for its last four characters): approving credits it, optionally a lower amount
  received.
- Each decision moves the money and the status together, only while the row is PENDING, so a
  double tap or a decision racing the Stripe webhook cannot move money twice. The user is
  notified and their trust score adjusted (`src/config/trustScoreConfig.ts`), as before.

The dashboard lists pending deposits and withdrawals, filters by type, and shows the user,
Venmo handle, amounts and fee.

## SideBet Design System Architecture

### Design System Overview
The app uses a comprehensive design system located in `src/styles/` that provides consistent styling across all platforms. **ALWAYS use design system tokens instead of hardcoded values.**

### Core Design Tokens
```typescript
import { colors, typography, spacing, shadows, textStyles, commonStyles } from '../styles';
```

#### Colors (`colors.*`)
- **Surface Colors**: `colors.background`, `colors.surface`, `colors.surfaceLight`
- **Text Colors**: `colors.textPrimary`, `colors.textSecondary`, `colors.textMuted`, `colors.textInverse`
- **Semantic Colors**: `colors.primary`, `colors.secondary`, `colors.success`, `colors.error`, `colors.warning`
- **Betting Colors**: `colors.live`, `colors.active`, `colors.pending`
- **UI Colors**: `colors.border`, `colors.divider`

#### Typography (`typography.*` and `textStyles.*`)
- **Font Scales**: `typography.fontSize.*` (xs, sm, base, lg, xl, 2xl, 3xl, 4xl)
- **Font Weights**: `typography.fontWeight.*` (normal, medium, semibold, bold, black)
- **Font Families**: `typography.fontFamily.*` (regular, bold, mono)
- **Pre-built Text Styles**: `textStyles.*` (h1-h4, body, bodySmall, caption, label, button, odds, amount, balance, pot, status)

#### Spacing (`spacing.*`)
- **Base Spacing**: `spacing.xs`, `spacing.sm`, `spacing.md`, `spacing.lg`, `spacing.xl`
- **Specialized Spacing**: `spacing.betting.*`, `spacing.card.*`, `spacing.button.*`, `spacing.padding.*`
- **Border Radius**: `spacing.radius.*` (xs, sm, md, lg, xl)

#### Shadows (`shadows.*`)
- **Component Shadows**: `shadows.card`, `shadows.betCard`, `shadows.liveBetCard`
- **Interactive Shadows**: `shadows.button`, `shadows.buttonPressed`
- **Layout Shadows**: `shadows.header`, `shadows.tabBar`

### Pre-built Component Styles (`commonStyles.*`)
**CRITICAL: Use these predefined patterns instead of creating custom styles**

#### Layout Patterns
```typescript
commonStyles.flexCenter       // Centered flex layout
commonStyles.flexBetween     // Space-between flex layout
commonStyles.backgroundCard  // Standard card background
commonStyles.border         // Standard border styling
```

#### Betting Components
```typescript
commonStyles.betCard         // Standard bet card layout
commonStyles.liveBetCard     // Live bet card with accent border
commonStyles.statusBadge     // Status indicator styling
```

#### Interactive Elements
```typescript
commonStyles.primaryButton   // Primary button styling
commonStyles.secondaryButton // Secondary button styling
commonStyles.textInput       // Standard text input styling
```

#### Navigation & Layout
```typescript
commonStyles.header          // Header component styling
commonStyles.tabBar          // Tab bar styling
commonStyles.screenContainer // Full screen container
commonStyles.safeArea        // Safe area container
```

### Design System Enforcement Rules

#### ✅ ALWAYS DO:
```typescript
// Use design system tokens
fontSize: typography.fontSize.base,
color: colors.textPrimary,
marginBottom: spacing.sm,
...textStyles.h4,
...commonStyles.betCard,
```

#### ❌ NEVER DO:
```typescript
// Hardcoded values
fontSize: 16,                    // Use typography.fontSize.base
color: '#333333',               // Use colors.textPrimary
marginBottom: 2,                // Use spacing.xs
fontWeight: '600',              // Use typography.fontWeight.semibold
fontFamily: 'System',           // Use typography.fontFamily.regular
gap: spacing.sm,                // NOT supported in React Native
paddingVertical: 2,             // Use spacing.xs/2 or similar
```

#### Component Development Pattern:
```typescript
const styles = StyleSheet.create({
  container: {
    ...commonStyles.betCard,        // Start with predefined pattern
    // Only add specific overrides if absolutely necessary
  },
  title: {
    ...textStyles.h4,              // Use predefined text style
    color: colors.textPrimary,     // Use semantic colors
    marginBottom: spacing.xs,      // Use spacing scale
  },
});
```

### Platform Consistency Guidelines
- **Typography**: Use `textStyles.*` patterns for consistent font rendering across iOS/Android
- **Android Typography**: Add `includeFontPadding: false` to small text styles for tighter rendering
- **Spacing**: Use `spacing.*` scale to ensure proper touch targets and visual hierarchy
- **Layout**: NEVER use `gap` property - use margins on child elements instead
- **Text Inputs**: Always include `textAlignVertical: 'center'` for Android alignment
- **Colors**: Use semantic color names (`colors.textPrimary`) not hex values for theme consistency
- **Shadows**: Use `shadows.*` patterns for proper elevation on both platforms

### Design System Validation
Before any component work:
1. Check if `commonStyles.*` has a matching pattern
2. Use `textStyles.*` for all typography needs
3. Verify all colors exist in `colors.*`
4. Confirm spacing values exist in `spacing.*`
5. Never hardcode numeric values for fonts, colors, or spacing

## Modal Standards

### Overview
**IMPORTANT**: When creating or modifying any modal component, you **MUST** follow the standardized modal pattern documented in [MODAL_STANDARDS.md](./MODAL_STANDARDS.md).

### Quick Reference for Modal Implementation

#### Required Modal Configuration
```typescript
import { ModalHeader } from '../components/ui/ModalHeader';
import { SafeAreaView } from 'react-native-safe-area-context';

<Modal
  visible={visible}
  animationType="slide"
  presentationStyle="fullScreen"  // ✅ REQUIRED - Never use "pageSheet"
  onRequestClose={onClose}         // ✅ REQUIRED - Android back button
>
  <SafeAreaView style={styles.container} edges={['top']}>
    <ModalHeader title="Modal Title" onClose={onClose} />
    {/* Modal content */}
  </SafeAreaView>
</Modal>
```

#### Why These Standards Exist
1. **Prevents Modal Stacking**: Using `ModalHeader` instead of custom headers prevents users from opening infinite modals
2. **ADA/WCAG Compliance**: Ensures 7.5:1+ contrast ratios for accessibility
3. **Consistency**: All modals follow identical UX patterns
4. **Platform Compatibility**: Proper safe area handling for notched devices

#### Key Rules
- ✅ **DO**: Always use `ModalHeader` component for modal headers
- ✅ **DO**: Use `presentationStyle="fullScreen"` for all modals
- ✅ **DO**: Wrap modal content in `SafeAreaView` with `edges={['top']}`
- ✅ **DO**: Use high contrast colors (`textPrimary` or `textSecondary`)
- ❌ **DON'T**: Create custom header layouts with logo, balance, or notification bell
- ❌ **DON'T**: Use `presentationStyle="pageSheet"` (causes header overlap issues)
- ❌ **DON'T**: Use `textMuted` for important modal content (fails ADA contrast)

#### Modal with Action Button Example
```typescript
<ModalHeader
  title="Send Feedback"
  onClose={onClose}
  rightComponent={
    <TouchableOpacity
      style={styles.submitButton}
      onPress={handleSubmit}
      disabled={!isValid}
    >
      <Text style={styles.submitButtonText}>Submit</Text>
    </TouchableOpacity>
  }
/>
```

#### Complete Documentation
For comprehensive details, examples, and accessibility requirements, see:
**[MODAL_STANDARDS.md](./MODAL_STANDARDS.md)**

This includes:
- Detailed component usage
- Accessibility compliance checklist
- Layout specifications
- Migration guide for existing modals
- Anti-patterns to avoid
- Code examples for all scenarios

## Unit Testing (Vitest)

```bash
npm run test:unit         # Lambda handler logic
npm run test:unit:watch
```

Scoped deliberately (see `vitest.config.ts`): `amplify/**/__tests__`, plus
`src/config/__tests__` and `src/services/__tests__` for pure app-side helpers. Vitest
and Playwright both define `test` and `expect`; if the globs overlap, one runner
collects the other's specs and fails confusingly.

### Handlers are not directly importable

A Lambda handler cannot be imported by a test. It configures Amplify with a
top-level `await`, imports `$amplify/env/<fn>` — a module that only exists after
a build — and some call setup functions at module scope (`setVapidDetails`).
Importing one in a test fails before any assertion runs.

The pattern is to keep decision logic in a plain sibling module and let the
handler do I/O around it. `push-notification-sender/pushLogic.ts` is the worked
example: token partitioning, payload construction and ticket correlation are
pure functions with tests, while the handler keeps the fetch and the writes.

### Why this was worth doing

The first tests written against `pushLogic` exposed a live bug. Expo returns one
ticket per message in request order, so ticket `i` belongs to `tokens[i]`. The
handler filtered tickets to the failures and then indexed the *unfiltered* token
array with the filtered position — deactivating healthy registrations and leaving
dead ones active, silently. `npm run typecheck` would never have caught it: `tsconfig.json` includes only
`src/**` and `App.tsx`, so **it does not cover `amplify/` at all**. Use
`npm run typecheck:backend`, which runs `tsc` over `amplify/tsconfig.json`
(`strict: true`) — the same check Amplify runs on deploy.

This gap has bitten production once: a hand-rolled `{ Item: unknown }` type in
`amplify/seed/seed.ts` passed `npm run typecheck`, merged, and then failed the
Amplify backend build — blocking the deploy of everything in that push. Type
errors under `amplify/` do not surface locally unless you ask for them.

Type checking still proves nothing about behaviour; these tests remain the only
automated check on Lambda logic.

## End-to-End Testing (Playwright)

The app is driven as a **real web page** in headless Chromium. `react-native-web`
means the same React tree that renders on device also renders in a browser, so
screen logic can be exercised without a device or a build.

### Commands

```bash
npm run test:e2e        # ensure config -> expo export -> playwright test  (~90s)
npm run test:e2e:fast   # playwright test only, against existing dist/     (~20s)
npm run test:e2e:ui     # Playwright's interactive UI mode
```

**`test:e2e:fast` does not rebuild.** After any source edit it tests the *previous*
bundle and will report stale results. Use it only for iterating on spec files.

### What this covers and what it does not

Covered: screen logic, navigation, form state, validation, Amplify API call
handling, and error-to-copy mapping.

**Not covered** - do not report a change as verified on these grounds alone:
- Native modules, native layout, gestures, or anything platform-specific.
- The JS engine. The app runs Hermes — SDK 54 removed first-party JSC support and
  the `jsEngine` pin was dropped — while the web bundle runs in V8, so nothing
  here exercises the engine the app actually ships on.
- The New Architecture and Android edge-to-edge layout, mandatory from SDK 55
  and 54 respectively and both invisible to a web bundle.
- Real AWS. Every Cognito call is mocked (see below).
- Visual fidelity. Screenshots are CSS rendering, not native.

### Layout

```
e2e/
├── auth.spec.ts          # Login, password reset, sign up (unauthenticated)
├── app-shell.spec.ts     # Session boot, tab navigation, bet list rendering
├── create-bet.spec.ts    # Create-bet form validation
├── join-bet.spec.ts      # Joining through joinBet: refusals, success, no client money writes
├── resolve-bet.spec.ts   # Resolving through resolveBet: the choice is sent, nothing else written
├── accept-result.spec.ts # Accepting a result through acceptBetResult (early close is server-side)
├── buy-squares.spec.ts   # Buying squares through buySquares, from the Join tab
├── invitations.spec.ts   # Bet invitations listed and declined
├── notification-settings.spec.ts # Push prompt timing, device registration, sign-out scope
├── notification-preferences.spec.ts # Category alerts/feed, quiet hours, device list, feed filtering
├── web-push.spec.ts      # Feed soft ask, service-worker click routing, renewed subscriptions
├── fixtures/cognito.ts   # HTTP-level Cognito mocks (unauthenticated flows)
├── fixtures/session.ts   # Seeds a signed-in session (see below)
├── fixtures/appsync.ts   # HTTP-level GraphQL mocks
├── fixtures/data.ts      # Record shapes + the default handler set
├── fixtures/push.ts      # Fake browser notification permission and push subscription
├── ensure-config.mjs     # Writes placeholder amplify_outputs.json if absent
└── serve.mjs             # Dependency-free static server for dist/
playwright.config.ts
amplify_outputs.example.json   # Placeholder config, safe to commit
```

### Mocking AWS

Cognito is faked at the **HTTP boundary** via `page.route`, not by mocking the
`aws-amplify/auth` module. The real SDK still parses responses and the app still
receives real `AuthError` shapes, so the test exercises the actual error branches.

```typescript
import { codeDelivery, fail, mockCognito, ok } from './fixtures/cognito';

const { calls } = await mockCognito(page, {
  ForgotPassword: codeDelivery('b***@g***.com'),
  ConfirmForgotPassword: fail('CodeMismatchException', 'Invalid code.'),
});
// `calls` records every action seen - assert on it to prove a request was or
// was not sent (e.g. that client-side validation short-circuited).
```

Handlers are keyed by the **exact** Cognito action from the `X-Amz-Target`
header. Matching is exact, never substring: `'ConfirmForgotPassword'.includes('ForgotPassword')`
is `true`, and a substring match silently answers the confirm call with the
request call's response - turning a failing assertion green. An unhandled action
returns a 500 and is recorded, so a missing handler fails loudly.

**These fixtures encode our assumptions about the Cognito wire format.** If a
test passes but the flow misbehaves against the real user pool, suspect the
fixtures first: capture a real response and correct them.

### Testing signed-in screens

`signInAs(page)` from `fixtures/session.ts` puts the app past the login screen.
It seeds the token store Amplify reads on boot rather than driving the form,
because sign-in defaults to SRP: the client derives a shared secret and verifies
the server's proof, so a faked challenge response is rejected by the real SDK.

Three things this has to get right, each of which fails silently:
- **Answer the token refresh.** Amplify refreshes on boot via
  `GetTokensFromRefreshToken` (older versions used `InitiateAuth`). An unanswered
  refresh makes Amplify *clear* the stored tokens, and the app quietly shows the
  login screen instead.
- **Give the id token a real `iss`.** Amplify derives the identity-pool Logins
  key from it; without one it throws `InvalidIdTokenException` and retries the
  refresh endpoint in a tight loop.
- **`fetchAuthSession` must succeed.** `AuthContext` bails to a signed-out state
  if it throws, so the identity-pool call is mocked too.

GraphQL is mocked the same way as Cognito, via `mockAppSync`, keyed by the
operation name. Two traps:
- **Match the endpoint by predicate, not glob.** The host is
  `<id>.appsync-api.<region>.amazonaws.com`; a leading `**/` glob expects a `/`
  where the URL has a `.`, so it matches nothing and every query escapes to the
  real network while tests still appear to pass.
- **Key on the first selected field, not the operation name.** Amplify sends
  anonymous documents — `query ($filter: X) { listBets(...) }` — so the operation
  name is empty on every request.

Use `fixtures/data.ts` for record shapes; they follow what the app's transforms
actually read, which is **not** always the schema documented above. `transformAmplifyBet`
drops any bet without `category`, reads side names from the `odds` JSON blob, and
uses `deadline` rather than `expiresAt`. Bets also load through the
`betsByStatus` GSI query, not `listBets`.

### Interacting with React Native Web

- **Use `dispatchEvent('click')`, not `click()`,** for `TouchableOpacity`. RNW's
  press handling does not respond to a synthesised coordinate click, and the tab
  bar never satisfies Playwright's stability check, so `click()` times out on
  elements that are present and perfectly clickable.
- **`toBeDisabled()` does not work.** RNW renders `TouchableOpacity` as a
  `<div aria-disabled="true">`, not a `<button disabled>`. Assert the attribute.
- **Forms may arrive pre-filled.** Create starts the stake at $5 (or the last
  stake), the closing time at 1 hour (15 minutes at a live game) and the sides at
  Yes / No (the teams at a game). Reaching a screen does not mean its form is blank.
- **`aria-selected` is not rendered** for `accessibilityState.selected` on these
  buttons. Assert on what the user sees instead (a label, the button's text).

### Selectors: always use testID

Query with `getByTestId`, never visible text. `testID` maps to `data-testid` on
web, costs nothing at runtime, and survives copy changes.

Convention is `<screen>-<element>`: `login-submit`, `forgot-new-password`,
`signup-accept-tos`. Add a `testID` to any element a test touches, including
error and info banners so their contents can be asserted.

Two traps, both hit during the initial build:
- **Anchor the testID to the element you actually want clicked.** The signup
  policy rows contain an inline link that opens a modal; Playwright clicks an
  element's centre, which landed on the link rather than the checkbox. The
  testID belongs on the checkbox `View` - the click still bubbles to the row's
  `onPress`.
- **Wrapper components need a pass-through.** `PhoneInput` accepts an optional
  `testID` prop and forwards it to its inner `TextInput`. Custom input wrappers
  need the same.

### Playwright version is pinned deliberately

`@playwright/test` is pinned to `~1.56.0` because its bundled Chromium (build
1194) matches the browser preinstalled in the Claude Code web sandbox, so the
suite runs there with no download. **Do not bump it casually** - a newer
Playwright wants a newer Chromium and every test fails with "Executable doesn't
exist". Locally, `npx playwright install chromium` fetches the matching build.

### Config bootstrap

`expo export` cannot run without `amplify_outputs.json`, which is gitignored.
`e2e/ensure-config.mjs` copies `amplify_outputs.example.json` into place **only
when the real file is absent**, so a working config is never overwritten. The
example holds no credentials and points at a user pool that does not exist.

### Adding a test

1. Add `testID`s to the elements the test will touch.
2. Write the spec in `e2e/`, mocking only the actions the flow calls.
3. Run `npm run test:e2e` (full, with rebuild).
4. **Verify the test can fail.** Deliberately break the behaviour under test and
   confirm that test - and only that test - goes red, then restore. A test that
   has never failed has not been shown to test anything.

### Retries are off on purpose

Every network call is mocked, so runs are deterministic and a failure is a real
failure. If a test becomes flaky, fix the test; do not add retries.

## Claude Workflow Instructions

### Solution Proposal Process
When given a task or request, Claude should:

1. **Analyze & Plan**: First understand the full scope of the request and break it down into logical steps
2. **Propose Solution**: Present a clear, numbered plan of what will be done, including:
   - What files will be modified/created
   - What changes will be made to each file
   - Any potential risks or considerations
   - Expected outcome
3. **Wait for Approval**: Always wait for explicit user approval before proceeding with implementation
4. **Implement Step-by-Step**: Execute each step methodically, explaining what's being done
5. **Verify Results**: Test and verify the implementation works as expected

### Communication Style
- **Be Explicit**: Always explain what you're going to do before doing it
- **Show Context**: When making changes, show the relevant code sections being modified
- **Ask Before Major Changes**: Never make significant architectural decisions without discussion
- **Provide Options**: When multiple approaches are possible, present options with pros/cons
- **Use Todo Lists**: For complex multi-step tasks, use the Todo.md file to track changes and progress towards future changes

### Progress Reporting Guidelines
- **Long-running processes**: For builds, installs, or compilation that take >30 seconds, start the process and only report key milestones (start, major progress points, completion)
- **Avoid excessive monitoring**: Don't provide real-time updates for every build task or command output line
- **Background processes**: Run long processes in background and check periodically, not continuously
- **Key milestones only**: Report when processes begin, encounter errors, reach major checkpoints, or complete
- **Quiet work**: Work silently on routine tasks unless there are issues or completion notifications needed

### When to Pause for Approval
- Any file creation or deletion
- Significant code refactoring
- Dependency changes (package.json, etc.)
- Configuration changes (app.json, metro.config.js, etc.)
- Database schema or API changes
- Build or deployment related changes
- **PATH environment variable modifications** (shell configuration files like .bashrc, .zshrc, .profile, etc.)

### Implementation Guidelines
- Always read existing code first to understand patterns and conventions
- Maintain consistent code style with the existing codebase
- Test changes immediately after implementation when possible
- Explain any trade-offs or limitations of the chosen approach

## Troubleshooting: ESPN API data issues

Squares games and live scores are driven by the ESPN API via the `event-fetcher`
and `live-score-updater` functions. When scores look wrong or missing for a date,
re-run the fetcher over the suspect range from the Lambda test console (the event
is usually pre-saved). The range may span more than one day:

```json
{
  "startDate": "2026-01-12",
  "endDate": "2026-01-12"
}
```

## Comprehensive Error Detection Process

When encountering ANY errors, compilation failures, or build issues, **ALWAYS** follow this systematic debugging process:

### 1. Comprehensive TypeScript Check
```
- Run `mcp__ide__getDiagnostics` IMMEDIATELY for ALL scenarios:
  - Before starting any task
  - After making any code changes
  - When encountering runtime errors
  - JavaScript bundle loading errors
  - AppRegistryBinding failures
  - Build/compilation issues
  - Runtime crashes
  - Property access errors (like 'buttonPressed' does not exist)
- Fix ALL TypeScript errors AND warnings before proceeding
- Never assume TypeScript compilation is clean without verification
- Run diagnostics on ALL files, not just current working files
```

### 2. Build Error Monitoring
```
- Monitor ALL active background bash processes with BashOutput
- Check for compilation errors in Metro bundler output
- Look for runtime errors in build logs
- Check for property access errors in bundle compilation
- Verify all imported modules/properties exist in their respective files
```

### 3. Design System Consistency Check
```
- When using design tokens (colors, typography, shadows, spacing):
  - Verify the property exists in the design system file
  - Check for typos in property names (e.g., 'buttonPressed' vs 'button')
  - Ensure all referenced design tokens are exported properly
- Common design system files to verify:
  - src/styles/colors.ts
  - src/styles/typography.ts  
  - src/styles/shadows.ts
  - src/styles/spacing.ts
```

### 4. Dependency Compatibility Check
```
- Check React/React Native version compatibility
- Verify all dependencies support current framework versions
- Look for peer dependency warnings in npm/yarn output
```

### 5. Configuration Issues Check
```
- Verify app.json/expo configuration
- Check metro.config.js for resolver issues
- Ensure JavaScript engine (Hermes vs JSC) matches framework requirements
```

### 6. Native Module Integration Check
```
- Verify react-native-gesture-handler imports
- Check SafeAreaProvider setup
- Ensure all native dependencies are properly installed
```

### CRITICAL RULES for Error Prevention:
1. **Always run `mcp__ide__getDiagnostics` BEFORE and AFTER every change**
2. **Never assume design system properties exist - always verify**
3. **Check ALL build outputs with BashOutput for hidden errors**
4. **Test every property access against the actual exported object**
5. **Never skip error checking even for "simple" changes**

### Tools to Use Proactively (EVERY TIME):
- `mcp__ide__getDiagnostics` - Check for ALL compilation errors/warnings
- `BashOutput` - Monitor ALL background build processes for errors
- `Read` - Verify design system files contain referenced properties
- `npm run android` - Test builds end-to-end  
- `npm run test:e2e` - Exercise UI flows in a real browser (see End-to-End Testing)
- `Bash` with build commands - Verify configuration changes

