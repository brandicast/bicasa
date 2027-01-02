# Bicasa v2 總體規劃與 Agent 交接藍圖 (Master Plan)

> **文件狀態**：v2 正式拍板藍圖（取代舊版 Python/PySide6 路線）  
> **建立日期**：2026-12-26  
> **歷史封存**：v1（PySide6 原型）已改名封存於 GitHub `brandicast/bicasa-v1-pyside6`；全新 `brandicast/bicasa` Repo 從零開始、零歷史包袱。

---

## 1. Agent 接手指令 (Cold-Start Protocol)

未來的 AI Agent 在新的 `bicasa` v2 專案目錄讀到本文件時，**請嚴格遵守以下啟動流程**：

1. **同步閱讀視覺與大圖庫防回歸規範**：先讀完同目錄下的 [`DESIGN.md`](DESIGN.md)（所有 UI 元件與版面配置必須嚴格遵守）以及 [`LARGE_LIBRARY_LESSONS_LEARNED.md`](LARGE_LIBRARY_LESSONS_LEARNED.md)（TB 級／數十萬張照片實機排查全紀錄與 8 條強制 Code Review 紅線；驗收必須涵蓋 `REG-10`）。
2. **嚴格執行「分階段 + 關卡確認（Gate）」**：
   - 每個 Phase 完成後**必須停下來**，展示成果並等待使用者實際操作確認通過，**禁止擅自跨進下一個 Phase**。
   - **先讓 UI 有樣子再寫後端**：Phase 0 先完成獨立視窗與完整假資料可互動 UI 原型，使用者拍板後才開發真實掃描、DB 與外掛邏輯。
   - **UI 變更／正式版發布前強制瀏覽器 Full Regression Test**：凡涉及 UI 變更或任何正式版本發布前，獨立 QA 除自動化基線與二進位檢查外，必須同步啟動前端瀏覽器對實際渲染畫面執行 Full Regression Test（詳見 `QA/REGRESSION_CHECKLIST.md` `REG-09`）。
3. **第一輪環境檢查**：
   - 動工建立專案前，先檢查使用者電腦的環境是否備妥：`node` / `pnpm`（或 `npm`）、`rustc` / `cargo`、Windows `WebView2` 與 MSVC C++ Build Tools。
   - 若缺少 Rust / Build Tools，先列出精確安裝方式讓使用者確認，或先啟動前端 Vite 原型讓 UI 驗證先行。
4. **保持 Repo 潔淨**：
   - 第一時間建立嚴格的 `.gitignore`（排除 `node_modules/`、`src-tauri/target/`、`dist/`、`*.db`、`*.db-wal`、`*.db-shm`、快取縮圖、AI 模型檔、`.env`）。
   - **嚴禁**將使用者個人資料庫、縮圖快取、大型字型或 AI 模型提交進 Git。

---

## 2. 產品願景與 6 大核心需求定錨

Bicasa 致敬經典 **Picasa** 的輕快、直覺與零干擾相片管理體驗，並結合現代化暗房介面與可擴充 AI 能力。使用者本次明確拍板的 6 項核心需求如下：

1. **冷門／特殊媒體格式採 Plugin 外掛支援**：`z:\` 圖庫中雖無大量、但確實存在少數 HEIC、RAW 與舊款影片格式；核心保持輕量，透過外掛方式按需安裝與啟用轉檔／解碼工具。
2. **從第一天就是獨立桌面視窗，不綁死 Python**：v1 選 Python 僅因當時人臉辨識套件易用；v2 以**效能與視覺效果**為最高優先，重新評估並捨棄核心對 Python 的依賴。
3. **跨顯卡與無顯卡相容性**：使用者配備 **AMD 顯卡**，但應用程式架構必須同時考慮 NVIDIA / AMD / Intel 各家顯卡，甚至**完全沒有獨立顯卡（純 CPU）**的環境，自動選用最佳硬體加速並平滑退回。
4. **內建 Crop 與簡易調圖，採 Plugin 架構擴充**：架構須保留影像編輯外掛彈性，方便未來逐步增加更多修圖與濾鏡工具；**裁切（Crop）作為第一個標準外掛優先實作**。
5. **架構預留本機語意搜圖（CLIP / SigLIP 2 ONNX，免外部 LLM 服務）**：資料表與搜尋介面保留擴充點，透過內建 ONNX Runtime 離線執行多語語意搜圖，不要求使用者額外安裝 Ollama / LM Studio 等外部 LLM 服務。
6. **分階段執行與逐步確認**：拆分成清楚階段，先讓獨立視窗 UI 有完整雛形並經過使用者確認，再依序往後開發。

**既有資料環境背景**：
- 媒體根目錄預設指向 NAS／網路磁碟（如 `z:\`）。
- 目錄規模大（v1 實測紀錄約 **2,300+ 個資料夾**，含大量繁體中文／多國語言路徑）。
- 主要開發與使用平台為 Windows，架構維持跨平台友善（macOS / Linux 可延伸）。

---

## 3. 技術架構評估與最終選型

### 3.1 為什麼捨棄 Python 核心，改採 Tauri v2 + Rust + ONNX Runtime？

| 比較維度 | **Tauri v2 + Rust 核心 + `ort`（選定）** | Python FastAPI Sidecar + React | Electron + Node/Python |
|---|---|---|---|
| **獨立視窗與啟動速度** | **最佳**（原生 WebView2，啟動 < 0.5 秒、安裝包僅數 MB～十幾 MB） | 需管理雙程序（啟動慢、打包肥大、易殘留背景程序） | 記憶體高、安裝包動輒 150MB+ |
| **UI 視覺質感與 AI 協作力** | **最佳**（React + Tailwind + shadcn/ui，且有瀏覽器視覺自檢能力） | 同左 | 同左 |
| **NAS 併發掃描與縮圖效能** | **壓倒性勝出**（Rust 多執行緒無 GIL、`rayon` 並行處理） | 受限 GIL 與 Python 開銷 | Node 影像處理效能較弱 |
| **AI 人臉辨識與 AMD 顯卡支援** | **優秀**（`ort` 直接呼叫 ONNX Runtime + **DirectML**，無須裝數 GB 的 PyTorch/TF） | 套件最豐富，但 Windows AMD 加速設定常踩雷且環境肥大 | 需額外掛原生模組或 Sidecar |
| **長期維護與打包單純度** | **單一執行檔、零 Python venv 地獄** | 使用者環境管理複雜 | 較肥大 |

> **坦誠取捨紀錄**：選擇 Rust 核心的唯一門檻是 Windows 上需一次性安裝 **Rustup + MSVC Build Tools**，且 Rust 編譯時間比 Python 稍長。但 **UI 開發階段走 Vite HMR（毫秒級熱更新）**，完全不會拖慢我們反覆打磨介面的速度；AI 功能則全面採用按需下載的本機 ONNX 模型（搭配 `ort` + DirectML），避免要求一般使用者安裝 Python 環境或外部 LLM 服務。

### 3.2 正式技術棧總表

| 層級 | 選定技術 | 用途與備註 |
|---|---|---|
| **桌面容器** | **Tauri v2** | 獨立原生視窗（Windows WebView2）、系統檔案對話框、自訂媒體協定 `bicasa://`（含 Range request）、安全權限管理 |
| **前端核心** | **React 19 + TypeScript + Vite** | 毫秒級熱更新、強型別、AI 友善 |
| **UI 樣式與元件** | **Tailwind CSS + shadcn/ui + Lucide Icons** | 高質感暗色主題、可收合側邊欄、無障礙對話框與快捷鍵元件 |
| **虛擬化與狀態** | **`@tanstack/react-virtual` + Zustand** | 單一資料夾 5,000+ 張縮圖維持 60fps；輕量集中狀態管理 |
| **後端核心** | **Rust (`tokio` + `rayon`)** | 非同步 IPC 指令、NAS 懶掃描、多核並行縮圖與 EXIF 解析 |
| **影像基礎處理** | **`image` + `fast_image_resize` + `kamadak-exif`** | 原生解碼 JPG/PNG/WebP/GIF/BMP、高品質高速縮圖、自動 EXIF 旋轉與內嵌縮圖抽取 |
| **資料庫與搜尋** | **`rusqlite` (SQLite WAL) + `FTS5` + 純 Rust 向量檢索** | 全文搜尋檔名／路徑／EXIF；以 SQLite `BLOB` 儲存 L2 正規化向量，搭配純 Rust 記憶體點積（避免 `sqlite-vec` C 擴充編譯與跨平台打包複雜度） |
| **AI 推論引擎** | **`ort`（ONNX Runtime Rust 綁定）** | 執行 SCRFD（人臉偵測）+ ArcFace（人臉特徵），未來可擴充 Real-ESRGAN / CLIP ONNX |

### 3.3 跨顯卡與無顯卡加速矩陣（Execution Provider 偵測鏈）

推論引擎必須實作**自動偵測與優雅降級（Graceful Fallback）**，並在「設定 → 效能與硬體」顯示目前使用的後端，允許使用者手動覆寫為「純 CPU」：

| 作業系統 | 偵測優先順序（自動退回） | 涵蓋硬體說明 |
|---|---|---|
| **Windows（主目標）** | `DirectML` → `CPU`（可選偵測 `CUDA`） | **DirectML 原生支援 AMD / NVIDIA / Intel 顯卡**，免裝 CUDA Toolkit，最符合多品牌顯卡相容需求 |
| **macOS** | `CoreML` → `CPU` | Apple Silicon 神經網路引擎與 GPU |
| **Linux** | `ROCm` / `CUDA` / `OpenVINO` → `CPU` | 依已安裝執行環境自動偵測 |

- **無顯卡／純 CPU 模式保護**：
  - 自動限制背景 AI worker 執行緒上限（例如保留至少 50% 核心給 UI 與系統）。
  - 偵測使用者正在捲動縮圖牆或播放影片時，自動暫停／降速背景 AI 佇列，確保瀏覽永遠不卡頓。

---

## 4. 三大可擴充外掛架構設計 (Plugin-First Architecture)

所有外掛統一透過 `plugin.json` manifest 描述（`id`, `name`, `version`, `type`, `capabilities`, `status`, `install_hint`），並在「設定 → 外掛管理」頁面統一呈現安裝狀態、啟停開關與健康檢查。

### 4.1 A. 媒體解碼與轉檔外掛 (`MediaDecoderPlugin`)

- **核心內建（免裝外掛）**：
  - 圖片：`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.bmp`, `.tif`, `.tiff`（TIFF 自動產生 WebP 縮圖與高解析 JPEG 預覽快取）
  - 影片：瀏覽器 WebView2 原生支援的 `.mp4` (H.264/AAC)、`.webm`
- **可選裝外掛**：
  1. **HEIC/HEIF 解碼外掛**：透過 `libheif`（外部 CLI 如 `heif-convert` 或可選動態模組）轉出縮圖與預覽圖。
  2. **RAW 影像外掛**（`.cr2`, `.cr3`, `.arw`, `.nef`, `.dng`, `.raf`）：優先抽取 RAW 內嵌 JPEG 預覽（極快），需要全尺寸檢視／編輯時才呼叫外掛解碼器（如 `dcraw` / `rawtherapee-cli` / `libraw`）。
  3. **FFmpeg 影音外掛**（`.avi`, `.wmv`, `.mkv`, `.mts`, `.mov`, H.265 等）：負責抽取影片代表幀縮圖、讀取影片 metadata（時長/編碼/解析度），以及在前端 `<video>` 無法原生播放時提供即時 remux / 轉串流或一鍵開啟系統播放器。
- **體驗原則**：若使用者未安裝對應外掛卻點到 HEIC/RAW/AVI 檔案，UI 不得崩潰或顯示破圖，而是顯示乾淨的佔位卡片並提示「啟用／安裝對應解碼外掛」或「以外部程式開啟」。

### 4.2 B. 影像編輯與特效外掛 (`EditPlugin`)

- **核心安全原則 — 非破壞性編輯（Non-destructive by Default）**：
  - 任何編輯操作都**不會靜默覆寫 NAS 原檔**。
  - 所有操作以有序 JSON Recipe 陣列存於 SQLite `edit_recipes` 表中（支援隨時 Undo/Redo、重置回原圖、複製設定）。
  - 實際輸出僅在使用者按下「另存新檔／匯出副本」時執行（另可顯式提供需二次確認的「覆寫原檔」選項）。
- **統一 `EditPlugin` 契約**：
  - 前端：註冊工具列圖示、參數面板 UI、可選的畫布 Overlay（例如裁切拖曳框與三分線格線）、以及輕量 CSS/Canvas 即時預覽轉換函式。
  - 後端（Rust 或外部可執行檔）：實作 `apply(image_buffer, params) -> Result<image_buffer>`，在匯出時對全解析度原圖套用管線。
- **實作順序**：
  1. **第一個標準外掛：`crop`（裁切、自由/固定長寬比、微調旋轉拉直 Straighten）** — Phase 2 實作。
  2. 後續可無痛掛載：亮度／對比／曝光／色溫調整、翻轉旋轉、濾鏡、浮水印、以及 ONNX **AI Image Upscaling（Real-ESRGAN）**。

### 4.3 C. 搜尋與 AI 提供者外掛 (`SearchProvider`)

- 頂部工具列直接搜尋框（`Ctrl+K` 聚焦輸入，結果直呈於主畫布縮圖牆）面向統一的 `SearchProvider` 介面，支援模式切換與範圍過濾：
  - **Phase 1 內建**：`KeywordSearchProvider`（SQLite FTS5：檔名、資料夾路徑、副檔名、拍攝日期、相機型號）。
  - **Phase 3 新增**：`FaceSearchProvider`（AI 人臉辨識與搜尋：以人物／人臉 ID 篩選、跨資料夾找同一個人，並支援**多選人物「交集 AND（合照）」與「聯集 OR（任一人）」**條件查詢）。
  - **Phase 5（v0.5.0）規劃**：`SemanticSearchProvider`（本機多語 ONNX **SigLIP 2**，支援繁體中文與英文、雙模型檔位按需下載、純 Rust 向量檢索、搭配頂部工具列即時搜尋與目前範圍過濾）。
- *設計取捨紀錄*：已移除原規劃之 `LlmQueryProvider`（Ollama / LM Studio），避免增加一般使用者的外部服務安裝與維運門檻。

---

## 5. 資料儲存、快取與 NAS 效能設計（吸取 v1 教訓）

### 5.1 執行期資料路徑（嚴禁進 Git）

所有可變資料統一採用「**核心固定個人目錄 + 單一可自訂快取與 AI 資料目錄**」雙層架構（Phase 3D 完成整合）：
- **核心使用者資料**（固定於 Windows `%LOCALAPPDATA%\Bicasa\`，避開 `Program Files` 唯讀權限與 OneDrive 同步鎖死 SQLite WAL）：
  - `bicasa.db`（主資料庫，含 WAL；維持輕量，僅存索引、收藏、編輯紀錄與人物歸屬）
  - `locales/`（使用者匯入的自訂外部語系檔 `.json`）
  - `plugins/`（已安裝外掛設定與二進位工具）
- **單一可自訂「快取與 AI 資料目錄」**（`storage_dir`，預設 `%LOCALAPPDATA%\Bicasa\`，可於「設定 → 儲存與快取」一鍵切換至其他本機磁碟並免重啟搬移）：
  - `cache/thumbs/{hash_prefix}/{hash}_{size}.webp`（本地 SSD 縮圖快取）
  - `cache/previews/`（HEIC/RAW 轉出的檢視快取）
  - `face_thumbs/`（獨立 160×160 人臉頭像，與一般縮圖快取及 LRU 清理完全隔離）
  - `models/`（按需下載的 ONNX 模型）
  - `semantic/`（Phase 5 獨立的語意向量索引檔，不膨脹 `bicasa.db`）

### 5.2 SQLite Schema 藍圖（WAL + 完整索引 + `user_version` Migration）

吸取 v1 教訓（無索引、無「0 人臉」狀態、型別錯用 `INTEGER` 存 JSON），v2 啟動即啟用 `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`：

- `library_roots`：`id`, `path` (UNIQUE), `label`, `enabled`, `created_at`
- `folders`：`id`, `root_id`, `parent_id`, `name`, `full_path` (UNIQUE), `last_scanned_at`
  - 索引：`idx_folders_parent_id(parent_id)`
- `media_items`：`id`, `folder_id`, `full_path` (UNIQUE), `filename`, `ext`, `media_type` (`image|video`), `size`, `mtime`, `width`, `height`, `duration_ms`, `taken_at`, `exif_json`, `is_favorite`, `rating`, `face_scan_status` (`0=pending, 1=done_with_faces, 2=done_no_faces, 3=error`), `semantic_scan_status` (`0..3`, **預留**), `updated_at`
  - 索引：`idx_media_folder(folder_id, taken_at)`, `idx_media_taken_at(taken_at)`, `idx_media_face_status(face_scan_status)`
- `media_fts`（FTS5 虛擬表）：索引 `filename`, `folder_path`, `camera_model`, `tags_text`, `ai_caption`（保留選用欄位）
- `persons`：`id`, `name`, `cover_face_id`, `is_hidden`, `is_unnamed`, `centroid` (BLOB), `created_at`
- `faces`：`id`, `media_id`, `person_id`, `bbox_json` (TEXT), `confidence`, `embedding` (BLOB，512 維 L2 正規化 `f32` LE，純 Rust 記憶體點積檢索), `thumb_path`, `is_manual`, `is_ignored`, `model_profile`
  - 索引：`idx_faces_media(media_id)`, `idx_faces_person(person_id)`, `idx_faces_ignored(is_ignored)`
- `edit_recipes`：`id`, `media_id` (UNIQUE), `steps_json` (TEXT，有序外掛操作陣列), `updated_at`
- `plugin_configs`：`plugin_id` (PK), `enabled`, `config_json`, `updated_at`
- **預留擴充**：
  - `albums` / `album_items`（Phase 4A / `v0.4.0` 啟用：非破壞性虛擬相簿，`albums(id, name, cover_media_id, created_at, updated_at)` 與 `album_items(album_id, media_id, sort_order, added_at)`，不搬移／複製原檔）。
  - `<storage_dir>/semantic/`（Phase 5 / `v0.5.0` 啟用：語意向量獨立儲存於此目錄的向量索引檔，**不膨脹 `bicasa.db`**；主資料庫僅透過 `media_items.semantic_scan_status` 記錄掃描狀態，搭配純 Rust 記憶體點積檢索）。
  - `media_annotations`（選用，僅保留人工標籤／備註，如 `media_id`, `source` (`manual`), `tags_json`, `caption`, `updated_at`）。

### 5.3 針對 `z:\` NAS（2,300+ 目錄）的效能策略

1. **目錄樹懶展開（Lazy Expansion）**：啟動時**絕不**遞迴掃描整個 `z:\`（告別 v1 首次 264 秒凍結）。僅讀取第一層子目錄，使用者展開哪個資料夾才掃哪一層，並提供「重新整理此資料夾」按鈕解決 Stale Cache。
2. **兩層縮圖快取與快速解碼**：
   - 快取 key = `sha1(normalized_path + mtime + size)`。
   - 產圖優先序：讀本機 SSD WebP 快取 → 抽取 JPG/RAW EXIF 內嵌縮圖 → 以降採樣方式解碼原圖 → 輸出 WebP（例：`384px` 網格用與 `1024px` 預覽用）。
   - `rayon` 限制 NAS 併發讀取數（如預設 4～6 條），避免打爆網路磁碟隨機 I/O。
3. **自訂協定串流媒體**：
   - 透過 Tauri 自訂協定 `bicasa://thumb/...`、`bicasa://media/...` 直接服務本地快取與 NAS 檔案，並**正確實作 `HTTP Range` (206 Partial Content)**，讓 MP4 影片拖曳進度條即時反應且支援 WebView2 硬體解碼。
4. **Unicode 與繁體中文路徑第一級支援**：Rust `PathBuf` + UTF-8 原生安全處理；Tauri/WebView2 內建系統繁體中文字型，徹底根除 v1 Linux/Qt 豆腐塊與 Signal 字串轉碼問題。

---

## 6. v2 乾淨專案目錄結構藍圖

```text
bicasa/
├── .gitignore
├── package.json
├── docs/
│   ├── bicasa_v2_master_plan.md    # 本文件
│   └── DESIGN.md                   # UI 視覺與互動唯一權威規範
├── src/                            # 前端 (React + TypeScript + Tailwind)
│   ├── app/                        # App shell、三欄式佈局、全域快捷鍵
│   ├── components/                 # 側邊欄、頂部工具列、Metadata 面板、shadcn/ui
│   ├── features/
│   │   ├── library/                # 資料夾樹、虛擬化縮圖牆
│   │   ├── lightbox/               # 暗房全畫布、游標中心縮放、Filmstrip、人臉 Overlay
│   │   ├── people/                 # 人物卡片牆與合併/命名
│   │   ├── search/                 # Ctrl+K 統一搜尋與 SearchProvider 介面
│   │   ├── editor/                 # 非破壞性編輯宿主 + crop 外掛 UI
│   │   └── settings/               # 外掛管理、硬體加速設定、圖庫根目錄、快取管理
│   ├── mocks/                      # Phase 0 假資料原型用（接後端後可保留給 Storybook/開發）
│   ├── stores/                     # Zustand stores (layout, library, viewer, editor)
│   └── types/                      # 與 Rust IPC 對齊的 TypeScript 型別
└── src-tauri/                      # 後端核心 (Rust + Tauri v2)
    ├── Cargo.toml
    ├── tauri.conf.json
    └── src/
        ├── main.rs / lib.rs        # 視窗、bicasa:// 協定、啟動初始化
        ├── commands/               # Tauri IPC commands
        ├── db/                     # SQLite WAL、Schema migration、FTS5、Queries
        ├── media/                  # 懶掃描、縮圖管線、EXIF、快取管理
        ├── plugins/                # MediaDecoderPlugin / EditPlugin / SearchProvider traits & registry
        │   ├── crop.rs             # 首個標準編輯外掛
        │   └── external/           # HEIC / RAW / FFmpeg 外部轉檔器介面
        └── ai/                     # ort ONNX Runtime (DirectML/CPU 偵測)、InsightFace 佇列
```

---

## 7. 分階段執行路線圖與驗收關卡 (Phased Roadmap with Gates)

每個 Phase 完成後，**必須由使用者親自啟動檢視並拍板通過 Gate，才能進入下一階段**。

### Phase 0 — 獨立視窗與可互動 UI 原型（UI 先行）
- **目標**：建立乾淨的 Tauri v2 + React + Tailwind + shadcn/ui 專案骨架，嚴格依據 [`DESIGN.md`](DESIGN.md) 使用高品質假資料，打造**真正可操作的獨立桌面視窗原型**。
- **交付內容**：
  - 暗色深灰三欄可收合骨架（**左側邊欄預設開啟、右側 Metadata 預設收起**，`[` / `i` 快捷鍵與拖曳調寬）。
  - 虛擬化縮圖牆 + 工具列縮圖密度滑桿 + 檔名顯示切換 + 影片時長徽章。
  - Grid ⇄ Lightbox 無縫切換 + 底部 Filmstrip + 游標中心縮放 + 模擬可點擊人臉框 Overlay。
  - 介面雛形：People 人物牆、非破壞性 Crop 編輯模式預覽、設定與外掛管理面板（含解碼/編輯/AI 三類外掛卡片）、`Ctrl+K` 搜尋框雛形。
  - Agent 須以瀏覽器／截圖完成視覺自檢（對比度、間距、收合動畫、溢出），修正瑕疵後才交付。
- **🚪 Gate 0（使用者確認）**：親自打開獨立視窗操作，滿意視覺美感、色調、收合體驗與操作動線（若不滿意直接於本階段調整完畢）。

### Phase 1 — 極速本機 / NAS 瀏覽核心
- **目標**：接上真實的 Rust 核心與 `z:\` NAS 圖庫，取代所有假資料。
- **交付內容**：
  - SQLite WAL + 完整索引 + 執行期資料存於 `%LOCALAPPDATA%\Bicasa\`。
  - 目錄樹懶展開（支援繁體中文路徑、手動重新整理、多根目錄管理）。
  - 本地 SSD WebP 縮圖快取（優先抽 EXIF 內嵌縮圖、限流並行讀 NAS）。
  - `bicasa://` 自訂協定 + HTTP Range，真實看圖、EXIF/Metadata 右側面板與原生 `<video>` (MP4/WebM) 流暢播放。
  - `KeywordSearchProvider`（SQLite FTS5：檔名、路徑、日期、相機）。
- **🚪 Gate 1（使用者確認）**：用真實 `z:\` 大目錄實測首次開啟速度、切換資料夾流暢度、MP4 播放與記憶體佔用。

### Phase 2 — 外掛框架 + Crop 編輯外掛 + 格式解碼外掛
- **目標**：將三大外掛介面正式落地，並交付首批實用外掛。
- **交付內容**：
  - 外掛註冊表、manifest 規格、設定頁健康檢查／狀態顯示。
  - **`crop` 編輯外掛（第一個標準 EditPlugin）**：支援自由比例與常用比例（1:1 / 4:3 / 16:9 / 3:2 / 原圖比例）、微調旋轉拉直（Straighten）、非破壞性 recipe 儲存／Undo/Reset、**另存新檔匯出**（不覆寫原圖）。
  - **可選格式解碼外掛**：`HEIC`、`RAW`（內嵌預覽優先）、`FFmpeg`（舊影片縮圖與不支援格式即時轉串流／外部開啟）。
- **🚪 Gate 2（使用者確認）**：驗證 Crop 裁切與匯出畫質、驗證缺少/啟用外掛時對 HEIC/RAW/AVI 的表現。

### Phase 3 — AI 人臉辨識與搜尋系統（已完成 · `v0.3.0-phase3`）
- **狀態**：Phase 3A（`v0.3.0-phase3a`）與 Phase 3B（`v0.3.0-phase3`）皆已驗收並提交。
- **交付內容**：
  - `ort` 自動偵測 `DirectML`（AMD / NVIDIA / Intel）→ `CPU` 並於設定頁顯示狀態與手動覆寫開關。
  - 按需下載／管理 InsightFace 模型（SCRFD + ArcFace）於 `%LOCALAPPDATA%\Bicasa\models\`（支援自訂本機磁碟路徑與搬移）。
  - 背景掃描佇列（含進度條、暫停／恢復、瀏覽時自動讓位、記錄 `done_no_faces` 絕不重跑）。
  - 純 Rust 記憶體向量點積（SQLite `BLOB`）與保守質心分群；Lightbox 顯示可點擊人臉框 Overlay（預設關閉，開啟時可對單張未掃描照片即時偵測）；人物頁面支援命名、同名合併確認、隱藏、捲動位置保留，以及**多選多張人物的「交集 (AND · 合照)」與「聯集 (OR · 任一人)」篩選**（透過 `faces` 雙索引 SQL 查詢）。
  - **篩選結果批次結構化匯出（Phase 3B）**：針對人物相簿、多人臉 `AND / OR` 篩選與收藏提供「匯出結果…」功能：
    - **目標路徑禁區**：僅允許本機磁碟（`DRIVE_FIXED`）與外接 USB／隨身碟（`DRIVE_REMOVABLE`）；**禁止**匯出至 NAS／網路磁碟機（`DRIVE_REMOTE`）、UNC 路徑（`\\...`）、任何與現有 `library_roots` 重疊之路徑及系統目錄（含 `canonicalize` 後複查防 symlink/junction 繞過）。
    - **保留目錄結構**：依照片相對於所屬 `library_root` 之相對路徑重建目錄結構輸出；若該批結果橫跨多個圖庫根目錄，自動於最上層加上根目錄名稱防撞名。
    - **安全與 NAS 友善**：預設直接複製原始檔（保留完整 EXIF 與原畫質），可選勾選「套用非破壞性裁切紀錄」；預設「跳過已存在同名檔」（不靜默覆寫、支援中斷續傳，可選自動改名 `_1`）；開始前檢查目標剩餘磁碟空間，採低併發（1–2 條）背景複製＋ `.tmp` 原子寫入＋即時進度條與隨時取消。
  - **設定 5 頁籤與 UI 清理**：重構為「圖庫／儲存與快取／外掛管理／AI 與硬體／外觀與快捷鍵」，移除未實作之舊 Ollama 預留卡片與階段標籤，並移除 `Faces-book` 舊稱。
- **🚪 Gate 3（已通過）**：QA Round 10 `PASS`（0 OPEN），已標記 `v0.3.0-phase3`。

### Phase 3C — 全站多語系（i18n）與外部語言包擴充
- **目標**：在進入 Phase 4 新功能開發前，建立輕量強型別多語系基礎架構，避免後續持續累積寫死文案，並開放社群與使用者透過標準 JSON 語言包擴充翻譯。
- **交付內容**：
  - 內建 `zh-TW`（繁體中文）與 `en`（English），支援「跟隨系統」（自動偵測作業系統／瀏覽器語系；若無對應語系，預設退回英文 `en`）。
  - 採平面 JSON 語言包格式（`src/i18n/locales/*.json`，含 `_meta` 與 `strings`），搭配 TypeScript 編譯期鍵值檢查與 `pnpm run check:i18n` 驗證腳本（檢查缺鍵、空值、`{placeholder}` 一致性）。
  - 支援使用者執行期匯入自訂 `.json` 語言包至 `%LOCALAPPDATA%\Bicasa\locales\`（缺鍵自動退回英文、具備代碼白名單與大小限制安全檢查），並提供一鍵匯出英文範本、開啟語言包目錄與刪除自訂語言包。
  - 提供中英雙語翻譯與貢獻指南 `docs/TRANSLATING.md`（含 AI 翻譯提示詞範本，供使用者或 AI 翻譯後直接本地匯入或提交 GitHub PR）。
  - 完成前端全元件文案、日期格式與後端外掛／模型／未命名人物／常見錯誤訊息本地化。

### Phase 3D — 統一快取與 AI 儲存目錄重構（已完成 · `v0.3.0-phase3d`）
- **目標**：將原本分散的縮圖快取目錄、AI 模型目錄與固定人臉頭像目錄，收斂為單一可自訂「快取與 AI 資料目錄（`storage_dir`）」，同時維持 `bicasa.db` 輕量固定於 `%LOCALAPPDATA%\Bicasa\`，並為後續語意向量預留獨立 `semantic/` 子目錄。
- **交付內容**：
  - 後端 `AppState` 整合為單一 `storage_dir`（自動建立並管理 `cache/`、`face_thumbs/`、`models/`），將 `set_cache_dir` + `set_ai_models_dir` 合併為單一 `set_storage_dir(path, migrate_existing)`（免重啟熱切換、禁止 NAS/UNC 與路徑重疊），並保持既有舊設定（`cache_dir` / `ai_models_dir`）向下相容。
  - 前端「設定 → 儲存與快取」改為頂部單一「快取與 AI 資料目錄」選擇器＋下方各子項目（縮圖與預覽、人臉頭像、AI 模型、主資料庫唯讀卡片含「開啟所在資料夾」按鈕）容量總覽與各自獨立的清理／管理按鈕。

### Phase 3D.1 — 純前端 UX 精緻化（已完成 · `v0.3.1-phase3d1`）
- **狀態**：QA Round 16 `PASS`（0 OPEN），已標記 `v0.3.1-phase3d1`。
- **交付內容**：
  - 統一可重用 `PersonNameCombobox`（支援前綴優先＋子字串自動補全、IME 組字保護、失焦／點擊外部取消、Portal 自動翻轉）並整合進 Lightbox、Metadata 面板、縮圖牆與人物牆。
  - 實作純 2D 人臉框投影（`faceProjection.ts`），非破壞性裁切與旋轉拉直後仍精準顯示人臉框，並自動隱藏被裁掉的人臉。
  - 新增脈絡式人物返回堆疊（`personReturnStack`），從照片資訊欄進入單人相簿後按返回會回到原來源檢視，麵包屑仍直達人物牆。
  - 分離「圖庫索引／建立索引」與「人臉辨識」用語，並於新增圖庫根目錄時提供 3 種索引模式選擇。

### Phase 3E — 發布前安全收尾與 Windows 安裝包（已完成 · `v0.3.3`）
- **狀態**：QA Round 20 `PASS`（0 OPEN），已標記並推送 `v0.3.3`（`5258075`）且發布 GitHub Release `v0.3.3`（含取代含舊 PE 圖示之 `v0.3.2` Release）。
- **目標**：在進入 Phase 4A 新功能前，完成 `v0.3.1` 差異資安體檢（`docs/RELEASE_READINESS_AUDIT_V2.md`）必修項目，建立可重現的本機 Windows 安裝包產線並實機驗證安裝與移除。
- **交付內容**：
  - 收尾發布前安全與合規必修項：啟用嚴格 CSP 與收斂 `bicasa://` CORS（`H-05`）、透過 Tree-shake 剔除正式版 Bundle 中的 `src/mocks/*`（`M-02`）、重建完整多尺寸 `icon.ico`（16/24/32/48/64/128/256，`M-03`）、統一 `package.json` / `Cargo.toml` / `tauri.conf.json` 版本號、補齊 `LICENSE` / `THIRD_PARTY_NOTICES.md`（含 `DirectML.dll`、`option-ext` MPL-2.0、`libwebp` BSD-3-Clause）/ `README.md` / `PRIVACY.md`，並完成 `DirectML.dll` + 4 個微軟簽章 MSVC CRT DLL 之 app-local 隨包封裝與模型下載 SHA-256 釘選驗證。
  - 預設主題切換為溫潤 **`warm-slate`（暖灰）**，正式換裝 B2 無底框 **四片光學玻璃光圈** App Icon（`src-tauri/icons/icon-1024.png`、`icon.ico`、favicon 與左上角品牌標誌同步，並修復 `build.rs` `rerun-if-changed` 監看確保 PE `.rsrc` 與 NSIS `installerIcon` 正確嵌入）。
  - 補齊 `tauri.conf.json` Windows 打包中繼資料（`publisher`、`copyright`、`shortDescription`、`longDescription`）、NSIS 安裝精靈設定（`TradChinese` / `English`、UAC `perMachine`、`hooks.nsh` 解除安裝可選清除 `%LOCALAPPDATA%\Bicasa` 且不碰使用者圖庫與自訂快取目錄、修正英文版 `&` 助記鍵與同版維護文案）、WiX MSI 目標與 `webviewInstallMode`。
  - 實機驗證 `setup.exe` 與 `.msi` 的安裝、啟動、圖示顯示與移除流程。
- **🚪 Gate 3E（已通過）**：QA Round 20 `PASS`（0 OPEN，含二進位 PE `.rsrc` 抽圖驗證），GitHub Release `v0.3.3` 已發布。

### Phase 3F — Microsoft Store 上架（MSIX 免費官方簽章與自動更新管線）
- **狀態**：MSIX 封裝產線（`scripts/build-msix.ps1`、`scripts/generate-msix-assets.py`、40 張 Store Visual Assets、單檔 46 筆高 DPI `resources.pri`、`bicasa.exe` 正式前端內嵌斷言與 MSIX 容器 Explorer 路徑重映）已通過 QA Round 23（`PASS` · `0 OPEN`），本機 Dev Sideload 與升版覆蓋實測通過，`Bicasa_0.3.3.0_x64_store.msix`（`brandicast.Bicasa`）已通過 Partner Center 套件驗證並完成 Microsoft Store 首審送件；等待微軟審核通過與實裝驗證（Gate 3F）。
- **目標**：以免費、非營利應用上架 Microsoft Store（採 MSIX 封裝路線），免費取得微軟官方數位簽章（消除 SmartScreen 警告）與 OS 級自動更新能力，後續 Phase 4A/4B 皆可直接透過 Store 持續推送更新。
- **交付內容**：
  - 建立自動化 `.msix` 封裝腳本（`Package.appxmanifest` 宣告 `runFullTrust`、Store Visual Assets 各尺寸圖示、`makeappx.exe` 打包 `bicasa.exe` + `DirectML.dll`；MSIX 改宣告 `Microsoft.VCLibs.140.00.UWPDesktop` 而省略 app-local CRT DLL）。
  - 實機驗證 MSIX 容器行為（`%LOCALAPPDATA%` 虛擬化對 `bicasa.db` / `locales/` 的影響、自訂 `storage_dir`、外部解碼器 CLI 與 `ShellExecuteW` 開啟行為）。
  - 確認免費非商用前提下，於 UI 與文件明確揭露按需下載之 InsightFace 權重授權條款（未隨附打包進安裝檔）。
  - 發布公開網址之隱私權政策（`https://brandicast.github.io/bicasa/privacy/`），完成 Partner Center 實名驗證、商店截圖／文案填報與送審上架。
  - **正式版 `1024×1024` App Icon（已完成）**：已於 `v0.3.3` 定案並保存為 `src-tauri/icons/icon-1024.png`（B2 無底框四片光學玻璃光圈），Phase 3F 直接由此檔衍生 Microsoft Store Visual Assets 即可。
- **🚪 Gate 3F（使用者確認）**：Microsoft Store 通過審核並成功從 Store 安裝與驗證運作。

### Phase 3G — 核心穩定度與日常整理修補（已完成 · `v0.3.4`）
- **狀態**：QA Round 29（`PASS` · `0 OPEN`、`95 passed`、937 鍵 i18n、5 件安裝包二進位 `REG-01`–`REG-08` 全數通過）＋前端瀏覽器 QA（4 項全 `PASS`、`0` console/page 錯誤）＋使用者實機驗收（Gate 3G 通過）。
- **目標**：在推展大型新功能前，專注把日常瀏覽、斷線／搬移容錯、搜尋、人臉整理與資料備份打磨到極度穩固（零新 AI 模型，發布 `v0.3.4` 至 GitHub Releases 與 Microsoft Store）。
- **交付內容**：
  - **修正縮圖牆臨界高度捲軸震盪抖動（`PhotoGrid.tsx`）**：捲動容器改為 `overflow-y-scroll`（透明 `8px` 固定槽位）＋ `ResizeObserver` `Math.floor` 過濾，根治臨界高度 60fps 畫面抖動。
  - **遺失／離線圖庫根目錄背景偵測＋根目錄／子資料夾重新定位（`relocate_library_root` / `relocate_folder`）**：啟動後背景執行緒平行非同步檢查（每根目錄 `2.5s` 逾時保護、**絕不自動刪除**既有 DB／人臉／收藏／裁切紀錄）；區分根目錄離線與在線子資料夾改名，均具抽樣檔案結構防呆（`ERR_RELOCATE_MISMATCH`）與兩階段交易式路徑／FTS 重寫，100% 保留人臉與編輯紀錄。
  - **單人相簿右鍵／多選批次移出誤判照片（方案 5A）**：單人相簿支援 `Ctrl`/`Shift` 多選與右鍵批次移出，自動合建 **1 個新的「未命名人物 #N」**（`is_manual = 1`，立即可於人物牆找回改名、不洗版，且 `cluster.rs` 補齊 `AND is_manual = 0` 確保重分群絕不吸回原人物）。
  - **一鍵安全匯出資料庫備份（`bicasa.db`）**：設定頁主資料庫卡片維持唯讀並新增「備份資料庫…」按鈕，後端以參數化 SQLite `VACUUM INTO ?1` ＋ 併發鎖 ＋ 檔頭驗證 ＋ `.prev_bak` 安全原子替換產出完整單檔快照。
  - **日常瀏覽與搜尋體驗補強**：修正 `Ctrl+K` 跨資料夾搜尋點開黑畫面（0ms 注入開圖＋背景切夾）與 FTS5 短路漏搜 EXIF `taken_at`（合併查詢並跳脫 `LIKE` 萬用字元）；修正重新整理強制同步目錄樹與畫布、已刪子夾友善退回父夾並以資料夾名稱提示（消除原始 `Folder 11xxx not found`）；目錄樹右鍵新增「在檔案總管中開啟」（直接開啟資料夾內部，MSIX 相容）。
- **🚪 Gate 3G（已通過）**：QA Round 29 + 瀏覽器前端 QA + 使用者實機驗收全數通過，準備提交／標記 `v0.3.4` 並發布（`Bicasa_0.3.4.0_x64_store.msix` 待 Store 首審通過後直接推送更新）。

### Phase 4A — 自訂虛擬相簿與批次匯出模式切換（`v0.4.0` 第一階段）
- **目標**：補足經典相片管理的「自訂相簿挑選與一鍵匯出」核心場景，維持 100% 非破壞性架構。
- **交付內容**：
  - **自訂虛擬相簿（Custom Albums）**：新增 SQLite `albums` / `album_items` 表（絕不搬移或複製 NAS／本機原檔，同一張照片可同時歸入多個相簿）；左側邊欄新增「相簿」獨立分區，支援建立／改名／刪除相簿與更換封面，並於縮圖牆與 Lightbox 支援右鍵與多選「加入相簿／從相簿移出」。
  - **批次匯出支援「扁平同目錄」與「保留原目錄結構」二選一**：擴充既有安全批次匯出引擎（本機／USB 防護、容量檢查、`.tmp` 原子寫入、可選套用非破壞性裁切），新增匯出結構選項——「全部匯出至同一資料夾（遇同名自動編號 `_1`）」或「保留原目錄結構」——讓自訂相簿、收藏夾、人物相簿與多人篩選匯出同步受惠。
- **🚪 Gate 4A（使用者確認）**：驗證自訂相簿建立／挑選動線、兩種匯出結構結果與原檔零變動。

### Phase 4B — 進階調圖、濾鏡與相片 AI Upscale（`v0.4.0` 第二階段）
- **目標**：在 `EditPlugin` 非破壞性管線上整合進階調色、預設濾鏡與按需下載的相片超解析度放大。
- **交付內容**：
  - **進階調圖與預設濾鏡（`EditPlugin` 套件）**：曝光、對比、高光／陰影、飽和度、色溫／色調、旋轉與預設濾鏡，沿用既有 `edit_recipes` 非破壞性管線與另存匯出。
  - **相片 AI Upscale（按需下載 ONNX，切片 Tiling DirectML 推理）**：針對老照片、低解析度掃描檔或裁切後小圖提供 2×／4× 超解析度放大（如輕量 `realesr-general-x4v3` / `Real-ESRGAN-x2plus` ONNX 模型按需下載並驗證 SHA-256）；採 `256×256`／`512×512` 切片＋重疊羽化拼接，將 VRAM 峰值壓在 ~1–2 GB 以內（獨顯與現代內顯皆可執行，純 CPU 降級附進度條與隨時取消），僅允許「另存高解析副本」（絕不覆寫原圖，並對超高畫素原圖提示防呆）。
  - *架構取捨紀錄*：**不內建影片 Upscale**（算力需求為相片千倍以上、逐幀套相片模型會產生嚴重時間閃爍，且 VFR 音畫同步與硬體編碼管線過重，不符 Bicasa 輕量穩定定位）。
- **🚪 Gate 4B（使用者確認）**：驗證調圖預覽與匯出畫質、切片 Upscale 的 VRAM／速度表現與取消回應性，發布 `v0.4.0`。

### v0.4.1 — 人臉精準度專題：側臉黑洞治理（已拍板方案 A · 延後至 `v0.4.0` 上架後）
- **決策備註**：2027-01-01 使用者拍板採**方案 A**，排在 `v0.4.0` 正式打包與上架完成之後執行，**不影響當前 Gate 4A 驗收範圍**（不在 `v0.4.0` 上架前夕更動人臉偵測門檻與 DB 欄位）。
- **目標**：治理現行較寬 SCRFD 門檻（信心度 `0.55`、`MIN_FACE_PIXEL_SIZE = 24.0`）造成不同人的側臉／模糊臉擠入同一未命名人物相簿的「側臉黑洞」滾雪球效應（免換新模型）。
- **規劃內容**：
  - **SCRFD 5 點五官側臉度判斷**：利用現有免費輸出之 5 個關鍵點（雙眼、鼻尖、雙嘴角）計算側臉偏移比例，並適度調高極小背景路人臉門檻。
  - **ArcFace 歸一化前向量長度品質分與質心保護**：保留 `l2_normalize` 前的特徵向量長度作為品質分數；僅允許高品質正面臉自動建立新人物與更新人物質心，低品質／側臉僅可採更嚴格門檻被動比對。
  - **DB 欄位紀錄與局部重掃**：於 DB 記錄側臉度與品質分（支援免重掃快速調整門檻重分群），並提供「局部重掃指定混亂／未命名人物相關照片」機制，免除整份 TB 級圖庫重頭掃描。

### Phase 5 — 頂部即時搜尋列與本機多語語意搜圖（`v0.5.0` · 壓軸）
- **目標**：在核心瀏覽、整理與編輯功能久經實測穩定後，再導入純本機、免外部服務的繁中／英文畫面語意搜圖與頂部即時搜尋體驗。
- **交付內容**：
  - **頂部工具列直接輸入搜尋**：取代原遮蔽式 `Ctrl+K` 彈窗，`Ctrl+K` 改為直接聚焦並全選頂部輸入框；支援切換「關鍵字／語意 (AI)」與「目前範圍（含所有子資料夾）／全部圖庫」；結果直接呈現在主畫布縮圖牆並支援批次結構化匯出（下拉僅保留輕量人物捷徑建議）。
  - **本機多語語意搜圖（SigLIP 2 ONNX · Apache-2.0）**：
    - 提供「標準 FP16 推薦版」與「輕量量化版」雙模型檔位按需下載與移除，與人臉模型及人臉資料庫完全獨立。
    - 語意向量獨立儲存於 `<storage_dir>/semantic/`（不膨脹 `bicasa.db`，更換模型或清空語意索引皆不影響主資料庫）；圖片編碼走 DirectML（GPU）→ CPU 降級，單次文字查詢走 CPU（毫秒級不搶顯存）；手動觸發掃描、僅掃圖片、瀏覽時自動讓位、純 Rust 記憶體向量點積。
- **🚪 Gate 5（使用者確認）**：實測繁中／英文語意檢索準確度、顯存／記憶體控制與瀏覽讓位流暢度，發布 `v0.5.0`。

### 待排程 Backlog（隨時視需求穿插）
1. **團體合照高解析重掃（2×2 重疊切片 Tiling）**：於單張照片手動觸發，直讀原圖（最大邊 `2560px`）執行「全圖 + 2×2 重疊 20% 切片」共 5 塊偵測並以 NMS 去重；透過 IoU 比對保留既有標記，僅補插漏偵測的小臉，完全不影響日常整庫掃描速度與 DB Schema。
2. **嬰兒／跨年齡人臉辨識體驗強化**：提供 Picasa 風格「尋找可能是『XXX』的候選臉」（約 `0.32–0.49` 相似度區間批次確認），以及單人多原型特徵向量（Multi-prototype embeddings）。
3. **macOS 跨平台版本評估（Apple Silicon / CoreML）**：程式碼約 85% 已跨平台，估計僅需 **1–2 工作天** 改動（`Cargo.toml`/`runtime.rs` 條件切換 `coreml`、拆出 `tauri.windows.conf.json` 與 `tauri.macos.conf.json` 並補 `icon.icns`、放寬 Unix 外掛執行權限檢查與補 `/Volumes` SMB/AFP/NFS 偵測、`reveal_in_explorer` 改用 Finder `open -R`、實測 WKWebView `bicasa://` Range 串流）。主要門檻為 **Apple Developer Program 年費（US\$99/年）** 以通過 Gatekeeper 簽章與 Notarization（未簽章 `.dmg` 在現代 macOS 會直接顯示「已損毀無法打開」）以及實體 Mac 驗收環境；建議待 Windows Store 與核心體驗穩定後再評估。
4. **NSIS 首次啟動語系初始化（選配）**：評估於 App 首次啟動且尚未儲存語言偏好時，讀取 NSIS 已寫入的 `HKCU\Software\brandicast\Bicasa\Installer Language`（`1028` = `zh-TW` / `1033` = `en`），無值或 MSIX 版則維持 `system`；待實際收集用戶回饋後再決定是否啟用。
5. **工程品質強化（低優先）**：補建前端 Vitest 自動化測試框架（`BUG-08`），並視實機體感為 Lightbox 單張人臉即時偵測（`scan_single_media_face`）加入 ONNX Session 快取。
