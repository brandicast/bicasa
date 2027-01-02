import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog'
import type {
  AiModelProfile,
  AiProviderStatus,
  Album,
  BatchExportPreview,
  BatchExportProgress,
  BatchRemovePersonMediaResult,
  ClusterStats,
  ClusterStrictness,
  CropRecipe,
  CustomLocalePack,
  DbBackupResult,
  ExifInfo,
  ExportStructure,
  FaceBbox,
  FaceScanCounts,
  FaceScanProgress,
  FolderNode,
  LibraryRoot,
  LibraryRootAvailability,
  LocaleMeta,
  MediaItem,
  MemoriesSettings,
  MemoryCard,
  MemorySlot,
  ModelDownloadProgress,
  Person,
  PersonFilterMode,
  PluginManifest,
  RelocateFolderResult,
  RelocateRootResult,
  SortOption,
  StorageMigrationProgress,
  StorageOverview,
} from '@/types/bicasa'
import { t } from '@/i18n'

export interface BackendCustomLocalePack {
  meta: LocaleMeta
  strings: Record<string, string>
}

export interface BackendLibraryRoot {
  id: number
  path: string
  label: string
  enabled: boolean
  folderCount: number
  mediaCount: number
  rootFolderId: number | null
}

export interface BackendFolder {
  id: number
  rootId: number
  parentId: number | null
  name: string
  fullPath: string
  hasSubfolders: boolean
  lastScannedAt: string | null
  directMediaCount: number
  subtreeMediaCount: number
  unscannedSubtreeCount: number
}

export interface FolderCount {
  folderId: number
  directMediaCount: number
  subtreeMediaCount: number
  unscannedSubtreeCount: number
}

export interface BackendFolderAncestor {
  id: number
  parentId: number | null
  name: string
  fullPath: string
}

export interface BackendMediaItem {
  id: number
  folderId: number
  fullPath: string
  filename: string
  ext: string
  mediaType: 'image' | 'video'
  decoderPluginId: string | null
  sizeBytes: number
  mtime: number
  width: number
  height: number
  durationMs: number | null
  takenAt: string
  exifJson: string | null
  isFavorite: boolean
  editRecipeJson: string | null
  faceScanStatus: number
}

export interface RuntimeInfo {
  appVersion: string
  platform: string
  mode: string
  dbPath: string
  storageDir: string
  cacheDir: string
}

export interface CacheSettings {
  cacheDir: string
  defaultCacheDir: string
  isCustom: boolean
  fileCount: number
  totalBytes: number
  limitGb: number
}

export interface ScanProgressPayload {
  rootId: number
  scannedFolders: number
  totalKnownFolders: number
  indexedMedia: number
  currentFolder: string
  done: boolean
  cancelled: boolean
}

export interface RefreshFolderResult {
  children: BackendFolder[]
  updatedCount: number
  removed: boolean
  parentFolderId: number | null
  folderName: string | null
}

export interface LibraryStats {
  totalMedia: number
  favoriteCount: number
  unscannedFolderCount: number
}

export interface SubtreeUpdatedPayload {
  folderId: number
  scannedSubfolders: number
  mediaAdded: number
  done: boolean
}

export interface GentleIndexStatusPayload {
  enabled: boolean
  active: boolean
  remainingUnscanned: number
  currentFolder: string
  mediaAdded: number
}

export interface ExportResult {
  outputPath: string
  width: number
  height: number
  sizeBytes: number
}

export interface BackendMediaFace {
  id: number
  mediaId: number
  personId: number | null
  personName: string | null
  personIsUnnamed: boolean | null
  bbox: FaceBbox
  confidence: number
  thumbPath: string | null
  modelProfile: string | null
  isManual: boolean
}

export interface BackendPerson {
  id: number
  name: string
  isUnnamed: boolean
  isHidden: boolean
  isFavorite: boolean
  coverFaceId: number | null
  coverAvatarUrl: string
  faceCount: number
  photoCount: number
  createdAt: string
}

export interface BackendAlbum {
  id: number
  name: string
  coverMediaId: number | null
  coverThumbUrl: string | null
  itemCount: number
  createdAt: string
  updatedAt: string
}

export interface BackendMemoryCard {
  id: string
  slot: MemorySlot
  titleKey: string
  titleParams: Record<string, string>
  personId: number | null
  personName: string | null
  folderId: number | null
  folderName: string | null
  year: number | null
  month: number | null
  spanYears: number | null
  subtitleHint: string | null
  coverMediaId: number
  mediaIds: number[]
  itemCount: number
  canShuffle: boolean
  dateKey: string
}

export interface BackendMemoriesOverview {
  enabled: boolean
  dateKey: string
  lastSeenDate: string
  hasUnseen: boolean
  cards: BackendMemoryCard[]
}

export interface BackendPersonFaceThumb {
  faceId: number
  mediaId: number
  confidence: number
  thumbPath: string | null
}

export interface BackendPersonMediaQueryResult {
  items: BackendMediaItem[]
  totalCount: number
}

export interface BackendSingleMediaFaceScanResult {
  faceScanStatus: number
  faces: BackendMediaFace[]
  newlyScanned: boolean
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function bicasaThumbUrl(
  mediaId: number,
  mtime: number,
  size = 384,
  priority?: number,
  rev?: string | number,
): string {
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
  const base = isWindows ? 'http://bicasa.localhost' : 'bicasa://localhost'
  const p = priority !== undefined ? `&p=${priority}` : ''
  const r = rev !== undefined ? `&rev=${encodeURIComponent(String(rev))}` : ''
  return `${base}/thumb/${mediaId}?size=${size}${p}&v=${mtime}${r}`
}

export function bicasaMediaUrl(mediaId: number, mtime: number, rev?: string | number): string {
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
  const base = isWindows ? 'http://bicasa.localhost' : 'bicasa://localhost'
  const r = rev !== undefined ? `&rev=${encodeURIComponent(String(rev))}` : ''
  return `${base}/media/${mediaId}?v=${mtime}${r}`
}

export function bicasaRawMediaUrl(mediaId: number | string, mtime?: number): string {
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
  const base = isWindows ? 'http://bicasa.localhost' : 'bicasa://localhost'
  return `${base}/media/${mediaId}?raw=1&v=${mtime ?? 0}`
}

export function bicasaFaceUrl(faceId: number | string): string {
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
  const base = isWindows ? 'http://bicasa.localhost' : 'bicasa://localhost'
  return `${base}/face/${faceId}`
}

export function withUrlParam(url: string, key: string, value: string | number): string {
  if (!url.startsWith('http://bicasa.localhost/') && !url.startsWith('bicasa://')) {
    return url
  }
  const re = new RegExp(`([?&])${key}=[^&]*`)
  if (re.test(url)) {
    return url.replace(re, `$1${key}=${encodeURIComponent(String(value))}`)
  }
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}${key}=${encodeURIComponent(String(value))}`
}

export function mapRootToUi(r: BackendLibraryRoot): LibraryRoot {
  return {
    id: String(r.id),
    path: r.path,
    label: r.label,
    enabled: r.enabled,
    folderCount: r.folderCount,
    mediaCount: r.mediaCount,
    rootFolderId: r.rootFolderId != null ? String(r.rootFolderId) : undefined,
  }
}

export function mapFolderToUi(f: BackendFolder, existingChildrenIds: string[] = []): FolderNode {
  return {
    id: String(f.id),
    rootId: String(f.rootId),
    parentId: f.parentId != null ? String(f.parentId) : null,
    name: f.name,
    fullPath: f.fullPath,
    childrenIds: existingChildrenIds,
    lastScannedAt: f.lastScannedAt ?? undefined,
    hasSubfolders: f.hasSubfolders,
    directMediaCount: f.directMediaCount,
    subtreeMediaCount: f.subtreeMediaCount,
    unscannedSubtreeCount: f.unscannedSubtreeCount,
  }
}

export function resolveBicasaThumbUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  if (rawUrl.startsWith('bicasa://thumb/')) {
    const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
    const base = isWindows ? 'http://bicasa.localhost' : 'bicasa://localhost'
    return `${base}/thumb/${rawUrl.slice('bicasa://thumb/'.length)}`
  }
  return rawUrl
}

export function mapPersonToUi(p: BackendPerson): Person {
  return {
    id: String(p.id),
    name: p.name,
    isUnnamed: p.isUnnamed,
    isHidden: p.isHidden,
    isFavorite: Boolean(p.isFavorite),
    coverFaceId: p.coverFaceId != null ? String(p.coverFaceId) : null,
    coverAvatarUrl: p.coverFaceId != null ? bicasaFaceUrl(p.coverFaceId) : '',
    accentTone: 'var(--accent)',
    faceCount: p.faceCount,
    photoCount: p.photoCount,
    createdAt: p.createdAt,
  }
}

export function mapAlbumToUi(a: BackendAlbum): Album {
  return {
    id: String(a.id),
    name: a.name,
    coverMediaId: a.coverMediaId != null ? String(a.coverMediaId) : null,
    coverThumbUrl: resolveBicasaThumbUrl(a.coverThumbUrl),
    itemCount: a.itemCount,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  }
}

export function mapMemoryCardToUi(c: BackendMemoryCard): MemoryCard {
  return {
    id: c.id,
    slot: c.slot,
    titleKey: c.titleKey,
    titleParams: c.titleParams ?? {},
    personId: c.personId != null ? String(c.personId) : null,
    personName: c.personName,
    folderId: c.folderId != null ? String(c.folderId) : null,
    folderName: c.folderName,
    year: c.year,
    month: c.month,
    spanYears: c.spanYears,
    subtitleHint: c.subtitleHint,
    coverMediaId: String(c.coverMediaId),
    mediaIds: c.mediaIds.map(String),
    itemCount: c.itemCount,
    canShuffle: c.canShuffle,
    dateKey: c.dateKey,
  }
}

export function mapMediaToUi(m: BackendMediaItem): {
  item: MediaItem
  recipe: CropRecipe | null
} {
  let exif: ExifInfo | undefined
  if (m.exifJson) {
    try {
      exif = JSON.parse(m.exifJson) as ExifInfo
    } catch {
      exif = undefined
    }
  }
  let recipe: CropRecipe | null = null
  if (m.editRecipeJson) {
    try {
      recipe = JSON.parse(m.editRecipeJson) as CropRecipe
    } catch {
      recipe = null
    }
  }

  const rev = recipe?.updatedAt
  return {
    item: {
      id: String(m.id),
      folderId: String(m.folderId),
      fullPath: m.fullPath,
      filename: m.filename,
      ext: m.ext,
      mediaType: m.mediaType,
      decoderPluginId: m.decoderPluginId ?? undefined,
      width: m.width,
      height: m.height,
      sizeBytes: m.sizeBytes,
      durationMs: m.durationMs ?? undefined,
      takenAt: m.takenAt,
      exif,
      isFavorite: m.isFavorite,
      faceScanStatus: (m.faceScanStatus ?? 0) as 0 | 1 | 2 | 3,
      faces: [],
      thumbUrl: bicasaThumbUrl(m.id, m.mtime, 384, undefined, rev),
      fullUrl: bicasaMediaUrl(m.id, m.mtime, rev),
    },
    recipe,
  }
}

export async function pickDirectoryDialog(title: string, defaultPath?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const picked = await openDialog({
    directory: true,
    multiple: false,
    title,
    defaultPath: defaultPath || undefined,
  })
  return typeof picked === 'string' ? picked : null
}

export async function saveFileDialog(
  defaultFilename: string,
  title = t('common.saveOriginalCopyTitle'),
): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const ext = defaultFilename.includes('.')
    ? defaultFilename.split('.').pop()?.toLowerCase()
    : undefined
  const picked = await saveDialog({
    title,
    defaultPath: defaultFilename,
    filters: ext
      ? [{ name: t('common.imageFilterName', { ext: ext.toUpperCase() }), extensions: [ext] }]
      : undefined,
  })
  return typeof picked === 'string' ? picked : null
}

export async function saveJsonFileDialog(
  defaultFilename: string,
  title: string,
): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const picked = await saveDialog({
    title,
    defaultPath: defaultFilename,
    filters: [{ name: t('common.jsonFilterName'), extensions: ['json'] }],
  })
  return typeof picked === 'string' ? picked : null
}

export function formatBackupDefaultFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const yyyy = now.getFullYear()
  const mm = pad(now.getMonth() + 1)
  const dd = pad(now.getDate())
  const hh = pad(now.getHours())
  const min = pad(now.getMinutes())
  return `bicasa-backup-${yyyy}${mm}${dd}-${hh}${min}.db`
}

export async function saveDbBackupDialog(
  defaultFilename: string,
  title: string,
): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const picked = await saveDialog({
    title,
    defaultPath: defaultFilename,
    filters: [{ name: t('common.dbFilterName'), extensions: ['db'] }],
  })
  return typeof picked === 'string' ? picked : null
}

export async function pickJsonFileDialog(title: string): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const picked = await openDialog({
    directory: false,
    multiple: false,
    title,
    filters: [{ name: t('common.jsonFilterName'), extensions: ['json'] }],
  })
  return typeof picked === 'string' ? picked : null
}

export async function pickExecutableDialog(title: string): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const picked = await openDialog({
    directory: false,
    multiple: false,
    title,
    filters: [{ name: t('common.exeFilterName'), extensions: ['exe'] }],
  })
  return typeof picked === 'string' ? picked : null
}

export async function pickFileDialog(
  title: string,
  filters: Array<{ name: string; extensions: string[] }>,
): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const picked = await openDialog({
    directory: false,
    multiple: false,
    title,
    filters,
  })
  return typeof picked === 'string' ? picked : null
}

export const backend = {
  getRuntimeInfo: () => invoke<RuntimeInfo>('get_runtime_info'),
  getThirdPartyNotices: (): Promise<string> =>
    isTauriRuntime() ? invoke<string>('get_third_party_notices') : Promise.resolve(''),
  getLibraryRoots: () => invoke<BackendLibraryRoot[]>('get_library_roots'),
  getLibraryStats: () => invoke<LibraryStats>('get_library_stats'),
  addLibraryRoot: (path: string) => invoke<BackendLibraryRoot>('add_library_root', { path }),
  removeLibraryRoot: (rootId: number) => invoke<void>('remove_library_root', { rootId }),
  checkLibraryRootsAvailability: () =>
    invoke<LibraryRootAvailability[]>('check_library_roots_availability'),
  relocateLibraryRoot: (rootId: number, newPath: string) =>
    invoke<RelocateRootResult>('relocate_library_root', { rootId, newPath }),
  relocateFolder: (folderId: number, newPath: string) =>
    invoke<RelocateFolderResult>('relocate_folder', { folderId, newPath }),
  openFolderInExplorer: (folderId: number) =>
    invoke<void>('open_folder_in_explorer', { folderId }),
  batchRemoveMediaFromPerson: (personId: number, mediaIds: number[]) =>
    invoke<BatchRemovePersonMediaResult>('batch_remove_media_from_person', {
      personId,
      mediaIds,
    }),
  backupDatabaseToPath: (destPath: string) =>
    invoke<DbBackupResult>('backup_database_to_path', { destPath }),
  getFolderChildren: (folderId: number | null, forceRefresh = false) =>
    invoke<BackendFolder[]>('get_folder_children', { folderId, forceRefresh }),
  getFolderAncestors: (folderId: number) =>
    invoke<BackendFolderAncestor[]>('get_folder_ancestors', { folderId }),
  getAllFolderCounts: () => invoke<FolderCount[]>('get_all_folder_counts'),
  refreshFolder: (folderId: number) => invoke<RefreshFolderResult>('refresh_folder', { folderId }),
  getMediaList: (params: {
    scope: 'all' | 'favorites' | 'folder'
    folderId?: number | null
    includeSubfolders?: boolean
    sortBy?: SortOption
    limit?: number
  }) => invoke<BackendMediaItem[]>('get_media_list', params),
  startIndexRoot: (rootId: number, mode: 'quick' | 'deep' = 'quick') =>
    invoke<void>('start_index_root', { rootId, mode }),
  cancelIndexRoot: () => invoke<void>('cancel_index_root'),
  scanFolderSubtree: (folderId: number, maxFolders = 40, forceRefresh = false) =>
    invoke<void>('scan_folder_subtree', { folderId, maxFolders, forceRefresh }),
  cancelFolderSubtreeScan: () => invoke<void>('cancel_folder_subtree_scan'),
  getGentleBgIndex: () => invoke<boolean>('get_gentle_bg_index'),
  setGentleBgIndex: (enabled: boolean) => invoke<boolean>('set_gentle_bg_index', { enabled }),
  cancelVideoTranscodes: () => invoke<void>('cancel_video_transcodes'),
  toggleFavorite: (mediaId: number) => invoke<boolean>('toggle_favorite', { mediaId }),
  batchSetFavorite: (mediaIds: number[], isFavorite: boolean) =>
    invoke<number>('batch_set_favorite', { mediaIds, isFavorite }),
  saveEditRecipe: (mediaId: number, stepsJson: string) =>
    invoke<void>('save_edit_recipe', { mediaId, stepsJson }),
  resetEditRecipe: (mediaId: number) => invoke<void>('reset_edit_recipe', { mediaId }),
  searchMedia: (query: string, limit = 40) =>
    invoke<BackendMediaItem[]>('search_media', { query, limit }),
  getCacheSettings: (includeStats = true) =>
    invoke<CacheSettings>('get_cache_settings', { includeStats }),
  setStorageDir: (path: string | null, migrateExisting = false) =>
    invoke<StorageOverview>('set_storage_dir', { path, migrateExisting }),
  onStorageMigrationProgress: (
    handler: (payload: StorageMigrationProgress) => void,
  ): Promise<UnlistenFn> =>
    listen<StorageMigrationProgress>('bicasa://storage-migration-progress', (ev) =>
      handler(ev.payload),
    ),
  setCacheLimitGb: (limitGb: number) => invoke<CacheSettings>('set_cache_limit_gb', { limitGb }),
  clearCache: () => invoke<number>('clear_cache'),
  saveOriginalCopy: (mediaId: number, destPath: string) =>
    invoke<void>('save_original_copy', { mediaId, destPath }),
  copyImageToClipboard: (mediaId: number) =>
    invoke<void>('copy_image_to_clipboard', { mediaId }),
  startFileDrag: (mediaId: number) => invoke<void>('start_file_drag', { mediaId }),
  startFilesDrag: (
    mediaIds: number[],
    anchorMediaId?: number,
    accentHex?: string,
  ) =>
    invoke<{ draggedCount: number; skippedCount: number }>('start_files_drag', {
      mediaIds,
      anchorMediaId: anchorMediaId ?? null,
      accentHex: accentHex ?? null,
    }),
  getPlugins: () => invoke<PluginManifest[]>('get_plugins'),
  togglePlugin: (pluginId: string) => invoke<PluginManifest[]>('toggle_plugin', { pluginId }),
  setPluginExecutable: (pluginId: string, executablePath: string | null) =>
    invoke<PluginManifest[]>('set_plugin_executable', { pluginId, executablePath }),
  exportEditedMedia: (params: {
    mediaId: number
    recipeJson: string
    destPath: string
    format: 'jpg' | 'png' | 'webp'
    quality: number
    overwriteOriginal: boolean
  }) => invoke<ExportResult>('export_edited_media', params),
  openWithExternalApp: (path: string) => invoke<void>('open_with_external_app', { path }),
  revealInExplorer: (path: string) => invoke<void>('reveal_in_explorer', { path }),
  onScanProgress: (handler: (payload: ScanProgressPayload) => void): Promise<UnlistenFn> =>
    listen<ScanProgressPayload>('scan-progress', (ev) => handler(ev.payload)),
  onSubtreeUpdated: (handler: (payload: SubtreeUpdatedPayload) => void): Promise<UnlistenFn> =>
    listen<SubtreeUpdatedPayload>('folder-subtree-updated', (ev) => handler(ev.payload)),
  onGentleIndexStatus: (handler: (payload: GentleIndexStatusPayload) => void): Promise<UnlistenFn> =>
    listen<GentleIndexStatusPayload>('gentle-index-status', (ev) => handler(ev.payload)),
  onCachePruned: (handler: () => void): Promise<UnlistenFn> =>
    listen('cache-pruned', () => handler()),
  // Phase 3A: AI Runtime, Model Management, Face Scan & Storage Overview
  getAiRuntimeStatus: () => invoke<AiProviderStatus>('get_ai_runtime_status'),
  setAiSettings: (params: {
    hardwareMode: 'directml' | 'cpu'
    cpuThreadLimit: number
    pauseOnBrowse: boolean
  }) => invoke<AiProviderStatus>('set_ai_settings', params),
  getAiModels: () => invoke<AiModelProfile[]>('get_ai_models'),
  downloadAiModel: (profileId: string) => invoke<void>('download_ai_model', { profileId }),
  cancelAiModelDownload: () => invoke<void>('cancel_ai_model_download'),
  importAiModel: (params: {
    profileId: string
    zipPath?: string | null
    detPath?: string | null
    recPath?: string | null
  }) => invoke<AiModelProfile[]>('import_ai_model', params),
  removeAiModel: (profileId: string, clearFaceData: boolean) =>
    invoke<AiModelProfile[]>('remove_ai_model', { profileId, clearFaceData }),
  hasOtherModelFaceData: (targetProfileId: string) =>
    invoke<boolean>('has_other_model_face_data', { targetProfileId }),
  switchAiModel: (targetProfileId: string, confirmClearData: boolean) =>
    invoke<AiModelProfile[]>('switch_ai_model', { targetProfileId, confirmClearData }),
  startFaceScan: (scope: 'folder' | 'all', folderId?: number | null) =>
    invoke<void>('start_face_scan', { scope, folderId: folderId ?? null }),
  pauseFaceScan: () => invoke<void>('pause_face_scan'),
  resumeFaceScan: () => invoke<void>('resume_face_scan'),
  cancelFaceScan: () => invoke<void>('cancel_face_scan'),
  notifyUserBrowsingActivity: () => invoke<void>('notify_user_browsing_activity'),
  resetFaceData: (scope: 'all' | 'errors_only' = 'all') =>
    invoke<number>('reset_face_data', { scope }),
  getFaceScanStatus: () => invoke<FaceScanCounts>('get_face_scan_status'),
  getMediaFaces: (mediaId: number) => invoke<BackendMediaFace[]>('get_media_faces', { mediaId }),
  getStorageOverview: () => invoke<StorageOverview>('get_storage_overview'),
  onModelDownloadProgress: (
    handler: (payload: ModelDownloadProgress) => void,
  ): Promise<UnlistenFn> =>
    listen<ModelDownloadProgress>('bicasa://ai-model-download', (ev) => handler(ev.payload)),
  onFaceScanProgress: (handler: (payload: FaceScanProgress) => void): Promise<UnlistenFn> =>
    listen<FaceScanProgress>('bicasa://face-scan-progress', (ev) => handler(ev.payload)),
  // Phase 3B: Faces-book Clustering, Person CRUD, AND/OR Filtering & Batch Export
  getClusterStrictness: () => invoke<ClusterStrictness>('get_cluster_strictness'),
  setClusterStrictness: (strictness: ClusterStrictness) =>
    invoke<ClusterStrictness>('set_cluster_strictness', { strictness }),
  clusterUnassignedFaces: () => invoke<ClusterStats>('cluster_unassigned_faces'),
  reclusterFaces: (strictness?: ClusterStrictness) =>
    invoke<ClusterStats>('recluster_faces', { strictness: strictness ?? null }),
  listPersons: (includeHidden: boolean) =>
    invoke<BackendPerson[]>('list_persons', { includeHidden }),
  searchPersons: (query: string, limit = 20) =>
    invoke<BackendPerson[]>('search_persons', { query, limit }),
  listPersonFaces: (personId: number, limit = 80) =>
    invoke<BackendPersonFaceThumb[]>('list_person_faces', { personId, limit }),
  renamePerson: (personId: number, name: string) =>
    invoke<BackendPerson>('rename_person', { personId, name }),
  mergePersons: (sourceId: number, targetId: number) =>
    invoke<BackendPerson>('merge_persons', { sourceId, targetId }),
  toggleHidePerson: (personId: number, isHidden: boolean) =>
    invoke<void>('toggle_hide_person', { personId, isHidden }),
  setPersonFavorite: (personId: number, isFavorite: boolean) =>
    invoke<void>('set_person_favorite', { personId, isFavorite }),
  setPersonCoverFace: (personId: number, faceId: number) =>
    invoke<void>('set_person_cover_face', { personId, faceId }),
  // Phase 4A: Custom Virtual Albums & Memories Engine
  listAlbums: () => invoke<BackendAlbum[]>('list_albums'),
  createAlbum: (name: string, initialMediaIds?: number[] | null) =>
    invoke<BackendAlbum>('create_album', {
      name,
      initialMediaIds: initialMediaIds ?? null,
    }),
  renameAlbum: (albumId: number, name: string) =>
    invoke<BackendAlbum>('rename_album', { albumId, name }),
  deleteAlbum: (albumId: number) => invoke<void>('delete_album', { albumId }),
  setAlbumCover: (albumId: number, mediaId: number | null) =>
    invoke<BackendAlbum>('set_album_cover', { albumId, mediaId }),
  addMediaToAlbum: (albumId: number, mediaIds: number[]) =>
    invoke<number>('add_media_to_album', { albumId, mediaIds }),
  removeMediaFromAlbum: (albumId: number, mediaIds: number[]) =>
    invoke<number>('remove_media_from_album', { albumId, mediaIds }),
  listAlbumMedia: (
    albumId: number,
    sort?: string | null,
    limit?: number | null,
    offset?: number | null,
  ) =>
    invoke<BackendMediaItem[]>('list_album_media', {
      albumId,
      sort: sort ?? null,
      limit: limit ?? null,
      offset: offset ?? null,
    }),
  listMediaAlbums: (mediaId: number) =>
    invoke<number[]>('list_media_albums', { mediaId }),
  getMemoriesOverview: (seedSalt?: number | null) =>
    invoke<BackendMemoriesOverview>('get_memories_overview', {
      seedSalt: seedSalt ?? null,
    }),
  getMemoryMediaItems: (mediaIds: number[]) =>
    invoke<BackendMediaItem[]>('get_memory_media_items', { mediaIds }),
  getMemoriesSettings: () => invoke<MemoriesSettings>('get_memories_settings'),
  setMemoriesEnabled: (enabled: boolean) =>
    invoke<MemoriesSettings>('set_memories_enabled', { enabled }),
  markMemoriesSeen: (dateKey: string) =>
    invoke<MemoriesSettings>('mark_memories_seen', { dateKey }),
  assignFaceToPerson: (params: {
    faceId: number
    targetPersonId?: number | null
    newName?: string | null
  }) =>
    invoke<number>('assign_face_to_person', {
      faceId: params.faceId,
      targetPersonId: params.targetPersonId ?? null,
      newName: params.newName ?? null,
    }),
  unassignFace: (faceId: number) => invoke<number>('unassign_face', { faceId }),
  ignoreFace: (faceId: number, ignored: boolean) =>
    invoke<void>('ignore_face', { faceId, ignored }),
  queryMediaByPersons: (params: {
    personIds: number[]
    mode: PersonFilterMode
    sortBy?: SortOption
    limit?: number
    offset?: number
  }) =>
    invoke<BackendPersonMediaQueryResult>('query_media_by_persons', {
      personIds: params.personIds,
      mode: params.mode,
      sortBy: params.sortBy ?? 'date-desc',
      limit: params.limit ?? 5000,
      offset: params.offset ?? 0,
    }),
  countMediaByPersons: (personIds: number[], mode: PersonFilterMode) =>
    invoke<number>('count_media_by_persons', { personIds, mode }),
  scanSingleMediaFace: (mediaId: number) =>
    invoke<BackendSingleMediaFaceScanResult>('scan_single_media_face', { mediaId }),
  previewBatchExport: (
    mediaIds: number[],
    targetDir?: string | null,
    exportStructure?: ExportStructure,
  ) =>
    invoke<BatchExportPreview>('preview_batch_export', {
      mediaIds,
      targetDir: targetDir ?? null,
      exportStructure: exportStructure ?? null,
    }),
  startBatchExport: (params: {
    mediaIds: number[]
    targetDir: string
    applyCropRecipes: boolean
    conflictMode: 'skip' | 'rename'
    exportStructure?: ExportStructure
  }) =>
    invoke<void>('start_batch_export', {
      mediaIds: params.mediaIds,
      targetDir: params.targetDir,
      applyCropRecipes: params.applyCropRecipes,
      conflictMode: params.conflictMode,
      exportStructure: params.exportStructure ?? null,
    }),
  cancelBatchExport: () => invoke<void>('cancel_batch_export'),
  openExportFolder: (path: string) => invoke<void>('open_export_folder', { path }),
  onBatchExportProgress: (handler: (payload: BatchExportProgress) => void): Promise<UnlistenFn> =>
    listen<BatchExportProgress>('bicasa://batch-export-progress', (ev) => handler(ev.payload)),
  // Phase 3C: Custom External Locale Packs
  listCustomLocales: (): Promise<BackendCustomLocalePack[]> =>
    isTauriRuntime() ? invoke<BackendCustomLocalePack[]>('list_custom_locales') : Promise.resolve([]),
  importCustomLocale: (sourcePath: string): Promise<BackendCustomLocalePack> =>
    isTauriRuntime()
      ? invoke<BackendCustomLocalePack>('import_custom_locale', { sourcePath })
      : Promise.reject(new Error('ERR_LOCALE_IO: Desktop runtime required')),
  deleteCustomLocale: (code: string): Promise<void> =>
    isTauriRuntime()
      ? invoke<void>('delete_custom_locale', { code })
      : Promise.reject(new Error('ERR_LOCALE_IO: Desktop runtime required')),
  exportLocaleTemplate: (destPath: string, contentJson: string): Promise<void> =>
    isTauriRuntime()
      ? invoke<void>('export_locale_template', { destPath, contentJson })
      : Promise.resolve(),
  openLocalesDir: (): Promise<void> =>
    isTauriRuntime()
      ? invoke<void>('open_locales_dir')
      : Promise.resolve(),
}

export type { CustomLocalePack }
