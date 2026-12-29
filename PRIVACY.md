# 隱私權政策 / Privacy Policy

**生效日期 / Effective Date**：2026-12-28  
**應用程式 / Application**：Bicasa（`v0.3.3`）  
**發行商 / Publisher**：brandicast  
**官方頁面 / Homepage**：https://brandicast.github.io/bicasa

---

## 繁體中文

### 1. 核心承諾：100% 本機離線、零遙測
Bicasa 是一款以隱私優先設計的本機與 NAS 相片管理桌面應用程式。
- **零資料蒐集**：Bicasa 不包含任何遙測（Telemetry）、分析追蹤 SDK、廣告程式碼或當機自動回傳機制。
- **零雲端上傳**：您的任何相片、影片、EXIF 資訊、縮圖快取、人臉偵測框、人臉特徵向量（Embedding）、人物命名或裁切紀錄，**絕對不會離開您的電腦**。

### 2. 本機儲存位置
所有應用程式產生的資料均只儲存在您的本機磁碟：
- **核心資料庫與設定**：`%LOCALAPPDATA%\Bicasa\bicasa.db`（以及 `locales\` 自訂語系檔）。
- **快取與 AI 資料目錄**：預設位於 `%LOCALAPPDATA%\Bicasa\`（包含 `cache\` 縮圖與轉碼快取、`face_thumbs\` 人臉頭像、`models\` 已下載之 AI 模型），您可在「設定 → 儲存與快取」中自行切換至其他本機磁碟。

### 3. AI 人臉辨識資料
- 人臉辨識功能為**完全選用（Opt-in）**且 **100% 離線執行**（使用本機 ONNX Runtime + DirectML / CPU）。
- 人臉特徵向量僅用於在您的本機裝置上進行相似臉分群與搜尋，不會傳送至任何外部伺服器。
- 您隨時可以在「設定 → AI 與硬體」中一鍵清空所有人臉資料與頭像快取，或移除已下載的模型。
- 使用 NSIS 安裝程式解除安裝並勾選「刪除預設快取與資料庫（不會刪除相片與自訂快取目錄）」時，僅會清除 `%LOCALAPPDATA%\Bicasa\`（以及 WebView2 本機快取），不會動到任何相片或圖庫；若您曾手動將快取／AI 資料目錄搬移至其他磁碟，為保安全解除安裝程式不會跨磁碟遞迴刪除，如需清除可手動刪除該資料夾。
- 使用 Microsoft Store（MSIX）版本解除安裝時，Windows 會自動清除容器內的預設應用程式資料，但不會影響您的相片圖庫或任何已切換至其他磁碟的自訂儲存目錄。

### 4. 唯一的對外網路連線
Bicasa 在正常瀏覽、編輯與 AI 掃描期間**不會建立任何對外網路連線**。  
唯一的例外是當您於「設定 → AI 與硬體」主動同意授權條款並點擊「下載」人臉辨識模型（InsightFace `buffalo_l` / `buffalo_sc`）時，應用程式才會透過強制 HTTPS（含主機白名單與釘選 SHA-256 完整性校驗）連線至 GitHub Releases（`github.com` / `objects.githubusercontent.com` / `release-assets.githubusercontent.com`）下載模型壓縮檔。

### 5. 外部選裝工具
若您自行安裝並指定 FFmpeg、`heif-convert`、ImageMagick 或 `dcraw` 等外部命令列解碼工具，Bicasa 僅會在本機呼叫這些工具進行格式解碼與縮圖生成。

### 6. 隱私問題聯絡
如對本隱私權政策有任何疑問，請透過專案網站聯繫：https://brandicast.github.io/bicasa

---

## English

### 1. Core Commitment: 100% Local Offline, Zero Telemetry
Bicasa is a privacy-first desktop photo and video manager built for local drives and NAS libraries.
- **Zero Data Collection**: Bicasa contains no telemetry, analytics SDKs, advertising trackers, or automatic crash reporting.
- **Zero Cloud Uploads**: Your photos, videos, EXIF metadata, cached thumbnails, face bounding boxes, face embeddings, person names, and non-destructive crop recipes **never leave your device**.

### 2. Local Data Storage
All application-generated data resides strictly on your local storage:
- **Core Database & Settings**: `%LOCALAPPDATA%\Bicasa\bicasa.db` (plus optional user language packs under `locales\`).
- **Cache & AI Data Directory**: Defaults to `%LOCALAPPDATA%\Bicasa\` (`cache\`, `face_thumbs\`, `models\`), and can be relocated to another local drive in *Settings → Storage & Cache*.

### 3. On-Device AI Face Recognition
- Face recognition is **strictly opt-in** and runs **100% offline** via local ONNX Runtime (DirectML GPU or CPU fallback).
- Face embeddings are used solely for local clustering and search on your machine and are never transmitted externally.
- You may permanently clear all face data, avatars, and downloaded models at any time in *Settings → AI & GPU*.
- Checking **Delete default app data (your photos and custom cache stay safe)** during NSIS uninstallation removes `%LOCALAPPDATA%\Bicasa\` (and WebView2 cache) without ever touching your photos or libraries. For safety, custom cache/AI folders moved to another drive are intentionally not recursively deleted and may be removed manually if desired.
- Uninstalling the Microsoft Store (MSIX) edition automatically removes the app's default container data via Windows, while leaving your photo libraries and any custom storage directory on another drive untouched.

### 4. The Only Outbound Network Connection
Bicasa makes **no outbound network connections** during library browsing, editing, exporting, or face recognition.  
The sole exception occurs when you explicitly review the license notice and click **Download** for an optional InsightFace model (`buffalo_l` / `buffalo_sc`) in *Settings → AI & GPU*. That download uses strict HTTPS with host allowlisting (`github.com`, `objects.githubusercontent.com`, `release-assets.githubusercontent.com`) and pinned SHA-256 checksum verification.

### 5. Optional External Decoders
If you choose to install and configure external command-line tools (FFmpeg, `heif-convert`, ImageMagick, or `dcraw`), Bicasa invokes them strictly locally for decoding and thumbnail generation.

### 6. Contact
For privacy inquiries, please visit: https://brandicast.github.io/bicasa
