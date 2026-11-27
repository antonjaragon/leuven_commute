# Changelog

## Unreleased

**Changed**
- Renamed the app from "Leuven Conmute" to **Leuven Commute**.
- Simpler screens: removed the route hint, iRail footer, monitoring status line, duplicate *Trains* title, Bike page footer and section helper text.
- Status bar icons are now always dark, so the clock stays readable on the light background.
- After an iRail server error (502/503/504), the app retries after 15 seconds instead of waiting a minute or more.
- A failed refresh keeps the last train list on screen instead of clearing it.

**Added**
- The 🔔 button shows whether journey alerts are paired. When paired it opens a sheet with **Send test notification**, **Change server** and **Disconnect**. Before, it always showed an empty setup form.

**Removed**
- The Flex-day button, the daily confirmation checkbox and the "Open SNCB" shortcut (including the Android code behind them).

**Fixed**
- Malformed journey data from the monitor no longer crashes the Trains screen.
- `.gitignore` covers `node_modules/`, `.wrangler/`, secrets and IDE files, and `pubspec.lock` is now committed.

## 2.0 – Journey alerts

**Added**
- Optional push alerts while following a journey, via a personal Cloudflare Worker and Firebase. See [PUSH_SETUP.md](PUSH_SETUP.md).
- Alerts for delays, cancellations, platform changes, risky transfers and faster or replacement connections.
- **Automatic following**: the server assumes you take the planned trains and tracks the trip through each transfer, with no boarding confirmation needed. Connections that leave before you arrive, and tight transfers, are flagged.
- **I missed a train** and **Resume planned journey**, to correct the tracked itinerary.

**Fixed (backend)**
- Urgent platform, cancellation and delay alerts are sent before alternative searches run.
- Platform-change alerts are no longer lost when the live data updates, and returning to an earlier platform can alert again.
- A platform already changed when following starts is announced on the first check.
- HTTP 404 from connection search means "no route", not "service down", and departure boards are still used as a fallback.
- Re-registering an unchanged push token no longer interrupts a running check.

## 1.3 – Browsing and trip details

- **Earlier / Later / Now** to browse other departures. The direction stays fixed while browsing.
- Tap a train for a details sheet: legs, transfers, platforms, delays and alerts.
- Manual refresh is available whenever no request is running. HTTP 429 *Retry-After* is respected.

## Earlier versions

- Trains page with the next connections between Gent-Dampoort and Leuven via iRail, switching direction at 12:00 Belgian time. Delays, cancellations and platform changes are highlighted.
- Bike-and-train launcher icon.
- Bike parking notebook for Leuven station (P1/P2/P3, column number, optional photo), stored on the phone.
