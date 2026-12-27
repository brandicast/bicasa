# Bicasa v2 總體規劃與 Agent 交接藍圖 (Master Plan)

> **文件狀態**：v2 正式拍板藍圖（取代舊版 Python/PySide6 路線）  
> **建立日期**：2026-12-26  
> **歷史封存**：v1（PySide6 原型）已改名封存於 GitHub `brandicast/bicasa-v1-pyside6`；全新 `brandicast/bicasa` Repo 從零開始、零歷史包袱。

---

## 1. Agent 接手指令 (Cold-Start Protocol)

未來的 AI Agent 在新的 `bicasa` v2 專案目錄讀到本文件時，**請嚴格遵守以下啟動流程**：

1. **同步閱讀視覺規範**：先讀完同目錄下的 [`DESIGN.md`](DESIGN.md)，所有 UI 元件與版面配置必須嚴格遵守該規格。
2. **嚴格執行「分階段 + 關卡確認（Gate）」**：
   - 每個 Phase 完成後**必須停下來**，展示成果並等待使用者實際操作確認通過，**禁止擅自跨進下一個 Phase**。
   - **先讓 UI 有樣子再寫後端**：Phase 0 先完成獨立視窗與完整假資料可互動 UI 原型，使用者拍板後才開發真實掃描、DB 與外掛邏輯。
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
5. **架構預留未來 LLM／語意搜圖**：初期不急著實作，但資料表與搜尋介面必須從一開始就預留擴充點，日後能無痛加入自然語言搜尋照片。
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

> **坦誠取捨紀錄**：選擇 Rust 核心的唯一門檻是 Windows 上需一次性安裝 **Rustup + MSVC Build Tools**，且 Rust 編譯時間比 Python 稍長。但 **UI 開發階段走 Vite HMR（毫秒級熱更新）**，完全不會拖慢我們反覆打磨介面的速度；而未來若有極度實驗性的 Python LLM/AI 工具，也能透過第 4.3 節的 **外部 Provider / 本機 HTTP API（如 Ollama / LM Studio）** 接進來，不影響核心純淨度。

### 3.2 正式技術棧總表

| 層級 | 選定技術 | 用途與備註 |
|---|---|---|
| **桌面容器** | **Tauri v2** | 獨立原生視窗（Windows WebView2）、系統檔案對話框、自訂媒體協定 `bicasa://`（含 Range request）、安全權限管理 |
| **前端核心** | **React 19 + TypeScript + Vite** | 毫秒級熱更新、強型別、AI 友善 |
| **UI 樣式與元件** | **Tailwind CSS + shadcn/ui + Lucide Icons** | 高質感暗色主題、可收合側邊欄、無障礙對話框與快捷鍵元件 |
| **虛擬化與狀態** | **`@tanstack/react-virtual` + Zustand** | 單一資料夾 5,000+ 張縮圖維持 60fps；輕量集中狀態管理 |
| **後端核心** | **Rust (`tokio` + `rayon`)** | 非同步 IPC 指令、NAS 懶掃描、多核並行縮圖與 EXIF 解析 |
| **影像基礎處理** | **`image` + `fast_image_resize` + `kamadak-exif`** | 原生解碼 JPG/PNG/WebP/GIF/BMP、高品質高速縮圖、自動 EXIF 旋轉與內嵌縮圖抽取 |
| **資料庫與搜尋** | **`rusqlite` (SQLite WAL) + `FTS5` + `sqlite-vec`** | 全文搜尋檔名／路徑／EXIF；`sqlite-vec` 儲存人臉與未來 CLIP 向量 |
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

### 4.3 C. 搜尋與 AI 提供者外掛 (`SearchProvider`) — 預留 LLM 搜圖

- 頂部搜尋列／命令面板（`Ctrl+K`）面向統一的 `SearchProvider` 介面，支援多提供者結果融合與篩選條件標籤（Chip）：
  - **Phase 1 內建**：`KeywordSearchProvider`（SQLite FTS5：檔名、資料夾路徑、副檔名、拍攝日期、相機型號）。
  - **Phase 3 新增**：`FaceSearchProvider`（以人物／人臉 ID 篩選、跨資料夾找同一個人，並支援**多選人物「交集 AND（合照）」與「聯集 OR（任一人）」**條件查詢）。
  - **Phase 4+ 預留掛載**：
    - `SemanticSearchProvider`（本機 ONNX CLIP / SigLIP 圖像與文字向量，搭配 `sqlite-vec` 搜「海邊夕陽」、「狗狗跑動」）。
    - `LlmQueryProvider`（接本機 **Ollama / LM Studio** 或自訂 OpenAI-compatible API，將「去年夏天在京都晚上拍的照片」解析成結構化日期＋地點＋語意查詢，或結合 VLM 自動產生描述與標籤）。

---

## 5. 資料儲存、快取與 NAS 效能設計（吸取 v1 教訓）

### 5.1 執行期資料路徑（嚴禁進 Git）

所有可變資料統一存放於作業系統標準應用程式資料夾：
- Windows：`%LOCALAPPDATA%\Bicasa\`
  - `bicasa.db`（主資料庫，含 WAL）
  - `cache/thumbs/{hash_prefix}/{hash}_{size}.webp`（本地 SSD 縮圖快取）
  - `cache/previews/`（HEIC/RAW 轉出的檢視快取）
  - `models/`（按需下載的 ONNX 模型）
  - `plugins/`（已安裝外掛設定與二進位工具）
- 支援在設定中**自訂縮圖與預覽快取目錄**（透過原生資料夾選擇器即時切換並持久化、可一鍵重設回預設位置）與清理快取。

### 5.2 SQLite Schema 藍圖（WAL + 完整索引 + `user_version` Migration）

吸取 v1 教訓（無索引、無「0 人臉」狀態、型別錯用 `INTEGER` 存 JSON），v2 啟動即啟用 `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;`：

- `library_roots`：`id`, `path` (UNIQUE), `label`, `enabled`, `created_at`
- `folders`：`id`, `root_id`, `parent_id`, `name`, `full_path` (UNIQUE), `last_scanned_at`
  - 索引：`idx_folders_parent_id(parent_id)`
- `media_items`：`id`, `folder_id`, `full_path` (UNIQUE), `filename`, `ext`, `media_type` (`image|video`), `size`, `mtime`, `width`, `height`, `duration_ms`, `taken_at`, `exif_json`, `is_favorite`, `rating`, `face_scan_status` (`0=pending, 1=done_with_faces, 2=done_no_faces, 3=error`), `semantic_scan_status` (`0..3`, **預留**), `updated_at`
  - 索引：`idx_media_folder(folder_id, taken_at)`, `idx_media_taken_at(taken_at)`, `idx_media_face_status(face_scan_status)`
- `media_fts`（FTS5 虛擬表）：索引 `filename`, `folder_path`, `camera_model`, `tags_text`, `ai_caption`（**預留**）
- `persons`：`id`, `name`, `cover_face_id`, `is_hidden`, `created_at`
- `faces`：`id`, `media_id`, `person_id`, `bbox_json` (TEXT), `confidence`, `embedding` (BLOB / 對應 `sqlite-vec` 虛擬表), `thumb_path`
  - 索引：`idx_faces_media(media_id)`, `idx_faces_person(person_id)`
- `edit_recipes`：`id`, `media_id` (UNIQUE), `steps_json` (TEXT，有序外掛操作陣列), `updated_at`
- `plugin_configs`：`plugin_id` (PK), `enabled`, `config_json`, `updated_at`
- **預留擴充表（Phase 4 啟用）**：
  - `media_embeddings`（`sqlite-vec` 向量表，存 CLIP/SigLIP 向量）
  - `media_annotations`（`media_id`, `source` (`manual|vlm|llm`), `tags_json`, `caption`, `updated_at`）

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

### Phase 3 — Faces-book AI 人臉系統（AMD DirectML + 跨硬體自動降級）
- **目標**：以輕量 ONNX Runtime 取代舊版 DeepFace/TensorFlow。
- **交付內容**：
  - `ort` 自動偵測 `DirectML`（AMD / NVIDIA / Intel）→ `CPU` 並於設定頁顯示狀態與手動覆寫開關。
  - 按需下載／管理 InsightFace 模型（SCRFD + ArcFace）於 `%LOCALAPPDATA%\Bicasa\models\`。
  - 背景掃描佇列（含進度條、暫停／恢復、瀏覽時自動讓位、記錄 `done_no_faces` 絕不重跑）。
  - `sqlite-vec` 儲存與人臉分群；Lightbox 顯示可點擊人臉框 Overlay；People 頁面支援命名、合併、隱藏，以及**多選多張人臉的「交集 (AND · 合照)」與「聯集 (OR · 任一人)」篩選**（透過 `faces` 雙索引 SQL 查詢）。
  - **篩選結果批次結構化匯出（Phase 3B）**：針對人物相簿與多人臉 `AND / OR` 篩選結果提供「匯出篩選結果」功能（底層共用，可延伸至收藏與搜尋結果）：
    - **目標路徑禁區**：僅允許本機磁碟（`DRIVE_FIXED`）與外接 USB／隨身碟（`DRIVE_REMOVABLE`）；**禁止**匯出至 NAS／網路磁碟機（`DRIVE_REMOTE`）、UNC 路徑（`\\...`）、任何與現有 `library_roots` 重疊之路徑及系統目錄。
    - **保留目錄結構**：依照片相對於所屬 `library_root` 之相對路徑重建目錄結構輸出；若該批結果橫跨多個圖庫根目錄，自動於最上層加上根目錄名稱防撞名。
    - **安全與 NAS 友善**：預設直接複製原始檔（保留完整 EXIF 與原畫質），可選勾選「套用非破壞性裁切紀錄」；預設「跳過已存在同名檔」（不靜默覆寫、支援中斷續傳，可選自動改名 `_1`）；開始前檢查目標剩餘磁碟空間，採低併發（1–2 條）背景複製＋ `.tmp` 原子寫入＋即時進度條與隨時取消。
- **🚪 Gate 3（使用者確認）**：實測 AMD 顯卡加速與純 CPU 模式流暢度、人臉偵測與分群準確率。

### Phase 4 — 按需擴充（進階修圖與 LLM 語意搜圖）
- 依實際使用痛點擇優推進：
  - 更多 `EditPlugin`：亮度／對比／飽和度／色溫／旋轉／一鍵 AI 放大（Real-ESRGAN ONNX）。
  - `SemanticSearchProvider`：本機 CLIP / SigLIP 自然語言搜圖。
  - `LlmQueryProvider`：串接本機 Ollama / LM Studio 或 OpenAI-compatible API 實現 LLM 智慧搜圖與自動標籤。
  - `Faces-book 進階整理體驗（待辦）`：在單人相簿縮圖牆右鍵選單新增「將此照片移出『XXX』」（並可延伸支援縮圖牆多選批次移出誤判照片），減少逐張進入 Lightbox 修正的成本。
