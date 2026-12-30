import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  ActiveView,
  AiModelProfile,
  AiProviderStatus,
  BatchExportProgress,
  ClusterStrictness,
  CropRecipe,
  CustomLocalePack,
  FaceScanCounts,
  FaceScanProgress,
  FolderNode,
  FolderTrailStep,
  HardwareMode,
  LibraryRoot,
  LibraryRootStatus,
  MediaItem,
  ModelDownloadProgress,
  Person,
  PersonFilterMode,
  PersonReturnContext,
  PluginManifest,
  SettingsTab,
  SortOption,
  StorageOverview,
  ToastMessage,
} from '@/types/bicasa'
import { applyTheme, getLocalizedThemeName, type ThemeId } from '@/lib/themes'
import {
  ENGLISH_TEMPLATE_JSON,
  computeLocaleCoverage,
  getHtmlLang,
  getLocaleDisplayName,
  isBuiltInLocale,
  setI18nCustomLocales,
  setI18nLocalePref,
  t,
} from '@/i18n'
import {
  localizeBackendError,
  localizePersonName,
  localizePlugin,
} from '@/i18n/localizeBackend'
import {
  backend,
  bicasaFaceUrl,
  isTauriRuntime,
  mapFolderToUi,
  mapMediaToUi,
  mapPersonToUi,
  mapRootToUi,
  saveFileDialog,
  withUrlParam,
  type BackendFolder,
  type GentleIndexStatusPayload,
  type ScanProgressPayload,
} from '@/lib/backend'

export const MAX_MEDIA_LOAD_LIMIT = 20000

export interface PendingRenameMerge {
  sourcePersonId: string
  targetPersonId: string
  proposedName: string
}

let unlistenScanProgress: (() => void) | null = null
let unlistenSubtreeUpdated: (() => void) | null = null
let unlistenGentleIndex: (() => void) | null = null
let unlistenCachePruned: (() => void) | null = null
let unlistenModelDownload: (() => void) | null = null
let unlistenFaceScan: (() => void) | null = null
let unlistenBatchExport: (() => void) | null = null
let initAppSeq = 0
let initAppInFlight: Promise<void> | null = null
let lastGentleRefreshAt = 0
let trailRequestSeq = 0
let mediaLoadSeq = 0

interface BicasaState {
  // Runtime mode
  backendMode: 'mock' | 'tauri'
  appVersion: string
  isInitializing: boolean
  isLoadingMedia: boolean
  scanProgress: ScanProgressPayload | null
  autoScanningFolderId: string | null
  globalTotalMedia: number
  globalFavoriteCount: number
  unscannedFolderCount: number
  gentleBgIndex: boolean
  gentleIndexStatus: GentleIndexStatusPayload | null
  mediaLoadLimit: number

  // Persisted UI layout preferences
  leftSidebarOpen: boolean
  leftSidebarWidth: number
  rightInspectorOpen: boolean
  rightInspectorWidth: number
  gridColumns: number
  showFilenames: boolean
  sortBy: SortOption
  themeId: ThemeId
  localePref: string
  customLocales: CustomLocalePack[]
  hardwareMode: HardwareMode
  cpuThreadLimit: number
  pauseAiOnBrowse: boolean
  cacheLimitGb: number

  // Real cache settings (populated in Tauri mode)
  cacheDir: string
  defaultCacheDir: string
  isCustomCacheDir: boolean
  cacheFileCount: number
  cacheTotalBytes: number

  // Phase 3A/3B AI & Storage state
  aiStatus: AiProviderStatus | null
  aiModels: AiModelProfile[]
  modelDownload: ModelDownloadProgress | null
  faceScanProgress: FaceScanProgress | null
  faceScanCounts: FaceScanCounts | null
  storageOverview: StorageOverview | null
  clusterStrictness: ClusterStrictness
  isReclustering: boolean
  isScanningSingleFace: boolean

  // Transient view & navigation state
  activeView: ActiveView
  activeFolderId: string
  activePersonId: string | null
  selectedPersonIds: string[]
  personFilterMode: PersonFilterMode
  personFilterIds: string[]
  personFilterTotalCount: number
  personReturnStack: PersonReturnContext[]
  batchExportOpen: boolean
  batchExportTitle: string
  batchExportMediaIds: string[]
  batchExportProgress: BatchExportProgress | null
  pendingRenameMerge: PendingRenameMerge | null
  expandedFolders: string[]
  lazyLoadedFolders: string[]
  refreshingFolderId: string | null
  selectedMediaId: string | null
  selectedPhotoFolderTrail: FolderTrailStep[]
  treeRevealNonce: number
  userSelectedInView: boolean
  lightboxMediaId: string | null
  isCropMode: boolean
  inspectorWasOpenBeforeCrop: boolean
  showFaceOverlay: boolean
  savedGridScrollOffset: number
  savedPeopleScrollOffset: number
  aiScanPaused: boolean
  aiScanProgress: number
  showHiddenPersons: boolean

  // Modals
  searchOpen: boolean
  settingsOpen: boolean
  settingsTab: SettingsTab

  // Data
  libraryRoots: LibraryRoot[]
  libraryRootStatuses: Record<string, LibraryRootStatus>
  isCheckingRoots: boolean
  folders: Record<string, FolderNode>
  mediaItems: MediaItem[]
  persons: Person[]
  editRecipes: Record<string, CropRecipe>
  plugins: PluginManifest[]
  toasts: ToastMessage[]

  // Init & backend loaders
  initApp: () => Promise<void>
  reloadMediaForCurrentView: () => Promise<void>
  refreshLibraryStats: () => Promise<void>
  refreshFolderCounts: () => Promise<void>
  refreshCacheStats: () => Promise<void>
  refreshAiState: () => Promise<void>
  refreshStorageOverview: () => Promise<void>
  loadFacesForMedia: (mediaId: string) => Promise<void>
  scanSingleMediaFace: (mediaId: string, silentIfNoFaces?: boolean) => Promise<boolean>
  refreshPersons: () => Promise<void>
  ensurePersonsClustered: () => Promise<void>
  setClusterStrictness: (strictness: ClusterStrictness) => Promise<void>
  reclusterFaces: (strictness?: ClusterStrictness) => Promise<void>
  updateAiSettings: (params: {
    hardwareMode: HardwareMode
    cpuThreadLimit: number
    pauseOnBrowse: boolean
  }) => Promise<void>
  downloadAiModel: (profileId: string) => Promise<void>
  cancelAiModelDownload: () => Promise<void>
  importAiModel: (params: {
    profileId: string
    zipPath?: string | null
    detPath?: string | null
    recPath?: string | null
  }) => Promise<boolean>
  removeAiModel: (profileId: string, clearFaceData: boolean) => Promise<void>
  switchAiModel: (targetProfileId: string, confirmClearData: boolean) => Promise<void>
  startFaceScan: (scope: 'folder' | 'all', folderId?: string | null) => Promise<void>
  pauseFaceScan: () => Promise<void>
  resumeFaceScan: () => Promise<void>
  cancelFaceScan: () => Promise<void>
  resetFaceData: (scope: 'all' | 'errors_only') => Promise<void>

  // Layout actions
  toggleLeftSidebar: () => void
  setLeftSidebarWidth: (w: number) => void
  toggleRightInspector: () => void
  setRightInspectorOpen: (open: boolean) => void
  setRightInspectorWidth: (w: number) => void
  setGridColumns: (cols: number) => void
  toggleShowFilenames: () => void
  setSortBy: (sort: SortOption) => void
  setThemeId: (themeId: ThemeId) => void
  setLocalePref: (pref: string) => void
  refreshCustomLocales: (showToast?: boolean) => Promise<void>
  importCustomLocale: (sourcePath: string) => Promise<boolean>
  deleteCustomLocale: (code: string) => Promise<void>
  exportLocaleTemplate: (destPath?: string | null) => Promise<void>
  openLocalesDir: () => Promise<void>

  // Navigation actions
  navigateToAll: () => void
  navigateToFavorites: () => void
  navigateToPeople: () => void
  navigateToFolder: (folderId: string) => void
  navigateToPersonDetail: (personId: string) => void
  navigateToPeopleFilter: (personIds: string[], mode: PersonFilterMode) => void
  navigateBackFromPersonView: () => void
  toggleSelectPersonId: (personId: string) => void
  clearSelectedPersonIds: () => void
  setPersonFilterMode: (mode: PersonFilterMode) => void
  openBatchExport: (title: string, mediaIds: string[]) => void
  closeBatchExport: () => void
  cancelBatchExport: () => Promise<void>
  toggleFolderExpanded: (folderId: string) => void
  refreshFolder: (folderId: string) => void
  startIndexRoot: (rootId: string) => void
  cancelIndexRoot: () => void
  scanFolderSubtreeNow: (folderId: string) => void
  setGentleBgIndex: (enabled: boolean) => Promise<void>
  loadAllMediaInView: (knownTotal?: number) => Promise<void>

  // Viewer & Editor actions
  setSelectedMediaId: (id: string | null) => void
  syncSelectedPhotoFolderTrail: (mediaId: string | null) => void
  revealMediaFolderInTree: (mediaId: string) => Promise<void>
  openLightbox: (mediaId: string) => void
  openMediaFromSearch: (item: MediaItem, recipe?: CropRecipe) => void
  closeLightbox: () => void
  stepLightbox: (delta: number, visibleIds: string[]) => void
  enterCropMode: () => void
  exitCropMode: () => void
  toggleFaceOverlay: () => void
  setSavedGridScrollOffset: (offset: number) => void
  setSavedPeopleScrollOffset: (offset: number) => void

  // Media mutations
  toggleFavorite: (mediaId: string) => void
  saveCropRecipe: (mediaId: string, recipe: CropRecipe) => Promise<void>
  resetCropRecipe: (mediaId: string) => Promise<void>

  // People mutations
  renamePerson: (
    personId: string,
    newName: string,
    options?: { allowDuplicate?: boolean; preferredTargetId?: string },
  ) => void
  clearPendingRenameMerge: () => void
  confirmPendingRenameMerge: () => void
  keepPendingRenameDuplicate: () => void
  mergePersons: (sourceId: string, targetId: string) => void
  toggleHidePerson: (personId: string) => void
  setShowHiddenPersons: (show: boolean) => void
  setPersonCoverFace: (personId: string, faceId: string) => Promise<void>
  assignFaceToPerson: (
    mediaId: string,
    faceId: string,
    targetPersonIdOrName: { personId?: string; newName?: string },
  ) => Promise<void>
  unassignFace: (mediaId: string, faceId: string) => Promise<void>
  ignoreFace: (mediaId: string, faceId: string) => Promise<void>

  // Plugins & settings
  togglePlugin: (pluginId: string) => void
  recheckPlugins: () => Promise<void>
  setPluginExecutable: (pluginId: string, executablePath: string | null) => Promise<void>
  installPluginMock: (pluginId: string) => void
  setHardwareMode: (mode: HardwareMode) => void
  setCpuThreadLimit: (limit: number) => void
  setPauseAiOnBrowse: (enabled: boolean) => void
  toggleAiScanPaused: () => void
  setCacheLimitGb: (gb: number) => void
  commitCacheLimitGb: (gb: number) => Promise<void>
  setStorageDirPath: (path: string | null, migrateExisting?: boolean) => Promise<boolean>
  clearCacheNow: () => Promise<void>
  addLibraryRoot: (path: string) => Promise<LibraryRoot | null>
  removeLibraryRoot: (rootId: string) => Promise<void>
  recheckLibraryRoots: (options?: { silent?: boolean }) => Promise<void>
  relocateLibraryRoot: (rootId: string, newPath: string) => Promise<boolean>
  relocateFolder: (folderId: string, newPath: string) => Promise<boolean>
  openFolderInExplorer: (folderId: string) => Promise<void>
  batchRemoveMediaFromPerson: (personId: string, mediaIds: string[]) => Promise<boolean>
  saveOriginalCopy: (mediaId: string) => Promise<void>
  copyImageToClipboard: (mediaId: string) => Promise<void>
  openWithExternalApp: (path: string) => void
  revealInExplorer: (path: string) => void

  // Modals & Toasts
  setSearchOpen: (open: boolean) => void
  openSettings: (tab?: SettingsTab) => void
  setSettingsOpen: (open: boolean) => void
  setSettingsTab: (tab: SettingsTab) => void
  pushToast: (message: string, tone?: ToastMessage['tone']) => void
  dismissToast: (id: string) => void
}

function getAllDescendantFolderIds(folders: Record<string, FolderNode>, rootId: string): string[] {
  const result: string[] = [rootId]
  const queue = [rootId]
  while (queue.length > 0) {
    const id = queue.shift()!
    const node = folders[id]
    if (!node) continue
    for (const childId of node.childrenIds) {
      result.push(childId)
      queue.push(childId)
    }
  }
  return result
}

function normalizeWinRootPath(raw: string): string {
  const trimmed = raw.trim().replace(/\//g, '\\')
  if (/^[A-Za-z]:\\$/.test(trimmed)) return trimmed
  return trimmed.replace(/\\+$/, '')
}

function remapWindowsPathPrefix(oldRoot: string, newRoot: string, target: string): string | null {
  const oldNorm = normalizeWinRootPath(oldRoot)
  const newNorm = normalizeWinRootPath(newRoot)
  const targetNorm = normalizeWinRootPath(target)
  if (!oldNorm || !newNorm || !targetNorm) return null
  if (!targetNorm.toLowerCase().startsWith(oldNorm.toLowerCase())) return null
  const rest = targetNorm.slice(oldNorm.length)
  if (rest.length === 0) return newNorm
  if (!oldNorm.endsWith('\\') && !rest.startsWith('\\')) return null
  const rel = rest.replace(/^\\+/, '')
  if (!rel) return newNorm
  return newNorm.endsWith('\\') ? `${newNorm}${rel}` : `${newNorm}\\${rel}`
}

function removeFolderSubtreeFromMaps(
  folders: Record<string, FolderNode>,
  expandedFolders: string[],
  lazyLoadedFolders: string[],
  targetId: string,
): {
  folders: Record<string, FolderNode>
  expandedFolders: string[]
  lazyLoadedFolders: string[]
  removedIds: Set<string>
} {
  const removedIds = new Set<string>()
  const queue = [targetId]
  while (queue.length > 0) {
    const id = queue.shift()!
    if (removedIds.has(id)) continue
    removedIds.add(id)
    const node = folders[id]
    if (node) {
      for (const cid of node.childrenIds) {
        queue.push(cid)
      }
    }
  }

  const nextFolders: Record<string, FolderNode> = {}
  for (const [id, node] of Object.entries(folders)) {
    if (removedIds.has(id)) continue
    const nextChildren = node.childrenIds.filter((cid) => !removedIds.has(cid))
    if (nextChildren.length !== node.childrenIds.length) {
      nextFolders[id] = {
        ...node,
        childrenIds: nextChildren,
        hasSubfolders: nextChildren.length > 0,
      }
    } else {
      nextFolders[id] = node
    }
  }

  return {
    folders: nextFolders,
    expandedFolders: expandedFolders.filter((id) => !removedIds.has(id)),
    lazyLoadedFolders: lazyLoadedFolders.filter((id) => !removedIds.has(id)),
    removedIds,
  }
}

function mergeBackendFolders(
  existing: Record<string, FolderNode>,
  parentId: string | null,
  children: BackendFolder[],
): Record<string, FolderNode> {
  const next = { ...existing }
  const childIds: string[] = []
  for (const child of children) {
    const cid = String(child.id)
    childIds.push(cid)
    next[cid] = mapFolderToUi(child, existing[cid]?.childrenIds ?? [])
  }
  if (parentId && next[parentId]) {
    next[parentId] = {
      ...next[parentId],
      childrenIds: childIds,
      hasSubfolders: childIds.length > 0,
    }
  }
  return next
}

function compareFilenames(a: string, b: string): number {
  const lang = getHtmlLang()
  try {
    return a.localeCompare(b, lang)
  } catch {
    return a.localeCompare(b)
  }
}

export function sortMediaItems(list: MediaItem[], sortBy: SortOption): MediaItem[] {
  const sorted = [...list]
  switch (sortBy) {
    case 'date-desc':
      sorted.sort(
        (a, b) =>
          b.takenAt.localeCompare(a.takenAt) ||
          compareFilenames(a.filename, b.filename),
      )
      break
    case 'date-asc':
      sorted.sort(
        (a, b) =>
          a.takenAt.localeCompare(b.takenAt) ||
          compareFilenames(a.filename, b.filename),
      )
      break
    case 'name-asc':
      sorted.sort((a, b) => compareFilenames(a.filename, b.filename))
      break
    case 'size-desc':
      sorted.sort(
        (a, b) =>
          b.sizeBytes - a.sizeBytes ||
          compareFilenames(a.filename, b.filename),
      )
      break
  }
  return sorted
}

export function getVisibleMediaItems(state: {
  backendMode: 'mock' | 'tauri'
  mediaItems: MediaItem[]
  folders: Record<string, FolderNode>
  activeView: ActiveView
  activeFolderId: string
  activePersonId: string | null
  personFilterIds?: string[]
  personFilterMode?: PersonFilterMode
  sortBy: SortOption
}): MediaItem[] {
  let list = state.mediaItems

  // In Tauri mode, backend queries already filter by active view & sort order!
  if (state.backendMode === 'mock') {
    if (state.activeView === 'favorites') {
      list = list.filter((m) => m.isFavorite)
    } else if (state.activeView === 'folder') {
      const ids = new Set(getAllDescendantFolderIds(state.folders, state.activeFolderId))
      list = list.filter((m) => ids.has(m.folderId))
    } else if (state.activeView === 'person-detail' && state.activePersonId) {
      list = list.filter((m) => m.faces.some((f) => f.personId === state.activePersonId))
    } else if (
      state.activeView === 'people-filter' &&
      state.personFilterIds &&
      state.personFilterIds.length > 0
    ) {
      const req = state.personFilterIds
      const mode = state.personFilterMode ?? 'and'
      list = list.filter((m) => {
        const present = new Set(m.faces.map((f) => f.personId).filter(Boolean))
        return mode === 'and'
          ? req.every((pid) => present.has(pid))
          : req.some((pid) => present.has(pid))
      })
    }
  }

  return sortMediaItems(list, state.sortBy)
}

const START_IN_TAURI = isTauriRuntime()

export const useBicasaStore = create<BicasaState>()(
  persist(
    (set, get) => ({
      backendMode: START_IN_TAURI ? 'tauri' : 'mock',
      appVersion: '',
      isInitializing: START_IN_TAURI,
      isLoadingMedia: false,
      scanProgress: null,
      autoScanningFolderId: null,
      globalTotalMedia: 0,
      globalFavoriteCount: 0,
      unscannedFolderCount: 0,
      gentleBgIndex: true,
      gentleIndexStatus: null,
      mediaLoadLimit: 5000,

      leftSidebarOpen: true,
      leftSidebarWidth: 240,
      rightInspectorOpen: false,
      rightInspectorWidth: 280,
      gridColumns: 5,
      showFilenames: false,
      sortBy: 'date-desc',
      themeId: 'warm-slate',
      localePref: 'auto',
      customLocales: [],
      hardwareMode: 'directml',
      cpuThreadLimit: 4,
      pauseAiOnBrowse: true,
      cacheLimitGb: 8,

      cacheDir: '%LOCALAPPDATA%\\Bicasa\\cache',
      defaultCacheDir: '%LOCALAPPDATA%\\Bicasa\\cache',
      isCustomCacheDir: false,
      cacheFileCount: 0,
      cacheTotalBytes: 0,

      aiStatus: null,
      aiModels: [],
      modelDownload: null,
      faceScanProgress: null,
      faceScanCounts: null,
      storageOverview: null,
      clusterStrictness: 'balanced',
      isReclustering: false,
      isScanningSingleFace: false,

      activeView: 'all',
      activeFolderId: '',
      activePersonId: null,
      selectedPersonIds: [],
      personFilterMode: 'and',
      personFilterIds: [],
      personFilterTotalCount: 0,
      personReturnStack: [],
      batchExportOpen: false,
      batchExportTitle: '',
      batchExportMediaIds: [],
      batchExportProgress: null,
      pendingRenameMerge: null,
      expandedFolders: [],
      lazyLoadedFolders: [],
      refreshingFolderId: null,
      selectedMediaId: null,
      selectedPhotoFolderTrail: [],
      treeRevealNonce: 0,
      userSelectedInView: false,
      lightboxMediaId: null,
      isCropMode: false,
      inspectorWasOpenBeforeCrop: false,
      showFaceOverlay: false,
      savedGridScrollOffset: 0,
      savedPeopleScrollOffset: 0,
      aiScanPaused: false,
      aiScanProgress: 74,
      showHiddenPersons: false,

      searchOpen: false,
      settingsOpen: false,
      settingsTab: 'general',

      libraryRoots: [],
      libraryRootStatuses: {},
      isCheckingRoots: false,
      folders: {},
      mediaItems: [],
      persons: [],
      editRecipes: {},
      plugins: [],
      toasts: [],

      initApp: async () => {
        if (!isTauriRuntime()) {
          if (import.meta.env.DEV && get().mediaItems.length === 0) {
            const mock = await import('@/mocks/mockData')
            const newestId =
              [...mock.INITIAL_MEDIA_ITEMS].sort((a, b) =>
                b.takenAt.localeCompare(a.takenAt),
              )[0]?.id ?? null
            set({
              activeFolderId: 'folder-root',
              expandedFolders: ['folder-root', 'folder-2026'],
              lazyLoadedFolders: ['folder-root', 'folder-2026'],
              selectedMediaId: newestId,
              libraryRoots: mock.INITIAL_LIBRARY_ROOTS,
              folders: mock.INITIAL_FOLDERS,
              mediaItems: mock.INITIAL_MEDIA_ITEMS,
              persons: mock.INITIAL_PERSONS,
              editRecipes: mock.INITIAL_EDIT_RECIPES,
              plugins: mock.INITIAL_PLUGINS,
            })
          }
          return
        }
        if (initAppInFlight) return initAppInFlight

        const seq = ++initAppSeq
        const registerListener = async (
          promise: Promise<() => void>,
          getPrev: () => (() => void) | null,
          assign: (fn: (() => void) | null) => void,
        ) => {
          const fn = await promise
          if (seq !== initAppSeq) {
            fn()
            return
          }
          const prev = getPrev()
          if (prev) prev()
          assign(fn)
        }

        const task = (async () => {
          set({ isInitializing: true, backendMode: 'tauri' })

          try {
            await registerListener(
              backend.onCachePruned(() => {
                void get().refreshCacheStats()
              }),
              () => unlistenCachePruned,
              (fn) => {
                unlistenCachePruned = fn
              },
            )
            await registerListener(
              backend.onModelDownloadProgress(async (payload) => {
                if (payload.stage === 'done') {
                  set({ modelDownload: payload })
                  get().pushToast(t('toast.modelDownloadDone', { id: payload.profileId }), 'success')
                  await Promise.all([
                    get().refreshAiState(),
                    get().refreshStorageOverview(),
                    backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
                  ])
                  set((s) => (s.modelDownload?.stage === 'done' ? { modelDownload: null } : s))
                } else if (payload.stage === 'error') {
                  set({ modelDownload: null })
                  get().pushToast(
                    t('toast.modelDownloadFailed', {
                      error: payload.error ? localizeBackendError(payload.error) : t('common.unknownError'),
                    }),
                    'error',
                  )
                } else if (payload.stage === 'cancelled') {
                  set({ modelDownload: null })
                  get().pushToast(t('toast.modelDownloadCancelled', { id: payload.profileId }), 'info')
                } else {
                  set({ modelDownload: payload })
                }
              }),
              () => unlistenModelDownload,
              (fn) => {
                unlistenModelDownload = fn
              },
            )
            await registerListener(
              backend.onBatchExportProgress((payload) => {
                set({ batchExportProgress: payload })
                if (payload.done) {
                  if (payload.cancelled) {
                    get().pushToast(
                      t('toast.batchExportCancelled', {
                        exported: payload.exported,
                        skipped: payload.skipped,
                      }),
                      'info',
                    )
                  } else if (payload.failed > 0) {
                    get().pushToast(
                      t('toast.batchExportPartial', {
                        exported: payload.exported,
                        skipped: payload.skipped,
                        failed: payload.failed,
                      }),
                      'error',
                    )
                  } else {
                    get().pushToast(
                      payload.skipped > 0
                        ? t('toast.batchExportDoneWithSkip', {
                            exported: payload.exported,
                            skipped: payload.skipped,
                          })
                        : t('toast.batchExportDone', { exported: payload.exported }),
                      'success',
                    )
                  }
                }
              }),
              () => unlistenBatchExport,
              (fn) => {
                unlistenBatchExport = fn
              },
            )
            await registerListener(
              backend.onFaceScanProgress((payload) => {
                if (!payload.running) {
                  set({ faceScanProgress: null })
                  if (payload.error) {
                    get().pushToast(
                      t('toast.faceScanAborted', { error: localizeBackendError(payload.error) }),
                      'error',
                    )
                  } else if (payload.total > 0) {
                    get().pushToast(
                      t('toast.faceScanDone', {
                        processed: payload.processed,
                        total: payload.total,
                        faces: payload.facesFound,
                      }),
                      'success',
                    )
                  }
                  void get().refreshAiState()
                  void get().refreshStorageOverview()
                  const activeId = get().lightboxMediaId ?? get().selectedMediaId
                  if (activeId) {
                    void get().loadFacesForMedia(activeId)
                  }
                } else {
                  set({ faceScanProgress: payload })
                  if (payload.processed === 1 || payload.processed % 5 === 0) {
                    void backend
                      .getFaceScanStatus()
                      .then((counts) => set({ faceScanCounts: counts }))
                      .catch(() => {})
                  }
                  if (payload.facesFound > 0) {
                    const activeId = get().lightboxMediaId
                    if (activeId) {
                      void get().loadFacesForMedia(activeId)
                    }
                  }
                }
              }),
              () => unlistenFaceScan,
              (fn) => {
                unlistenFaceScan = fn
              },
            )
            await registerListener(
              backend.onGentleIndexStatus(async (payload) => {
                set({ gentleIndexStatus: payload })
                const now = Date.now()
                const shouldRefresh =
                  payload.remainingUnscanned === 0 ||
                  payload.mediaAdded > 0 ||
                  now - lastGentleRefreshAt > 1200
                if (shouldRefresh) {
                  lastGentleRefreshAt = now
                  void get().refreshFolderCounts()
                  void get().refreshLibraryStats()
                  if (payload.mediaAdded > 0) {
                    const cur = get()
                    if (cur.activeView === 'all' || cur.activeView === 'folder') {
                      await get().reloadMediaForCurrentView()
                    }
                  }
                }
              }),
              () => unlistenGentleIndex,
              (fn) => {
                unlistenGentleIndex = fn
              },
            )
            await registerListener(
              backend.onSubtreeUpdated(async (payload) => {
                const fidStr = String(payload.folderId)
                const cur = get()
                if (cur.activeView === 'folder' && cur.activeFolderId === fidStr) {
                  if (payload.mediaAdded > 0 || payload.done) {
                    await get().reloadMediaForCurrentView()
                  }
                  try {
                    const updatedChildren = await backend.getFolderChildren(payload.folderId, false)
                    set((s) => ({
                      folders: mergeBackendFolders(s.folders, fidStr, updatedChildren),
                    }))
                  } catch {
                    // ignore transient refresh errors
                  }
                }
                if (payload.mediaAdded > 0 || payload.done) {
                  void get().refreshFolderCounts()
                }
                if (payload.done) {
                  set((s) => ({
                    autoScanningFolderId: s.autoScanningFolderId === fidStr ? null : s.autoScanningFolderId,
                  }))
                  void get().refreshLibraryStats()
                }
              }),
              () => unlistenSubtreeUpdated,
              (fn) => {
                unlistenSubtreeUpdated = fn
              },
            )
            await registerListener(
              backend.onScanProgress(async (payload) => {
                if (payload.done) {
                  set({ scanProgress: null })
                  const rootIdStr = String(payload.rootId)
                  const [roots, rootFolders] = await Promise.all([
                    backend.getLibraryRoots(),
                    backend.getFolderChildren(null, false).catch(() => []),
                  ])
                  const mappedRoots = roots.map(mapRootToUi)
                  const prevState = get()
                  let nextFolders: Record<string, FolderNode> = { ...prevState.folders }
                  let nextExpanded = [...prevState.expandedFolders]
                  let nextLazy = [...prevState.lazyLoadedFolders]

                  for (const rf of rootFolders) {
                    const rfId = String(rf.id)
                    nextFolders[rfId] = mapFolderToUi(rf, nextFolders[rfId]?.childrenIds ?? [])
                  }

                  // BFS refresh expanded folders under the scanned root and prune deleted child subtrees
                  const targetRoot = mappedRoots.find((r) => r.id === rootIdStr)
                  const rootFolderId = targetRoot?.rootFolderId
                  const allPrunedIds = new Set<string>()
                  if (rootFolderId && nextFolders[rootFolderId]) {
                    const queue: string[] = [rootFolderId]
                    const visited = new Set<string>()
                    while (queue.length > 0) {
                      const fid = queue.shift()!
                      if (visited.has(fid) || !nextFolders[fid]) continue
                      visited.add(fid)
                      const fidNum = Number(fid)
                      if (Number.isNaN(fidNum)) continue
                      const oldChildrenIds = nextFolders[fid].childrenIds
                      const freshChildren = await backend.getFolderChildren(fidNum, false).catch(() => null)
                      if (!freshChildren) continue
                      const freshIdSet = new Set(freshChildren.map((c) => String(c.id)))
                      for (const oldCid of oldChildrenIds) {
                        if (!freshIdSet.has(oldCid) && nextFolders[oldCid]) {
                          const pruned = removeFolderSubtreeFromMaps(
                            nextFolders,
                            nextExpanded,
                            nextLazy,
                            oldCid,
                          )
                          nextFolders = pruned.folders
                          nextExpanded = pruned.expandedFolders
                          nextLazy = pruned.lazyLoadedFolders
                          for (const rid of pruned.removedIds) allPrunedIds.add(rid)
                        }
                      }
                      nextFolders = mergeBackendFolders(nextFolders, fid, freshChildren)
                      for (const child of freshChildren) {
                        const cid = String(child.id)
                        if (nextExpanded.includes(cid)) {
                          queue.push(cid)
                        }
                      }
                    }
                  }

                  const curActiveView = get().activeView
                  const curActiveFolderId = get().activeFolderId
                  const activeWasPruned =
                    curActiveView === 'folder' && allPrunedIds.has(curActiveFolderId)

                  set({
                    libraryRoots: mappedRoots,
                    folders: nextFolders,
                    expandedFolders: nextExpanded,
                    lazyLoadedFolders: nextLazy,
                    ...(activeWasPruned
                      ? {
                          activeView: rootFolderId ? 'folder' : 'all',
                          activeFolderId: rootFolderId ?? '',
                          lightboxMediaId: null,
                          isCropMode: false,
                          selectedMediaId: null,
                          selectedPhotoFolderTrail: [],
                        }
                      : {}),
                  })

                  if (payload.scannedFolders === 0 && !payload.cancelled) {
                    void get().recheckLibraryRoots({ silent: true })
                  }
                  await Promise.all([
                    get().refreshLibraryStats(),
                    get().refreshFolderCounts(),
                  ])
                  get().pushToast(
                    payload.cancelled
                      ? t('toast.scanCancelled', { count: payload.scannedFolders })
                      : t('toast.scanDone', {
                          folders: payload.scannedFolders,
                          media: payload.indexedMedia,
                        }),
                    'success',
                  )
                  await get().reloadMediaForCurrentView()
                } else {
                  set({ scanProgress: payload })
                }
              }),
              () => unlistenScanProgress,
              (fn) => {
                unlistenScanProgress = fn
              },
            )

            if (seq !== initAppSeq) return

            // Load custom external locales early so persisted custom language applies right on boot
            await get().refreshCustomLocales(false)

            const [runtimeInfo, rootsRaw, rootFoldersRaw, cache, realPlugins, gentleEnabled] =
              await Promise.all([
                backend.getRuntimeInfo().catch(() => null),
                backend.getLibraryRoots(),
                backend.getFolderChildren(null, false),
                backend.getCacheSettings(),
                backend.getPlugins(),
                backend.getGentleBgIndex(),
              ])

            let folderMap: Record<string, FolderNode> = {}
            const expanded: string[] = []
            const lazyLoaded: string[] = []
            for (const rf of rootFoldersRaw) {
              const rfId = String(rf.id)
              folderMap[rfId] = mapFolderToUi(rf, [])
              expanded.push(rfId)
              lazyLoaded.push(rfId)
              // Eagerly fetch 1st level children of each root so year folders appear immediately
              const firstChildren = await backend.getFolderChildren(rf.id, false).catch(() => [])
              folderMap = mergeBackendFolders(folderMap, rfId, firstChildren)
            }

            if (seq !== initAppSeq) return
            const firstRootFolderId = rootFoldersRaw[0] ? String(rootFoldersRaw[0].id) : ''

            set({
              appVersion: runtimeInfo?.appVersion ?? '',
              libraryRoots: rootsRaw.map(mapRootToUi),
              folders: folderMap,
              persons: [], // Real AI faces land in Phase 3
              expandedFolders: expanded,
              lazyLoadedFolders: lazyLoaded,
              activeView: firstRootFolderId ? 'folder' : 'all',
              activeFolderId: firstRootFolderId,
              cacheDir: cache.cacheDir,
              defaultCacheDir: cache.defaultCacheDir,
              isCustomCacheDir: cache.isCustom,
              cacheFileCount: cache.fileCount,
              cacheTotalBytes: cache.totalBytes,
              cacheLimitGb: cache.limitGb,
              plugins: realPlugins,
              gentleBgIndex: gentleEnabled,
              mediaItems: [],
              editRecipes: {},
              selectedMediaId: null,
              selectedPhotoFolderTrail: [],
              userSelectedInView: false,
            })

            await Promise.all([
              get().reloadMediaForCurrentView(),
              get().refreshLibraryStats(),
              get().refreshFolderCounts(),
              get().refreshAiState(),
              get().refreshStorageOverview(),
              get().ensurePersonsClustered(),
            ])
            // Non-blocking background availability probe for library roots (never stalls startup)
            void get().recheckLibraryRoots({ silent: true })
          } catch (err) {
            get().pushToast(t('toast.initFailed', { error: localizeBackendError(err) }), 'error')
          } finally {
            set({ isInitializing: false })
            if (seq === initAppSeq) {
              initAppInFlight = null
            }
          }
        })()

        initAppInFlight = task
        return task
      },

      reloadMediaForCurrentView: async () => {
        const state = get()
        if (state.backendMode !== 'tauri') return
        if (state.activeView === 'people') return

        const seq = ++mediaLoadSeq
        set({ isLoadingMedia: true })
        try {
          let rawList
          let totalOverride: number | null = null
          if (state.activeView === 'person-detail' && state.activePersonId) {
            const pidNum = Number(state.activePersonId)
            const res = await backend.queryMediaByPersons({
              personIds: [pidNum],
              mode: 'or',
              sortBy: state.sortBy,
              limit: state.mediaLoadLimit,
              offset: 0,
            })
            rawList = res.items
            totalOverride = res.totalCount
          } else if (state.activeView === 'people-filter' && state.personFilterIds.length > 0) {
            const res = await backend.queryMediaByPersons({
              personIds: state.personFilterIds.map(Number).filter((n) => !Number.isNaN(n)),
              mode: state.personFilterMode,
              sortBy: state.sortBy,
              limit: state.mediaLoadLimit,
              offset: 0,
            })
            rawList = res.items
            totalOverride = res.totalCount
          } else {
            const scope =
              state.activeView === 'favorites'
                ? 'favorites'
                : state.activeView === 'folder' && state.activeFolderId
                  ? 'folder'
                  : 'all'
            const folderIdNum =
              scope === 'folder' ? Number(state.activeFolderId) : undefined
            rawList = await backend.getMediaList({
              scope,
              folderId: folderIdNum ?? null,
              includeSubfolders: scope === 'folder',
              sortBy: state.sortBy,
              limit: state.mediaLoadLimit,
            })
          }

          // Discard stale responses when user switched folders/views before this call settled
          if (seq !== mediaLoadSeq) return

          const latest = get()
          const nextItems: MediaItem[] = []
          const nextRecipes: Record<string, CropRecipe> = { ...latest.editRecipes }
          for (const raw of rawList) {
            const { item, recipe } = mapMediaToUi(raw)
            nextItems.push(item)
            if (recipe) {
              nextRecipes[item.id] = recipe
            }
          }

          const sortedItems = sortMediaItems(nextItems, latest.sortBy)
          const prevLightboxIdx = latest.lightboxMediaId
            ? latest.mediaItems.findIndex((m) => m.id === latest.lightboxMediaId)
            : -1
          let nextLightboxMediaId: string | null = null
          if (latest.lightboxMediaId !== null) {
            if (sortedItems.some((m) => m.id === latest.lightboxMediaId)) {
              nextLightboxMediaId = latest.lightboxMediaId
            } else if (sortedItems.length > 0 && prevLightboxIdx >= 0) {
              nextLightboxMediaId =
                sortedItems[Math.min(prevLightboxIdx, sortedItems.length - 1)].id
            }
          }

          const keepSelection =
            latest.userSelectedInView &&
            latest.selectedMediaId &&
            sortedItems.some((m) => m.id === latest.selectedMediaId)
          const nextSelectedMediaId =
            nextLightboxMediaId ??
            (keepSelection ? latest.selectedMediaId : sortedItems[0]?.id ?? null)

          set({
            mediaItems: sortedItems,
            editRecipes: nextRecipes,
            personFilterTotalCount:
              totalOverride !== null ? totalOverride : latest.personFilterTotalCount,
            lightboxMediaId: nextLightboxMediaId,
            isCropMode: nextLightboxMediaId ? latest.isCropMode : false,
            selectedMediaId: nextSelectedMediaId,
          })

          if (latest.lightboxMediaId !== null && nextLightboxMediaId !== latest.lightboxMediaId) {
            get().syncSelectedPhotoFolderTrail(nextLightboxMediaId)
          }

          const targetFaceMediaId =
            nextLightboxMediaId ??
            ((latest.rightInspectorOpen || latest.showFaceOverlay) ? nextSelectedMediaId : null)
          if (targetFaceMediaId && sortedItems.some((m) => m.id === targetFaceMediaId)) {
            void get().loadFacesForMedia(targetFaceMediaId)
          }
        } catch (err) {
          if (seq === mediaLoadSeq) {
            get().pushToast(t('toast.loadMediaFailed', { error: localizeBackendError(err) }), 'error')
          }
        } finally {
          if (seq === mediaLoadSeq) {
            set({ isLoadingMedia: false })
          }
        }
      },

      refreshLibraryStats: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          const stats = await backend.getLibraryStats()
          set({
            globalTotalMedia: stats.totalMedia,
            globalFavoriteCount: stats.favoriteCount,
            unscannedFolderCount: stats.unscannedFolderCount,
          })
        } catch {
          // ignore transient stats error
        }
      },

      refreshFolderCounts: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          const counts = await backend.getAllFolderCounts()
          const byId = new Map(counts.map((c) => [String(c.folderId), c]))
          set((s) => {
            const nextFolders = { ...s.folders }
            for (const [id, node] of Object.entries(nextFolders)) {
              const hit = byId.get(id)
              if (hit) {
                nextFolders[id] = {
                  ...node,
                  directMediaCount: hit.directMediaCount,
                  subtreeMediaCount: hit.subtreeMediaCount,
                  unscannedSubtreeCount: hit.unscannedSubtreeCount,
                }
              }
            }
            return { folders: nextFolders }
          })
        } catch {
          // ignore transient count errors
        }
      },

      refreshCacheStats: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          const cache = await backend.getCacheSettings()
          set({
            cacheDir: cache.cacheDir,
            defaultCacheDir: cache.defaultCacheDir,
            isCustomCacheDir: cache.isCustom,
            cacheFileCount: cache.fileCount,
            cacheTotalBytes: cache.totalBytes,
            cacheLimitGb: cache.limitGb,
          })
        } catch {
          // ignore transient stats error
        }
      },

      refreshAiState: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          const [status, models, counts, strictness] = await Promise.all([
            backend.getAiRuntimeStatus(),
            backend.getAiModels(),
            backend.getFaceScanStatus(),
            backend.getClusterStrictness(),
          ])
          set({
            aiStatus: status,
            aiModels: models,
            faceScanCounts: counts,
            clusterStrictness: strictness,
            hardwareMode: status.configuredMode,
            cpuThreadLimit: status.cpuThreadLimit,
            pauseAiOnBrowse: status.pauseOnBrowse,
          })
        } catch {
          // ignore transient AI probe error
        }
      },

      refreshStorageOverview: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          const overview = await backend.getStorageOverview()
          set({
            storageOverview: overview,
            cacheDir: overview.thumbCache.cacheDir,
            defaultCacheDir: overview.thumbCache.defaultCacheDir,
            isCustomCacheDir: overview.thumbCache.isCustom,
            cacheFileCount: overview.thumbCache.fileCount,
            cacheTotalBytes: overview.thumbCache.totalBytes,
            cacheLimitGb: overview.thumbCache.limitGb,
          })
        } catch {
          // ignore transient overview error
        }
      },

      loadFacesForMedia: async (mediaId) => {
        if (get().backendMode !== 'tauri') return
        const idNum = Number(mediaId)
        if (Number.isNaN(idNum)) return
        try {
          const rawFaces = await backend.getMediaFaces(idNum)
          const mapped = rawFaces.map((f) => ({
            id: String(f.id),
            personId: f.personId != null ? String(f.personId) : null,
            personName: f.personName,
            personIsUnnamed: f.personIsUnnamed,
            bbox: f.bbox,
            confidence: f.confidence,
            thumbUrl: f.thumbPath ? bicasaFaceUrl(f.id) : undefined,
            modelProfile: f.modelProfile,
            isManual: f.isManual,
          }))
          set((s) => ({
            mediaItems: s.mediaItems.map((m) =>
              m.id === mediaId ? { ...m, faces: mapped } : m,
            ),
          }))
        } catch {
          // ignore transient face load error
        }
      },

      scanSingleMediaFace: async (mediaId, silentIfNoFaces = false) => {
        if (get().backendMode !== 'tauri') return false
        const idNum = Number(mediaId)
        if (Number.isNaN(idNum)) return false
        if (get().isScanningSingleFace) return false
        set({ isScanningSingleFace: true })
        try {
          const res = await backend.scanSingleMediaFace(idNum)
          const mapped = res.faces.map((f) => ({
            id: String(f.id),
            personId: f.personId != null ? String(f.personId) : null,
            personName: f.personName,
            personIsUnnamed: f.personIsUnnamed,
            bbox: f.bbox,
            confidence: f.confidence,
            thumbUrl: f.thumbPath ? bicasaFaceUrl(f.id) : undefined,
            modelProfile: f.modelProfile,
            isManual: f.isManual,
          }))
          set((s) => ({
            mediaItems: s.mediaItems.map((m) =>
              m.id === mediaId
                ? {
                    ...m,
                    faceScanStatus: res.faceScanStatus as 0 | 1 | 2 | 3,
                    faces: mapped,
                  }
                : m,
            ),
            showFaceOverlay:
              mapped.length > 0 && s.lightboxMediaId === mediaId && !s.isCropMode
                ? true
                : s.showFaceOverlay,
          }))
          if (res.newlyScanned) {
            if (res.faces.length === 0 && !silentIfNoFaces) {
              get().pushToast(t('toast.singleFaceNone'), 'info')
            } else if (res.faces.length > 0) {
              get().pushToast(t('toast.singleFaceFound', { count: res.faces.length }), 'success')
              void get().refreshPersons()
            }
          }
          return true
        } catch (err) {
          const msg = String(err)
          get().pushToast(localizeBackendError(err), 'error')
          if (msg.includes('尚未安裝作用中') || msg.includes('下載模型')) {
            get().openSettings('ai')
          }
          return false
        } finally {
          set({ isScanningSingleFace: false })
        }
      },

      refreshPersons: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          const raw = await backend.listPersons(true)
          set({ persons: raw.map(mapPersonToUi) })
        } catch {
          // ignore transient error
        }
      },

      ensurePersonsClustered: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          const [rawPersons, counts] = await Promise.all([
            backend.listPersons(true),
            backend.getFaceScanStatus(),
          ])
          if (counts.totalFaces > 0 && rawPersons.length === 0) {
            await backend.clusterUnassignedFaces()
            const clustered = await backend.listPersons(true)
            set({ persons: clustered.map(mapPersonToUi), faceScanCounts: counts })
          } else {
            // Also catch up silently if there are any unassigned Phase 3A faces
            if (counts.totalFaces > 0) {
              const totalInPersons = rawPersons.reduce((acc, p) => acc + p.faceCount, 0)
              if (totalInPersons < counts.totalFaces) {
                await backend.clusterUnassignedFaces()
                const updated = await backend.listPersons(true)
                set({ persons: updated.map(mapPersonToUi), faceScanCounts: counts })
                return
              }
            }
            set({ persons: rawPersons.map(mapPersonToUi), faceScanCounts: counts })
          }
        } catch {
          // ignore transient error
        }
      },

      setClusterStrictness: async (strictness) => {
        set({ clusterStrictness: strictness })
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.clusterStrictnessMock', { strictness }), 'info')
          return
        }
        try {
          const saved = await backend.setClusterStrictness(strictness)
          set({ clusterStrictness: saved })
        } catch (err) {
          get().pushToast(t('toast.clusterStrictnessFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      reclusterFaces: async (strictness) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.reclusterMock'), 'info')
          return
        }
        const target = strictness ?? get().clusterStrictness
        set({ isReclustering: true })
        try {
          const stats = await backend.reclusterFaces(target)
          set({ clusterStrictness: stats.strictness })
          await get().refreshPersons()
          const validIds = new Set(get().persons.map((p) => p.id))
          set((s) => ({
            personReturnStack: s.personReturnStack.flatMap((entry) => {
              if (entry.view === 'person-detail') {
                return entry.personId && validIds.has(entry.personId) ? [entry] : []
              }
              if (entry.view === 'people-filter') {
                const nextIds = entry.personFilterIds.filter((id) => validIds.has(id))
                if (nextIds.length === 0) return []
                if (nextIds.length === 1) {
                  return [
                    {
                      ...entry,
                      view: 'person-detail',
                      personId: nextIds[0],
                      personFilterIds: [],
                    },
                  ]
                }
                return [{ ...entry, personFilterIds: nextIds }]
              }
              return [entry]
            }),
          }))
          if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
            await get().reloadMediaForCurrentView()
          }
          const activeId = get().lightboxMediaId ?? get().selectedMediaId
          if (activeId && get().mediaItems.some((m) => m.id === activeId)) {
            await get().loadFacesForMedia(activeId)
          }
          get().pushToast(
            t('toast.reclusterDone', {
              faces: stats.totalFaces,
              persons: stats.personCount,
              ms: stats.elapsedMs,
            }),
            'success',
          )
        } catch (err) {
          get().pushToast(t('toast.reclusterFailed', { error: localizeBackendError(err) }), 'error')
        } finally {
          set({ isReclustering: false })
        }
      },

      updateAiSettings: async (params) => {
        set({
          hardwareMode: params.hardwareMode,
          cpuThreadLimit: params.cpuThreadLimit,
          pauseAiOnBrowse: params.pauseOnBrowse,
        })
        if (get().backendMode !== 'tauri') {
          get().pushToast(
            params.hardwareMode === 'directml'
              ? t('toast.aiModeMockDml')
              : t('toast.aiModeMockCpu'),
            'info',
          )
          return
        }
        try {
          const status = await backend.setAiSettings(params)
          set({
            aiStatus: status,
            hardwareMode: status.configuredMode,
            cpuThreadLimit: status.cpuThreadLimit,
            pauseAiOnBrowse: status.pauseOnBrowse,
          })
          if (status.fallbackReason) {
            get().pushToast(localizeBackendError(status.fallbackReason), 'error')
          } else {
            get().pushToast(
              status.activeProvider === 'directml'
                ? status.deviceName
                  ? t('toast.aiModeDmlEnabledDevice', { device: status.deviceName })
                  : t('toast.aiModeDmlEnabled')
                : t('toast.aiModeCpuEnabled', { threads: status.cpuThreadLimit }),
              'success',
            )
          }
        } catch (err) {
          get().pushToast(t('toast.aiSettingsFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      downloadAiModel: async (profileId) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.modelDownloadMock'), 'info')
          return
        }
        try {
          await backend.downloadAiModel(profileId)
        } catch (err) {
          set({ modelDownload: null })
          get().pushToast(t('toast.modelDownloadStartFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      cancelAiModelDownload: async () => {
        if (get().backendMode !== 'tauri') return
        try {
          await backend.cancelAiModelDownload()
        } catch {
          // ignore
        }
      },

      importAiModel: async (params) => {
        if (get().backendMode !== 'tauri') return false
        try {
          const models = await backend.importAiModel(params)
          set({ aiModels: models })
          get().pushToast(t('toast.modelImportDone', { id: params.profileId }), 'success')
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
          return true
        } catch (err) {
          get().pushToast(t('toast.modelImportFailed', { error: localizeBackendError(err) }), 'error')
          return false
        }
      },

      removeAiModel: async (profileId, clearFaceData) => {
        if (get().backendMode !== 'tauri') return
        try {
          const models = await backend.removeAiModel(profileId, clearFaceData)
          set((s) => ({
            aiModels: models,
            mediaItems: clearFaceData
              ? s.mediaItems.map((m) => ({ ...m, faces: [] }))
              : s.mediaItems,
            ...(clearFaceData
              ? {
                  persons: [],
                  selectedPersonIds: [],
                  personFilterIds: [],
                  personReturnStack: s.personReturnStack.filter(
                    (e) => e.view !== 'person-detail' && e.view !== 'people-filter',
                  ),
                }
              : {}),
          }))
          get().pushToast(
            clearFaceData
              ? t('toast.modelRemoveCleared', { id: profileId })
              : t('toast.modelRemoveKept', { id: profileId }),
            'success',
          )
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
        } catch (err) {
          get().pushToast(t('toast.modelRemoveFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      switchAiModel: async (targetProfileId, confirmClearData) => {
        if (get().backendMode !== 'tauri') return
        try {
          const models = await backend.switchAiModel(targetProfileId, confirmClearData)
          set((s) => ({
            aiModels: models,
            mediaItems: confirmClearData
              ? s.mediaItems.map((m) => ({ ...m, faces: [] }))
              : s.mediaItems,
            ...(confirmClearData
              ? {
                  persons: [],
                  selectedPersonIds: [],
                  personFilterIds: [],
                  personReturnStack: s.personReturnStack.filter(
                    (e) => e.view !== 'person-detail' && e.view !== 'people-filter',
                  ),
                }
              : {}),
          }))
          get().pushToast(
            confirmClearData
              ? t('toast.modelSwitchCleared', { id: targetProfileId })
              : t('toast.modelSwitchDone', { id: targetProfileId }),
            'success',
          )
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
        } catch (err) {
          get().pushToast(t('toast.modelSwitchFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      startFaceScan: async (scope, folderId) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.faceScanMock'), 'info')
          return
        }
        const activeModel = get().aiModels.find((m) => m.active)
        if (!activeModel) {
          get().pushToast(t('toast.faceScanNeedModel'), 'info')
          get().openSettings('ai')
          return
        }
        try {
          const fidNum = folderId != null && folderId !== '' ? Number(folderId) : null
          await backend.startFaceScan(scope, fidNum)
          get().pushToast(
            scope === 'folder' ? t('toast.faceScanStartedFolder') : t('toast.faceScanStartedAll'),
            'info',
          )
        } catch (err) {
          get().pushToast(t('toast.faceScanStartFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      pauseFaceScan: async () => {
        if (get().backendMode !== 'tauri') return
        await backend.pauseFaceScan().catch(() => {})
      },

      resumeFaceScan: async () => {
        if (get().backendMode !== 'tauri') return
        await backend.resumeFaceScan().catch(() => {})
      },

      cancelFaceScan: async () => {
        if (get().backendMode !== 'tauri') return
        await backend.cancelFaceScan().catch(() => {})
      },

      resetFaceData: async (scope) => {
        if (get().backendMode !== 'tauri') return
        try {
          const result = await backend.resetFaceData(scope)
          if (scope === 'errors_only') {
            get().pushToast(t('toast.resetFacesErrors', { count: result }), 'success')
          } else {
            const mb = (result / (1024 * 1024)).toFixed(1)
            set((s) => ({
              mediaItems: s.mediaItems.map((m) => ({ ...m, faces: [] })),
              persons: [],
              selectedPersonIds: [],
              personFilterIds: [],
              personReturnStack: s.personReturnStack.filter(
                (e) => e.view !== 'person-detail' && e.view !== 'people-filter',
              ),
            }))
            get().pushToast(t('toast.resetFacesAll', { mb }), 'success')
          }
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
          ])
        } catch (err) {
          get().pushToast(t('toast.resetFacesFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      toggleLeftSidebar: () => set((s) => ({ leftSidebarOpen: !s.leftSidebarOpen })),
      setLeftSidebarWidth: (w) =>
        set({ leftSidebarWidth: Math.min(360, Math.max(200, Math.round(w))) }),
      toggleRightInspector: () =>
        set((s) => {
          if (s.isCropMode) return s
          const next = !s.rightInspectorOpen
          if (next && s.backendMode === 'tauri') {
            const activeId = s.lightboxMediaId ?? s.selectedMediaId
            if (activeId) {
              queueMicrotask(() => void get().loadFacesForMedia(activeId))
            }
          }
          return { rightInspectorOpen: next }
        }),
      setRightInspectorOpen: (open) => set({ rightInspectorOpen: open }),
      setRightInspectorWidth: (w) =>
        set({ rightInspectorWidth: Math.min(380, Math.max(240, Math.round(w))) }),
      setGridColumns: (cols) => set({ gridColumns: Math.min(10, Math.max(3, Math.round(cols))) }),
      toggleShowFilenames: () => set((s) => ({ showFilenames: !s.showFilenames })),
      setSortBy: (sortBy) => {
        set({ sortBy })
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      setThemeId: (themeId) => {
        applyTheme(themeId)
        set({ themeId })
        get().pushToast(t('toast.themeSwitched', { name: getLocalizedThemeName(themeId) }), 'info')
      },
      setLocalePref: (pref) => {
        const next = pref?.trim() || 'auto'
        set({ localePref: next })
        setI18nLocalePref(next)
        const displayName = getLocaleDisplayName(next, get().customLocales)
        get().pushToast(t('toast.localeSwitched', { name: displayName }), 'info')
      },
      refreshCustomLocales: async (showToast = false) => {
        if (get().backendMode !== 'tauri') {
          set({ customLocales: [] })
          setI18nCustomLocales([])
          if (showToast) {
            get().pushToast(t('toast.localeReloaded', { count: 0 }), 'info')
          }
          return
        }
        try {
          const raw = await backend.listCustomLocales()
          const packs: CustomLocalePack[] = raw.map((item) => ({
            meta: item.meta,
            strings: item.strings,
            coverage: computeLocaleCoverage(item.strings),
          }))
          set({ customLocales: packs })
          setI18nCustomLocales(packs)

          const curPref = get().localePref
          if (
            curPref !== 'auto' &&
            !isBuiltInLocale(curPref) &&
            !packs.some((p) => p.meta.code.toLowerCase() === curPref.toLowerCase())
          ) {
            set({ localePref: 'auto' })
            setI18nLocalePref('auto')
            get().pushToast(t('toast.localeMissingFallback', { code: curPref }), 'info')
          } else if (showToast) {
            get().pushToast(t('toast.localeReloaded', { count: packs.length }), 'success')
          }
        } catch {
          // Keep existing state on transient error
        }
      },
      importCustomLocale: async (sourcePath) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.localeImportMock'), 'info')
          return false
        }
        try {
          const imported = await backend.importCustomLocale(sourcePath)
          const coverage = computeLocaleCoverage(imported.strings)
          await get().refreshCustomLocales(false)
          set({ localePref: imported.meta.code })
          setI18nLocalePref(imported.meta.code)
          get().pushToast(
            t('toast.localeImported', {
              name: imported.meta.nativeName,
              code: imported.meta.code,
              coverage,
            }),
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(
            t('toast.localeImportFailed', { error: localizeBackendError(err) }),
            'error',
          )
          return false
        }
      },
      deleteCustomLocale: async (code) => {
        if (get().backendMode !== 'tauri') return
        const wasActive = get().localePref.toLowerCase() === code.toLowerCase()
        try {
          await backend.deleteCustomLocale(code)
          if (wasActive) {
            set({ localePref: 'auto' })
            setI18nLocalePref('auto')
          }
          await get().refreshCustomLocales(false)
          get().pushToast(
            wasActive
              ? t('toast.localeDeletedFallback', { code })
              : t('toast.localeDeleted', { code }),
            'info',
          )
        } catch (err) {
          get().pushToast(
            t('toast.localeDeleteFailed', { error: localizeBackendError(err) }),
            'error',
          )
        }
      },
      exportLocaleTemplate: async (destPath) => {
        if (get().backendMode !== 'tauri') {
          try {
            const blob = new Blob([ENGLISH_TEMPLATE_JSON], { type: 'application/json;charset=utf-8' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = 'en.json'
            a.click()
            URL.revokeObjectURL(url)
            get().pushToast(t('toast.localeTemplateExportedMock'), 'success')
          } catch (err) {
            get().pushToast(
              t('toast.localeTemplateExportFailed', { error: localizeBackendError(err) }),
              'error',
            )
          }
          return
        }
        if (!destPath) return
        try {
          await backend.exportLocaleTemplate(destPath, ENGLISH_TEMPLATE_JSON)
          get().pushToast(t('toast.localeTemplateExported', { path: destPath }), 'success')
        } catch (err) {
          get().pushToast(
            t('toast.localeTemplateExportFailed', { error: localizeBackendError(err) }),
            'error',
          )
        }
      },
      openLocalesDir: async () => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.localeOpenDirMock'), 'info')
          return
        }
        try {
          await backend.openLocalesDir()
        } catch (err) {
          get().pushToast(
            t('toast.localeOpenDirFailed', { error: localizeBackendError(err) }),
            'error',
          )
        }
      },

      navigateToAll: () => {
        if (get().backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        set({
          activeView: 'all',
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
          selectedPhotoFolderTrail: [],
          mediaLoadLimit: 5000,
          personReturnStack: [],
        })
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      navigateToFavorites: () => {
        if (get().backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        set({
          activeView: 'favorites',
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
          selectedPhotoFolderTrail: [],
          mediaLoadLimit: 5000,
          personReturnStack: [],
        })
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      navigateToPeople: () => {
        if (get().backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        mediaLoadSeq += 1
        set({
          activeView: 'people',
          lightboxMediaId: null,
          isCropMode: false,
          selectedPhotoFolderTrail: [],
          personReturnStack: [],
        })
      },
      navigateToFolder: (folderId) => {
        if (get().backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        set((s) => ({
          activeView: 'folder',
          activeFolderId: folderId,
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
          selectedPhotoFolderTrail: [],
          mediaLoadLimit: 5000,
          personReturnStack: [],
          expandedFolders: s.expandedFolders.includes(folderId)
            ? s.expandedFolders
            : [...s.expandedFolders, folderId],
        }))

        if (get().backendMode === 'tauri') {
          void backend.cancelFolderSubtreeScan().catch(() => {})
          set({ autoScanningFolderId: null })
          const fidNum = Number(folderId)
          if (!Number.isNaN(fidNum)) {
            set({ refreshingFolderId: folderId })
            void backend
              .getFolderChildren(fidNum, false)
              .then(async (children) => {
                set((s) => ({
                  folders: mergeBackendFolders(s.folders, folderId, children),
                  lazyLoadedFolders: s.lazyLoadedFolders.includes(folderId)
                    ? s.lazyLoadedFolders
                    : [...s.lazyLoadedFolders, folderId],
                }))
                await get().reloadMediaForCurrentView()

                // Auto-scan subfolders for any folder (including roots like `2026` or `2010`)
                // with <= 40 immediate subfolders so empty parent directories immediately reveal media.
                const cur = get()
                const curNode = cur.folders[folderId]
                const rootStatus = curNode ? cur.libraryRootStatuses[curNode.rootId] : undefined
                const isRootOffline = rootStatus === 'missing' || rootStatus === 'timeout'
                const hasUnscannedChild = children.some((c) => !c.lastScannedAt)
                const shouldAutoScan =
                  hasUnscannedChild ||
                  (cur.mediaItems.length === 0 && children.some((c) => c.hasSubfolders))
                if (
                  !isRootOffline &&
                  cur.activeView === 'folder' &&
                  cur.activeFolderId === folderId &&
                  children.length > 0 &&
                  children.length <= 40 &&
                  shouldAutoScan
                ) {
                  set({ autoScanningFolderId: folderId })
                  void backend.scanFolderSubtree(fidNum, 40).catch(() => {
                    set((s) => ({
                      autoScanningFolderId:
                        s.autoScanningFolderId === folderId ? null : s.autoScanningFolderId,
                    }))
                  })
                }
              })
              .catch((err) => {
                get().pushToast(t('toast.folderLoadFailed', { error: localizeBackendError(err) }), 'error')
              })
              .finally(() => {
                set((s) => ({
                  refreshingFolderId: s.refreshingFolderId === folderId ? null : s.refreshingFolderId,
                }))
              })
          }
        }
      },
      navigateToPersonDetail: (personId) => {
        const cur = get()
        if (
          cur.activeView === 'person-detail' &&
          cur.activePersonId === personId &&
          cur.lightboxMediaId === null
        ) {
          return
        }
        const returnLabel =
          cur.activeView === 'folder'
            ? cur.folders[cur.activeFolderId]?.name
            : cur.activeView === 'person-detail' && cur.activePersonId
              ? (() => {
                  const p = cur.persons.find((x) => x.id === cur.activePersonId)
                  return p ? localizePersonName(p.name, p.isUnnamed) : undefined
                })()
              : cur.activeView === 'people-filter'
                ? cur.personFilterIds
                    .map((id) => {
                      const p = cur.persons.find((x) => x.id === id)
                      return p ? localizePersonName(p.name, p.isUnnamed) : ''
                    })
                    .filter(Boolean)
                    .join(cur.personFilterMode === 'and' ? ' ∩ ' : ' ∪ ') || undefined
                : undefined
        const returnEntry: PersonReturnContext = {
          view: cur.activeView,
          folderId: cur.activeFolderId,
          personId: cur.activePersonId,
          personFilterIds: [...cur.personFilterIds],
          personFilterMode: cur.personFilterMode,
          scrollOffset: cur.savedGridScrollOffset,
          lightboxMediaId: cur.lightboxMediaId,
          selectedMediaId: cur.selectedMediaId,
          mediaLoadLimit: cur.mediaLoadLimit,
          label: returnLabel,
        }
        if (cur.backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        mediaLoadSeq += 1
        set((s) => ({
          activeView: 'person-detail',
          activePersonId: personId,
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
          selectedPhotoFolderTrail: [],
          mediaLoadLimit: 5000,
          personReturnStack: [...s.personReturnStack.slice(-9), returnEntry],
        }))
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      navigateToPeopleFilter: (personIds, mode) => {
        const uniq = Array.from(new Set(personIds))
        if (uniq.length === 0) return
        if (uniq.length === 1) {
          get().navigateToPersonDetail(uniq[0])
          return
        }
        const cur = get()
        const sameFilter =
          cur.activeView === 'people-filter' &&
          cur.lightboxMediaId === null &&
          cur.personFilterMode === mode &&
          cur.personFilterIds.length === uniq.length &&
          cur.personFilterIds.every((id, i) => id === uniq[i])
        if (sameFilter) return
        const returnLabel =
          cur.activeView === 'folder'
            ? cur.folders[cur.activeFolderId]?.name
            : cur.activeView === 'person-detail' && cur.activePersonId
              ? (() => {
                  const p = cur.persons.find((x) => x.id === cur.activePersonId)
                  return p ? localizePersonName(p.name, p.isUnnamed) : undefined
                })()
              : cur.activeView === 'people-filter'
                ? cur.personFilterIds
                    .map((id) => {
                      const p = cur.persons.find((x) => x.id === id)
                      return p ? localizePersonName(p.name, p.isUnnamed) : ''
                    })
                    .filter(Boolean)
                    .join(cur.personFilterMode === 'and' ? ' ∩ ' : ' ∪ ') || undefined
                : undefined
        const returnEntry: PersonReturnContext = {
          view: cur.activeView,
          folderId: cur.activeFolderId,
          personId: cur.activePersonId,
          personFilterIds: [...cur.personFilterIds],
          personFilterMode: cur.personFilterMode,
          scrollOffset: cur.savedGridScrollOffset,
          lightboxMediaId: cur.lightboxMediaId,
          selectedMediaId: cur.selectedMediaId,
          mediaLoadLimit: cur.mediaLoadLimit,
          label: returnLabel,
        }
        if (cur.backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        mediaLoadSeq += 1
        set((s) => ({
          activeView: 'people-filter',
          personFilterIds: uniq,
          personFilterMode: mode,
          selectedPersonIds: uniq,
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
          selectedPhotoFolderTrail: [],
          mediaLoadLimit: 5000,
          personReturnStack: [...s.personReturnStack.slice(-9), returnEntry],
        }))
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      navigateBackFromPersonView: () => {
        const cur = get()
        if (cur.personReturnStack.length === 0) {
          get().navigateToPeople()
          return
        }
        const entry = cur.personReturnStack[cur.personReturnStack.length - 1]
        const nextStack = cur.personReturnStack.slice(0, -1)
        if (cur.backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        mediaLoadSeq += 1
        set({
          activeView: entry.view,
          activeFolderId: entry.folderId,
          activePersonId: entry.personId,
          personFilterIds: entry.personFilterIds,
          personFilterMode: entry.personFilterMode,
          savedGridScrollOffset: entry.scrollOffset,
          selectedMediaId: entry.selectedMediaId,
          userSelectedInView: entry.selectedMediaId !== null,
          lightboxMediaId: entry.lightboxMediaId,
          isCropMode: false,
          mediaLoadLimit: entry.mediaLoadLimit,
          personReturnStack: nextStack,
        })
        if (entry.view === 'people') return
        if (get().backendMode === 'tauri') {
          void get()
            .reloadMediaForCurrentView()
            .then(() => {
              const s = get()
              const focusId = s.lightboxMediaId ?? s.selectedMediaId
              if (focusId && s.mediaItems.some((m) => m.id === focusId)) {
                s.syncSelectedPhotoFolderTrail(focusId)
              } else {
                s.syncSelectedPhotoFolderTrail(null)
              }
            })
        } else {
          get().syncSelectedPhotoFolderTrail(entry.lightboxMediaId ?? entry.selectedMediaId)
        }
      },
      toggleSelectPersonId: (personId) =>
        set((s) => {
          const exists = s.selectedPersonIds.includes(personId)
          return {
            selectedPersonIds: exists
              ? s.selectedPersonIds.filter((id) => id !== personId)
              : [...s.selectedPersonIds, personId],
          }
        }),
      clearSelectedPersonIds: () => set({ selectedPersonIds: [] }),
      setPersonFilterMode: (mode) => {
        set({ personFilterMode: mode })
        if (get().activeView === 'people-filter' && get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      openBatchExport: (title, mediaIds) => {
        set({
          batchExportOpen: true,
          batchExportTitle: title,
          batchExportMediaIds: mediaIds,
          batchExportProgress: get().batchExportProgress?.running
            ? get().batchExportProgress
            : null,
        })
      },
      closeBatchExport: () => {
        if (get().batchExportProgress?.running) return
        set({ batchExportOpen: false })
      },
      cancelBatchExport: async () => {
        if (get().backendMode !== 'tauri') return
        await backend.cancelBatchExport().catch(() => {})
      },
      toggleFolderExpanded: (folderId) => {
        const { expandedFolders, lazyLoadedFolders, backendMode } = get()
        const isOpen = expandedFolders.includes(folderId)
        if (isOpen) {
          set({ expandedFolders: expandedFolders.filter((id) => id !== folderId) })
          return
        }
        set({ expandedFolders: [...expandedFolders, folderId] })

        if (backendMode === 'tauri') {
          const fidNum = Number(folderId)
          if (!Number.isNaN(fidNum)) {
            set({ refreshingFolderId: folderId })
            void backend
              .getFolderChildren(fidNum, false)
              .then((children) => {
                set((s) => ({
                  folders: mergeBackendFolders(s.folders, folderId, children),
                  lazyLoadedFolders: s.lazyLoadedFolders.includes(folderId)
                    ? s.lazyLoadedFolders
                    : [...s.lazyLoadedFolders, folderId],
                }))
              })
              .catch((err) => {
                get().pushToast(t('toast.folderExpandFailed', { error: localizeBackendError(err) }), 'error')
              })
              .finally(() => {
                set((s) => ({
                  refreshingFolderId: s.refreshingFolderId === folderId ? null : s.refreshingFolderId,
                }))
              })
          }
          return
        }

        if (!lazyLoadedFolders.includes(folderId)) {
          set({ refreshingFolderId: folderId })
          window.setTimeout(() => {
            set((s) => ({
              refreshingFolderId: s.refreshingFolderId === folderId ? null : s.refreshingFolderId,
              lazyLoadedFolders: s.lazyLoadedFolders.includes(folderId)
                ? s.lazyLoadedFolders
                : [...s.lazyLoadedFolders, folderId],
            }))
          }, 320)
        }
      },
      refreshFolder: (folderId) => {
        const node = get().folders[folderId]
        const folderName = node?.name ?? folderId
        set({ refreshingFolderId: folderId })

        if (get().backendMode === 'tauri') {
          // Option 1: Refreshing a root folder runs recursive background sync (skipping unchanged files);
          // refreshing a subfolder refreshes it immediately AND syncs up to 40 nested subfolders.
          if (node && node.parentId === null) {
            set({ refreshingFolderId: null })
            get().startIndexRoot(node.rootId)
            get().pushToast(
              t('toast.rootRefreshStarted', { name: folderName }),
              'info',
            )
            return
          }
          const fidNum = Number(folderId)
          const handleRemovedFolder = async (
            fallbackParentId: string | null,
            displayName: string,
          ) => {
            const curState = get()
            const pruned = removeFolderSubtreeFromMaps(
              curState.folders,
              curState.expandedFolders,
              curState.lazyLoadedFolders,
              folderId,
            )
            const activeAffected =
              curState.activeView === 'folder' &&
              pruned.removedIds.has(curState.activeFolderId)
            const safeParentId =
              fallbackParentId && pruned.folders[fallbackParentId]
                ? fallbackParentId
                : null
            set({
              folders: pruned.folders,
              expandedFolders: pruned.expandedFolders,
              lazyLoadedFolders: pruned.lazyLoadedFolders,
              ...(activeAffected
                ? {
                    activeView: safeParentId ? 'folder' : 'all',
                    activeFolderId: safeParentId ?? '',
                    lightboxMediaId: null,
                    isCropMode: false,
                    selectedMediaId: null,
                    selectedPhotoFolderTrail: [],
                  }
                : {}),
            })
            await Promise.all([
              get().refreshFolderCounts(),
              get().refreshLibraryStats(),
              get().refreshPersons(),
              get().reloadMediaForCurrentView(),
            ])
            get().pushToast(
              t('toast.folderRemovedSynced', { name: displayName }),
              'info',
            )
          }

          void backend
            .refreshFolder(fidNum)
            .then(async (res) => {
              if (res.removed) {
                await handleRemovedFolder(
                  res.parentFolderId != null ? String(res.parentFolderId) : (node?.parentId ?? null),
                  res.folderName || folderName,
                )
                return
              }

              const curBefore = get()
              let nextFolders = { ...curBefore.folders }
              let nextExpanded = [...curBefore.expandedFolders]
              let nextLazy = [...curBefore.lazyLoadedFolders]
              const prevChildIds = nextFolders[folderId]?.childrenIds ?? []
              const freshIdSet = new Set(res.children.map((c) => String(c.id)))
              const allPrunedIds = new Set<string>()
              for (const oldCid of prevChildIds) {
                if (!freshIdSet.has(oldCid) && nextFolders[oldCid]) {
                  const pruned = removeFolderSubtreeFromMaps(
                    nextFolders,
                    nextExpanded,
                    nextLazy,
                    oldCid,
                  )
                  nextFolders = pruned.folders
                  nextExpanded = pruned.expandedFolders
                  nextLazy = pruned.lazyLoadedFolders
                  for (const rid of pruned.removedIds) allPrunedIds.add(rid)
                }
              }
              nextFolders = mergeBackendFolders(nextFolders, folderId, res.children)

              // Also refresh already-expanded child subtrees so renamed grandchildren stay synced
              for (const child of res.children) {
                const cid = String(child.id)
                if (!nextExpanded.includes(cid)) continue
                const grandChildren = await backend.getFolderChildren(child.id, false).catch(() => null)
                if (!grandChildren) continue
                const grandFreshSet = new Set(grandChildren.map((g) => String(g.id)))
                for (const oldGid of nextFolders[cid]?.childrenIds ?? []) {
                  if (!grandFreshSet.has(oldGid) && nextFolders[oldGid]) {
                    const pruned = removeFolderSubtreeFromMaps(
                      nextFolders,
                      nextExpanded,
                      nextLazy,
                      oldGid,
                    )
                    nextFolders = pruned.folders
                    nextExpanded = pruned.expandedFolders
                    nextLazy = pruned.lazyLoadedFolders
                    for (const rid of pruned.removedIds) allPrunedIds.add(rid)
                  }
                }
                nextFolders = mergeBackendFolders(nextFolders, cid, grandChildren)
              }

              const activeWasPruned =
                get().activeView === 'folder' && allPrunedIds.has(get().activeFolderId)

              set({
                folders: nextFolders,
                expandedFolders: nextExpanded,
                lazyLoadedFolders: nextLazy,
                ...(activeWasPruned
                  ? {
                      activeFolderId: folderId,
                      lightboxMediaId: null,
                      isCropMode: false,
                      selectedMediaId: null,
                    }
                  : {}),
              })

              // Reload current view if viewing All, Favorites, this folder, or any ancestor/descendant of this folder
              const curAfter = get()
              let shouldReload =
                curAfter.activeView === 'all' ||
                curAfter.activeView === 'favorites' ||
                activeWasPruned ||
                (curAfter.activeView === 'folder' && curAfter.activeFolderId === folderId)
              if (!shouldReload && curAfter.activeView === 'folder' && curAfter.activeFolderId) {
                const descIds = new Set(getAllDescendantFolderIds(curAfter.folders, folderId))
                if (descIds.has(curAfter.activeFolderId)) {
                  shouldReload = true
                } else {
                  const activeDescIds = new Set(
                    getAllDescendantFolderIds(curAfter.folders, curAfter.activeFolderId),
                  )
                  if (activeDescIds.has(folderId)) shouldReload = true
                }
              }
              if (shouldReload) {
                await get().reloadMediaForCurrentView()
              }

              if (res.children.length > 0) {
                set({ autoScanningFolderId: folderId })
                void backend.scanFolderSubtree(fidNum, 40, true).catch(() => {
                  set((s) => ({
                    autoScanningFolderId:
                      s.autoScanningFolderId === folderId ? null : s.autoScanningFolderId,
                  }))
                })
              }
              void get().refreshFolderCounts()
              void get().refreshLibraryStats()
              get().pushToast(
                res.children.length > 0
                  ? t('toast.folderRefreshedSub', { name: folderName })
                  : t('toast.folderRefreshed', { name: folderName, count: res.updatedCount }),
                'success',
              )
            })
            .catch(async (err) => {
              const rawErr = String(err ?? '')
              if (rawErr.includes('ERR_FOLDER_NOT_FOUND')) {
                await handleRemovedFolder(node?.parentId ?? null, folderName)
              } else {
                get().pushToast(t('toast.refreshFailed', { error: localizeBackendError(err) }), 'error')
              }
            })
            .finally(() => {
              set((s) => ({
                refreshingFolderId: s.refreshingFolderId === folderId ? null : s.refreshingFolderId,
              }))
            })
          return
        }

        window.setTimeout(() => {
          set((s) => ({
            refreshingFolderId: s.refreshingFolderId === folderId ? null : s.refreshingFolderId,
            folders: {
              ...s.folders,
              [folderId]: {
                ...s.folders[folderId],
                lastScannedAt: new Date().toISOString(),
              },
            },
          }))
          get().pushToast(t('toast.folderRefreshedMock', { name: folderName }), 'success')
        }, 420)
      },
      startIndexRoot: (rootId) => {
        if (get().backendMode !== 'tauri') return
        const idNum = Number(rootId)
        if (Number.isNaN(idNum)) return
        void backend.startIndexRoot(idNum).catch((err) => {
          get().pushToast(t('toast.startScanFailed', { error: localizeBackendError(err) }), 'error')
        })
      },
      cancelIndexRoot: () => {
        if (get().backendMode !== 'tauri') return
        void backend.cancelIndexRoot()
      },
      scanFolderSubtreeNow: (folderId) => {
        if (get().backendMode !== 'tauri') return
        const fidNum = Number(folderId)
        if (Number.isNaN(fidNum)) return
        set({ autoScanningFolderId: folderId })
        void backend.scanFolderSubtree(fidNum, 5000, false).catch((err) => {
          set((s) => ({
            autoScanningFolderId:
              s.autoScanningFolderId === folderId ? null : s.autoScanningFolderId,
          }))
          get().pushToast(t('toast.startSubtreeFailed', { error: localizeBackendError(err) }), 'error')
        })
      },
      setGentleBgIndex: async (enabled) => {
        set({ gentleBgIndex: enabled })
        if (get().backendMode !== 'tauri') return
        try {
          await backend.setGentleBgIndex(enabled)
          get().pushToast(
            enabled ? t('toast.gentleIndexOn') : t('toast.gentleIndexOff'),
            'info',
          )
        } catch (err) {
          get().pushToast(t('toast.gentleIndexFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      loadAllMediaInView: async (knownTotal?: number) => {
        const targetLimit = Math.min(
          MAX_MEDIA_LOAD_LIMIT,
          Math.max(get().mediaLoadLimit, knownTotal ?? MAX_MEDIA_LOAD_LIMIT),
        )
        set({ mediaLoadLimit: targetLimit })
        await get().reloadMediaForCurrentView()
      },

      setSelectedMediaId: (id) => {
        set({ selectedMediaId: id, userSelectedInView: id !== null })
        get().syncSelectedPhotoFolderTrail(id)
        if (id && get().backendMode === 'tauri' && get().rightInspectorOpen) {
          void get().loadFacesForMedia(id)
        }
      },
      syncSelectedPhotoFolderTrail: (mediaId) => {
        const seq = ++trailRequestSeq
        if (!mediaId) {
          set({ selectedPhotoFolderTrail: [] })
          return
        }
        const state = get()
        const item = state.mediaItems.find((m) => m.id === mediaId)
        if (!item) {
          set({ selectedPhotoFolderTrail: [] })
          return
        }
        const folderId = item.folderId
        if (state.backendMode === 'tauri') {
          const fidNum = Number(folderId)
          if (Number.isNaN(fidNum)) {
            set({ selectedPhotoFolderTrail: [] })
            return
          }
          void backend
            .getFolderAncestors(fidNum)
            .then((ancestors) => {
              if (seq !== trailRequestSeq) return
              set({
                selectedPhotoFolderTrail: ancestors.map((a) => ({
                  id: String(a.id),
                  name: a.name,
                  fullPath: a.fullPath,
                })),
              })
            })
            .catch(() => {
              if (seq === trailRequestSeq) {
                set({ selectedPhotoFolderTrail: [] })
              }
            })
          return
        }
        const trail: FolderTrailStep[] = []
        const seen = new Set<string>()
        let cursor: string | null = folderId
        while (cursor && state.folders[cursor] && !seen.has(cursor)) {
          seen.add(cursor)
          const node: FolderNode = state.folders[cursor]
          trail.unshift({ id: node.id, name: node.name, fullPath: node.fullPath })
          cursor = node.parentId
        }
        set({ selectedPhotoFolderTrail: trail })
      },
      revealMediaFolderInTree: async (mediaId) => {
        const state = get()
        const item = state.mediaItems.find((m) => m.id === mediaId)
        if (!item) return

        const seq = ++trailRequestSeq
        set({
          leftSidebarOpen: true,
          selectedMediaId: mediaId,
          userSelectedInView: true,
        })

        let trail: FolderTrailStep[] = []
        if (state.backendMode === 'tauri') {
          const fidNum = Number(item.folderId)
          if (Number.isNaN(fidNum)) return
          try {
            const ancestors = await backend.getFolderAncestors(fidNum)
            trail = ancestors.map((a) => ({
              id: String(a.id),
              name: a.name,
              fullPath: a.fullPath,
            }))
          } catch (err) {
            get().pushToast(t('toast.revealDirFailed', { error: localizeBackendError(err) }), 'error')
            return
          }
        } else {
          const seen = new Set<string>()
          let cursor: string | null = item.folderId
          while (cursor && state.folders[cursor] && !seen.has(cursor)) {
            seen.add(cursor)
            const node: FolderNode = state.folders[cursor]
            trail.unshift({ id: node.id, name: node.name, fullPath: node.fullPath })
            cursor = node.parentId
          }
        }

        if (trail.length === 0 || seq !== trailRequestSeq) return

        set({ selectedPhotoFolderTrail: trail })

        // Expand every ancestor down to the parent of targetFolder, lazily loading children if needed
        const ancestorsToExpand = trail.slice(0, -1)
        for (const anc of ancestorsToExpand) {
          if (seq !== trailRequestSeq) return
          if (get().backendMode === 'tauri') {
            const curNode = get().folders[anc.id]
            const needsLoad =
              !curNode ||
              !get().lazyLoadedFolders.includes(anc.id) ||
              curNode.childrenIds.length === 0
            if (needsLoad) {
              const ancIdNum = Number(anc.id)
              if (!Number.isNaN(ancIdNum)) {
                try {
                  const children = await backend.getFolderChildren(ancIdNum, false)
                  if (seq !== trailRequestSeq) return
                  set((s) => ({
                    folders: mergeBackendFolders(s.folders, anc.id, children),
                    lazyLoadedFolders: s.lazyLoadedFolders.includes(anc.id)
                      ? s.lazyLoadedFolders
                      : [...s.lazyLoadedFolders, anc.id],
                  }))
                } catch {
                  // Continue expanding what we have so user still sees deepest reachable level
                }
              }
            }
          }
          set((s) => ({
            expandedFolders: s.expandedFolders.includes(anc.id)
              ? s.expandedFolders
              : [...s.expandedFolders, anc.id],
          }))
        }

        if (seq !== trailRequestSeq) return

        const target = trail[trail.length - 1]
        set((s) => ({ treeRevealNonce: s.treeRevealNonce + 1 }))
        get().pushToast(t('toast.revealedInTree', { name: target.name }), 'info')
      },
      openLightbox: (mediaId) => {
        if (get().backendMode === 'tauri' && get().lightboxMediaId !== mediaId) {
          void backend.cancelVideoTranscodes().catch(() => {})
        }
        set({
          selectedMediaId: mediaId,
          userSelectedInView: true,
          lightboxMediaId: mediaId,
          isCropMode: false,
        })
        get().syncSelectedPhotoFolderTrail(mediaId)
        if (get().backendMode === 'tauri') {
          void get().loadFacesForMedia(mediaId)
        }
      },
      openMediaFromSearch: (item, recipe) => {
        if (get().backendMode === 'tauri') {
          void backend.cancelVideoTranscodes().catch(() => {})
        }
        const seq = ++mediaLoadSeq
        trailRequestSeq += 1
        set((s) => {
          const exists = s.mediaItems.some((m) => m.id === item.id)
          const nextMedia = exists ? s.mediaItems : [item, ...s.mediaItems]
          return {
            activeView: 'folder',
            activeFolderId: item.folderId,
            mediaItems: nextMedia,
            editRecipes: recipe ? { ...s.editRecipes, [item.id]: recipe } : s.editRecipes,
            selectedMediaId: item.id,
            userSelectedInView: true,
            lightboxMediaId: item.id,
            isCropMode: false,
            personReturnStack: [],
          }
        })
        get().syncSelectedPhotoFolderTrail(item.id)
        if (get().backendMode !== 'tauri') return

        void get().loadFacesForMedia(item.id)
        const fidNum = Number(item.folderId)
        if (Number.isNaN(fidNum)) return

        // Background expand ancestor tree nodes & load full sibling folder media without blanking Lightbox
        void (async () => {
          try {
            const ancestors = await backend.getFolderAncestors(fidNum).catch(() => [])
            let nextFolders = { ...get().folders }
            const nextExpanded = new Set(get().expandedFolders)
            const nextLazy = new Set(get().lazyLoadedFolders)
            for (const anc of ancestors) {
              const ancId = String(anc.id)
              nextExpanded.add(ancId)
              if (!nextLazy.has(ancId) || !nextFolders[ancId]) {
                const kids = await backend.getFolderChildren(anc.id, false).catch(() => null)
                if (kids) {
                  nextFolders = mergeBackendFolders(nextFolders, ancId, kids)
                  nextLazy.add(ancId)
                }
              }
            }
            if (seq === mediaLoadSeq) {
              set({
                folders: nextFolders,
                expandedFolders: Array.from(nextExpanded),
                lazyLoadedFolders: Array.from(nextLazy),
              })
            }

            const rawList = await backend.getMediaList({
              scope: 'folder',
              folderId: fidNum,
              includeSubfolders: true,
              sortBy: get().sortBy,
              limit: get().mediaLoadLimit,
            })
            if (seq !== mediaLoadSeq) return

            const latest = get()
            const mapped: MediaItem[] = []
            const nextRecipes: Record<string, CropRecipe> = { ...latest.editRecipes }
            for (const raw of rawList) {
              const res = mapMediaToUi(raw)
              mapped.push(res.item)
              if (res.recipe) nextRecipes[res.item.id] = res.recipe
            }
            // Keep the searched item pinned even if folder exceeds mediaLoadLimit
            if (!mapped.some((m) => m.id === item.id)) {
              mapped.unshift(item)
            }
            const sorted = sortMediaItems(mapped, latest.sortBy)
            set({
              mediaItems: sorted,
              editRecipes: nextRecipes,
            })
            void get().loadFacesForMedia(item.id)
          } catch {
            // Keep searched item displayed even if background folder load fails
          }
        })()
      },
      closeLightbox: () => {
        if (get().backendMode === 'tauri') {
          void backend.cancelVideoTranscodes().catch(() => {})
        }
        set((s) => ({
          lightboxMediaId: null,
          isCropMode: false,
          rightInspectorOpen: s.isCropMode ? s.inspectorWasOpenBeforeCrop : s.rightInspectorOpen,
        }))
      },
      stepLightbox: (delta, visibleIds) => {
        const current = get().lightboxMediaId
        if (!current || visibleIds.length === 0) return
        const idx = visibleIds.indexOf(current)
        if (idx === -1) return
        const nextIdx = (idx + delta + visibleIds.length) % visibleIds.length
        const nextId = visibleIds[nextIdx]
        if (get().backendMode === 'tauri' && nextId !== current) {
          void backend.cancelVideoTranscodes().catch(() => {})
        }
        set({ lightboxMediaId: nextId, selectedMediaId: nextId })
        get().syncSelectedPhotoFolderTrail(nextId)
        if (get().backendMode === 'tauri') {
          void get().loadFacesForMedia(nextId)
        }
      },
      enterCropMode: () => {
        const cropEnabled = get().plugins.find((p) => p.id === 'editor-crop')?.enabled
        if (!cropEnabled) {
          get().pushToast(t('toast.enableCropPluginFirst'), 'info')
          return
        }
        const { lightboxMediaId, selectedMediaId, rightInspectorOpen } = get()
        const target = lightboxMediaId ?? selectedMediaId
        if (!target) return
        const item = get().mediaItems.find((m) => m.id === target)
        if (!item || item.mediaType === 'video') {
          get().pushToast(t('toast.cropImagesOnly'), 'info')
          return
        }
        set({
          lightboxMediaId: target,
          selectedMediaId: target,
          isCropMode: true,
          inspectorWasOpenBeforeCrop: rightInspectorOpen,
        })
      },
      exitCropMode: () =>
        set((s) => ({
          isCropMode: false,
          rightInspectorOpen: s.inspectorWasOpenBeforeCrop,
        })),
      toggleFaceOverlay: () => {
        const s = get()
        const next = !s.showFaceOverlay
        set({ showFaceOverlay: next })
        if (next && s.backendMode === 'tauri' && s.lightboxMediaId && !s.isCropMode) {
          const item = s.mediaItems.find((m) => m.id === s.lightboxMediaId)
          if (item && item.mediaType === 'image') {
            if (item.faceScanStatus === 0 || item.faceScanStatus === 3) {
              const activeModel = s.aiModels.find((m) => m.active)
              if (!activeModel) {
                s.pushToast(t('toast.faceScanNeedModel'), 'info')
                s.openSettings('ai')
                return
              }
              void s.scanSingleMediaFace(item.id)
            } else {
              void s.loadFacesForMedia(item.id)
            }
          }
        }
      },
      setSavedGridScrollOffset: (offset) => set({ savedGridScrollOffset: offset }),
      setSavedPeopleScrollOffset: (offset) => set({ savedPeopleScrollOffset: offset }),

      toggleFavorite: (mediaId) => {
        const state = get()
        const item = state.mediaItems.find((m) => m.id === mediaId)
        if (!item) return
        const nextFav = !item.isFavorite

        // Instantly remove item when unfavoriting inside the Favorites view!
        if (state.activeView === 'favorites' && !nextFav) {
          const idx = state.mediaItems.findIndex((m) => m.id === mediaId)
          const remaining = state.mediaItems.filter((m) => m.id !== mediaId)
          let nextLightboxId = state.lightboxMediaId
          let nextSelectedId = state.selectedMediaId
          if (state.lightboxMediaId === mediaId) {
            const fallback = remaining[Math.min(idx, remaining.length - 1)]
            nextLightboxId = fallback?.id ?? null
            nextSelectedId = fallback?.id ?? null
          } else if (state.selectedMediaId === mediaId) {
            const fallback = remaining[Math.min(idx, remaining.length - 1)]
            nextSelectedId = fallback?.id ?? null
          }
          set((s) => ({
            mediaItems: remaining,
            lightboxMediaId: nextLightboxId,
            selectedMediaId: nextSelectedId,
            globalFavoriteCount: Math.max(0, s.globalFavoriteCount - 1),
          }))
          if (state.userSelectedInView || nextLightboxId !== null) {
            get().syncSelectedPhotoFolderTrail(nextSelectedId)
          } else {
            trailRequestSeq += 1
            set({ selectedPhotoFolderTrail: [] })
          }
        } else {
          set((s) => ({
            mediaItems: s.mediaItems.map((m) =>
              m.id === mediaId ? { ...m, isFavorite: nextFav } : m,
            ),
            globalFavoriteCount: Math.max(0, s.globalFavoriteCount + (nextFav ? 1 : -1)),
          }))
        }

        if (get().backendMode === 'tauri') {
          void backend
            .toggleFavorite(Number(mediaId))
            .then((confirmed) => {
              void get().refreshLibraryStats()
              get().pushToast(confirmed ? t('toast.favAdded') : t('toast.favRemoved'), 'info')
            })
            .catch((err) => {
              get().pushToast(t('toast.favUpdateFailed', { error: localizeBackendError(err) }), 'error')
            })
          return
        }
        get().pushToast(nextFav ? t('toast.favAdded') : t('toast.favRemoved'), 'info')
      },
      saveCropRecipe: async (mediaId, recipe) => {
        if (get().backendMode === 'tauri') {
          try {
            await backend.saveEditRecipe(Number(mediaId), JSON.stringify(recipe))
          } catch (err) {
            get().pushToast(t('toast.cropSaveFailed', { error: localizeBackendError(err) }), 'error')
            return
          }
        }
        const rev = Date.now()
        set((s) => ({
          editRecipes: { ...s.editRecipes, [mediaId]: recipe },
          mediaItems:
            s.backendMode === 'tauri'
              ? s.mediaItems.map((m) =>
                  m.id === mediaId
                    ? {
                        ...m,
                        thumbUrl: withUrlParam(m.thumbUrl, 'rev', rev),
                        fullUrl: withUrlParam(m.fullUrl, 'rev', rev),
                      }
                    : m,
                )
              : s.mediaItems,
        }))
        get().pushToast(t('toast.cropSaved'), 'success')
      },
      resetCropRecipe: async (mediaId) => {
        if (get().backendMode === 'tauri') {
          try {
            await backend.resetEditRecipe(Number(mediaId))
          } catch {
            // keep going so UI stays consistent
          }
        }
        const rev = Date.now()
        set((s) => {
          const next = { ...s.editRecipes }
          delete next[mediaId]
          return {
            editRecipes: next,
            mediaItems:
              s.backendMode === 'tauri'
                ? s.mediaItems.map((m) =>
                    m.id === mediaId
                      ? {
                          ...m,
                          thumbUrl: withUrlParam(m.thumbUrl, 'rev', rev),
                          fullUrl: withUrlParam(m.fullUrl, 'rev', rev),
                        }
                      : m,
                  )
                : s.mediaItems,
          }
        })
        get().pushToast(t('toast.cropReset'), 'info')
      },

      renamePerson: (personId, newName, options) => {
        const trimmed = newName.trim()
        if (trimmed && !options?.allowDuplicate) {
          const allPersons = get().persons
          const lower = trimmed.toLowerCase()
          const preferred = options?.preferredTargetId
            ? allPersons.find(
                (p) =>
                  p.id === options.preferredTargetId &&
                  p.id !== personId &&
                  !p.isUnnamed &&
                  p.name.trim().toLowerCase() === lower,
              )
            : undefined
          const matched =
            preferred ??
            allPersons.find(
              (p) =>
                p.id !== personId &&
                !p.isUnnamed &&
                p.name.trim().toLowerCase() === lower,
            )
          if (matched) {
            set({
              pendingRenameMerge: {
                sourcePersonId: personId,
                targetPersonId: matched.id,
                proposedName: trimmed,
              },
            })
            return
          }
        }
        if (get().backendMode === 'tauri') {
          const pidNum = Number(personId)
          if (Number.isNaN(pidNum)) return
          void backend
            .renamePerson(pidNum, trimmed)
            .then((updated) => {
              const mapped = mapPersonToUi(updated)
              set((s) => ({
                persons: s.persons.map((p) => (p.id === personId ? mapped : p)),
                mediaItems: s.mediaItems.map((m) => ({
                  ...m,
                  faces: m.faces.map((f) =>
                    f.personId === personId
                      ? { ...f, personName: mapped.name, personIsUnnamed: mapped.isUnnamed }
                      : f,
                  ),
                })),
              }))
              get().pushToast(
                mapped.isUnnamed
                  ? t('toast.personRestoredUnnamed')
                  : t('toast.personRenamed', { name: mapped.name }),
                'success',
              )
            })
            .catch((err) => {
              get().pushToast(t('toast.personRenameFailed', { error: localizeBackendError(err) }), 'error')
            })
          return
        }
        if (!trimmed) return
        set((s) => ({
          persons: s.persons.map((p) =>
            p.id === personId ? { ...p, name: trimmed, isUnnamed: false } : p,
          ),
        }))
        get().pushToast(t('toast.personRenamed', { name: trimmed }), 'success')
      },
      clearPendingRenameMerge: () => set({ pendingRenameMerge: null }),
      confirmPendingRenameMerge: () => {
        const pending = get().pendingRenameMerge
        if (!pending) return
        set({ pendingRenameMerge: null })
        get().mergePersons(pending.sourcePersonId, pending.targetPersonId)
      },
      keepPendingRenameDuplicate: () => {
        const pending = get().pendingRenameMerge
        if (!pending) return
        set({ pendingRenameMerge: null })
        get().renamePerson(pending.sourcePersonId, pending.proposedName, {
          allowDuplicate: true,
        })
      },
      mergePersons: (sourceId, targetId) => {
        if (sourceId === targetId) return
        const src = get().persons.find((p) => p.id === sourceId)
        const dst = get().persons.find((p) => p.id === targetId)
        if (!src || !dst) return
        if (get().backendMode === 'tauri') {
          void backend
            .mergePersons(Number(sourceId), Number(targetId))
            .then(async () => {
              await get().refreshPersons()
              set((s) => ({
                selectedPersonIds: Array.from(
                  new Set(
                    s.selectedPersonIds.map((id) => (id === sourceId ? targetId : id)),
                  ),
                ),
                personFilterIds: Array.from(
                  new Set(
                    s.personFilterIds.map((id) => (id === sourceId ? targetId : id)),
                  ),
                ),
                activePersonId: s.activePersonId === sourceId ? targetId : s.activePersonId,
                personReturnStack: s.personReturnStack.map((entry) => ({
                  ...entry,
                  personId: entry.personId === sourceId ? targetId : entry.personId,
                  personFilterIds: Array.from(
                    new Set(
                      entry.personFilterIds.map((id) => (id === sourceId ? targetId : id)),
                    ),
                  ),
                })),
              }))
              if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
                await get().reloadMediaForCurrentView()
              }
              const activeId = get().lightboxMediaId ?? get().selectedMediaId
              if (activeId && get().mediaItems.some((m) => m.id === activeId)) {
                await get().loadFacesForMedia(activeId)
              }
              get().pushToast(
                t('toast.personMerged', {
                  source: localizePersonName(src.name, src.isUnnamed),
                  target: localizePersonName(dst.name, dst.isUnnamed),
                }),
                'success',
              )
            })
            .catch((err) => {
              get().pushToast(t('toast.personMergeFailed', { error: localizeBackendError(err) }), 'error')
            })
          return
        }
        set((s) => ({
          mediaItems: s.mediaItems.map((m) => ({
            ...m,
            faces: m.faces.map((f) =>
              f.personId === sourceId ? { ...f, personId: targetId } : f,
            ),
          })),
          persons: s.persons.filter((p) => p.id !== sourceId),
          selectedPersonIds: Array.from(
            new Set(s.selectedPersonIds.map((id) => (id === sourceId ? targetId : id))),
          ),
          personFilterIds: Array.from(
            new Set(s.personFilterIds.map((id) => (id === sourceId ? targetId : id))),
          ),
          activePersonId: s.activePersonId === sourceId ? targetId : s.activePersonId,
          personReturnStack: s.personReturnStack.map((entry) => ({
            ...entry,
            personId: entry.personId === sourceId ? targetId : entry.personId,
            personFilterIds: Array.from(
              new Set(
                entry.personFilterIds.map((id) => (id === sourceId ? targetId : id)),
              ),
            ),
          })),
        }))
        get().pushToast(
          t('toast.personMerged', {
            source: localizePersonName(src.name, src.isUnnamed),
            target: localizePersonName(dst.name, dst.isUnnamed),
          }),
          'success',
        )
      },
      toggleHidePerson: (personId) => {
        const person = get().persons.find((p) => p.id === personId)
        if (!person) return
        const nextHidden = !person.isHidden
        set((s) => ({
          persons: s.persons.map((p) =>
            p.id === personId ? { ...p, isHidden: nextHidden } : p,
          ),
        }))
        if (get().backendMode === 'tauri') {
          void backend
            .toggleHidePerson(Number(personId), nextHidden)
            .then(() => {
              get().pushToast(
                nextHidden
                  ? t('toast.personHidden', { name: localizePersonName(person.name, person.isUnnamed) })
                  : t('toast.personShown', { name: localizePersonName(person.name, person.isUnnamed) }),
                'info',
              )
            })
            .catch((err) => {
              set((s) => ({
                persons: s.persons.map((p) =>
                  p.id === personId ? { ...p, isHidden: person.isHidden } : p,
                ),
              }))
              get().pushToast(t('toast.personHideFailed', { error: localizeBackendError(err) }), 'error')
            })
          return
        }
        get().pushToast(
          person.isHidden
            ? t('toast.personShown', { name: localizePersonName(person.name, person.isUnnamed) })
            : t('toast.personHidden', { name: localizePersonName(person.name, person.isUnnamed) }),
          'info',
        )
      },
      setShowHiddenPersons: (show) => set({ showHiddenPersons: show }),
      setPersonCoverFace: async (personId, faceId) => {
        if (get().backendMode !== 'tauri') return
        try {
          await backend.setPersonCoverFace(Number(personId), Number(faceId))
          await get().refreshPersons()
          get().pushToast(t('toast.coverUpdated'), 'success')
        } catch (err) {
          get().pushToast(t('toast.coverUpdateFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      assignFaceToPerson: async (mediaId, faceId, target) => {
        const { personId, newName } = target
        if (get().backendMode === 'tauri') {
          try {
            const resolvedId = await backend.assignFaceToPerson({
              faceId: Number(faceId),
              targetPersonId: personId ? Number(personId) : null,
              newName: newName?.trim() || null,
            })
            await get().refreshPersons()
            if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
              await get().reloadMediaForCurrentView()
            }
            const activeId = get().lightboxMediaId ?? mediaId
            if (activeId && get().mediaItems.some((m) => m.id === activeId)) {
              await get().loadFacesForMedia(activeId)
            }
            const hit = get().persons.find((p) => p.id === String(resolvedId))
            const label = hit
              ? localizePersonName(hit.name, hit.isUnnamed)
              : (newName?.trim() ?? t('toolbar.peopleShort'))
            get().pushToast(t('toast.faceAssigned', { name: label }), 'success')
          } catch (err) {
            get().pushToast(t('toast.faceAssignFailed', { error: localizeBackendError(err) }), 'error')
          }
          return
        }
        let resolvedPersonId = personId
        if (!resolvedPersonId && newName?.trim()) {
          const trimmed = newName.trim()
          const id = `p-custom-${Date.now()}`
          const currentMedia = get().mediaItems.find((m) => m.id === mediaId)
          const fallbackAvatar =
            get().persons.find((p) => p.id === 'p-u1')?.coverAvatarUrl ??
            currentMedia?.thumbUrl ??
            ''
          set((s) => ({
            persons: [
              ...s.persons,
              {
                id,
                name: trimmed,
                isUnnamed: false,
                isHidden: false,
                coverAvatarUrl: fallbackAvatar,
                accentTone: 'var(--accent)',
              },
            ],
          }))
          resolvedPersonId = id
        }
        if (!resolvedPersonId) return
        set((s) => ({
          mediaItems: s.mediaItems.map((m) =>
            m.id === mediaId
              ? {
                  ...m,
                  faces: m.faces.map((f) =>
                    f.id === faceId ? { ...f, personId: resolvedPersonId! } : f,
                  ),
                }
              : m,
          ),
        }))
        const hit = get().persons.find((p) => p.id === resolvedPersonId)
        const label = hit
          ? localizePersonName(hit.name, hit.isUnnamed)
          : t('toolbar.peopleShort')
        get().pushToast(t('toast.faceAssigned', { name: label }), 'success')
      },
      unassignFace: async (mediaId, faceId) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.faceUnassignMock'), 'info')
          return
        }
        try {
          await backend.unassignFace(Number(faceId))
          await get().refreshPersons()
          if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
            await get().reloadMediaForCurrentView()
          }
          const activeId = get().lightboxMediaId ?? mediaId
          if (activeId && get().mediaItems.some((m) => m.id === activeId)) {
            await get().loadFacesForMedia(activeId)
          }
          get().pushToast(t('toast.faceUnassigned'), 'success')
        } catch (err) {
          get().pushToast(t('toast.faceUnassignFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      ignoreFace: async (mediaId, faceId) => {
        if (get().backendMode !== 'tauri') {
          set((s) => ({
            mediaItems: s.mediaItems.map((m) =>
              m.id === mediaId
                ? { ...m, faces: m.faces.filter((f) => f.id !== faceId) }
                : m,
            ),
          }))
          get().pushToast(t('toast.faceIgnored'), 'info')
          return
        }
        try {
          await backend.ignoreFace(Number(faceId), true)
          await get().refreshPersons()
          if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
            await get().reloadMediaForCurrentView()
          }
          const activeId = get().lightboxMediaId ?? mediaId
          if (activeId && get().mediaItems.some((m) => m.id === activeId)) {
            await get().loadFacesForMedia(activeId)
          }
          get().pushToast(t('toast.faceIgnored'), 'info')
        } catch (err) {
          get().pushToast(t('toast.faceIgnoreFailed', { error: localizeBackendError(err) }), 'error')
        }
      },

      togglePlugin: (pluginId) => {
        const plugin = get().plugins.find((p) => p.id === pluginId)
        if (!plugin || !plugin.installed) return
        const pluginLabel = localizePlugin(plugin).name

        if (get().backendMode === 'tauri') {
          void backend
            .togglePlugin(pluginId)
            .then((updated) => {
              const rev = Date.now()
              const refreshed = updated.find((p) => p.id === pluginId)
              set((s) => ({
                plugins: updated,
                mediaItems: s.mediaItems.map((m) =>
                  m.decoderPluginId === pluginId || m.mediaType === 'video'
                    ? {
                        ...m,
                        thumbUrl: withUrlParam(m.thumbUrl, 'rev', rev),
                        fullUrl: withUrlParam(m.fullUrl, 'rev', rev),
                      }
                    : m,
                ),
              }))
              get().pushToast(
                refreshed?.enabled
                  ? t('toast.pluginEnabled', { name: pluginLabel })
                  : t('toast.pluginDisabled', { name: pluginLabel }),
                'success',
              )
            })
            .catch((err) => {
              get().pushToast(t('toast.pluginToggleFailed', { error: localizeBackendError(err) }), 'error')
            })
          return
        }

        const nextEnabled = !plugin.enabled
        set((s) => ({
          plugins: s.plugins.map((p) =>
            p.id === pluginId
              ? {
                  ...p,
                  enabled: nextEnabled,
                  healthStatus: nextEnabled ? 'healthy' : 'disabled',
                }
              : p,
          ),
        }))
        get().pushToast(
          nextEnabled
            ? t('toast.pluginEnabled', { name: pluginLabel })
            : t('toast.pluginDisabled', { name: pluginLabel }),
          'success',
        )
      },
      recheckPlugins: async () => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.pluginsRecheckedMock'), 'info')
          return
        }
        try {
          const updated = await backend.getPlugins()
          set({ plugins: updated })
          get().pushToast(t('toast.pluginsRechecked'), 'success')
        } catch (err) {
          get().pushToast(t('toast.pluginsRecheckFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      setPluginExecutable: async (pluginId, executablePath) => {
        if (get().backendMode !== 'tauri') return
        try {
          const updated = await backend.setPluginExecutable(pluginId, executablePath)
          const rev = Date.now()
          set((s) => ({
            plugins: updated,
            mediaItems: s.mediaItems.map((m) => ({
              ...m,
              thumbUrl: withUrlParam(m.thumbUrl, 'rev', rev),
              fullUrl: withUrlParam(m.fullUrl, 'rev', rev),
            })),
          }))
          get().pushToast(
            executablePath ? t('toast.pluginExeUpdated') : t('toast.pluginExeReset'),
            'success',
          )
        } catch (err) {
          get().pushToast(t('toast.pluginExeFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      installPluginMock: (pluginId) => {
        const plugin = get().plugins.find((p) => p.id === pluginId)
        if (!plugin) return
        get().pushToast(t('toast.pluginPlanned', { name: localizePlugin(plugin).name }), 'info')
      },
      setHardwareMode: (hardwareMode) => {
        void get().updateAiSettings({
          hardwareMode,
          cpuThreadLimit: get().cpuThreadLimit,
          pauseOnBrowse: get().pauseAiOnBrowse,
        })
      },
      setCpuThreadLimit: (cpuThreadLimit) => {
        void get().updateAiSettings({
          hardwareMode: get().hardwareMode,
          cpuThreadLimit,
          pauseOnBrowse: get().pauseAiOnBrowse,
        })
      },
      setPauseAiOnBrowse: (pauseAiOnBrowse) => {
        void get().updateAiSettings({
          hardwareMode: get().hardwareMode,
          cpuThreadLimit: get().cpuThreadLimit,
          pauseOnBrowse: pauseAiOnBrowse,
        })
      },
      toggleAiScanPaused: () => set((s) => ({ aiScanPaused: !s.aiScanPaused })),
      setCacheLimitGb: (cacheLimitGb) => {
        set({ cacheLimitGb })
      },
      commitCacheLimitGb: async (cacheLimitGb) => {
        set({ cacheLimitGb })
        if (get().backendMode !== 'tauri') return
        try {
          const stats = await backend.setCacheLimitGb(cacheLimitGb)
          set({
            cacheFileCount: stats.fileCount,
            cacheTotalBytes: stats.totalBytes,
            cacheLimitGb: stats.limitGb,
          })
        } catch {
          // ignore transient error
        }
      },
      setStorageDirPath: async (path, migrateExisting = false) => {
        if (get().backendMode !== 'tauri') {
          const nextStorage = path?.trim() || '%LOCALAPPDATA%\\Bicasa'
          const nextCache = `${nextStorage}\\cache`
          set({
            cacheDir: nextCache,
            isCustomCacheDir: Boolean(path?.trim()),
          })
          get().pushToast(t('toast.storageDirMock', { dir: nextStorage }), 'success')
          return true
        }
        try {
          const overview = await backend.setStorageDir(path, migrateExisting)
          set({
            storageOverview: overview,
            cacheDir: overview.thumbCache.cacheDir,
            defaultCacheDir: overview.thumbCache.defaultCacheDir,
            isCustomCacheDir: overview.thumbCache.isCustom,
            cacheFileCount: overview.thumbCache.fileCount,
            cacheTotalBytes: overview.thumbCache.totalBytes,
            cacheLimitGb: overview.thumbCache.limitGb,
          })
          await Promise.all([
            get().refreshAiState(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
          get().pushToast(
            migrateExisting
              ? t('toast.storageDirMigrated', { dir: overview.storageDir })
              : path
                ? t('toast.storageDirSwitched', { dir: overview.storageDir })
                : t('toast.storageDirReset'),
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(t('toast.storageDirFailed', { error: localizeBackendError(err) }), 'error')
          return false
        }
      },
      clearCacheNow: async () => {
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.cacheClearedMock'), 'success')
          return
        }
        try {
          const freed = await backend.clearCache()
          await get().refreshCacheStats()
          const mb = (freed / (1024 * 1024)).toFixed(1)
          get().pushToast(t('toast.cacheCleared', { mb }), 'success')
        } catch (err) {
          get().pushToast(t('toast.cacheClearFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      addLibraryRoot: async (path) => {
        const trimmed = path.trim()
        if (!trimmed) return null
        if (get().backendMode !== 'tauri') {
          const newRoot: LibraryRoot = {
            id: `root-${Date.now()}`,
            path: trimmed,
            label: trimmed,
            enabled: true,
            folderCount: 0,
            mediaCount: 0,
          }
          set((s) => ({
            libraryRoots: [...s.libraryRoots, newRoot],
          }))
          get().pushToast(t('toast.rootAddedMock', { path: trimmed }), 'success')
          return newRoot
        }
        try {
          const added = await backend.addLibraryRoot(trimmed)
          const [roots, rootFolders] = await Promise.all([
            backend.getLibraryRoots(),
            backend.getFolderChildren(null, false),
          ])
          const folderMap = { ...get().folders }
          for (const rf of rootFolders) {
            const rfId = String(rf.id)
            if (!folderMap[rfId]) {
              folderMap[rfId] = mapFolderToUi(rf, [])
            }
          }
          const mappedRoots = roots.map(mapRootToUi)
          set({ libraryRoots: mappedRoots, folders: folderMap })
          get().pushToast(t('toast.rootAdded', { path: added.path }), 'success')
          if (added.rootFolderId != null) {
            get().navigateToFolder(String(added.rootFolderId))
          }
          return mappedRoots.find((r) => r.id === String(added.id)) ?? mapRootToUi(added)
        } catch (err) {
          get().pushToast(t('toast.rootAddFailed', { error: localizeBackendError(err) }), 'error')
          return null
        }
      },
      removeLibraryRoot: async (rootId) => {
        if (get().backendMode !== 'tauri') {
          set((s) => {
            const nextStatuses = { ...s.libraryRootStatuses }
            delete nextStatuses[rootId]
            return {
              libraryRoots: s.libraryRoots.filter((r) => r.id !== rootId),
              libraryRootStatuses: nextStatuses,
            }
          })
          return
        }
        try {
          await backend.removeLibraryRoot(Number(rootId))
          const roots = await backend.getLibraryRoots()
          const nextFolders = { ...get().folders }
          for (const [k, f] of Object.entries(nextFolders)) {
            if (f.rootId === rootId) delete nextFolders[k]
          }
          const nextStatuses = { ...get().libraryRootStatuses }
          delete nextStatuses[rootId]
          set({
            libraryRoots: roots.map(mapRootToUi),
            libraryRootStatuses: nextStatuses,
            folders: nextFolders,
            activeView: 'all',
            activeFolderId: '',
            personReturnStack: [],
          })
          await Promise.all([
            get().reloadMediaForCurrentView(),
            get().refreshLibraryStats(),
            get().refreshPersons(),
          ])
          get().pushToast(t('toast.rootRemoved'), 'info')
        } catch (err) {
          get().pushToast(t('toast.rootRemoveFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      recheckLibraryRoots: async (options) => {
        if (get().backendMode !== 'tauri') {
          if (!options?.silent) {
            get().pushToast(t('toast.rootsRecheckAllOnline'), 'success')
          }
          return
        }
        set({ isCheckingRoots: true })
        try {
          const rows = await backend.checkLibraryRootsAvailability()
          const nextStatuses: Record<string, LibraryRootStatus> = {}
          let offlineCount = 0
          for (const row of rows) {
            nextStatuses[String(row.rootId)] = row.status
            if (row.status !== 'online') offlineCount += 1
          }
          set({ libraryRootStatuses: nextStatuses })
          if (!options?.silent) {
            if (offlineCount > 0) {
              get().pushToast(t('toast.rootsRecheckOffline', { count: offlineCount }), 'info')
            } else {
              get().pushToast(t('toast.rootsRecheckAllOnline'), 'success')
            }
          }
        } catch (err) {
          if (!options?.silent) {
            get().pushToast(t('toast.rootsRecheckFailed', { error: localizeBackendError(err) }), 'error')
          }
        } finally {
          set({ isCheckingRoots: false })
        }
      },
      relocateLibraryRoot: async (rootId, newPath) => {
        const trimmed = newPath.trim()
        if (!trimmed) return false
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.rootRelocatedMock', { path: trimmed }), 'success')
          return true
        }
        try {
          const res = await backend.relocateLibraryRoot(Number(rootId), trimmed)
          const [rootsRaw, rootFoldersRaw] = await Promise.all([
            backend.getLibraryRoots(),
            backend.getFolderChildren(null, false),
          ])
          const prevFolders = get().folders
          const expandedIds = get().expandedFolders
          const refreshedIds = new Set<string>()
          let nextFolders: Record<string, FolderNode> = { ...prevFolders }
          for (const rf of rootFoldersRaw) {
            const rfId = String(rf.id)
            refreshedIds.add(rfId)
            nextFolders[rfId] = mapFolderToUi(rf, prevFolders[rfId]?.childrenIds ?? [])
          }
          // Refresh loaded/expanded subfolders under the relocated root so fullPath stays fresh
          const affectedExpanded = expandedIds.filter((id) => prevFolders[id]?.rootId === rootId)
          for (const fid of affectedExpanded) {
            const fidNum = Number(fid)
            if (Number.isNaN(fidNum)) continue
            const children = await backend.getFolderChildren(fidNum, false).catch(() => null)
            if (children) {
              for (const child of children) {
                refreshedIds.add(String(child.id))
              }
              nextFolders = mergeBackendFolders(nextFolders, fid, children)
            }
          }
          // Remap fullPath for any remaining cached (unexpanded) folders under this root
          // so stale old-root prefixes never linger while keeping childrenIds & counts intact
          for (const [fid, node] of Object.entries(nextFolders)) {
            if (node.rootId !== rootId || refreshedIds.has(fid)) continue
            const remapped = remapWindowsPathPrefix(res.oldPath, res.newPath, node.fullPath)
            if (remapped && remapped !== node.fullPath) {
              nextFolders[fid] = { ...node, fullPath: remapped }
            }
          }
          set((s) => ({
            libraryRoots: rootsRaw.map(mapRootToUi),
            folders: nextFolders,
            libraryRootStatuses: { ...s.libraryRootStatuses, [rootId]: 'online' },
          }))
          await Promise.all([
            get().refreshLibraryStats(),
            get().refreshFolderCounts(),
            get().reloadMediaForCurrentView(),
          ])
          const activeId = get().lightboxMediaId ?? get().selectedMediaId
          if (activeId) {
            get().syncSelectedPhotoFolderTrail(activeId)
          }
          get().pushToast(
            t('toast.rootRelocated', { path: res.newPath, media: res.updatedMedia }),
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(t('toast.rootRelocateFailed', { error: localizeBackendError(err) }), 'error')
          return false
        }
      },
      relocateFolder: async (folderId, newPath) => {
        const trimmed = newPath.trim()
        if (!trimmed) return false
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.folderRelocatedMock', { path: trimmed }), 'success')
          return true
        }
        try {
          const res = await backend.relocateFolder(Number(folderId), trimmed)
          const fidNum = Number(folderId)
          const prevFolders = get().folders
          const oldParentId = prevFolders[folderId]?.parentId ?? null
          const refreshedIds = new Set<string>()
          const refreshedParentIds = new Set<string>()
          let nextFolders: Record<string, FolderNode> = { ...prevFolders }

          // Refresh ancestors so updated name/parent_id/childrenIds stay accurate
          const ancestors = await backend.getFolderAncestors(fidNum).catch(() => [])
          const newLabel = res.newPath.split('\\').filter(Boolean).pop() ?? res.newPath
          if (nextFolders[folderId]) {
            nextFolders[folderId] = {
              ...nextFolders[folderId],
              name: newLabel,
              fullPath: res.newPath,
            }
            refreshedIds.add(folderId)
          }
          for (const anc of ancestors) {
            const ancId = String(anc.id)
            if (ancId === folderId) {
              nextFolders[ancId] = {
                ...(nextFolders[ancId] ?? {
                  id: ancId,
                  rootId: String(res.rootId),
                  parentId: anc.parentId != null ? String(anc.parentId) : null,
                  name: anc.name,
                  fullPath: anc.fullPath,
                  childrenIds: [],
                }),
                name: anc.name,
                fullPath: anc.fullPath,
                parentId: anc.parentId != null ? String(anc.parentId) : null,
              }
              refreshedIds.add(ancId)
            }
            const kids = await backend.getFolderChildren(anc.id, false).catch(() => null)
            if (kids) {
              refreshedParentIds.add(ancId)
              for (const k of kids) refreshedIds.add(String(k.id))
              nextFolders = mergeBackendFolders(nextFolders, ancId, kids)
            }
          }

          // P3G-R28-01: If moved across parents, refresh old parent's childrenIds & hasSubfolders
          if (oldParentId && !refreshedParentIds.has(oldParentId) && nextFolders[oldParentId]) {
            const oldKids = await backend
              .getFolderChildren(Number(oldParentId), false)
              .catch(() => null)
            if (oldKids) {
              nextFolders = mergeBackendFolders(nextFolders, oldParentId, oldKids)
            } else {
              const filteredChildren = nextFolders[oldParentId].childrenIds.filter(
                (id) => id !== folderId,
              )
              nextFolders[oldParentId] = {
                ...nextFolders[oldParentId],
                childrenIds: filteredChildren,
                hasSubfolders: filteredChildren.length > 0,
              }
            }
          }

          // Remap fullPath for any remaining cached descendants under this folder
          const oldDescIds = new Set(getAllDescendantFolderIds(prevFolders, folderId))
          for (const [fid, node] of Object.entries(nextFolders)) {
            if (!oldDescIds.has(fid) || refreshedIds.has(fid)) continue
            const remapped = remapWindowsPathPrefix(res.oldPath, res.newPath, node.fullPath)
            if (remapped && remapped !== node.fullPath) {
              nextFolders[fid] = { ...node, fullPath: remapped }
            }
          }

          set({ folders: nextFolders })
          await Promise.all([
            get().refreshLibraryStats(),
            get().refreshFolderCounts(),
            get().reloadMediaForCurrentView(),
          ])
          const activeId = get().lightboxMediaId ?? get().selectedMediaId
          if (activeId) {
            get().syncSelectedPhotoFolderTrail(activeId)
          }
          get().pushToast(
            t('toast.folderRelocated', { path: res.newPath, media: res.updatedMedia }),
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(t('toast.folderRelocateFailed', { error: localizeBackendError(err) }), 'error')
          return false
        }
      },
      openFolderInExplorer: async (folderId) => {
        if (get().backendMode !== 'tauri') {
          const name = get().folders[folderId]?.name ?? folderId
          get().pushToast(t('toast.openFolderExplorerMock', { name }), 'info')
          return
        }
        const fidNum = Number(folderId)
        if (Number.isNaN(fidNum)) return
        try {
          await backend.openFolderInExplorer(fidNum)
        } catch (err) {
          get().pushToast(
            t('toast.openFolderExplorerFailed', { error: localizeBackendError(err) }),
            'error',
          )
        }
      },
      batchRemoveMediaFromPerson: async (personId, mediaIds) => {
        const uniqIds = Array.from(new Set(mediaIds))
        if (uniqIds.length === 0) return false
        const person = get().persons.find((p) => p.id === personId)
        const personDisplayName = person
          ? localizePersonName(person.name, person.isUnnamed)
          : t('toolbar.peopleShort')

        if (get().backendMode !== 'tauri') {
          const removeSet = new Set(uniqIds)
          const newPid = `p-u-${Date.now()}`
          const fallbackAvatar =
            get().mediaItems.find((m) => removeSet.has(m.id))?.thumbUrl ?? ''
          set((s) => ({
            persons: [
              ...s.persons,
              {
                id: newPid,
                name: t('people.unnamedDefault'),
                isUnnamed: true,
                isHidden: false,
                coverAvatarUrl: fallbackAvatar,
                accentTone: 'var(--accent)',
              },
            ],
            mediaItems: s.mediaItems.map((m) =>
              removeSet.has(m.id)
                ? {
                    ...m,
                    faces: m.faces.map((f) =>
                      f.personId === personId ? { ...f, personId: newPid, isManual: true } : f,
                    ),
                  }
                : m,
            ),
          }))
          get().pushToast(
            t('toast.personMediaRemoved', { count: uniqIds.length, name: personDisplayName }),
            'success',
          )
          return true
        }

        try {
          const res = await backend.batchRemoveMediaFromPerson(
            Number(personId),
            uniqIds.map(Number).filter((n) => !Number.isNaN(n)),
          )
          await get().refreshPersons()
          if (res.personDeleted) {
            set((s) => ({
              selectedPersonIds: s.selectedPersonIds.filter((id) => id !== personId),
              personFilterIds: s.personFilterIds.filter((id) => id !== personId),
              personReturnStack: s.personReturnStack.flatMap((entry) => {
                if (entry.view === 'person-detail') {
                  return entry.personId === personId ? [] : [entry]
                }
                if (entry.view === 'people-filter') {
                  const nextIds = entry.personFilterIds.filter((id) => id !== personId)
                  if (nextIds.length === 0) return []
                  if (nextIds.length === 1) {
                    return [
                      {
                        ...entry,
                        view: 'person-detail',
                        personId: nextIds[0],
                        personFilterIds: [],
                      },
                    ]
                  }
                  return [{ ...entry, personFilterIds: nextIds }]
                }
                return [entry]
              }),
            }))
            if (get().activeView === 'person-detail' && get().activePersonId === personId) {
              get().navigateBackFromPersonView()
            } else if (get().activeView === 'people-filter') {
              const remainingFilter = get().personFilterIds
              if (remainingFilter.length === 0) {
                get().navigateBackFromPersonView()
              } else if (remainingFilter.length === 1) {
                set({ activeView: 'person-detail', activePersonId: remainingFilter[0] })
                await get().reloadMediaForCurrentView()
              } else {
                await get().reloadMediaForCurrentView()
              }
            }
          } else {
            await get().reloadMediaForCurrentView()
          }
          const activeId = get().lightboxMediaId ?? get().selectedMediaId
          if (activeId && get().mediaItems.some((m) => m.id === activeId)) {
            void get().loadFacesForMedia(activeId)
          }
          get().pushToast(
            t('toast.personMediaRemoved', {
              count: res.affectedMedia || uniqIds.length,
              name: personDisplayName,
            }),
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(
            t('toast.personMediaRemoveFailed', { error: localizeBackendError(err) }),
            'error',
          )
          return false
        }
      },
      saveOriginalCopy: async (mediaId) => {
        const item = get().mediaItems.find((m) => m.id === mediaId)
        if (!item) return
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.saveCopyMock', { filename: item.filename }), 'success')
          return
        }
        const dest = await saveFileDialog(item.filename)
        if (!dest) return
        try {
          await backend.saveOriginalCopy(Number(mediaId), dest)
          get().pushToast(
            t('toast.saveCopyDone', { ext: item.ext.toUpperCase().replace('.', '') }),
            'success',
          )
        } catch (err) {
          get().pushToast(t('toast.saveCopyFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      copyImageToClipboard: async (mediaId) => {
        const item = get().mediaItems.find((m) => m.id === mediaId)
        if (!item) return
        if (get().backendMode !== 'tauri') {
          get().pushToast(t('toast.copyImageMock', { filename: item.filename }), 'success')
          return
        }
        try {
          await backend.copyImageToClipboard(Number(mediaId))
          get().pushToast(t('toast.copyImageDone', { filename: item.filename }), 'success')
        } catch (err) {
          get().pushToast(t('toast.copyImageFailed', { error: localizeBackendError(err) }), 'error')
        }
      },
      openWithExternalApp: (path) => {
        if (get().backendMode === 'tauri') {
          void backend.openWithExternalApp(path).catch((err) => {
            get().pushToast(t('toast.openExternalFailed', { error: localizeBackendError(err) }), 'error')
          })
        } else {
          get().pushToast(t('toast.openExternalMock', { path }), 'info')
        }
      },
      revealInExplorer: (path) => {
        if (get().backendMode === 'tauri') {
          void backend.revealInExplorer(path).catch((err) => {
            get().pushToast(t('toast.revealExplorerFailed', { error: localizeBackendError(err) }), 'error')
          })
        } else {
          get().pushToast(t('toast.revealExplorerMock', { path }), 'info')
        }
      },

      setSearchOpen: (searchOpen) => set({ searchOpen }),
      openSettings: (tab) => {
        const nextTab = tab ?? get().settingsTab
        set({ settingsOpen: true, settingsTab: nextTab })
        if (get().backendMode === 'tauri') {
          void get().refreshCacheStats()
          void get().refreshStorageOverview()
          void get().refreshAiState()
        }
      },
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      setSettingsTab: (settingsTab) => {
        set({ settingsTab })
        if (settingsTab === 'storage' && get().backendMode === 'tauri') {
          void get().refreshStorageOverview()
        } else if (settingsTab === 'ai' && get().backendMode === 'tauri') {
          void get().refreshAiState()
        } else if (settingsTab === 'plugins' && get().backendMode === 'tauri') {
          void backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {})
        }
      },
      pushToast: (message, tone = 'info') => {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        set((s) => ({ toasts: [...s.toasts.slice(-2), { id, message, tone }] }))
        window.setTimeout(() => {
          get().dismissToast(id)
        }, 2800)
      },
      dismissToast: (id) =>
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
    }),
    {
      name: 'bicasa-v2-ui-prefs',
      partialize: (s) => ({
        leftSidebarOpen: s.leftSidebarOpen,
        leftSidebarWidth: s.leftSidebarWidth,
        rightInspectorOpen: s.rightInspectorOpen,
        rightInspectorWidth: s.rightInspectorWidth,
        gridColumns: s.gridColumns,
        showFilenames: s.showFilenames,
        sortBy: s.sortBy,
        themeId: s.themeId,
        localePref: s.localePref,
        hardwareMode: s.hardwareMode,
        cpuThreadLimit: s.cpuThreadLimit,
        pauseAiOnBrowse: s.pauseAiOnBrowse,
        cacheLimitGb: s.cacheLimitGb,
      }),
      onRehydrateStorage: () => (state) => {
        if (state?.localePref) {
          setI18nLocalePref(state.localePref)
        }
      },
    },
  ),
)

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.location.reload()
  })
}
