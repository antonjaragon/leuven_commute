# Journey alerts setup

Journey alerts let you **follow** a train journey and get push notifications on your phone, even when the app is closed:

- delays and cancellations
- platform changes
- risky or missed transfers
- faster or replacement connections (for example, an earlier train that is itself delayed and now leaves after yours)

This needs three pieces, all on free tiers for personal use (check current limits yourself):

| Piece | What it does |
|---|---|
| **Firebase Cloud Messaging** | delivers the push notifications |
| **Cloudflare Worker + D1** (`backend/`) | checks your journey with iRail every minute |
| **The app** | pairs with the Worker and shows the followed trip |

The backend is built for **one person, one phone and one active journey**. Following a new journey replaces the previous one.

You only have to do steps 1–4 once.

---

## 1. Prepare the Android project

From the project root:

```bash
python3 tool/setup.py        # if you haven't already
python3 tool/setup_push.py
```

`setup_push.py` adds the notification permission, a high-priority **Journey alerts** channel and its train icon. It's safe to re-run. If your `MainActivity.kt` already has a custom `onCreate`, the script stops. In that case, copy the channel code from this repo's `MainActivity.kt` into your own method.

Keep your existing application ID (`com.bikespot.bike_spot`) so updates install over the current app.

## 2. Configure Firebase

```bash
flutter pub get
dart pub global activate flutterfire_cli
flutterfire configure --platforms=android
```

Pick (or create) a Firebase project, register this app's ID and make sure **Cloud Messaging** is enabled. Afterwards, `android/app/google-services.json` and `lib/firebase_options.dart` should exist.

**iOS (optional):** also configure iOS, enable *Push Notifications* and *Background Modes → Remote notifications* in Xcode, and upload an APNs key to Firebase.

Next, download a **service-account key**: Firebase console → Project settings → Service accounts → *Generate new private key*.

> ⚠️ This JSON file is a server secret. Keep it outside the project folder and never commit it.

## 3. Deploy the backend

Requires Node.js 22.13+.

```bash
cd backend
npm install
npx wrangler login
npx wrangler d1 create leuven-journey-monitor
```

Then, in `wrangler.toml`:

- put the returned ID in `database_id`
- put your own contact email in `IRAIL_USER_AGENT`

Create the database tables and the pairing key:

```bash
npx wrangler d1 execute leuven-journey-monitor --remote --file=schema.sql
openssl rand -hex 32                 # copy this, it's your pairing key
npx wrangler secret put API_TOKEN    # paste the key
```

Save the pairing key in your password manager. You'll enter it once in the app, which keeps it in secure storage on the phone.

Upload the Firebase key, run the tests and deploy:

```bash
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT < /path/to/service-account.json
npm test
npx wrangler deploy
```

Note the `https://….workers.dev` address it prints. The cron trigger may take a few minutes to start running.

## 4. Build and pair the phone

```bash
cd ..
flutter analyze
flutter test
flutter build apk --release
```

Install `build/app/outputs/flutter-apk/app-release.apk`. Then in the app:

1. Open **Trains** and tap the 🔔 bell.
2. Enter the Worker address and pairing key, then tap **Connect**.
3. Allow notifications when asked.

The bell now shows as 🔔 (paired). Tap it again and choose **Send test notification** to check that alerts arrive. The same sheet has **Change server** and **Disconnect**. Test with the app open, in the background and with the screen locked before relying on it.

**Samsung / battery savers:** check *Settings → Apps → Leuven Commute → Notifications → Journey alerts*. Do Not Disturb still applies, and force-stopping the app can block notifications until you open it again.

---

## Day to day

1. Tap **Follow this journey** on a train.
2. The server assumes you take the planned trains and tracks the trip through each transfer. You don't need to confirm boarding.
3. Alerts arrive as push notifications. With the app open, a banner with **View** appears instead.
4. An alternative shows up as **Review alternative**. Open it and tap **Follow this journey** to switch. The server re-checks it first, and nothing switches automatically.
5. Missed a train? Tap **I missed a train** and pick it, and the search restarts from that station. **Resume planned journey** undoes this.
6. **Stop following** ends monitoring. Monitoring also ends on arrival, and trips expire after 24 hours at the latest.

---

## How the monitor works

- **Polling:** about once a minute, starting 30 minutes before departure, and it continues past the planned arrival time if the trip is delayed. It respects iRail's cache headers and backs off on HTTP 429. Data older than 3 minutes is ignored.
- **Train status:** read from each train's dated run, not by re-finding the journey in search results.
- **Alternatives:** checks up to six upcoming stops within an hour on your current leg, using connection searches (including a 30-minute look-back) and departure boards for the first two stations. It isn't a full route planner and can miss some options.
- **Thresholds:** an alternative must save at least 5 minutes, unless it replaces a cancelled or broken connection. Transfers allow 5 minutes, or 2 minutes when both platforms are known and identical. No change is suggested in the last 2 minutes before departure.
- **Delivery:** duplicate alerts are suppressed and expired data is deleted. Alerts are best-effort and don't replace the station displays.
- **Security:** all endpoints need the pairing key over HTTPS. Firebase credentials live only in Worker secrets. If you pair with a different server, first **Stop following**, or the old server keeps monitoring.

### Diagnostics

`npx wrangler tail` (in `backend/`) shows `push_accepted`, `push_failed` and `alternative_search_failed` events, without tokens or credentials. `GET /journey` also returns `lastPushAcceptedAt` and `lastPushError`.

## References

- iRail API: <https://docs.irail.be/>
- Firebase Cloud Messaging for Flutter: <https://firebase.google.com/docs/cloud-messaging/flutter/receive-messages>
- FCM HTTP v1 API: <https://firebase.google.com/docs/cloud-messaging/send/v1-api>
- Cloudflare cron triggers: <https://developers.cloudflare.com/workers/configuration/cron-triggers/>
