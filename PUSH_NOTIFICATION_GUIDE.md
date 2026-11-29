# Notifications & Push — How It Works

The current-state reference for notifications: how they're raised, stored, shown and
pushed, plus platform setup, testing and troubleshooting. The decision record and the
work still to do live in [docs/NOTIFICATIONS_PLAN.md](./docs/NOTIFICATIONS_PLAN.md).

---

## 1. The flow

```
 something happens (app or Lambda)
        │
        ▼
 Notification row written  ── with notificationMeta(type): category + expiresAt
        │
        ├──► recipient's app: onCreate subscription ──► unread badge + in-app banner
        │                                                (if their preferences allow)
        │
        └──► DynamoDB stream (INSERT only) ──► push-notification-sender (the dispatcher)
                                                  ├─ reads the recipient's preferences
                                                  ├─ decidePush(): alert type? muted? quiet hours? stale?
                                                  └─ sends to their active PushDevice rows
                                                       ├─ iOS/Android → Expo → APNs/FCM
                                                       │    (Android channel per category, iOS badge
                                                       │     = unread count, time-sensitive reminders)
                                                       └─ Web → Web Push (VAPID) → service worker

 tapped push ──► notificationTap router ──► AppNavigator (once signed in and ready)
   native: expo-notifications response, including the tap that launched the app
   web:    service worker → message to an open tab, or a new tab with ?notification=
```

- **Every notification is a row in `Notification`.** The feed is that table, filtered at
  read time by the user's feed preferences.
- **Nothing calls push directly.** The dispatcher is the only sender, for notifications
  from the app and from every Lambda alike.
- **A tap always lands.** Taps that arrive before the navigator exists (a cold start, a
  new tab still signing in) are held by `notificationTap.ts` and delivered once it does.
- **Rows delete themselves.** DynamoDB TTL on `expiresAt` removes notifications after
  90 days (180 for money, results and refunds) and devices 120 days after they were last seen.

## 2. Key files

| Concern | File |
|---|---|
| Every notification type, its category, retention, whether it alerts | `amplify/shared/notificationCatalog.ts` |
| What preferences mean: `shouldAlert`, `isFeedVisible`, quiet hours | `amplify/shared/notificationPreferencesLogic.ts` |
| Dispatcher (stream handler, `sendTestPush`) | `amplify/functions/push-notification-sender/handler.ts` |
| Dispatcher decisions (pure, tested) | `.../push-notification-sender/dispatchLogic.ts`, `pushLogic.ts` |
| Device registration Lambda (`registerDevice`, `unregisterDevice`, `setDevicePush`) | `amplify/functions/device-registry/` |
| Stream wiring, TTL | `amplify/backend.ts` |
| App: create notifications, register this device, read the feed | `src/services/notificationService.ts` |
| App: load/save preferences | `src/services/notificationPreferencesService.ts` |
| App: unread count + in-app banners | `src/contexts/NotificationContext.tsx` |
| App: Settings UI | `src/components/settings/NotificationPreferencesPanel.tsx` |
| App: Android channels, native taps, iOS badge, foreground behaviour | `src/services/pushNotificationConfig.ts` |
| App: routing a tap to a screen (all platforms) | `src/services/notificationTap.ts`, `src/utils/notificationNavigationHandler.ts` |
| App: soft permission ask in the feed | `src/components/settings/PushSoftAsk.tsx` |
| Web: subscription, service worker and the app's side of it | `src/utils/webPushUtils.ts`, `public/service-worker.js`, `src/services/webPushBridge.ts` |
| Web: icons, manifest, page template | `public/icons/`, `public/manifest.json`, `public/index.html` |
| Android notification icon | `assets/notification-icon.png` (see §7) |

## 3. Raising a notification

Write the row; include `notificationMeta(type)`. That's all — the dispatcher decides
about push.

```typescript
import { notificationMeta } from '../../shared/notificationCatalog'; // path varies

await client.models.Notification.create({
  userId: recipientId,
  type: 'BET_RESOLVED',
  ...notificationMeta('BET_RESOLVED'),   // category + expiresAt
  title: 'You Won!',
  message: 'You won $50 on "Lakers vs Celtics"',
  isRead: false,
  priority: 'HIGH',                      // HIGH/URGENT = urgent delivery; does not decide *whether* to push
  actionType: 'view_bet',
  actionData: JSON.stringify({ betId }),
  relatedBetId: betId,
});
```

In the app, `NotificationService.createNotification({...})` does this for you.

**Adding a notification type:** add it to `NOTIFICATION_TYPES` and `NOTIFICATION_CATALOG`
in the catalog (category, whether it alerts, and whether it is time-sensitive on iOS). The schema enum and the app's
`NotificationType` are built from it, and the compiler flags every map that needs an
entry (`toastNotificationService`, `notificationNavigationHandler`, whose switch is
exhaustive). Give it a producer, a route for its tap, and a line in the table below.

**Write once with a fixed id** where the code that raises a notification can run twice (a
scheduled checker overlapping itself, a redelivered Stripe event): pass an `id` from
`amplify/shared/notificationIds.ts`. AppSync refuses a second row with that id, and
`isDuplicate(errors)` tells that refusal apart from a real failure.

**`actionData` is JSON text, both ways.** It's an AWSJSON field: write it with
`JSON.stringify(...)` (an object is refused with "Variable 'actionData' has an invalid
value"), and expect a string back in the feed and in-app banners, where
`parseActionData` in `notificationNavigationHandler` reads it. Push data arrives parsed by
the dispatcher. `NotificationService.createNotification` stringifies for you. **Check
`errors` on a Lambda's create:** the client reports a refused write there instead of
throwing. Until 2026-11-22 the `money` function and `scheduled-bet-checker` passed objects,
and every bet notification they raised was silently refused.

### Every type, what raises it, who gets it

Checked 2026-11-22. Server-side rows are verified end to end by
`scripts/sandbox-notifications-check.mjs` (§8).

| Type | Category | Raised by | Recipient | Tap opens |
|---|---|---|---|---|
| `FRIEND_REQUEST_RECEIVED` | Friends | app, `AddFriendModal` | the person asked | Friends, requests |
| `FRIEND_REQUEST_ACCEPTED` | Friends | app, `FriendRequestsModal` | the requester | Friends |
| `FRIEND_REQUEST_DECLINED` (feed only) | Friends | app, `FriendRequestsModal` | the requester | Friends |
| `BET_INVITATION_RECEIVED` | Invitations | app, `CreateBetScreen` / `BetInviteModal` | each friend invited | the bet |
| `SQUARES_INVITATION_RECEIVED` | Invitations | app, squares setup / `SquaresInviteModal` | each friend invited | the game |
| `BET_JOINED` | Activity on my bets | `money` (`joinBet`) | the creator | the bet |
| `BET_INVITATION_ACCEPTED` | Activity on my bets | app, `BetDataContext` | the inviter, **unless they created the bet** (they get `BET_JOINED`) | bets list |
| `BET_INVITATION_DECLINED` (feed only) | Activity on my bets | app, `BetDataContext` | the inviter | bets list |
| `SQUARES_INVITATION_ACCEPTED` | Activity on my bets | app, `squaresGameService` (buying squares accepts the invitation) | the inviter | the game |
| `SQUARES_INVITATION_DECLINED` (feed only) | Activity on my bets | app, `BetDataContext` | the inviter | the game |
| `BET_RESOLVED` | Results | `money` (`resolveBet`, the last `acceptBetResult`, payout) | participants | the bet |
| `SQUARES_PERIOD_WINNER` | Results | `scheduled-squares-checker` | the winning square's buyer | the game |
| `BET_RESOLUTION_NEEDED` | Disputes & action needed | `scheduled-bet-checker`, when a bet with an opponent closes | the creator | Results tab |
| `BET_DISPUTED` | Disputes & action needed | `money` (`fileDispute`, `adminResolveDispute`) | creator, filer | the bet |
| `BET_CANCELLED` | Refunds | `scheduled-bet-checker`; `money` payout when nobody won | creator / stake holders | bets list |
| `SQUARES_GAME_CANCELLED` | Refunds | `money` (`cancelSquaresGame`), `scheduled-squares-checker` | buyers, or the creator when none | bets list |
| `SQUARES_INVITATION_REMINDER` | Reminders | `scheduled-squares-checker`, in the hour before the grid locks | invitees who neither answered nor bought | the game |
| `SQUARES_GAME_LIVE` | Reminders | `scheduled-squares-checker` | buyers | the game |
| `SQUARES_GRID_LOCKED` | Squares updates | `scheduled-squares-checker`, `money` (the filling purchase) | buyers | the game |
| `SQUARES_PURCHASE_CONFIRMED` | Squares updates | `money` (`buySquares`) | the buyer | the game |
| `DEPOSIT_COMPLETED` | Money | `stripe-webhook`; `money` (admin approval) | the user | Wallet |
| `DEPOSIT_FAILED` | Money | `stripe-webhook` (`payment_intent.payment_failed`); `money` (admin rejection) | the user | Wallet |
| `WITHDRAWAL_COMPLETED` / `WITHDRAWAL_FAILED` | Money | `money` (admin decision) | the user | Wallet |
| `SUBSCRIPTION_PAYMENT_FAILED` | Money | `stripe-webhook`, on the move to past due (once per billing period) | the subscriber | Wallet |
| `SYSTEM_ANNOUNCEMENT` | Announcements | nothing yet but the Settings test push | — | stays in the feed |

## 4. Devices

- **One `PushDevice` row per installation** (browser profile on web), id
  `<userId>#<installationId>`. The installation id is generated once and kept in
  AsyncStorage (`src/services/installationId.ts`).
- **Registration** (`NotificationService.registerPushToken`) runs at sign-in and
  then at most once per session. It calls `registerDevice`, which upserts the row and
  records a device name and timezone. If another user's row holds the same token
  (a shared device), it deactivates that row. The timezone is also copied onto the
  user's preferences for quiet hours.
- **Permission prompts:**
  - **Web:** never prompted automatically, because browsers ignore or penalise
    prompts without a tap. The feed shows a card ("Get alerts on this device") while the
    browser hasn't been asked; its **Turn On** shows the browser's dialog. **Not Now**
    hides the card on that device for good. Settings → This Device → Enable always works.
  - **Mobile:** the OS prompt is shown at sign-in. The feed card appears only if the
    device still hasn't been asked.
- **Renewed web subscriptions:** when the browser replaces a subscription, the service
  worker subscribes again and tells any open tab, which registers it
  (`refreshDeviceRegistration`). With no tab open, the next launch registers it.
- **Sign-out** calls `unregisterDevice` for this installation only. The row is kept,
  with its push switch, so signing back in restores it.
- **Users can read and delete their own device rows but not update them.** With
  update, a user could rewrite `userId` and receive someone else's pushes. The device
  switch goes through `setDevicePush`, which checks ownership.

## 5. Preferences

Per account, in `NotificationPreferences`:

| Field | Meaning |
|---|---|
| `pushEnabled` | Account-wide push switch |
| `inAppEnabled` | In-app banners while the app is open |
| `alertMutedCategories` | Categories that never push or banner. Any category can be muted. |
| `feedMutedCategories` | Categories hidden from the feed and unread count. Ignored for feed-locked categories: money, results, refunds, disputes. |
| `quietHoursEnabled`, `quietStartMinute`, `quietEndMinute`, `timezone` | Push is held during quiet hours, read in the user's own timezone. Banners and the feed are unaffected. |

Each device additionally has its own `pushEnabled` switch. "Declined"-type
notifications are feed-only and never alert, whatever the preferences say. In-app
banners also skip `LOW`-priority notifications (a rule in `toastNotificationService`),
so a LOW notification that alerts will push but won't banner.

### How a push looks

| | Android | iOS | Web |
|---|---|---|---|
| Where it goes | The category's channel (`category-money`, …), so the system's per-app notification settings list our categories. `default` is the fallback and carries the test push. | — | — |
| Pops up | `high`-importance channels pop up over the screen: money, results, refunds, disputes, invitations, reminders. The rest only sound and go to the shade. | Always | Browser decides |
| Badge | The launcher counts notifications itself | Unread, feed-visible notifications (newest 100 counted). The app corrects it as notifications are read and clears it on sign-out. | — |
| Breaks through Focus | — | `SQUARES_GAME_LIVE` and `SQUARES_INVITATION_REMINDER` are time-sensitive | — |
| While the app is open | No system banner; the in-app banner shows | Same | No system notification while a SideBet tab is focused, except on Safari (which cancels subscriptions that receive a push without showing one) and for the test push |

Android fixes a channel's importance when the app first creates it; after that only the
user can change it. To change a category's importance for existing installs, give its
channel a new id.

## 6. Who can do what

| Data | Rule |
|---|---|
| `Notification` | The recipient reads, updates (marks read) and deletes. Any signed-in user may create one for anyone; the creator is recorded in `owner` and can read back only what they wrote. |
| `NotificationPreferences` | Owner only. `userId` can't be changed after create. |
| `PushDevice` | Owner reads and deletes; every write goes through `device-registry`. |
| `sendTestPush` | Pushes only to the caller's own devices. |
| Lambdas | Access through IAM (`allow.resource`), outside these rules. |

**Known gap:** any user can still create a notification with any text for any user,
and it will push if the recipient's preferences allow. Closing that means moving
notification creation server-side; it's listed under "Later" in the plan.

## 7. Platform setup

### Android (FCM) — configured

Expo routes Android pushes through FCM with your own credentials.

| File | Contents | Handling |
| --- | --- | --- |
| `google-services.json` | Public identifiers | Committed at the repo root, referenced by `app.json` |
| Service account JSON | **Private key** | Never commit — upload to EAS only |

Both are in place. If the key is rotated or the Firebase project recreated:

1. Firebase Console → Project Settings → Service Accounts → Generate new private key.
2. `eas credentials` → Android → production → Google Service Account → FCM V1 → upload.
   (Or EAS dashboard → Credentials → Android → FCM V1.)
3. Rebuild — credentials are baked in at build time.

`android/` is committed, so EAS doesn't run prebuild. If `google-services.json` changes,
run `npx expo prebuild --platform android --clean` so it lands in `android/`, then
recreate the gitignored `android/local.properties` with your `sdk.dir`.

**Notification icon.** Android draws the status-bar icon from its alpha channel only, so
it must be white on transparent: `assets/notification-icon.png`, referenced by the
`expo-notifications` plugin in `app.json` with the brand accent colour. Prebuild turns it
into `android/app/src/main/res/drawable-*/notification_icon.png`, which is committed and is
what EAS builds with (it never runs prebuild here). So **after changing the icon, run
`npx expo prebuild --platform android` and commit the regenerated images.** Without
`--clean` prebuild also rewrites some tracked files from `app.json` (on 2026-11-22: the
`versionName`, the runtime version and line endings); review those and revert what you
didn't mean to change. Until 2026-11-22 these folders were gitignored, and builds shipped a
stale full-colour icon that Android drew as a solid square.

Registration needs Google Play services: a physical device, or an emulator image *with*
Google Play. A plain AOSP image fails with `E_REGISTRATION_FAILED`.

### iOS (APNs) — when the Apple developer account exists

1. Apple Developer Portal: App ID `com.sidebet.app` with the **Push Notifications** and
   **Time Sensitive Notifications** capabilities; create an APNs key.
2. `eas credentials` → iOS → Push Notifications → upload the APNs key.
3. `eas build -p ios --profile production` (ask before running EAS builds).

The code side is done: the badge and time-sensitive delivery are sent by the dispatcher,
and `app.json` already declares the `com.apple.developer.usernotifications.time-sensitive`
entitlement. EAS normally syncs capabilities to the App ID on the first build; if the
build fails on provisioning, enable Time Sensitive Notifications on the App ID by hand.

### Web (VAPID)

- **App icons** (`public/icons/`, listed in `public/manifest.json`): `icon-192`/`icon-512` are
  the rounded square with transparent corners (`purpose: any`). The `icon-maskable-*` pair is
  what Android uses for an installed web app and its notifications, and must be **full-bleed**:
  brand yellow to every edge, the logo inside the central 80%, because the launcher crops it
  to its own shape. Until 2026-11-22 it was a dark border around an inset rounded square, so
  Samsung showed the logo small inside two frames. Chrome refreshes an installed app's icon
  on its own schedule (up to a day); reinstall to see a change at once.

- **Public key:** hardcoded in `src/utils/webPushUtils.ts` and mirrored as `WEB_PUSH_PUBLIC_KEY`
  in `amplify/functions/push-notification-sender/resource.ts`.
- **Private key:** the Amplify secret `VAPID_PRIVATE_KEY`
  (`npx ampx sandbox secret set VAPID_PRIVATE_KEY`, or `npx ampx secret set VAPID_PRIVATE_KEY --branch <branch>`).

Both halves must be from the same keypair. A mismatch shows up as a 403 from the
browser's push service, not a crash. The public key is also repeated in
`public/service-worker.js` (for renewing subscriptions); a unit test fails if it drifts.

**Service worker and page.** `public/` is copied to the site root by `expo export`.
`public/index.html` replaces Expo's page template to link `manifest.json` and the Apple
touch icon. Keep its `%LANG_ISO_CODE%`/`%WEB_TITLE%` placeholders.

**iOS and iPadOS (Safari 16.4+)** only allow web push for a site added to the Home Screen.
The manifest makes it open standalone; the user then enables push from the feed card or
Settings inside the home-screen app, not in a Safari tab.

> An earlier version of this guide said the original private key had been committed and
> needed rotating. Whether that happened isn't recorded. While you're pre-launch it's
> cheap to be sure:
> 1. `npx web-push generate-vapid-keys`
> 2. Update both halves.
> 3. Clear site data in any browser that already subscribed. The app reuses an existing
>    subscription, and one made with the old key won't receive pushes.

### Expo access token

`EXPO_ACCESS_TOKEN` is an Amplify secret the dispatcher sends as a Bearer token. It's
required if "Enhanced Security for Push Notifications" is on in the Expo project. A
wrong or revoked token shows up as a logged 401 from Expo.

## 8. Testing

**Automated** (none of it reaches a real device):
- **Vitest:**
  - catalog completeness
  - preference rules (timezones, DST)
  - `dispatchLogic` and `pushLogic`
  - `deviceLogic`
  - device naming
  - settings formatting
  - tap routing (`notificationTap`, and `notificationRoutes`: every type routes somewhere), and the service worker's constants matching the app's
  - who gets a squares reminder (`scheduled-squares-checker/reminderLogic`), the Stripe notices (`stripe-webhook/notifyLogic`), fixed ids (`notificationIds`)
- **Playwright:**
  - `e2e/notification-settings.spec.ts`: prompt timing, web registration, sign-out, Send test.
  - `e2e/notification-preferences.spec.ts`: categories, locked feed, quiet hours, device list, feed filtering.
  - `e2e/notification-taps.spec.ts`: feed taps for a squares reminder and a bet waiting for its winner.
  - `e2e/invitations.spec.ts`, `e2e/buy-squares.spec.ts`: who is told when an invitation is accepted.
  - `e2e/web-push.spec.ts`: the feed's soft ask, clicks routed from the service worker (open tab and new tab), renewed subscriptions.
  These play the service worker's part; the worker itself and real browser push are not exercised.
- **Sandbox** (`SANDBOX_STACK=<sandbox stack> node scripts/sandbox-notifications-check.mjs`):
  drives the real Lambdas and checks every server-raised type is written once, to the right
  person, with its category, expiry and tap data. Sandbox only; it refuses other endpoints.

**On a device, one push per category** (`scripts/sandbox-push-drive.mjs`, sandbox only). This
is not part of `npm run test:e2e`: it needs a real phone or emulator, the real sandbox, and
you signed in on the device. Throwaway sandbox users play the other side; server-raised
notifications come from the real Lambdas.
1. Install a preview build pointed at the sandbox (`eas build -p android --profile preview`)
   and sign in. Allow notifications.
2. `node scripts/sandbox-push-drive.mjs whoami` (with `SANDBOX_STACK` set) finds you from
   your newest Android device.
3. Put the app in the background, then run one step at a time and tap each push: `friends`,
   `invite`, `joined`, `close`, `results`, `refund`, `reminder`, `squares`, `money`. Each
   step prints what should arrive and where its tap should land. `cleanup` deletes the
   throwaway users and rows; your own $1 stakes stay on the sandbox.
4. With `adb`, `dumpsys notification --noredact` lists each posted notification with its
   channel, so the category can be checked without reading the screen.

Traps found doing this (2026-11-22):
- **Don't `am force-stop` the app to test a tap from a closed app.** Android delivers no
  FCM message to a force-stopped app until it is opened again. `am kill` while it's in the
  background stops the process the way swiping it away does.
- **A write that returns only `id` reaches subscribers as a null record.** The app now
  ignores those, but a driver that writes Bet or SquaresGame rows through raw GraphQL with a
  minimal selection crashed builds without that guard. Prefer the Lambdas; the driver does.

**The rest by hand:**
1. Install a build made after the backend deploy (`amplify_outputs.json` regenerated first).
2. Sign in and allow notifications. Settings → Your Devices should list the device.
3. Settings → This Device → **Send Test Notification**.
4. Raise a real notification from another account (friend request, bet join), with the
   app in the background. Tapping the push should open the right screen.
5. Repeat with the app fully closed: the tap should still open the right screen once
   sign-in finishes.
6. Repeat with the app in the foreground: you get an in-app banner, and no system banner.
7. Android: the notification shows the white "SB" icon in the status bar, and the app's
   system notification settings list one channel per category, without "Urgent".
8. iOS: the app icon badge shows the unread count and clears as you read.
9. Sign out. Further notifications to that user should not reach this device.

**On the web:** with the tab in the background or closed, a push shows with the SideBet
icon, and clicking it opens or focuses the tab on the right screen. With the tab focused,
only the in-app banner shows (except the test push, and on Safari).

**Reading the dispatcher's logs** (CloudWatch, `push-notification-sender`): one line per
notification, either `pushed to N device(s)` or `not pushed: <reason>`:
- `feed-only`: the type never alerts.
- `preferences`: muted, push off, or quiet hours.
- `stale`: more than an hour old by the time it was processed.

## 9. Troubleshooting

| Symptom | Check |
|---|---|
| Nothing pushes for anyone | Dispatcher logs. No invocations means the stream mapping or deploy. 401 means `EXPO_ACCESS_TOKEN`. 403 on web means the VAPID keypair mismatch. |
| Test says "Sent to 1 device" but nothing arrives on Android/iOS | Tickets only mean Expo accepted the message. Look up the receipt by hand: `POST https://exp.host/--/api/v2/push/getReceipts` with `{"ids": ["<ticket id from the dispatcher log>"]}`. `InvalidCredentials` or `MismatchSenderId` means the FCM/APNs credential is wrong. (Automatic receipt checks were deliberately deferred.) |
| One user gets nothing | Settings → Your Devices: is the device listed, active, and its switch on? Then their categories, push switch and quiet hours. The dispatcher log gives the reason. |
| Device missing from Your Devices | Notification permission wasn't granted, or registration failed. On Android check for `E_REGISTRATION_FAILED` (no Play services). On web it needs Settings → Enable. |
| "Could not send a test notification", or registration fails, with `Unexpected field: undefined` or `Cannot read properties of undefined (reading 'fieldName')` in the `push-notification-sender` / `device-registry` logs | The handler read `event.info.fieldName`. Amplify invokes custom-mutation Lambdas with `{ typeName, fieldName, arguments, identity, … }` and no `info`, unlike a direct AppSync resolver. Type the event as `AmplifyResolverEvent` and read the field with `resolverFieldName` (`amplify/shared/amplifyResolverEvent.ts`). The app's alert hides the message; the browser console and the Lambda logs show it. |
| Push arrives but the tap goes nowhere | `[Navigation] Handling notification tap` should appear in the logs. If not, the push carried no `type` (the test push routes nowhere on purpose). If it does, check `notificationNavigationHandler` for that type. |
| Web: clicks open the app but not the right screen | An old service worker may still be active: close every SideBet tab, or DevTools → Application → Service Workers → Update. |
| Android: the status-bar icon is a white square | The build predates the monochrome icon. Run `npx expo prebuild --platform android` and rebuild (§7). |
| Android: a category doesn't pop up after changing its importance | Channel importance is fixed once created. Give the channel a new id (§5, "How a push looks"). |
| Deploy stuck in `UPDATE_ROLLBACK_FAILED` with "Time to live has been modified multiple times within a fixed interval" | DynamoDB allows one TTL change per table per hour. A deploy that turned TTL on and then failed can't turn it back off. In CloudFormation, open the root `amplify-…-main-branch-…` stack → Stack actions → **Continue update rollback**, and tick the table that failed (e.g. `NotificationTable`) under *Resources to skip*. TTL stays on, which is what the next deploy wants; Amplify's table handler checks the live TTL and won't change it again. Then redeploy. |
| Unread badge doesn't match the feed | Both count only feed-visible categories. A category hidden from the feed doesn't count. |

## 10. Not built yet

Tracked in [docs/NOTIFICATIONS_PLAN.md](./docs/NOTIFICATIONS_PLAN.md):
- **Needs a device:** on-device checks for Android (icon, channels, cold-start taps) and,
  once the Apple account exists, iOS (APNs, badge, time-sensitive).
- **Deferred by decision:** automatic Expo receipt checks.
- **Later:** server-side notification creation; per-device category mutes; email;
  a push step in onboarding.
