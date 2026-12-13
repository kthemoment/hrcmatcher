# HRC MINI-Z BATTERIES STUDIO (`hrcmatcher`)

Single-file WebBLE & Capacitor Android application for Mini-Z NiMH battery charging, telemetry logging, and cell matching (supporting SkyRC NC3000 Pro, NC3000 Octa, and MC5000).

## Web Version (Desktop Classic, Phone / iPad Touch & BLE Debug Console)
- **Classic Desktop Edition**: Hosted directly from root [`index.html`](./index.html) (GitHub Pages compatible, zero external runtime dependencies).
- **Phone & iPad Touch Edition (`v6.4+`)**: Dedicated touch-first, large-font card interface accessible directly via [`mobile.html`](./mobile.html) (or `index.html?ui=touch`) and via the **`📱 手機 / iPad 版` / `🖥 經典版`** live switch button without interrupting active Bluetooth connections.
- **BLE Hex Debug Console (`v6.5+`)**: On-demand live `TX/RX/DIFF` hex stream, 44B `0x94` / 24B `0x91` / 142B `0x9A` byte inspector, and `.txt` packet exporter accessible via [`debug.html`](./debug.html) (or `index.html?debug=1`).

## Android App (Capacitor + Native BLE)

The Android build wraps [`index.html`](./index.html) in Capacitor 8 and injects [`src/capacitor-bridge.js`](./src/capacitor-bridge.js) during `npm run build:web`:
- **Native Bluetooth LE (`@capacitor-community/bluetooth-le`)**: Implements a Web Bluetooth-compatible `navigator.bluetooth` bridge backed by Android `BluetoothGatt`, with a dark-mode scanner modal showing live RSSI and MAC address (so multiple `#Charger` units are easy to tell apart), automatic MTU-aware packet chunking, and persistent device reconnect.
- **Native File Export (`@capacitor/filesystem` + `@capacitor/share`)**: Exports CSV, JSON vault backups, and Pit Sheet HTML via the Android Share/Save sheet.
- **Screen Keep-Awake (`@capacitor-community/keep-awake`)**: Keeps the screen awake while any charger is connected over BLE and releases it once disconnected.
- **Android 12+ Permissions**: Uses `BLUETOOTH_SCAN` (`neverForLocation`) + `BLUETOOTH_CONNECT` on Android 12+ without requiring GPS/Location permission (with automatic legacy location fallback on Android 11 and below).

### Option A: Download Pre-built APK from GitHub Actions
1. Open the **Actions** tab in this GitHub repository.
2. Click the latest **Build Android APK** workflow run.
3. Download **`HRC-MINI-Z-BATTERIES-STUDIO-debug-apk`** from **Artifacts**, unzip it, and install `app-debug.apk` on your Android device.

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