# Bicasa

> 極速、隱私優先的本機與 NAS 相片管理桌面應用程式  
> Fast, privacy-first local and NAS photo manager for Windows

- **目前版本 / Version**：`v0.3.3`
- **授權 / License**：免費個人非商業使用（Freeware for Personal, Non-Commercial Use）— 詳見 [`LICENSE`](LICENSE)
- **隱私權政策 / Privacy**：100% 本機離線、零遙測 — 詳見 [`PRIVACY.md`](PRIVACY.md)
- **第三方授權 / Third-Party Notices**：[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)

---

## 繁體中文

### 產品簡介
Bicasa 致敬經典 Picasa 的輕快直覺體驗，以 **Tauri v2 + Rust + React 19** 打造原生暗房介面，專為大型本機硬碟與 NAS 相片庫（數千資料夾、多國語言／繁中路徑）設計。

### 核心功能
- **極速懶展開目錄樹與本地 SSD 快取**：不阻塞啟動，自動產生 WebP 縮圖快取並支援 HTTP Range 影片拖曳播放。
- **非破壞性編輯（Crop 外掛）**：自由／固定比例裁切、三分線輔助與角度拉直，永不靜默覆寫原圖；匯出副本支援 JPG / PNG / WebP。
- **本機離線 AI 人臉辨識（選用）**：透過 ONNX Runtime 自動偵測 DirectML（AMD / NVIDIA / Intel）並可平滑降級至 CPU；支援人物命名、合併、隱藏與多人臉 `AND / OR` 交集聯集篩選。
- **批次結構化匯出**：保留相對於圖庫根目錄的資料夾結構，嚴格禁止寫回 NAS／網路路徑或圖庫內。
- **全站多語系（i18n）**：內建繁體中文與英文，支援匯入自訂 JSON 語言包。

### 系統需求
- **作業系統**：Windows 10 / Windows 11（64-bit, `x64`）
- **WebView2**：Microsoft Edge WebView2 Runtime（安裝精靈會於缺失時自動下載安裝）
- **VC++ Runtime**：已隨安裝包採用 app-local 部署 `msvcp140.dll`、`msvcp140_1.dll`、`vcruntime140.dll`、`vcruntime140_1.dll`（亦已隨附 `DirectML.dll`），乾淨系統可直接啟動。
- **解除安裝與資料清理**：透過 NSIS 解除安裝並勾選「刪除預設快取與資料庫（不會刪除相片與自訂快取目錄）」時，僅清除 `%LOCALAPPDATA%\Bicasa\` 與 WebView2 快取，**絕不刪除您的相片或圖庫**；若曾手動將快取與 AI 資料目錄搬移至其他磁碟，為保安全解除安裝程式刻意不跨磁碟遞迴刪除，可視需要自行移除。

### 選裝外部解碼器（非隨附）
核心已原生支援 `.jpg`、`.png`、`.webp`、`.gif`、`.bmp`、`.tif/.tiff`、`.mp4`、`.webm` 與 RAW 內嵌預覽抽取。若需額外格式支援，請自行安裝以下工具並加入系統 `PATH`（或在「設定 → 外掛管理」手動指定 `.exe` 路徑）：
- **FFmpeg**（`ffmpeg.exe`）：支援 `.avi`、`.wmv`、`.mkv`、`.mov`、`.3gp`、`.rm/.rmvb`、`.mpg/.vob`、`.dv`、`.mts/.m2ts` 縮圖與轉碼播放。
- **libheif / ImageMagick**（`heif-convert.exe` / `magick.exe`）：支援 `.heic` / `.heif` 解碼。
- **dcraw / RawTherapee CLI**（`dcraw.exe` / `dcraw_emu.exe` / `rawtherapee-cli.exe` / `magick.exe`）：作為無內嵌預覽 RAW 檔案的備援解碼器。

### 未簽章安裝包提示（Windows Defender SmartScreen）與 SHA-256 校驗
本版本（`.msi` / NSIS `setup.exe`）尚未購買商業程式碼簽章憑證（Code Signing Certificate），安裝時 Windows Defender SmartScreen 可能會顯示「Windows 已保護您的電腦 / 未知的發行者」提示：
1. 請先於 PowerShell 驗證安裝檔 SHA-256 校驗碼是否與發布頁公告一致：
   ```powershell
   Get-FileHash -Algorithm SHA256 .\Bicasa_0.3.3_x64-setup.exe
   Get-FileHash -Algorithm SHA256 .\Bicasa_0.3.3_x64_zh-TW.msi
   ```
2. 確認校驗碼完全相符後，點擊提示視窗中的 **「其他資訊」→「仍要執行」** 即可繼續安裝。

### 授權與 AI 模型聲明
- Bicasa 本體僅授權**免費個人非商業使用**（詳見 [`LICENSE`](LICENSE)）。
- 選用之 InsightFace 模型權重（`buffalo_l` / `buffalo_sc`）**未隨附於安裝包內**，僅於使用者同意彈窗後按需自 GitHub Releases 下載並通過釘選 SHA-256 驗證；模型權重僅供非商業研究與個人使用。

---

## English

### Overview
Bicasa is a fast, privacy-first Windows photo and video manager inspired by classic Picasa, built with **Tauri v2, Rust, and React 19** for large local and NAS media libraries.

### Key Features
- **Lazy Folder Tree & Local SSD Cache**: Instant startup without full recursive NAS scans, WebP thumbnail caching, and HTTP Range video scrubbing.
- **Non-Destructive Crop & Straighten**: Aspect-ratio locking, rule-of-thirds overlay, rotation/straightening, and lossless export copies without silently overwriting originals.
- **Optional Offline AI Face Recognition**: Local ONNX Runtime with DirectML (AMD / NVIDIA / Intel) and automatic CPU fallback, person naming/merging/hiding, and multi-person `AND / OR` filtering.
- **Structured Batch Export**: Preserves folder hierarchy relative to library roots while blocking writes back to NAS/UNC or existing library folders.
- **Internationalization (i18n)**: Built-in Traditional Chinese (`zh-TW`) and English (`en`), plus custom JSON language pack import.

### System Requirements
- **OS**: Windows 10 / Windows 11 (`x64`)
- **WebView2**: Microsoft Edge WebView2 Runtime (installed automatically by the bootstrapper if missing)
- **Runtime DLLs**: App-local `msvcp140.dll`, `msvcp140_1.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`, and `DirectML.dll` are bundled alongside `bicasa.exe`.
- **Uninstalling**: Selecting **Delete default app data (your photos and custom cache stay safe)** in the NSIS uninstaller removes `%LOCALAPPDATA%\Bicasa\` and WebView2 cache while **never deleting your photos or libraries**. Custom cache/AI directories moved to another drive are intentionally not recursively deleted for safety and can be removed manually.

### Optional External Decoders (Not Bundled)
Native support covers `.jpg`, `.png`, `.webp`, `.gif`, `.bmp`, `.tif/.tiff`, `.mp4`, `.webm`, and embedded RAW JPEG previews. For additional formats, install the following tools yourself and add them to `PATH` (or select the `.exe` in *Settings → Plugins*):
- **FFmpeg** (`ffmpeg.exe`): Legacy video thumbnails and transcoding playback (`.avi`, `.wmv`, `.mkv`, `.mov`, `.3gp`, `.rm/.rmvb`, `.mpg/.vob`, `.dv`, `.mts/.m2ts`).
- **libheif / ImageMagick** (`heif-convert.exe` / `magick.exe`): `.heic` / `.heif` decoding.
- **dcraw / RawTherapee CLI** (`dcraw.exe` / `dcraw_emu.exe` / `rawtherapee-cli.exe` / `magick.exe`): Fallback decoder for RAW files lacking embedded previews.

### Unsigned Installer Notice (SmartScreen) & SHA-256 Verification
Direct `.msi` and NSIS `setup.exe` installers are currently unsigned, so Windows Defender SmartScreen may display an *"Unknown publisher"* warning.
1. Verify the downloaded installer's SHA-256 hash against the published checksum:
   ```powershell
   Get-FileHash -Algorithm SHA256 .\Bicasa_0.3.3_x64-setup.exe
   Get-FileHash -Algorithm SHA256 .\Bicasa_0.3.3_x64_en-US.msi
   ```
2. Once verified, click **More info → Run anyway** to proceed with installation.

### Privacy & Licensing
- Personal, non-commercial freeware license: [`LICENSE`](LICENSE)
- Third-party open-source & redistributable notices: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
- Privacy policy (100% local offline, zero telemetry): [`PRIVACY.md`](PRIVACY.md)
- Optional InsightFace model weights are **not bundled** and are downloaded only upon explicit user consent under upstream non-commercial research/personal-use terms.
