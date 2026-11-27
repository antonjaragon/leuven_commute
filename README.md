# Leuven Commute

A small personal Flutter app for a daily **Gent-Dampoort ⇄ Leuven** train commute, with a bike-parking notebook for Leuven station.

- **Bike** – remember where you parked (P1/P2/P3, column number, optional photo).
- **Trains** – the next connections in the right direction, with delays, platform changes and transfers.
- **Journey alerts** *(optional)* – follow a trip and get push notifications for delays, platform changes, cancellations and faster alternatives, even with the app closed.

Train data comes from the community [iRail API](https://docs.irail.be/), not from an official NMBS/SNCB feed.

---

## Getting started

Requirements: current stable [Flutter](https://docs.flutter.dev/install) and Python 3.

```bash
git clone https://github.com/antonjaragon/leuven_commute.git
cd leuven_commute
python3 tool/setup.py      # dependencies, permissions, launcher icons
flutter analyze
flutter test
flutter run
```

`tool/setup.py` is safe to re-run. On a fresh checkout without `android/` or `ios/` it generates them first.

For iPhone, configure signing in Xcode and use a physical device to test the camera.

> **Updating an existing install:** keep your existing `android/` and `ios/` folders, signing keys and application ID (`com.bikespot.bike_spot`). Changing the ID installs a separate app and your saved parking spot won't carry over.

Journey alerts need a small server and Firebase. See **[PUSH_SETUP.md](PUSH_SETUP.md)**. Without it, the Bike and Trains screens work normally.

---

## Using the app

The app opens on **Bike**. Swipe left or tap the tab to get to **Trains**.

### Bike

1. Pick **P1**, **P2** or **P3** (P2 is the default).
2. Optionally enter the number on the nearest column, e.g. `24` or `B12`.
3. Optionally take a photo, then tap **Save parking spot**.

Switching to another parking area clears the column number and photo. Everything is stored only on your phone. There is no cloud sync, so uninstalling the app or clearing its data erases it.

### Trains

| Time (Belgian) | Direction |
|---|---|
| before 12:00 | Gent-Dampoort → Leuven |
| from 12:00 | Leuven → Gent-Dampoort |

Belgian time and daylight saving are used regardless of your phone's time zone.

- Shows the next **four** departures. Already-departed trains are hidden and cancelled ones stay visible, clearly marked.
- Delays, changed platforms, cancellations and service alerts are highlighted in red. If no delay information is available, the app says so instead of showing the train as on time.
- **Earlier / Later** browse other departures. **Now** goes back to live mode. The noon direction switch is paused while browsing.
- Tap a train for the full trip: every leg, transfer times, platforms and alerts.
- The list refreshes about once a minute while the app is open, or less often if iRail asks for that. Server errors (502/503/504) are retried after 15 seconds. The ↻ button refreshes manually.

### Following a journey

Tap **Follow this journey** on a train. The first time, the app asks for your journey-alert server address and pairing key (see [PUSH_SETUP.md](PUSH_SETUP.md)).

While following:

- The server tracks the trip, including after departure and through transfers, and sends push alerts.
- Faster or replacement connections appear as **Review alternative**. Nothing changes until you choose one.
- **I missed a train** tells the server to search from that train's departure station. **Resume planned journey** undoes that.
- **Stop following** ends monitoring.

Tracking follows your chosen itinerary, not your GPS. Always check the station displays.

---

## Project structure

```
lib/
  main.dart             app shell, Bike page
  trains.dart           Trains page, iRail requests, journey timeline
  journey_monitor.dart  push alerts and pairing with the backend
  store.dart            local parking storage (parking.json)
backend/                Cloudflare Worker that monitors followed journeys
test/                   Flutter unit tests
tool/                   setup scripts
```

Run the backend tests with `cd backend && npm install && npm test` (Node.js 22.13+).

---

## Data and privacy

- Trains requests send only the two station names and a departure time to `api.irail.be`. Your parking details and photo never leave the phone.
- iRail sees your IP address and the app's User-Agent (`LeuvenCommute/2.0`). If you distribute the app, add a contact URL or email to the User-Agent in `lib/trains.dart` ([iRail guidelines](https://docs.irail.be/)) and don't increase the polling rate.
- Station names are requested in Dutch, so disruption messages may be in Dutch.
- iRail status: <https://status.irail.be/>

No tickets are sold in the app. Use the official NMBS/SNCB app or website.

---

## Launcher icon

`assets/app_icon.png` (a cream bicycle in front of a train symbol on forest green) is turned into Android and iOS icons by [flutter_launcher_icons](https://pub.dev/packages/flutter_launcher_icons) during `tool/setup.py`. Rebuild the app after changing it, because hot reload doesn't update icons.

See [CHANGELOG.md](CHANGELOG.md) for version history.
