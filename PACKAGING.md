# EkoFlow: đóng gói Web, PWA, Desktop (Electron) và Mobile (Capacitor)

Máy chủ mặc định mà app kết nối lấy từ biến `EKOFLOW_DEFAULT_SERVER` (mặc định `https://app.ekotech.io.vn`).
Người dùng vẫn đổi được máy chủ ở màn hình đăng nhập.

## 1. Web và PWA

```bash
npm --prefix client run build
npm start
```

Mở `http://localhost:3840`, bấm **Cài đặt ứng dụng** trên thanh địa chỉ Chrome/Edge để cài dạng PWA.

## 2. Bản cài đặt tự động trên GitHub Actions

Workflow `.github/workflows/release-apps.yml` build:

| Nền tảng | File |
| --- | --- |
| Windows | `EkoFlow-<ver>-win-x64-setup.exe`, `EkoFlow-<ver>-win-x64-portable.exe` |
| macOS | `EkoFlow-<ver>-mac-arm64.dmg`, `EkoFlow-<ver>-mac-x64.dmg` |
| Linux | `EkoFlow-<ver>-linux-x86_64.AppImage` |
| Android | `EkoFlow-<ver>-android-debug.apk` (hoặc `-release.apk` khi có khóa ký) |

- Mỗi PR sửa phần đóng gói sẽ build thử và để file ở mục Artifacts của lượt chạy.
- Đẩy tag `v3.2.0` để build và tạo GitHub Release kèm các file trên:

  ```bash
  git tag v3.2.0 && git push origin v3.2.0
  ```

- Chạy tay ở tab Actions (**App builds → Run workflow**) để chọn máy chủ mặc định khác, hoặc đặt biến repo `EKOFLOW_DEFAULT_SERVER`. Tick **draft_release** để gắn các file vào một bản phát hành nháp chỉ người quản lý repo thấy, tiện tải về dùng thử.

GitHub Actions miễn phí cho repo công khai.

### Ký số (tùy chọn)

- **Android:** tạo khóa một lần rồi lưu vào Secrets của repo: `EKOFLOW_ANDROID_KEYSTORE_BASE64` (nội dung file `.jks` mã hóa base64), `EKOFLOW_ANDROID_KEYSTORE_PASSWORD`, `EKOFLOW_ANDROID_KEY_ALIAS`, `EKOFLOW_ANDROID_KEY_PASSWORD`. Có khóa thì workflow build bản release đã ký; không có thì build bản debug cài thử được.

  ```bash
  keytool -genkeypair -v -keystore ekoflow-release.jks -alias ekoflow -keyalg RSA -keysize 4096 -validity 10000
  base64 -w0 ekoflow-release.jks
  ```

  Giữ file `.jks` và mật khẩu cẩn thận: mất khóa thì không cập nhật được app đã phát hành trên Google Play.
- **macOS / Windows:** bản build chưa ký. macOS cần chuột phải → Open ở lần mở đầu; Windows SmartScreen sẽ hỏi xác nhận. Ký số cần chứng chỉ trả phí (Apple Developer, chứng chỉ code signing Windows).
- **iOS:** cần tài khoản Apple Developer (trả phí) và máy Mac để ký, nên chưa có trong workflow.

## 3. Build trên máy

### Desktop

```bash
npm ci && npm ci --prefix server && npm ci --prefix client
npm run desktop:dev      # chạy thử
npm run desktop:build    # build bản cài cho hệ điều hành đang dùng vào thư mục release/
```

App desktop chạy kèm một máy chủ nội bộ (chỉ nghe `127.0.0.1`) hoặc kết nối máy chủ công ty.

### Android

Cần Node 24, JDK 21 và Android SDK.

```bash
npm ci --prefix client
npm run mobile:sync
cd client/android && ./gradlew assembleDebug
```

Mở bằng Android Studio: `npm --prefix client exec cap open android`.
Dự án native nằm ở `client/android` (quyền camera, micro, vị trí, thông báo đã khai báo trong `AndroidManifest.xml`).
