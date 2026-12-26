import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog'
import type { CropRecipe, ExifInfo, FolderNode, LibraryRoot, MediaItem, SortOption } from '@/types/bicasa'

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
}

export interface FolderCount {
  folderId: number
  directMediaCount: number
  subtreeMediaCount: number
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

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function bicasaThumbUrl(
  mediaId: number,
  mtime: number,
  size = 384,
  priority?: number,
): string {
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
  const base = isWindows ? 'http://bicasa.localhost' : 'bicasa://localhost'
  const p = priority !== undefined ? `&p=${priority}` : ''
  return `${base}/thumb/${mediaId}?size=${size}${p}&v=${mtime}`
}

export function bicasaMediaUrl(mediaId: number, mtime: number): string {
  const isWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent)
  const base = isWindows ? 'http://bicasa.localhost' : 'bicasa://localhost'
  return `${base}/media/${mediaId}?v=${mtime}`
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
      faces: [],
      thumbUrl: bicasaThumbUrl(m.id, m.mtime, 384),
      fullUrl: bicasaMediaUrl(m.id, m.mtime),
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

export async function saveFileDialog(defaultFilename: string): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const ext = defaultFilename.includes('.')
    ? defaultFilename.split('.').pop()?.toLowerCase()
    : undefined
  const picked = await saveDialog({
    title: '另存原檔副本',
    defaultPath: defaultFilename,
    filters: ext ? [{ name: `${ext.toUpperCase()} 原檔`, extensions: [ext] }] : undefined,
  })
  return typeof picked === 'string' ? picked : null
}

export const backend = {
  getLibraryRoots: () => invoke<BackendLibraryRoot[]>('get_library_roots'),
  getLibraryStats: () => invoke<LibraryStats>('get_library_stats'),
  addLibraryRoot: (path: string) => invoke<BackendLibraryRoot>('add_library_root', { path }),
  removeLibraryRoot: (rootId: number) => invoke<void>('remove_library_root', { rootId }),
  getFolderChildren: (folderId: number | null, forceRefresh = false) =>
    invoke<BackendFolder[]>('get_folder_children', { folderId, forceRefresh }),
  getAllFolderCounts: () => invoke<FolderCount[]>('get_all_folder_counts'),
  refreshFolder: (folderId: number) => invoke<RefreshFolderResult>('refresh_folder', { folderId }),
  getMediaList: (params: {
    scope: 'all' | 'favorites' | 'folder'
    folderId?: number | null
    includeSubfolders?: boolean
    sortBy?: SortOption
    limit?: number
  }) => invoke<BackendMediaItem[]>('get_media_list', params),
  startIndexRoot: (rootId: number) => invoke<void>('start_index_root', { rootId }),
  cancelIndexRoot: () => invoke<void>('cancel_index_root'),
  scanFolderSubtree: (folderId: number, maxFolders = 40) =>
    invoke<void>('scan_folder_subtree', { folderId, maxFolders }),
  cancelFolderSubtreeScan: () => invoke<void>('cancel_folder_subtree_scan'),
  toggleFavorite: (mediaId: number) => invoke<boolean>('toggle_favorite', { mediaId }),
  saveEditRecipe: (mediaId: number, stepsJson: string) =>
    invoke<void>('save_edit_recipe', { mediaId, stepsJson }),
  resetEditRecipe: (mediaId: number) => invoke<void>('reset_edit_recipe', { mediaId }),
  searchMedia: (query: string, limit = 40) =>
    invoke<BackendMediaItem[]>('search_media', { query, limit }),
  getCacheSettings: () => invoke<CacheSettings>('get_cache_settings'),
  setCacheDir: (path: string | null) => invoke<CacheSettings>('set_cache_dir', { path }),
  setCacheLimitGb: (limitGb: number) => invoke<CacheSettings>('set_cache_limit_gb', { limitGb }),
  clearCache: () => invoke<number>('clear_cache'),
  saveOriginalCopy: (mediaId: number, destPath: string) =>
    invoke<void>('save_original_copy', { mediaId, destPath }),
  copyImageToClipboard: (mediaId: number) =>
    invoke<void>('copy_image_to_clipboard', { mediaId }),
  startFileDrag: (mediaId: number) => invoke<void>('start_file_drag', { mediaId }),
  revealInExplorer: (path: string) => invoke<void>('reveal_in_explorer', { path }),
  onScanProgress: (handler: (payload: ScanProgressPayload) => void): Promise<UnlistenFn> =>
    listen<ScanProgressPayload>('scan-progress', (ev) => handler(ev.payload)),
  onSubtreeUpdated: (handler: (payload: SubtreeUpdatedPayload) => void): Promise<UnlistenFn> =>
    listen<SubtreeUpdatedPayload>('folder-subtree-updated', (ev) => handler(ev.payload)),
}
