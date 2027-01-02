import { t, type TranslateFn } from './index'
import type { AiModelProfile, FaceDetection, MemoryCard, Person, PluginManifest } from '@/types/bicasa'

const UNNAMED_PERSON_RE = /^(?:未命名(?:人物)?|Unnamed)(?:\s*#(\d+))?$/i

export function localizePersonName(
  name: string,
  isUnnamed?: boolean | null,
  translate: TranslateFn = t,
): string {
  if (!isUnnamed) return name
  const match = name.trim().match(UNNAMED_PERSON_RE)
  if (match) {
    return match[1]
      ? translate('people.unnamedNumbered', { id: match[1] })
      : translate('people.unnamedDefault')
  }
  return name
}

export function localizeMemoryTitle(
  card: Pick<MemoryCard, 'titleKey' | 'titleParams'>,
  translate: TranslateFn = t,
): string {
  const params = card.titleParams ?? {}
  switch (card.titleKey) {
    case 'memories.slot.onThisDay':
      return translate('memories.slot.onThisDay', params)
    case 'memories.slot.thisWeek':
      return translate('memories.slot.thisWeek', params)
    case 'memories.slot.thisMonth':
      return translate('memories.slot.thisMonth', params)
    case 'memories.slot.personSpotlight':
      return translate('memories.slot.personSpotlight', params)
    case 'memories.slot.personSpotlightMonth':
      return translate('memories.slot.personSpotlightMonth', params)
    case 'memories.slot.revisitMoment':
      return translate('memories.slot.revisitMoment', params)
    case 'memories.slot.yearInReview':
      return translate('memories.slot.yearInReview', params)
    default:
      return translate('memories.title')
  }
}

export function localizeFaceLabel(
  person: Person | undefined,
  face: FaceDetection,
  translate: TranslateFn = t,
): string {
  if (person) {
    return localizePersonName(person.name, person.isUnnamed, translate)
  }
  if (face.personName) {
    return localizePersonName(face.personName, face.personIsUnnamed, translate)
  }
  return translate('inspector.unclassifiedFace')
}

function localizeCapability(cap: string, translate: TranslateFn): string {
  switch (cap) {
    case '另存新檔匯出':
      return translate('plugins.cap.saveAsExport')
    case '日期區間':
      return translate('plugins.cap.dateRange')
    case '人臉分群':
      return translate('plugins.cap.faceClustering')
    case '人物篩選':
      return translate('plugins.cap.personFilter')
    case '影片縮圖':
      return translate('plugins.cap.videoThumb')
    case '非破壞性 Recipe':
      return translate('plugins.cap.nonDestructiveRecipe')
    case '比例鎖定':
      return translate('plugins.cap.aspectLock')
    case 'JPG/PNG/WebP 匯出':
      return translate('plugins.cap.exportFormats')
    case '曝光/對比':
      return translate('plugins.cap.exposureContrast')
    case '色溫/色調':
      return translate('plugins.cap.tempTint')
    case '即時預覽':
      return translate('plugins.cap.livePreview')
    case '2× / 4× 放大':
      return translate('plugins.cap.upscale')
    case '檔名/路徑':
      return translate('plugins.cap.filenamePath')
    case 'EXIF 相機':
      return translate('plugins.cap.exifCamera')
    case '日期搜尋':
      return translate('plugins.cap.dateSearch')
    case 'SCRFD 偵測':
      return translate('plugins.cap.scrfdDetect')
    case '純 Rust 分群':
      return translate('plugins.cap.pureRustCluster')
    case 'AND / OR 篩選':
      return translate('plugins.cap.andOrFilter')
    default:
      return cap
  }
}

function localizePluginHealthDetail(detail: string | undefined, translate: TranslateFn): string | undefined {
  if (!detail) return undefined

  if (detail === '未偵測到 heif-convert / magick / ffmpeg') {
    return translate('plugins.detail.heicMissing')
  }
  if (detail === '內建高速內嵌 JPEG 預覽抽取（免裝外部工具）') {
    return translate('plugins.detail.rawBuiltIn')
  }
  if (detail === '未在 PATH 或自訂路徑找到 ffmpeg.exe') {
    return translate('plugins.detail.ffmpegMissing')
  }
  if (detail === 'Rust 原生全解析管線已就緒') {
    return translate('plugins.detail.cropReady')
  }
  if (detail === 'SQLite FTS5 unicode61 已啟用') {
    return translate('plugins.detail.ftsReady')
  }
  if (detail === '尚未下載人臉辨識模型，請前往「設定 → AI 與硬體」下載或匯入') {
    return translate('plugins.detail.facesMissingHint')
  }
  if (detail === '尚未下載人臉辨識模型') {
    return translate('plugins.detail.facesMissing')
  }

  let m = detail.match(/^內建內嵌預覽抽取 \+ 外部 ([^：]+)：(.+)$/)
  if (m) return translate('plugins.detail.rawWithExt', { kind: m[1], path: m[2] })

  m = detail.match(/^已偵測 ([^：]+)：(.+)$/)
  if (m) return translate('plugins.detail.detectedKind', { kind: m[1], path: m[2] })

  m = detail.match(/^已偵測：(.+)$/)
  if (m) return translate('plugins.detail.detectedPath', { path: m[1] })

  m = detail.match(/^已安裝作用中模型：(.+)$/)
  if (m) return translate('plugins.detail.facesActive', { profile: m[1] })

  m = detail.match(/^已偵測模型 ([^，]+)，請於「設定 → AI 與硬體」設為使用中$/)
  if (m) return translate('plugins.detail.facesInactive', { profile: m[1] })

  return detail
}

export interface LocalizedPluginView {
  name: string
  description: string
  installHint?: string
  capabilities: string[]
  healthStatusLabel: string
  healthDetail?: string
}

export function localizePlugin(
  plugin: PluginManifest,
  translate: TranslateFn = t,
): LocalizedPluginView {
  let name = plugin.name
  let description = plugin.description
  let installHint = plugin.installHint

  switch (plugin.id) {
    case 'decoder-heic':
      name = translate('plugins.decoder-heic.name')
      description = translate('plugins.decoder-heic.desc')
      installHint = translate('plugins.decoder-heic.hint')
      break
    case 'decoder-raw':
      name = translate('plugins.decoder-raw.name')
      description = translate('plugins.decoder-raw.desc')
      installHint = translate('plugins.decoder-raw.hint')
      break
    case 'decoder-ffmpeg':
      name = translate('plugins.decoder-ffmpeg.name')
      description = translate('plugins.decoder-ffmpeg.desc')
      installHint = translate('plugins.decoder-ffmpeg.hint')
      break
    case 'editor-crop':
      name = translate('plugins.editor-crop.name')
      description = translate('plugins.editor-crop.desc')
      break
    case 'editor-tone':
      name = translate('plugins.editor-tone.name')
      description = translate('plugins.editor-tone.desc')
      break
    case 'editor-esrgan':
      name = translate('plugins.editor-esrgan.name')
      description = translate('plugins.editor-esrgan.desc')
      break
    case 'search-fts5':
      name = translate('plugins.search-fts5.name')
      description = translate('plugins.search-fts5.desc')
      break
    case 'search-faces':
      name = translate('plugins.search-faces.name')
      description = translate('plugins.search-faces.desc')
      installHint = translate('plugins.search-faces.hint')
      break
  }

  const healthStatusLabel =
    plugin.healthStatus === 'healthy'
      ? translate('settings.pluginStatusHealthy')
      : plugin.healthStatus === 'disabled'
        ? translate('settings.pluginStatusDisabled')
        : plugin.healthStatus === 'missing'
          ? translate('settings.pluginStatusMissing')
          : translate('settings.pluginStatusPlanned')

  return {
    name,
    description,
    installHint,
    capabilities: plugin.capabilities.map((c) => localizeCapability(c, translate)),
    healthStatusLabel,
    healthDetail: localizePluginHealthDetail(plugin.healthDetail, translate),
  }
}

export function localizeAiModel(
  model: Pick<AiModelProfile, 'id' | 'name' | 'description'>,
  translate: TranslateFn = t,
): { name: string; description: string } {
  switch (model.id) {
    case 'buffalo_l':
      return {
        name: translate('aiModels.buffalo_l.name'),
        description: translate('aiModels.buffalo_l.desc'),
      }
    case 'buffalo_sc':
      return {
        name: translate('aiModels.buffalo_sc.name'),
        description: translate('aiModels.buffalo_sc.desc'),
      }
    default:
      return {
        name: model.name,
        description: model.description,
      }
  }
}

export function localizeBackendError(err: unknown, translate: TranslateFn = t): string {
  const raw = String(err ?? '').replace(/^Error:\s*/i, '').trim()
  if (!raw) return translate('common.unknownError')

  // Structured locale pack error codes from src-tauri/src/i18n.rs
  if (raw.startsWith('ERR_LOCALE_INVALID_CODE:')) return translate('errors.localeInvalidCode')
  if (raw.startsWith('ERR_LOCALE_RESERVED_CODE:')) return translate('errors.localeReservedCode')
  if (raw.startsWith('ERR_LOCALE_TOO_LARGE:')) return translate('errors.localeTooLarge')
  if (raw.startsWith('ERR_LOCALE_INVALID_JSON:')) return translate('errors.localeInvalidJson')
  if (raw.startsWith('ERR_LOCALE_INVALID_SCHEMA:')) return translate('errors.localeInvalidSchema')
  if (raw.startsWith('ERR_LOCALE_NOT_FOUND:')) return translate('errors.localeNotFound')
  if (raw.startsWith('ERR_LOCALE_INVALID_PATH:')) return translate('errors.localeInvalidPath')
  if (raw.startsWith('ERR_LOCALE_IO:')) {
    const detail = raw.slice('ERR_LOCALE_IO:'.length).trim()
    return detail ? `${translate('errors.localeIo')} (${detail})` : translate('errors.localeIo')
  }

  // Structured unified storage directory error codes from src-tauri/src/storage.rs
  if (raw.startsWith('ERR_STORAGE_MIGRATION_RUNNING:')) return translate('errors.storageMigrationRunning')
  if (raw.startsWith('ERR_STORAGE_DOWNLOAD_RUNNING:')) return translate('errors.storageDownloadRunning')
  if (raw.startsWith('ERR_STORAGE_EXPORT_RUNNING:')) return translate('errors.storageExportRunning')
  if (raw.startsWith('ERR_STORAGE_PRUNE_RUNNING:')) return translate('errors.storagePruneRunning')
  if (raw.startsWith('ERR_STORAGE_FACE_SCAN_RUNNING:')) return translate('errors.storageFaceScanRunning')
  if (raw.startsWith('ERR_STORAGE_EMPTY_PATH:')) return translate('errors.storageEmptyPath')
  if (raw.startsWith('ERR_STORAGE_INVALID_PATH:')) return translate('errors.storageInvalidPath')
  if (raw.startsWith('ERR_STORAGE_NETWORK_PATH:')) return translate('errors.storageNetworkPath')
  if (raw.startsWith('ERR_STORAGE_DRIVE_ROOT:')) return translate('errors.storageDriveRoot')
  if (raw.startsWith('ERR_STORAGE_SYSTEM_DIR:')) return translate('errors.storageSystemDir')
  if (raw.startsWith('ERR_STORAGE_LIBRARY_OVERLAP:')) return translate('errors.storageLibraryOverlap')
  if (raw.startsWith('ERR_STORAGE_LOCALES_OVERLAP:')) return translate('errors.storageLocalesOverlap')
  if (raw.startsWith('ERR_STORAGE_DEFAULT_OVERLAP:')) return translate('errors.storageDefaultOverlap')
  if (raw.startsWith('ERR_STORAGE_NESTED_TRANSITION:')) return translate('errors.storageNestedTransition')
  if (raw.startsWith('ERR_STORAGE_NOT_DIR:')) return translate('errors.storageNotDir')
  if (raw.startsWith('ERR_STORAGE_NON_EMPTY_UNMARKED:')) return translate('errors.storageNonEmptyUnmarked')
  if (raw.startsWith('ERR_STORAGE_MIGRATE_FAILED:')) {
    const detail = raw.slice('ERR_STORAGE_MIGRATE_FAILED:'.length).trim()
    return detail
      ? translate('errors.storageMigrateFailed', { detail })
      : translate('errors.storageMigrateFailedGeneric')
  }

  // Structured library root relocate error codes
  if (raw.startsWith('ERR_RELOCATE_BUSY:')) return translate('errors.relocateBusy')
  if (raw.startsWith('ERR_RELOCATE_NOT_DIR:')) return translate('errors.relocateNotDir')
  if (raw.startsWith('ERR_RELOCATE_NOT_FOUND:')) return translate('errors.relocateNotFound')
  if (raw.startsWith('ERR_RELOCATE_ROOT_OVERLAP:')) return translate('errors.relocateRootOverlap')
  if (raw.startsWith('ERR_RELOCATE_INTERNAL_OVERLAP:')) return translate('errors.relocateInternalOverlap')
  if (raw.startsWith('ERR_RELOCATE_MISMATCH:')) return translate('errors.relocateMismatch')
  if (raw.startsWith('ERR_RELOCATE_FOLDER_IS_ROOT:')) return translate('errors.relocateFolderIsRoot')
  if (raw.startsWith('ERR_RELOCATE_OUTSIDE_ROOT:')) return translate('errors.relocateOutsideRoot')
  if (raw.startsWith('ERR_RELOCATE_FOLDER_CONFLICT:')) return translate('errors.relocateFolderConflict')
  if (raw.startsWith('ERR_FOLDER_NOT_FOUND:')) return translate('errors.folderNotFound')
  if (raw.startsWith('ERR_ROOT_OFFLINE:')) return translate('errors.rootOffline')
  if (raw.startsWith('ERR_FOLDER_OFFLINE:')) return translate('errors.folderOffline')

  // Structured virtual album error codes (Phase 4A)
  if (raw.startsWith('ERR_ALBUM_NAME_EMPTY:')) return translate('errors.albumNameEmpty')
  if (raw.startsWith('ERR_ALBUM_NAME_TOO_LONG:')) return translate('errors.albumNameTooLong')
  if (raw.startsWith('ERR_ALBUM_NOT_FOUND:')) return translate('errors.albumNotFound')
  if (raw.startsWith('ERR_ALBUM_COVER_NOT_MEMBER:')) return translate('errors.albumCoverNotMember')

  // Structured SQLite database backup error codes
  if (raw.startsWith('ERR_BACKUP_BUSY:')) return translate('errors.backupBusy')
  if (raw.startsWith('ERR_BACKUP_INVALID_PATH:')) return translate('errors.backupInvalidPath')
  if (raw.startsWith('ERR_BACKUP_NETWORK_PATH:')) return translate('errors.backupNetworkPath')
  if (raw.startsWith('ERR_BACKUP_IS_DIR:')) return translate('errors.backupIsDir')
  if (raw.startsWith('ERR_BACKUP_INVALID_EXT:')) return translate('errors.backupInvalidExt')
  if (raw.startsWith('ERR_BACKUP_PARENT_MISSING:')) return translate('errors.backupParentMissing')
  if (raw.startsWith('ERR_BACKUP_SYSTEM_DIR:')) return translate('errors.backupSystemDir')
  if (raw.startsWith('ERR_BACKUP_LIBRARY_OVERLAP:')) return translate('errors.backupLibraryOverlap')
  if (raw.startsWith('ERR_BACKUP_INTERNAL_OVERLAP:')) return translate('errors.backupInternalOverlap')
  if (raw.startsWith('ERR_BACKUP_SAME_AS_SOURCE:')) return translate('errors.backupSameAsSource')
  if (raw.startsWith('ERR_BACKUP_INSUFFICIENT_SPACE:')) return translate('errors.backupInsufficientSpace')
  if (raw.startsWith('ERR_BACKUP_IO:')) {
    const detail = raw.slice('ERR_BACKUP_IO:'.length).trim()
    return detail
      ? translate('errors.backupIo', { detail })
      : translate('errors.backupIoGeneric')
  }

  // Predictable batch export target validation errors
  if (raw.includes('UNC 網路路徑')) return translate('errors.exportUncBlocked')
  if (raw.includes('網路磁碟機（NAS）')) return translate('errors.exportNasBlocked')
  if (raw.includes('光碟機路徑')) return translate('errors.exportOpticalBlocked')
  if (raw.includes('磁碟根目錄')) return translate('errors.exportDriveRootBlocked')
  if (raw.includes('Windows 系統或程式目錄')) return translate('errors.exportSystemDirBlocked')
  if (raw.includes('現有圖庫根目錄')) return translate('errors.exportRootOverlap')
  if (raw.includes('Bicasa 內部快取')) return translate('errors.exportInternalOverlap')
  if (raw.includes('包含磁碟代號與斜線')) return translate('errors.exportDriveFormat')
  if (raw.includes('請選擇或輸入匯出目標資料夾')) return translate('errors.exportEmptyTarget')
  if (raw.includes('不是資料夾')) return translate('errors.exportNotDir')
  if (raw.includes('無法驗證磁碟機')) return translate('errors.exportVerifyDriveFailed')

  // AI runtime & model errors
  const dmlMatch = raw.match(/^DirectML 初始化失敗，已自動降級為 CPU：(.+)$/)
  if (dmlMatch) {
    return translate('errors.directmlFallback', { detail: dmlMatch[1] })
  }
  if (raw.includes('尚未安裝作用中') || raw.includes('請先下載或匯入模型')) {
    return translate('errors.modelNotInstalled')
  }
  if (raw.includes('目前已有模型正在下載中')) {
    return translate('errors.modelAlreadyDownloading')
  }
  if (raw.includes('目標路徑不可與原檔相同') || raw.includes('目標路徑不能與原始檔案相同')) {
    return translate('errors.sameSourceAndDest')
  }
  if (raw.includes('找不到指定的媒體檔案') || raw.includes('檔案不存在或無法存取')) {
    return translate('errors.pathNotFound')
  }
  if (raw.includes('已有同名') || raw.includes('UNIQUE constraint failed')) {
    return translate('errors.duplicateName')
  }

  return raw
}
