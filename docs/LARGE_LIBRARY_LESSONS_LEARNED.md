# Bicasa v2 大圖庫（TB 級）效能排查全紀錄與永久防回歸規範

> **建立日期**：2027-01-01  
> **實測環境**：1.3 TB 真實圖庫 / SQLite DB 約 **758–792 MB** / Windows（含 `dev` 與 `opt-level = 2` 測試紀錄）  
> **範圍說明**：本紀錄基於三輪架構唯讀覆核（`.ai_team/outputs/arch.md`）與 Stage 2.5 / 2.6 / 2.7 工程修補（`.ai_team/outputs/rd.md`）。

---

## 一、總覽表格：6 大現場問題與最終修復

| # | 現場問題症狀 | 實測量化數據（修復前） | 對應檔案／熱點 | 最終修復方案（Stage 2.5–2.7） | 對應回歸條目 |
|---|---|---|---|---|---|
| 1 | **掃人臉極慢（雪球效應）** | 每 2 秒 **59.3 萬次 4 KB 讀取（2.43 GB / 2s）**，WAL 每 1.5–2 分鐘才推進一次 | `db/mod.rs`、`schema.rs`、`ai/worker.rs`、`ai/cluster.rs` | 寫/讀連線設 `cache_size`（64 MB / 8 MB）；DB Migration v4 補 3 條複合／部分索引（不含 `embedding` BLOB）；掃描與分群解耦（每 200 張含臉照片批次結算） | `REG-10` |
| 2 | **停掃後合併人物依然卡死** | 點開 Merge Dialog 瞬間卡頓、確認後重撈全表與全頁 DOM 重排 | `commands/mod.rs`、`useBicasaStore.ts`、`PeopleView.tsx` | 10 個人物 IPC 改 `async + spawn_blocking`；`mergePersons` 改局部更新不再呼 `refreshPersons()`；`PeopleView` 頭像 `loading="lazy"`、`useMemo`、主網格 120 張分批、合併框搜尋上限 60 | `REG-09` / `REG-10` |
| 3 | **掃臉批次分群鎖內單核 100% 凍結** | `opt-level = 0` 下 `500 × 5 萬 × 512` `f64` 迴圈約 **128 億次**，凍結 ~85–128 秒；且跨批釋放寫鎖可能撞 FK | `Cargo.toml`、`ai/cluster.rs`、`ai/worker.rs`、`state.rs` | `CLUSTER_BATCH_SIZE` `500 → 48`；4 路展開 `f32` `cosine_similarity`（零 `unsafe`）；`persons_delete_gen` 鎖內鎖外雙檢防 FK；補 `paused` / `browse` 讓位與 warning log；`[profile.dev] opt-level = 2` | `REG-10` |
| 4 | **精選回顧查詢過重** | 撈出全部未命名路人臉，並對每張照片執行完整 `serde_json::from_str::<Value>` DOM 解析 | `media/memories.rs` | SQL 補 `AND (p.is_favorite = 1 OR p.is_unnamed = 0)`；`parse_exif_has_camera` 改輕量零配置字串掃描；移除多餘 `ORDER BY m.id ASC` | `REG-10` |
| 5 | **全根／背景索引 I/O 風暴** | `media_fts.media_id UNINDEXED` 造成每存一張照片全表掃描 DELETE（**3.44 GB / 3s** 讀取風暴） | `media/scanner.rs` | 零 Migration 止血：全新照片（不在 `existing_media`）跳過 `DELETE FROM media_fts`；修改／刪除檔合併為每 500 筆一塊之 `DELETE FROM media_fts WHERE media_id IN (...)` | `REG-10` |
| 6 | **按停止沒反應＋前台 1.2s CPU 飆高** | 主執行緒 Thread 燒 **+16.2s CPU**；大資料夾中途不檢查取消；`set_gentle_bg_index(false)` 假報已停；取消後仍跑全樹 BFS | `media/scanner.rs`、`commands/mod.rs`、`useBicasaStore.ts`、`LeftSidebar.tsx` | 新增 `scan_folder_shallow_cancellable`（於 `read_dir` 與 EXIF 迴圈檢查取消、不補寫 `last_scanned_at`）；`index_running` 互斥與先釋放再 checkpoint；取消跳過 BFS；誠實「停止中…／暫停中…」回饋；`onGentleIndexStatus` 節流至 `8000 ms` | `REG-10` |
| 7 | **點擊照片需點三下才開啟大圖** | 同步 DB 讀取指令阻塞主線程、第 1 下觸發 `sortMediaItems` 與 Header 折行跳動、Lightbox Filmstrip 同步掛載數千～兩萬節點 | `commands/mod.rs`、`LightboxView.tsx`、`useBicasaStore.ts`、`PhotoGrid.tsx` | 16 個讀取 IPC 全面改 `async + spawn_blocking`；Filmstrip 改水平虛擬化（`64px` 寬、`overscan: 10`）；`getVisibleMediaItems` 在 Tauri 直接回傳原陣列＋`160ms` 可取消 `selectSideEffectTimer`；Header 固定單列 `h-14`＋拖曳門檻 `dist > 14`＋`e.detail > 1` 防護＋徽章 `pointer-events-none` | `REG-09` / `REG-10` |

---

## 二、各問題詳細根因與修復摘要

### 2.1 人臉掃描 $O(N^2)$ 寫鎖塞車與 2 MB 預設快取
- **根因**：
  1. SQLite 未設 `PRAGMA cache_size`，預設僅 ~2 MB；面對 758 MB 資料庫幾乎每次查詢都在重複讀磁碟。
  2. `spawn_face_scan` 逐臉在 `BEGIN IMMEDIATE` 獨佔寫鎖內呼叫 `assign_new_face_to_cluster`，每次整表重讀 `persons.centroid`，命中後又呼叫 `refresh_person_centroid_and_cover` 把該人物所有歷史 `embedding` BLOB 全數翻出重算。
  3. **RED FLAG 1**：`BEGIN IMMEDIATE` 遇忙線會默默跳過照片卻照樣 `processed += 1`；交易失敗回滾後一律標記 `face_scan_status = 3`（損壞）。
  4. **RED FLAG 2**：`cluster_unassigned_faces` 與 `recluster_faces` 將全部歷史 `embedding` 一次讀進記憶體 `HashMap`（`recluster_faces` 還 `.clone()` 雙份）。
- **修復**：
  - 寫連線設 `cache_size = -65536`（64 MB），池化讀連線設 `cache_size = -8192`（8 MB）。
  - DB Migration v4 新增 3 條索引：`idx_faces_person_ignored_conf`、`idx_faces_person_ignored_media`、`idx_faces_unassigned_auto`（部分索引），**嚴禁包含 `embedding` BLOB**。
  - `worker.rs` 加入 `retry_on_busy`（最多 5 次、退避 120–300ms），耗盡仍忙線時保留 `face_scan_status = 0` 且不計為已處理。
  - 掃描僅寫入 `person_id = NULL` 之未分群人臉，每 200 張含臉照片及結束時呼叫輕量分批 `cluster_unassigned_faces_batched`（使用 `RunningCluster::from_weighted_centroid` 與 `COALESCE(cover_face_id, first_face_id)`，不再重掃歷史 BLOB）。

### 2.2 合併人物與人物頁端到端卡頓
- **根因**：同步 IPC 阻塞主執行緒；`merge_persons` 完成後丟棄後端回傳的 `PersonDto`，改為整包重呼 `refreshPersons()`（無 `LIMIT`、`JOIN + GROUP BY + COUNT(DISTINCT)` 加雙相關子查詢）；`PeopleView` 一次渲染全部卡片與 Merge Dialog 候選人，且頭像無 `loading="lazy"`。
- **修復**：10 個人物指令全改 `async fn + tokio::task::spawn_blocking`；`mergePersons` 局部更新 `persons`；`PeopleView` 全面補上 `loading="lazy" decoding="async"`、`useMemo`、即時搜尋、主網格 120 張分批（含 `IntersectionObserver` 與保留捲動鎖定），合併對話框支援搜尋並限制渲染前 60 位。

### 2.3 `dev` 未最佳化與分群跨批競態
- **根因**：`[profile.dev.package."*"] opt-level = 3` 並未最佳化 `bicasa_lib` 自身，導致 `dev` 下 `cosine_similarity` 慢 20–80 倍；單批 500 張持鎖過久且未檢查 `paused`/`browse` 讓位；釋放寫鎖期間若前景刪除 `source_id`，舊 `clusters` 快照可能撞外鍵且錯誤被 `let _ =` 吞掉。
- **修復**：`CLUSTER_BATCH_SIZE = 48`、`chunks_exact(4)` 安全 `f32` 累加、新增 `persons_delete_gen` 於 10 個刪人指令成功後遞增並在分群鎖外鎖內雙檢、`worker.rs` 讓位檢查與 `eprintln!` 警告、`[profile.dev] opt-level = 2`（保持 `debug-assertions = true` 維持 `BICASA_DATA_DIR` 隔離僅限開發建置）。

### 2.4 `memories.rs` 不必要的記憶體與解析浪費
- **根因**：撈取所有未命名路人臉，並對每張照片呼叫完整 `serde_json::from_str::<Value>` 只為了判斷是否有非空 `camera`。
- **修復**：SQL 過濾 `AND (p.is_favorite = 1 OR p.is_unnamed = 0)`；`parse_exif_has_camera` 改為零 DOM 配置之輕量掃描（完整處理轉義字元、空白與假鍵值）；移除多餘 `ORDER BY m.id ASC`。

### 2.5 `media_fts.media_id UNINDEXED` 全表掃描風暴
- **根因**：`media_fts` 的 `media_id` 為 `UNINDEXED`，`scanner.rs` 原本每寫入一張照片就執行一次 `DELETE FROM media_fts WHERE media_id = ?1`，造成數十萬筆時每張都全表掃描。
- **修復（零 Schema 改動）**：利用已查出的 `existing_media`，**全新照片完全跳過 `DELETE`**；修改過的舊檔與 `force_refresh` 刪檔合併為每 500 筆一塊之 `DELETE FROM media_fts WHERE media_id IN (...)`。

### 2.6 停止按鈕無反應與前台重載風暴
- **根因**：6 個獨立缺口——大資料夾掃描中途不查取消旗標；`set_gentle_bg_index(false)` 不管執行緒是否退出就假報 `active: false`；`cancelIndexRoot` 無即時禁用/Toast；`spawn_folder_subtree_scan` 與 `index_running` 互撞；取消完成仍跑昂貴全樹 BFS `getFolderChildren`；`onGentleIndexStatus` 每 1.2s 或有新檔就連打全庫統計與重載 5,000–20,000 筆清單。
- **修復**：`scan_folder_shallow_cancellable` 深入 `read_dir` 與 EXIF（單線與 Rayon）檢查取消並保護 `last_scanned_at`；先釋放 `index_running` 再 passive checkpoint；`set_gentle_bg_index(false)` 僅在背景未執行時才即報 `active: false`；取消時跳過全樹 BFS；UI 加入 `isCancellingIndex`（「停止中…」）與 `isPausingGentleIndex`（「暫停中…」）；`onGentleIndexStatus` 節流至 `8000 ms`（完成時例外）。

### 2.7 點擊照片需點三下才開啟（雙擊視窗被拆散＋Header 跳動＋膠捲列未虛擬化）
- **根因**：即使暫停掃臉，仍有 5 項疊加：① `get_media_list`、`get_folder_children`、`query_media_by_persons` 等 16 個讀取 IPC 仍為同步 `pub fn`，阻塞 WebView2 主線程；② 第 1 下點擊觸發 `loadFacesForMedia` 更新 `mediaItems` 參考，導致 `getVisibleMediaItems` 在 Tauri 模式仍重跑全量 `sortMediaItems`；③ `person-detail` / `album-detail` Header 在 `selectedMediaIds` `0 → 1` 時折行跳動，導致第 2 下點偏；④ `LightboxView.tsx` 底部 Filmstrip 未虛擬化，同步掛載數千～兩萬個節點凍結繪製；⑤ 卡片拖曳門檻過低（`dist > 8`）且未避開 `e.detail > 1`，左上角徽章未設 `pointer-events-none`。
- **修復（Stage 2.8）**：16 個 DB/磁碟讀取指令全部改 `pub async fn + tokio::task::spawn_blocking`；`LightboxView` Filmstrip 導入 `@tanstack/react-virtual` 水平虛擬化（`64px` 寬、`6px` 間距、`overscan: 10`、`scrollToIndex({ align: 'center', behavior: 'auto' })`）；`getVisibleMediaItems` 於 `tauri` 直接回傳 `list`、`setSelectedMediaId` 加入 `160ms` 可取消延遲並在 `openLightbox`/`closeLightbox`/`navigateTo*` 清除；`activePerson`/`activeAlbum` Header 改固定單列 `h-14`＋`truncate` 確保 `0px` 高度跳動；拖曳門檻調至 `dist > 14` 並略過 `e.detail > 1`；左上角徽章補 `pointer-events-none`。

---

## 三、刻意避開的架構地雷

1. **暫緩方案 A（掃描期記憶體常駐質心快取）**：只要前景同時改名／合併／拆出／忽略／移根目錄／重分群，常駐快取就可能過期，輕則幽靈人物復活、重則撞 FK。目前採「方案 B 解耦 + 方案 C 索引快取 + `persons_delete_gen` 安全中斷」更簡單安全。
2. **暫緩 `media_fts` Migration v5（改 `rowid = media_id`）**：舊表 `media_id` 無唯一約束，若有重複或髒字串直接重建會在開機觸發 `UNIQUE constraint failed` 導致 App 無法啟動，且大 DB 啟動重建耗時風險高。未來若要執行，必須獨立排期並內建去重、髒資料清洗與可回滾測試。
3. **區分寫／讀連線 `cache_size`**：池化讀連線最多 8 條，絕不可套用與單一寫連線相同的 64 MB，否則 RAM 會倍增至 500 MB+。目前固定 `64 MB（寫）+ 8 MB × 讀`（總上限約 128 MB）。
4. **不手寫 `unsafe` SIMD**：4 路展開的純安全 `f32` `chunks_exact(4)` 搭配 LLVM 自動向量化已足夠快，且完全沒有 UB / 跨架構風險。
5. **先實測 Release 體感再決定扁平陣列 + Rayon**：目前 `opt-level = 2` 與小批次 `48` 已能驗證真實停頓感；未來若確認突破 10 萬位人物規模，再導入扁平連續 `Vec<f32>` + `rayon` 平行比對。

---

## 四、未來所有新功能與 Bug 修正強制 Code Review 檢查清單（10 條 TB 級大圖庫紅線）

每次開發、PR Review 或 QA 驗收前，必須逐條確認：

1. **禁止未索引欄位逐列 DELETE／UPDATE**：對 FTS5 `UNINDEXED` 欄位或無索引大表（`media_items`、`faces`、`media_fts`），嚴禁在迴圈內逐筆執行 `DELETE`/`UPDATE`，必須先用既有索引/Map 判斷並批次 `IN (...)`（每塊 ≤ 500）。
2. **禁止無上限把全表 BLOB 載入記憶體**：絕不可對 `faces.embedding` 等大型 BLOB 欄位一次撈全表進 `HashMap` 或做 `.clone()` 雙份複本；必須分批 `LIMIT` 處理，或只撈輕量 metadata／統計。
3. **禁止在寫鎖或同步 IPC 內執行 $O(N)$ 重型掃描**：所有涉及大量 `faces`/`media_items`/`persons` 的指令必須是 `async fn` + `tokio::task::spawn_blocking`；背景批次持鎖時間須壓在毫秒～數十毫秒級，且不得吞錯（嚴禁 `let _ =` 吃掉 DB 錯誤）。
4. **長迴圈必須支援中途取消與讓位**：凡可能處理數百～數萬檔案／資料夾的迴圈（`read_dir`、EXIF、Rayon、掃臉、分群），必須定期檢查取消／暫停／關閉與 `ai_pause_on_browse` 讓位；取消後不得污染 `last_scanned_at` 或誤標損壞狀態（如 `face_scan_status = 3`）。
5. **停止／暫停狀態必須誠實**：未真正退出執行緒前，後端不得偽造 `active: false`；前端必須提供禁用＋「停止中…／暫停中…」即時回饋，且取消完成後不得觸發無謂的全樹 BFS 重查。
6. **高頻背景事件必須對前端節流**：任何背景進度事件（索引／掃臉／匯出）不得每完成單一資料夾或單張照片就重打全庫統計或 `reloadMediaForCurrentView()`；至少節流 `>= 5–8 秒`（完成時例外），避免主執行緒燒 CPU。
7. **前端大清單禁止一次全渲染與 eager 圖片**：可能隨圖庫成長至數千筆的列表／對話框（人物、相簿、選擇器）必須具備分批／虛擬化、搜尋框、`useMemo` 篩選與 `loading="lazy" decoding="async"`；後端已回傳更新 DTO 時必須局部更新 state，嚴禁整包重撈全表。
8. **區分寫／讀連線快取上限與嚴禁 BLOB 進索引**：新增 SQLite 連線必設合適 `cache_size` 上限；任何新增索引嚴禁包含 BLOB 欄位；涉及資料表重建之 Migration（如 `media_fts`）必須先獨立驗證去重與髒資料防護，不得併入急修。
9. **觸及 DB / 磁碟 I/O 之 Tauri command 一律 `async + spawn_blocking`**：禁止同步 `pub fn` 跑在 UI 主線程，以免拆散雙擊視窗與凍結 WebView2。
10. **所有隨圖庫成長的橫向／縱向列表元件禁止無虛擬化 `items.map`**：包含 `PhotoGrid`、`PeopleView`、`LightboxView` 底部膠捲列（Filmstrip）與任何多選清單，皆須導入虛擬化或分批載入。


---

## 5. 第 5 輪架構級升級（Stage 4A1 + 4A2 + 4B）：自動化護欄、零全表掃描與 NAS 保護

> 落地日期：2027-01-02（路線 2：於重打正式 `v0.4.0` 前完成根本架構止血與自動化防回歸機制）

### 5.1 3 支自動化架構守門測試（`cargo test` 每次強制驗證）
1. **`db::fts_store::tests::arch_guard_fts_single_gateway`**：除 `db/fts_store.rs`、`db/schema.rs` 與測試區段外，全 `src-tauri/src/` 禁止任何業務碼直接 `INSERT/UPDATE/DELETE` `media_fts`。
2. **`commands::tests::arch_guard_no_sync_io_commands`**：解析 `commands/mod.rs` 所有 `#[tauri::command]`，阻擋同步磁碟/DB I/O、未白名單之 `.db.lock()` / `with_write_conn` 與 `spawn_blocking` 前漏鎖；輕量舊單列寫入白名單鎖定上限 `<= 15`。
3. **`db::fts_store::tests::arch_guard_no_unindexed_fts_predicates`**：禁止於 `media_fts` 使用無索引之 `WHERE media_id` 或 `CAST(media_id` 過濾／刪除（排除 `db/schema.rs`、`MEDIA_FTS_MAP` 與 `search_media_fts` 的 `MATCH` Top-K JOIN）。

### 5.2 DB Migration v5（`media_fts_map` + `folders.dir_mtime`）
- **零重建 `media_fts`**：新增複合主鍵對照表 `media_fts_map(media_id, fts_rowid)` + `idx_fts_map_media(media_id)`，天然容忍舊重複 `media_id`；另新增可空欄位 `folders.dir_mtime`。
- **O(log N) 刪除與擷取**：所有 `media_fts` 刪除改為由 `media_fts_map` 查出 `fts_rowid` 後分塊執行 `DELETE FROM media_fts WHERE rowid IN (...)`（`EXPLAIN QUERY PLAN` 驗證走 `VIRTUAL TABLE INDEX 0:=`）；兩處 relocate `capture_fts_extras_*` 改用 `media_fts_map` + `rowid` JOIN。
- **降版回升尾端自癒**：`run_migrations` 與 `fts_store` 寫刪前呼叫 `ensure_fts_map_caught_up`，僅比對 `MAX(rowid)` 與 `MAX(fts_rowid)` 並補齊 `WHERE rowid > ?map_max`。

### 5.3 Per-Root NAS 流量預算、單次開檔與快取／同步拆分
- **`IoBudgetManager`（`state.rs`）**：整合四級優先序（`IO_PRIO_FOREGROUND = 10`、`IO_PRIO_THUMB_BASE = 100`、`IO_PRIO_INDEX = 200_000`、`IO_PRIO_BACKGROUND_AI = 300_000`）與雙層併發上限（全域 `8`、遠端/NAS root `2`、本機磁碟 root `4`），消除跨 root 隊頭阻塞；`worker.rs` 掃臉僅於讀檔解碼期間持 permit，進 ONNX 推論前立即釋放。
- **Single-Open Media Reading**：`exif.rs`、`thumbs.rs`（JPEG 內嵌縮圖與原圖解碼）、`pipeline.rs`（掃臉原檔一次順序讀入記憶體解析 EXIF 與解碼）皆收斂為單次 `File::open`；背景 BFS 跳過多餘子夾 `directory_has_subfolders` 預探，砍掉約 50% NAS `read_dir`。
- **`protocol.rs` 輕量快取**：快取插件執行狀態（於 `toggle_plugin` / `set_plugin_executable` 失效）與協定列（上限 `4096` 筆，於配方／刪除／搬移／重整時失效），消除每張縮圖重複查詢 5 次 SQL 與探測 `ffmpeg`。
- **快速補掃 vs 深度同步**：`start_index_root(root_id, mode)` 預設 `"quick"` 依 `folders.dir_mtime` 跳過未變動目錄 `read_dir`（變動自動 `force_refresh`、舊資料優先補完未掃夾），`"deep"` 強制無視 `dir_mtime` 全樹校準。
- **寫鎖計時守衛與啟動止血**：`AppState::with_write_conn` 於 debug 下持鎖 `> 50ms` 自動印出 `[bicasa][LOCK-WARN]`；開機首波 `getCacheSettings(false)` 零快取磁碟遞迴掃描、`openSettings` 按分頁懶載入、`onSubtreeUpdated` 3s 節流、`onScanProgress` 完成不再逐夾 BFS 全庫。

---

## 6. 第 6 輪實機排查：`1.14 GB` DB `441 GB` ReadMB 頁抖動與 `EXPLAIN QUERY PLAN` 守門（Stage 6）

### 現場量測現象
- 使用者 `1.14 GB` SQLite DB（數十萬筆照片與人臉）在背景掃臉與索引期間出現 **ReadMB 累積 `441 GB`（即時讀速 `803–1,225 MB/s`）** 的嚴重頁抖動（page thrashing），遠超磁碟實體 I/O。
- **根本原因**（皆非硬體問題，而是 SQLite 查詢未命中覆蓋索引，反覆掃描整張數百 MB 資料表）：
  1. `ensure_fts_map_caught_up` 在每批熱寫路徑查詢 `SELECT MAX(rowid) FROM media_fts`（FTS5 虛擬表 `MAX(rowid)` 退化為掃描全表），改用影子表主鍵 `SELECT COALESCE(MAX(id), 0) FROM media_fts_docsize` 並僅在啟動 `run_migrations` 結尾呼叫一次。
  2. `cluster_unassigned_faces_batched` 在背景每 200 張觸發後尾端呼叫 `read_cluster_counts`（`COUNT(*)` 條件為 `is_ignored = 0 AND person_id IS NOT NULL`，舊索引 `idx_faces_ignored` 缺覆蓋欄位導致回表掃整張 `faces` 表）→ 新增 `cluster_unassigned_faces_batched_quiet` 供 `worker.rs` 使用（零計數查詢）。
  3. `order_clause` 使用 `COALESCE(m.taken_at, '') DESC` 包裹索引欄位，使 SQLite 無法走 `taken_at` 索引排序（每翻頁重排整表）→ 移除 `COALESCE` 並建立覆蓋索引 `idx_media_taken_at_filename`。
  4. `getFaceScanStatus` 隨每 5 張照片觸發一次（高併發時每秒數次全表條件計數）→ 前端改為時間節流（第 1 張或每 `4000 ms` 最多一次）。
  5. `media_fts_map` 反查 `MAX(fts_rowid)` 缺 `idx_fts_map_rowid`；`media_items` 統計 `media_type = 'image' AND face_scan_status` 缺複合索引 `idx_media_type_face_status`。
  6. `scanner.rs` 子夾 `ON CONFLICT(full_path) DO UPDATE` 每次都無條件寫入，且 `scan-progress` 每夾無節流廣播 → 補 `WHERE folders.name != excluded.name OR folders.has_subfolders != excluded.has_subfolders` 並節流 `>= 250 ms`。

### 永久防回歸：DB Migration v6 ＋ 第 4 支架構守門測試
- **Migration v6（`PRAGMA user_version = 6`）**：
  - `idx_faces_ignored_person_media ON faces(is_ignored, person_id, media_id)`（取代舊 `idx_faces_ignored`）
  - `idx_fts_map_rowid ON media_fts_map(fts_rowid)`
  - `idx_media_type_face_status ON media_items(media_type, face_scan_status)`（取代舊 `idx_media_face_status`）
  - `idx_media_taken_at_filename ON media_items(taken_at, filename)`（取代舊 `idx_media_taken_at`）
- **架構守門 #4 `db::fts_store::tests::arch_guard_eqp_hot_queries_indexed`**：
  - 以 `EXPLAIN QUERY PLAN` 逐條強制驗證 6 條熱查詢必須走覆蓋/主鍵索引（嚴禁退化為 `SCAN media_items` / `SCAN faces` / `SCAN media_fts_map` / `USE TEMP B-TREE FOR ORDER BY`）：
    1. `media_fts` rowid 刪除
    2. `media_fts_docsize` `MAX(id)`
    3. `media_fts_map` `MAX(fts_rowid)`
    4. `faces` 未歸類/忽略覆蓋查詢
    5. `media_items` `media_type = 'image' AND face_scan_status` 計數
    6. `media_items` 依 `taken_at DESC, filename ASC` 排序分頁
