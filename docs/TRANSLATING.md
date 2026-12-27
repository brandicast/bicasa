# Bicasa Translation Guide / 翻譯與語言包貢獻指南

Bicasa uses a lightweight, flat JSON language pack format that works identically for:
1. **Local runtime imports** (`%LOCALAPPDATA%\Bicasa\locales\<code>.json`) — any user can translate and load their own language without rebuilding the app.
2. **Open-source Pull Requests** (`src/i18n/locales/<code>.json`) — community contributions bundled into official releases.

Bicasa 採用輕量、統一的平面 JSON 語言包格式，同時支援：
1. **使用者本地執行期匯入**（`%LOCALAPPDATA%\Bicasa\locales\<code>.json`）— 無須重新編譯即可套用。
2. **開源 Pull Request 貢獻**（`src/i18n/locales/<code>.json`）— 併入官方內建語系。

---

## English Guide

### 1. JSON Language Pack Structure

Every language pack is a single UTF-8 `.json` file (max **2 MB**) with two top-level objects: `_meta` and `strings`.

```json
{
  "_meta": {
    "code": "ja",
    "name": "Japanese",
    "nativeName": "日本語",
    "author": "Your Name",
    "schemaVersion": 1
  },
  "strings": {
    "common.cancel": "キャンセル",
    "people.photoCount": "{count} 枚の写真"
  }
}
```

#### `_meta` Field Rules
| Field | Required | Rule |
|---|---|---|
| `code` | Yes | Must match `^[A-Za-z0-9_-]{2,16}$` (e.g. `ja`, `ko`, `de`, `fr`, `zh-CN`, `es-419`). Cannot be reserved codes (`auto`, `zh-TW`, `en`, case-insensitive). |
| `name` | Yes | English name of the language (1–128 chars). |
| `nativeName` | Yes | Name of the language written in itself (1–128 chars, shown in Settings). |
| `author` | No | Translator credit or handle (max 128 chars). |
| `schemaVersion` | No | Format version integer (defaults to `1`). |

#### `strings` Field Rules
- Must be a **flat object** mapping `"key": "translated string"`.
- Nested objects, arrays, numbers, booleans, and `null` values are **rejected** on import.
- All values are rendered strictly as plain text (no HTML tags).
- Any missing or empty key automatically falls back to English (`en`), then Traditional Chinese (`zh-TW`), then the raw key.

### 2. Placeholder & UI Length Guidelines

- **Preserve every `{placeholder}` exactly as written** — do not translate, rename, remove, or add spaces inside braces (e.g. `{count}`, `{name}`, `{path}`, `{error}`, `{pct}`, `{size}`).
- Keep toolbar labels, settings tabs, buttons, and sidebar items **short and punchy** to avoid truncation or wrapping.
- Avoid literal curly braces unless they are an actual `{placeholder}`.
- Keep product/technical names intact: `Bicasa`, `DirectML`, `ONNX Runtime`, `SQLite`, `FTS5`, `EXIF`, `HEIC`, `RAW`, `FFmpeg`, `InsightFace`, `buffalo_l`, `buffalo_sc`, `bicasa.db`.

### 3. AI Translation Prompt Template (Copy & Paste)

You can export `en.json` from Bicasa and paste the prompt below along with the JSON (in one or more chunks) to an AI assistant:

```text
You are translating a desktop photo manager UI (Bicasa) from English into <TARGET LANGUAGE> (<LOCALE CODE>).

Strict rules:
1. Translate ONLY the string VALUES inside "strings". Do NOT translate or modify any JSON keys.
2. Update "_meta.code" to "<LOCALE CODE>", "_meta.name" to "<ENGLISH NAME>", "_meta.nativeName" to "<NATIVE NAME>", and "_meta.author" to "Community / AI". Keep "schemaVersion": 1.
3. Preserve every {placeholder} token (such as {count}, {name}, {path}, {error}, {size}, {pct}, {w}, {h}) verbatim — do not rename, remove, or translate text inside {}.
4. Keep UI labels concise (especially toolbar buttons, sidebar items, and settings tabs) so they fit cleanly in a compact desktop UI.
5. Keep technical/brand terms unchanged: Bicasa, DirectML, ONNX Runtime, SQLite, FTS5, EXIF, HEIC, RAW, FFmpeg, InsightFace, buffalo_l, buffalo_sc, bicasa.db, AND, OR.
6. Output ONLY valid, flat UTF-8 JSON (no nested objects, no arrays, no markdown commentary).
```

### 4. Two Ways to Use Your Translation

#### Option A: Local Import (End Users)
1. Open Bicasa → **Settings → Appearance**.
2. Click **Export EN Template** to save `en.json`.
3. Translate the file manually or using the prompt above.
4. Click **Import Pack (.json)** and choose your translated file.
   - Bicasa validates the schema, saves it to `%LOCALAPPDATA%\Bicasa\locales\<code>.json`, and switches immediately.
   - Missing keys safely fall back to English, and the coverage `%` badge is shown in Settings.
5. You can click **Open Locales Folder** to inspect/edit files, **Reload** after manual edits, or the trash icon to delete a custom pack.

#### Option B: Contribute via Pull Request
1. Fork the repository and place your file at `src/i18n/locales/<code>.json` (the filename stem must match `_meta.code`).
2. Run the validation script locally:
   ```bash
   pnpm run check:i18n
   ```
   Ensure there are **0 unknown keys, 0 empty strings, and 0 placeholder mismatches**.
3. Open a Pull Request describing the target language and coverage percentage.

---

## 繁體中文說明

### 1. JSON 語言包格式規範

每個語言包都是單一 UTF-8 `.json` 檔案（上限 **2 MB**），頂層固定包含 `_meta` 與 `strings` 兩個物件：

```json
{
  "_meta": {
    "code": "ja",
    "name": "Japanese",
    "nativeName": "日本語",
    "author": "你的名稱",
    "schemaVersion": 1
  },
  "strings": {
    "common.cancel": "キャンセル",
    "people.photoCount": "{count} 枚の写真"
  }
}
```

#### `_meta` 欄位規則
| 欄位 | 必填 | 規則說明 |
|---|---|---|
| `code` | 是 | 須符合正則 `^[A-Za-z0-9_-]{2,16}$`（例如 `ja`、`ko`、`de`、`fr`、`zh-CN`、`es-419`）。禁止使用保留字（`auto`、`zh-TW`、`en`，大小寫不敏感）。 |
| `name` | 是 | 語言英文名稱（1–128 字元）。 |
| `nativeName` | 是 | 該語言的自稱（1–128 字元，顯示於設定頁）。 |
| `author` | 否 | 譯者署名（上限 128 字元）。 |
| `schemaVersion` | 否 | 格式版本整數（預設 `1`）。 |

#### `strings` 欄位規則
- 必須為**平面物件**（`"key": "翻譯字串"`）。
- 嚴禁巢狀物件、陣列、數字、布林值或 `null`，匯入時會直接拒絕。
- 前端一律以純文字節點渲染，請勿放入 HTML 標籤。
- 缺少或留空的鍵會自動依序退回：`英文 (en) → 繁體中文 (zh-TW) → key 字串`。

### 2. `{placeholder}` 保護與 UI 長度建議

- **務必完整保留所有 `{placeholder}`** — 不可翻譯、改名、刪除或在大括號內加空白（例如 `{count}`、`{name}`、`{path}`、`{error}`、`{pct}`、`{size}`）。
- 工具列、設定頁籤、按鈕與側邊欄文案建議**簡短精煉**，避免截斷或換行爆版。
- 保留產品與技術專有名詞：`Bicasa`、`DirectML`、`ONNX Runtime`、`SQLite`、`FTS5`、`EXIF`、`HEIC`、`RAW`、`FFmpeg`、`InsightFace`、`buffalo_l`、`buffalo_sc`、`bicasa.db`。

### 3. 可直接複製給 AI 翻譯的 Prompt 範本

匯出 `en.json` 後，將以下提示詞連同 JSON 內容一起貼給 AI 即可：

```text
請幫我把桌面相片管理軟體 Bicasa 的英文語言包 (en.json) 翻譯成「<目標語言>（代碼：<語言代碼>）」。

請嚴格遵守以下規則：
1. 只翻譯 "strings" 裡面的 value（字串值），絕對不要修改任何 JSON key。
2. 將 "_meta.code" 改為 "<語言代碼>"、"_meta.name" 改為 "<英文名>"、"_meta.nativeName" 改為 "<當地語言名>"、"_meta.author" 改為你的署名或 "AI"。保留 "schemaVersion": 1。
3. 完整保留所有 {placeholder} 佔位符（例如 {count}、{name}、{path}、{error}、{size}、{pct}、{w}、{h}），不可改名、刪除或翻譯大括號內的文字。
4. UI 按鈕、工具列、側邊欄與設定頁籤請盡量精簡，避免過長導致版面截斷。
5. 專有名詞與技術名詞保持原樣：Bicasa、DirectML、ONNX Runtime、SQLite、FTS5、EXIF、HEIC、RAW、FFmpeg、InsightFace、buffalo_l、buffalo_sc、bicasa.db、AND、OR。
6. 只輸出合法的平面 UTF-8 JSON（不可有巢狀物件、陣列或多餘解說文字）。
```

### 4. 兩種使用方式

#### 方式一：一般使用者本地匯入
1. 開啟 Bicasa → **設定 → 外觀與快捷鍵**。
2. 點擊 **匯出英文範本** 存出 `en.json`。
3. 人工翻譯或使用上方 Prompt 交給 AI 翻譯。
4. 點擊 **匯入語言包 (.json)** 選擇翻譯好的檔案。
   - 通過安全與結構驗證後會原子寫入 `%LOCALAPPDATA%\Bicasa\locales\<code>.json` 並立即切換。
   - 未翻完的鍵會自動退回英文，設定頁會顯示翻譯覆蓋率 `%`。
5. 可點 **開啟語言包資料夾** 手動編輯、按 **重新載入** 更新，或點擊垃圾桶圖示刪除（刪除目前使用中的語言包時會自動安全退回「跟隨系統」）。

#### 方式二：貢獻至專案 Pull Request
1. Fork 本專案，將翻譯檔放至 `src/i18n/locales/<code>.json`（檔名須與 `_meta.code` 一致）。
2. 在專案根目錄執行驗證腳本：
   ```bash
   pnpm run check:i18n
   ```
   確認 **0 未知鍵、0 空值、0 `{placeholder}` 不一致**。
3. 提交 Pull Request，說明語言名稱與翻譯覆蓋率即可。
