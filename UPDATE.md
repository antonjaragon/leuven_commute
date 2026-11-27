# Automatic journey following update

This is an update for your existing Leuven Commute project, not a standalone app.
It includes four replacement source files and the backend regression tests.

## Install

Back up the files you are replacing. Extract the ZIP into your project root, merging its lib and backend folders with the existing folders. It contains no Firebase configuration, Android runner, Gradle settings, credentials, database schema or wrangler.toml, so those remain yours.

If the ZIP is in Downloads:

```bash
unzip -o "$HOME/Downloads/leuven_automatic_journey_update.zip" -d /Users/antonioaragon/projects/leuven_commute
cd /Users/antonioaragon/projects/leuven_commute/backend
npx wrangler deploy
cd ..
flutter analyze
flutter test
flutter build apk --release
```

Install the new APK using the same signing configuration as before. No new secrets or database migration are needed. Deploy the backend before installing the app, since the app uses the new /progress endpoint.

## Behaviour

Tap Follow this journey. The backend assumes you take the chosen itinerary and uses the trains' reported arrival/departure flags to track progress. You no longer confirm boarding at each change. After arrival at a transfer station, a feasible planned connection becomes the next tracked train, including while it waits at the platform. If the connection has already left before the incoming arrival, the app flags it instead of assuming you caught it. Tight transfers are also flagged.

If you actually miss a train, tap "I missed a train", select it, and the monitor searches from that train's departure station. This correction persists across checks and restarts. Choose an alternative to follow a new route, or use "Resume planned journey" if you entered the correction accidentally. This is an itinerary assumption, not GPS tracking or proof of where you are.

The existing SNCB/Flex button and daily confirmation checkbox remain in the train screen. Their previously supplied MainActivity and AndroidManifest changes are still required to open SNCB.

## Alert and search fixes

- Urgent platform, cancellation and delay alerts are processed before alternative-search requests.
- Platform notification acknowledgement is separate from the latest observed platform. An unsent platform change is reconsidered rather than lost when the live snapshot advances.
- Returning to a previously used platform can generate another alert.
- A platform already flagged as changed when following begins is announced on the first check, if still relevant.
- Connection-search HTTP 404 means no route, not an unavailable service.
- A failed connection search can still fall back to station boards. Successful alternatives remain visible when another part of the search fails.
- Error messages identify the failing endpoint/status where available. Network outages and stale upstream data can still make some or all alternatives unavailable.
- Re-registering an unchanged push token no longer invalidates an in-progress monitor check.

Notification configuration and test notification behaviour are unchanged. Seeing the in-app test banner confirms that Firebase delivered that test to the app. Firebase acceptance of a server message does not itself prove a phone displayed a notification.

## Diagnostics

From backend, run `npx wrangler tail` while a followed trip is active. The monitor logs push_accepted, push_failed and alternative_search_failed with the alert category or error, without logging tokens or service-account credentials. GET /journey includes lastPushAcceptedAt and lastPushError for diagnosis. Do not paste credentials when sharing logs.

## Validation

38 backend tests pass, including automatic P7013 → IC1507 tracking and recovery of the delayed IC407 alternative without boarding confirmation, impossible connections, missed-train corrections, platform-alert delivery before failed searches, retries/deduplication and API error handling. Tests use simulated live-feed timing and mocked push delivery; they do not reconstruct what the feed knew on your original trip.

Both changed Dart files pass syntax parsing. Flutter/Android compilation and real-device operation were not run in this workspace; run the build checks above on your Mac. Backend tests can be rerun with `npm test` on Node.js 22.13+ (Node 24 recommended).
