# EkoFlow v3.0 — Hướng dẫn Đóng gói Web, PWA, Desktop (Electron) & Mobile (Capacitor)

## 1. Web & Installable PWA (Đang chạy ngay)
- Build giao diện: `npm.cmd --prefix client run build`
- Chạy Server + Local Cloud CAS (cổng `3840`): `npm.cmd start`
- Mở Chrome/Edge tại `http://localhost:3840` → bấm biểu tượng **Cài đặt ứng dụng (Install App)** trên thanh địa chỉ để cài đặt dạng ứng dụng độc lập nhờ `manifest.webmanifest` + Service Worker `sw.js`.

## 2. Desktop App (Windows `.exe` / macOS `.dmg` qua Electron)
1. Cài devDependencies cho Electron:
   ```powershell
   npm.cmd install -D electron electron-builder
   ```
2. Build client mới nhất và chạy thử cửa sổ Desktop:
   ```powershell
   npm.cmd run build
   npm.cmd run desktop:dev
   ```
   (`desktop/main.cjs` sẽ tự động khởi động server SQLite + Local Cloud CAS và mở cửa sổ `1440×900`.)

## 3. Mobile App (Android APK / iOS via Capacitor)
1. Cài Capacitor trong `client/`:
   ```powershell
   npm.cmd --prefix client install @capacitor/core @capacitor/cli @capacitor/android
   ```
2. Build & đồng bộ sang Android Studio:
   ```powershell
   npm.cmd run mobile:sync
   npx.cmd --prefix client cap open android
   ```
   Cấu hình sẵn trong `client/capacitor.config.ts` (`appId: vn.ekotech.ekoflow`, hỗ trợ HTTP LAN `cleartext: true` để kết nối trực tiếp máy chủ công ty qua Wi-Fi nội bộ).
