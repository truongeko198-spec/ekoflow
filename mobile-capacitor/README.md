# EkoFlow Mobile & Desktop Native Storage Nodes

Web browsers (`http://` / `https://`) run in **Read-Only / Quick-Preview mode** and offload heavy encrypted shard storage to:
1. **Cloudflare R2 Edge Buffer** (short-lived 24h high-speed S3 edge cache for instant multi-device delivery).
2. **EkoFlow Desktop App (Tauri / Rust)** (`../desktop-tauri`): stores verified SHA-256 AES-256-GCM GF(256) shards directly inside OS AppLocalData (`ekoflow-mesh-shards/`), supports deep-link `ekoflow://cloud`.
3. **EkoFlow Mobile App (Capacitor iOS/Android)** (`./capacitor.config.ts`): caches assigned shards inside native app private filesystem (`Filesystem.Directory.Data`) when charging/on Wi-Fi.

## Build Desktop (Windows / macOS / Linux)
```bash
npm --prefix ../client run build
cd ../desktop-tauri && cargo tauri build
```

## Build Mobile (Android / iOS)
```bash
npm.cmd --prefix ../client run build
cd ../mobile-capacitor && npx.cmd cap sync
npx.cmd cap open android
```

## Server URL Configuration on Mobile
When launching the Android/iOS Capacitor app, users tap **Máy chủ: ...** on the Login screen (or **Cài đặt → Đa thiết bị**) to point to either:
- Production Cloud URL: `https://flow.ekotech.io.vn`
- Local Office Wi-Fi LAN: `http://<PC-IP>:3840` (or scan the LAN QR code inside Desktop Settings → Đa thiết bị)

## Native Permissions Required
- **Android (`android/app/src/main/AndroidManifest.xml`)**:
  - `android.permission.INTERNET`
  - `android.permission.CAMERA`
  - `android.permission.RECORD_AUDIO`
  - `android.permission.MODIFY_AUDIO_SETTINGS`
  - `android.permission.ACCESS_FINE_LOCATION`
  - `android.permission.ACCESS_COARSE_LOCATION`
  - `android.permission.POST_NOTIFICATIONS`
- **iOS (`ios/App/App/Info.plist`)**:
  - `NSCameraUsageDescription`: EkoFlow cần quyền Camera để họp video và chấm công ảnh.
  - `NSMicrophoneUsageDescription`: EkoFlow cần quyền Micro cho cuộc gọi và tin nhắn thoại.
  - `NSLocationWhenInUseUsageDescription`: EkoFlow sử dụng vị trí GPS để xác thực chấm công tại văn phòng.
