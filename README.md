# SkyRC Mini-Z 800HV Studio (`hrcmatcher`)

Single-file WebBLE & Capacitor Android application for SkyRC Mini-Z 800HV battery charging, telemetry logging, and cell matching.

## Web Version (Desktop / Chrome WebBLE)
- Hosted directly from root [`index.html`](./index.html) (GitHub Pages compatible, zero external runtime dependencies).

## Android App (Capacitor + Native BLE)

The Android build wraps [`index.html`](./index.html) in Capacitor 8 and injects [`src/capacitor-bridge.js`](./src/capacitor-bridge.js) during `npm run build:web`:
- **Native Bluetooth LE (`@capacitor-community/bluetooth-le`)**: Implements a Web Bluetooth-compatible `navigator.bluetooth` bridge backed by Android `BluetoothGatt`, with a dark-mode scanner modal showing live RSSI and MAC address (so multiple `#Charger` units are easy to tell apart), automatic MTU-aware packet chunking, and persistent device reconnect.
- **Native File Export (`@capacitor/filesystem` + `@capacitor/share`)**: Exports CSV, JSON vault backups, and Pit Sheet HTML via the Android Share/Save sheet.
- **Screen Keep-Awake (`@capacitor-community/keep-awake`)**: Keeps the screen awake while any charger is connected over BLE and releases it once disconnected.
- **Android 12+ Permissions**: Uses `BLUETOOTH_SCAN` (`neverForLocation`) + `BLUETOOTH_CONNECT` on Android 12+ without requiring GPS/Location permission (with automatic legacy location fallback on Android 11 and below).

### Option A: Download Pre-built APK from GitHub Actions
1. Open the **Actions** tab in this GitHub repository.
2. Click the latest **Build Android APK** workflow run.
3. Download **`SkyRC-800HV-Studio-debug-apk`** from **Artifacts**, unzip it, and install `app-debug.apk` on your Android device.

### Option B: Build Locally
Prerequisites: Node.js 22+, Java 21, and Android SDK (API 36).

```bash
npm install
npm run android:apk
```

The debug APK will be generated at:
`android/app/build/outputs/apk/debug/app-debug.apk`

To open in Android Studio for signing/release builds:
```bash
npm run sync:android
npm run android:open
```