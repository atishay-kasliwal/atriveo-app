# Atriveo for iPhone: existing progress widgets

A native iOS companion and WidgetKit extension, using the same small/medium designs, daily goal, accents and content preferences as the Settings page. Requires iOS 17+. This is an initial implementation; device validation and signing are still required before release.

## Open and run

1. Install full Xcode (Command Line Tools alone cannot build an iOS app).
2. Open `ios/Atriveo.xcodeproj`, select the Atriveo scheme and choose an iPhone simulator or connected phone.
3. For a physical phone, select your Apple development team for **both** targets. Register the App Group `group.com.atriveo.ios` and enable it for both targets. Both targets also share the `com.atriveo.ios.shared` Keychain access group, prefixed with your team identifier.
4. Build and run, sign in, then add Atriveo from the Home Screen widget gallery. Select the small or medium widget.
5. Goal, accent and visibility choices come from the existing web Settings page. After changing them, open the companion to refresh immediately; background widget refresh is scheduled by iOS.

If the bundle identifiers are unavailable under your developer team, change both target identifiers and shared group values in `project.yml`, then regenerate with `xcodegen generate --spec ios/project.yml`. The generated Xcode project, plists and entitlements are committed so XcodeGen is optional for normal development. Release app icons, signing, an archive and TestFlight/App Store configuration are not supplied by this initial project.

## Data and sign-in

- Origin is fixed to `https://apply.atriveo.com`; no arbitrary server URLs or embedded server secrets.
- Reuses the existing `/api/auth/mac` + `/api/auth/mac-exchange` browser flow: random verifier, SHA-256 challenge and a two-minute callback code. Its existing browser page currently says “Mac”; no server deployment is needed for this first iOS client.
- The session stays in the shared Keychain, accessible after first unlock on this device only. The extension can therefore fetch updated counts without the app remaining open.
- Requests use the existing `atriveo_token` cookie header expected by the authenticated API, from an ephemeral URLSession.
- Reads `/tailor/applications/widget` and `/api/progress/preferences`. Cached App Group data contains only aggregate counts and widget preferences, not credentials or email content.
- iOS chooses refresh times; the provider requests another refresh after 15 minutes. The companion also refreshes on foreground and asks WidgetKit to reload. No promise of per-application real-time widget updates.
- Network failures retain the last successful result with its update time. At New York midnight the previous day's result is labeled explicitly; it is not passed off as today's count. Missing calendar days break a streak.
- Signing out deletes the session and cached snapshot and reloads widgets. A response that arrives after account sign-out is not cached.

## Checks

```sh
cd ios
./scripts/check-models.sh
swiftc -frontend -parse Atriveo/Shared/*.swift Atriveo/App/*.swift Atriveo/Widgets/*.swift
```

The standalone Swift checks test the shared payload models and progress calculations on macOS without requiring SwiftPM or XCTest. Successful model checks or a syntax parse **does not** replace an iOS build. Before shipping, build with the iOS SDK and test browser sign-in/cancellation, both widget sizes, light/dark mode, larger text, preference changes, offline behavior, midnight rollover, session expiry and sign-out on a device.

Lucky Hour Live Activities are separate from this Home Screen widget implementation.
