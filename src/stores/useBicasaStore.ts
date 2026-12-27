import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  ActiveView,
  AiModelProfile,
  AiProviderStatus,
  BatchExportProgress,
  ClusterStrictness,
  CropRecipe,
  FaceScanCounts,
  FaceScanProgress,
  FolderNode,
  FolderTrailStep,
  HardwareMode,
  LibraryRoot,
  MediaItem,
  ModelDownloadProgress,
  Person,
  PersonFilterMode,
  PluginManifest,
  SettingsTab,
  SortOption,
  StorageOverview,
  ToastMessage,
} from '@/types/bicasa'
import { applyTheme, getThemeDefinition, type ThemeId } from '@/lib/themes'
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
import {
  INITIAL_EDIT_RECIPES,
  INITIAL_FOLDERS,
  INITIAL_LIBRARY_ROOTS,
  INITIAL_MEDIA_ITEMS,
  INITIAL_PERSONS,
  INITIAL_PLUGINS,
} from '@/mocks/mockData'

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

  // Navigation actions
  navigateToAll: () => void
  navigateToFavorites: () => void
  navigateToPeople: () => void
  navigateToFolder: (folderId: string) => void
  navigateToPersonDetail: (personId: string) => void
  navigateToPeopleFilter: (personIds: string[], mode: PersonFilterMode) => void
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
    options?: { allowDuplicate?: boolean },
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
  setCacheDirPath: (path: string | null, migrateExisting?: boolean) => Promise<boolean>
  setAiModelsDirPath: (path: string | null, migrateExisting?: boolean) => Promise<boolean>
  clearCacheNow: () => Promise<void>
  addLibraryRoot: (path: string) => Promise<void>
  removeLibraryRoot: (rootId: string) => Promise<void>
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

export function sortMediaItems(list: MediaItem[], sortBy: SortOption): MediaItem[] {
  const sorted = [...list]
  switch (sortBy) {
    case 'date-desc':
      sorted.sort(
        (a, b) =>
          b.takenAt.localeCompare(a.takenAt) ||
          a.filename.localeCompare(b.filename, 'zh-Hant'),
      )
      break
    case 'date-asc':
      sorted.sort(
        (a, b) =>
          a.takenAt.localeCompare(b.takenAt) ||
          a.filename.localeCompare(b.filename, 'zh-Hant'),
      )
      break
    case 'name-asc':
      sorted.sort((a, b) => a.filename.localeCompare(b.filename, 'zh-Hant'))
      break
    case 'size-desc':
      sorted.sort(
        (a, b) =>
          b.sizeBytes - a.sizeBytes ||
          a.filename.localeCompare(b.filename, 'zh-Hant'),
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
      themeId: 'darkroom',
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
      activeFolderId: START_IN_TAURI ? '' : 'folder-root',
      activePersonId: null,
      selectedPersonIds: [],
      personFilterMode: 'and',
      personFilterIds: [],
      personFilterTotalCount: 0,
      batchExportOpen: false,
      batchExportTitle: '',
      batchExportMediaIds: [],
      batchExportProgress: null,
      pendingRenameMerge: null,
      expandedFolders: START_IN_TAURI ? [] : ['folder-root', 'folder-2026'],
      lazyLoadedFolders: START_IN_TAURI ? [] : ['folder-root', 'folder-2026'],
      refreshingFolderId: null,
      selectedMediaId: START_IN_TAURI
        ? null
        : ([...INITIAL_MEDIA_ITEMS].sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0]?.id ?? null),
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

      libraryRoots: START_IN_TAURI ? [] : INITIAL_LIBRARY_ROOTS,
      folders: START_IN_TAURI ? {} : INITIAL_FOLDERS,
      mediaItems: START_IN_TAURI ? [] : INITIAL_MEDIA_ITEMS,
      persons: START_IN_TAURI ? [] : INITIAL_PERSONS,
      editRecipes: START_IN_TAURI ? {} : INITIAL_EDIT_RECIPES,
      plugins: START_IN_TAURI ? [] : INITIAL_PLUGINS,
      toasts: [],

      initApp: async () => {
        if (!isTauriRuntime()) return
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
                  get().pushToast(`模型「${payload.profileId}」下載與驗證完成`, 'success')
                  await Promise.all([
                    get().refreshAiState(),
                    get().refreshStorageOverview(),
                    backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
                  ])
                  set((s) => (s.modelDownload?.stage === 'done' ? { modelDownload: null } : s))
                } else if (payload.stage === 'error') {
                  set({ modelDownload: null })
                  get().pushToast(`模型下載失敗：${payload.error ?? '未知錯誤'}`, 'error')
                } else if (payload.stage === 'cancelled') {
                  set({ modelDownload: null })
                  get().pushToast(`已取消下載模型「${payload.profileId}」`, 'info')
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
                      `已取消批次匯出（已複製 ${payload.exported} 張、略過 ${payload.skipped} 張）`,
                      'info',
                    )
                  } else if (payload.failed > 0) {
                    get().pushToast(
                      `批次匯出完成：成功 ${payload.exported}、略過 ${payload.skipped}、失敗 ${payload.failed}`,
                      'error',
                    )
                  } else {
                    get().pushToast(
                      `批次匯出完成：成功 ${payload.exported} 張${payload.skipped > 0 ? `（略過 ${payload.skipped} 張已存在檔）` : ''}`,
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
                    get().pushToast(`人臉掃描中止：${payload.error}`, 'error')
                  } else if (payload.total > 0) {
                    get().pushToast(
                      `人臉掃描結束：已處理 ${payload.processed}/${payload.total} 張、偵測到 ${payload.facesFound} 張人臉`,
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
                  const roots = await backend.getLibraryRoots()
                  set({ libraryRoots: roots.map(mapRootToUi) })
                  await Promise.all([
                    get().refreshLibraryStats(),
                    get().refreshFolderCounts(),
                  ])
                  get().pushToast(
                    payload.cancelled
                      ? `已停止背景掃描（已索引 ${payload.scannedFolders} 個資料夾）`
                      : `背景掃描完成：共掃描 ${payload.scannedFolders} 個資料夾、更新 ${payload.indexedMedia} 筆媒體`,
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

            const [rootsRaw, rootFoldersRaw, cache, realPlugins, gentleEnabled] = await Promise.all([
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
              const firstChildren = await backend.getFolderChildren(rf.id, false)
              folderMap = mergeBackendFolders(folderMap, rfId, firstChildren)
            }

            if (seq !== initAppSeq) return
            const firstRootFolderId = rootFoldersRaw[0] ? String(rootFoldersRaw[0].id) : ''

            set({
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
          } catch (err) {
            get().pushToast(`初始化本機圖庫失敗：${String(err)}`, 'error')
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
          const keepSelection =
            latest.userSelectedInView &&
            latest.selectedMediaId &&
            sortedItems.some((m) => m.id === latest.selectedMediaId)

          set({
            mediaItems: sortedItems,
            editRecipes: nextRecipes,
            personFilterTotalCount:
              totalOverride !== null ? totalOverride : latest.personFilterTotalCount,
            selectedMediaId: keepSelection
              ? latest.selectedMediaId
              : sortedItems[0]?.id ?? null,
          })
        } catch (err) {
          if (seq === mediaLoadSeq) {
            get().pushToast(`讀取媒體清單失敗：${String(err)}`, 'error')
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
          }))
          if (res.newlyScanned) {
            if (res.faces.length === 0 && !silentIfNoFaces) {
              get().pushToast('此照片未偵測到人臉', 'info')
            } else if (res.faces.length > 0) {
              get().pushToast(`已偵測到 ${res.faces.length} 張人臉`, 'success')
              void get().refreshPersons()
            }
          }
          return true
        } catch (err) {
          const msg = String(err)
          get().pushToast(msg, 'error')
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
          get().pushToast(`已更新分群嚴謹度為「${strictness}」（模擬）`, 'info')
          return
        }
        try {
          const saved = await backend.setClusterStrictness(strictness)
          set({ clusterStrictness: saved })
        } catch (err) {
          get().pushToast(`更新分群嚴謹度失敗：${String(err)}`, 'error')
        }
      },

      reclusterFaces: async (strictness) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast('模擬模式不支援重新分群', 'info')
          return
        }
        const target = strictness ?? get().clusterStrictness
        set({ isReclustering: true })
        try {
          const stats = await backend.reclusterFaces(target)
          set({ clusterStrictness: stats.strictness })
          await get().refreshPersons()
          const activeId = get().lightboxMediaId ?? get().selectedMediaId
          if (activeId) {
            void get().loadFacesForMedia(activeId)
          }
          if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
            void get().reloadMediaForCurrentView()
          }
          get().pushToast(
            `重新分群完成：${stats.totalFaces} 張人臉歸為 ${stats.personCount} 位人物（${stats.elapsedMs} ms）`,
            'success',
          )
        } catch (err) {
          get().pushToast(`重新分群失敗：${String(err)}`, 'error')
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
              ? '推論後端已切換為 DirectML（模擬）'
              : '推論後端已強制切換為純 CPU 模式（模擬）',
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
            get().pushToast(status.fallbackReason, 'error')
          } else {
            get().pushToast(
              status.activeProvider === 'directml'
                ? `推論後端已啟用 DirectML${status.deviceName ? `（${status.deviceName}）` : ''}`
                : `推論後端已切換為純 CPU（上限 ${status.cpuThreadLimit} 執行緒）`,
              'success',
            )
          }
        } catch (err) {
          get().pushToast(`儲存 AI 設定失敗：${String(err)}`, 'error')
        }
      },

      downloadAiModel: async (profileId) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast('模擬模式不支援下載模型', 'info')
          return
        }
        try {
          await backend.downloadAiModel(profileId)
        } catch (err) {
          set({ modelDownload: null })
          get().pushToast(`啟動模型下載失敗：${String(err)}`, 'error')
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
          get().pushToast(`已成功匯入模型「${params.profileId}」`, 'success')
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
          return true
        } catch (err) {
          get().pushToast(`匯入模型失敗：${String(err)}`, 'error')
          return false
        }
      },

      removeAiModel: async (profileId, clearFaceData) => {
        if (get().backendMode !== 'tauri') return
        try {
          const models = await backend.removeAiModel(profileId, clearFaceData)
          set({
            aiModels: models,
            mediaItems: clearFaceData
              ? get().mediaItems.map((m) => ({ ...m, faces: [] }))
              : get().mediaItems,
          })
          get().pushToast(
            clearFaceData
              ? `已移除模型「${profileId}」並清空既有人臉資料`
              : `已移除模型「${profileId}」（保留既有人臉資料）`,
            'success',
          )
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
        } catch (err) {
          get().pushToast(`移除模型失敗：${String(err)}`, 'error')
        }
      },

      switchAiModel: async (targetProfileId, confirmClearData) => {
        if (get().backendMode !== 'tauri') return
        try {
          const models = await backend.switchAiModel(targetProfileId, confirmClearData)
          set({
            aiModels: models,
            mediaItems: confirmClearData
              ? get().mediaItems.map((m) => ({ ...m, faces: [] }))
              : get().mediaItems,
          })
          get().pushToast(
            confirmClearData
              ? `已切換至「${targetProfileId}」並清除舊模型掃描結果`
              : `已將「${targetProfileId}」設為使用中模型`,
            'success',
          )
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
        } catch (err) {
          get().pushToast(`切換模型失敗：${String(err)}`, 'error')
        }
      },

      startFaceScan: async (scope, folderId) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast('模擬模式不支援背景人臉掃描', 'info')
          return
        }
        const activeModel = get().aiModels.find((m) => m.active)
        if (!activeModel) {
          get().pushToast('請先在「設定 → AI 與硬體」下載並啟用人臉辨識模型', 'info')
          get().openSettings('ai')
          return
        }
        try {
          const fidNum = folderId != null && folderId !== '' ? Number(folderId) : null
          await backend.startFaceScan(scope, fidNum)
          get().pushToast(
            scope === 'folder' ? '已啟動資料夾人臉掃描佇列' : '已啟動全圖庫人臉掃描佇列',
            'info',
          )
        } catch (err) {
          get().pushToast(`無法啟動人臉掃描：${String(err)}`, 'error')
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
            get().pushToast(`已將 ${result} 個失敗項目重設為待掃描`, 'success')
          } else {
            const mb = (result / (1024 * 1024)).toFixed(1)
            set((s) => ({
              mediaItems: s.mediaItems.map((m) => ({ ...m, faces: [] })),
            }))
            get().pushToast(`已清空全部人臉資料與頭像（釋放 ${mb} MB）`, 'success')
          }
          await Promise.all([
            get().refreshAiState(),
            get().refreshStorageOverview(),
          ])
        } catch (err) {
          get().pushToast(`重設人臉資料失敗：${String(err)}`, 'error')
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
        get().pushToast(`已切換主題為「${getThemeDefinition(themeId).name}」`, 'info')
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
                const hasUnscannedChild = children.some((c) => !c.lastScannedAt)
                const shouldAutoScan =
                  hasUnscannedChild ||
                  (cur.mediaItems.length === 0 && children.some((c) => c.hasSubfolders))
                if (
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
                get().pushToast(`讀取資料夾失敗：${String(err)}`, 'error')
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
        if (get().backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        mediaLoadSeq += 1
        set({
          activeView: 'person-detail',
          activePersonId: personId,
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
          selectedPhotoFolderTrail: [],
          mediaLoadLimit: 5000,
        })
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      navigateToPeopleFilter: (personIds, mode) => {
        if (get().backendMode === 'tauri') void backend.cancelVideoTranscodes().catch(() => {})
        trailRequestSeq += 1
        mediaLoadSeq += 1
        const uniq = Array.from(new Set(personIds))
        if (uniq.length === 0) return
        if (uniq.length === 1) {
          get().navigateToPersonDetail(uniq[0])
          return
        }
        set({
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
        })
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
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
                get().pushToast(`展開資料夾失敗：${String(err)}`, 'error')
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
              `已開始背景遞迴重新整理「${folderName}」（未異動檔案會自動跳過）`,
              'info',
            )
            return
          }
          const fidNum = Number(folderId)
          void backend
            .refreshFolder(fidNum)
            .then(async (res) => {
              set((s) => ({
                folders: mergeBackendFolders(s.folders, folderId, res.children),
              }))
              if (get().activeView === 'folder' && get().activeFolderId === folderId) {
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
                  ? `已重新整理「${folderName}」（並背景同步子資料夾）`
                  : `已重新整理「${folderName}」（更新 ${res.updatedCount} 筆檔案）`,
                'success',
              )
            })
            .catch((err) => {
              get().pushToast(`重新整理失敗：${String(err)}`, 'error')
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
          get().pushToast(`已重新整理「${folderName}」（模擬懶掃描）`, 'success')
        }, 420)
      },
      startIndexRoot: (rootId) => {
        if (get().backendMode !== 'tauri') return
        const idNum = Number(rootId)
        if (Number.isNaN(idNum)) return
        void backend.startIndexRoot(idNum).catch((err) => {
          get().pushToast(`無法啟動背景掃描：${String(err)}`, 'error')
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
          get().pushToast(`無法啟動子資料夾掃描：${String(err)}`, 'error')
        })
      },
      setGentleBgIndex: async (enabled) => {
        set({ gentleBgIndex: enabled })
        if (get().backendMode !== 'tauri') return
        try {
          await backend.setGentleBgIndex(enabled)
          get().pushToast(
            enabled ? '已開啟背景索引' : '已暫停背景索引',
            'info',
          )
        } catch (err) {
          get().pushToast(`更新背景索引設定失敗：${String(err)}`, 'error')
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
            get().pushToast(`無法定位目錄：${String(err)}`, 'error')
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
        get().pushToast(`已在目錄樹定位：「${target.name}」`, 'info')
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
          get().pushToast('請先在「設定 → 外掛管理」啟用 Crop 編輯外掛', 'info')
          return
        }
        const { lightboxMediaId, selectedMediaId, rightInspectorOpen } = get()
        const target = lightboxMediaId ?? selectedMediaId
        if (!target) return
        const item = get().mediaItems.find((m) => m.id === target)
        if (!item || item.mediaType === 'video') {
          get().pushToast('Crop 裁切外掛目前僅支援靜態照片', 'info')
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
                s.pushToast('尚未安裝人臉辨識模型，請前往「設定 → AI 與硬體」下載', 'info')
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
              get().pushToast(confirmed ? '已加入收藏' : '已取消收藏', 'info')
            })
            .catch((err) => {
              get().pushToast(`更新收藏失敗：${String(err)}`, 'error')
            })
          return
        }
        get().pushToast(nextFav ? '已加入收藏' : '已取消收藏', 'info')
      },
      saveCropRecipe: async (mediaId, recipe) => {
        if (get().backendMode === 'tauri') {
          try {
            await backend.saveEditRecipe(Number(mediaId), JSON.stringify(recipe))
          } catch (err) {
            get().pushToast(`儲存編輯設定失敗：${String(err)}`, 'error')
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
        get().pushToast('已非破壞性儲存裁切設定（原檔未變更）', 'success')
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
        get().pushToast('已還原為原始照片比例', 'info')
      },

      renamePerson: (personId, newName, options) => {
        const trimmed = newName.trim()
        if (trimmed && !options?.allowDuplicate) {
          const matched = get().persons.find(
            (p) =>
              p.id !== personId &&
              !p.isUnnamed &&
              p.name.trim().toLowerCase() === trimmed.toLowerCase(),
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
                mapped.isUnnamed ? '已恢復為未命名人物' : `已將人物重新命名為「${mapped.name}」`,
                'success',
              )
            })
            .catch((err) => {
              get().pushToast(`重新命名失敗：${String(err)}`, 'error')
            })
          return
        }
        if (!trimmed) return
        set((s) => ({
          persons: s.persons.map((p) =>
            p.id === personId ? { ...p, name: trimmed, isUnnamed: false } : p,
          ),
        }))
        get().pushToast(`已將人物重新命名為「${trimmed}」`, 'success')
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
              }))
              const activeId = get().lightboxMediaId ?? get().selectedMediaId
              if (activeId) void get().loadFacesForMedia(activeId)
              if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
                await get().reloadMediaForCurrentView()
              }
              get().pushToast(`已將「${src.name}」合併至「${dst.name}」`, 'success')
            })
            .catch((err) => {
              get().pushToast(`合併人物失敗：${String(err)}`, 'error')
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
        }))
        get().pushToast(`已將「${src.name}」合併至「${dst.name}」`, 'success')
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
                nextHidden ? `已隱藏「${person.name}」` : `已顯示「${person.name}」`,
                'info',
              )
            })
            .catch((err) => {
              set((s) => ({
                persons: s.persons.map((p) =>
                  p.id === personId ? { ...p, isHidden: person.isHidden } : p,
                ),
              }))
              get().pushToast(`更新隱藏狀態失敗：${String(err)}`, 'error')
            })
          return
        }
        get().pushToast(
          person.isHidden ? `已顯示「${person.name}」` : `已隱藏「${person.name}」`,
          'info',
        )
      },
      setShowHiddenPersons: (show) => set({ showHiddenPersons: show }),
      setPersonCoverFace: async (personId, faceId) => {
        if (get().backendMode !== 'tauri') return
        try {
          await backend.setPersonCoverFace(Number(personId), Number(faceId))
          await get().refreshPersons()
          get().pushToast('已更新人物封面頭像', 'success')
        } catch (err) {
          get().pushToast(`更新封面頭像失敗：${String(err)}`, 'error')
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
            await Promise.all([
              get().refreshPersons(),
              get().loadFacesForMedia(mediaId),
            ])
            const label =
              get().persons.find((p) => p.id === String(resolvedId))?.name ??
              newName?.trim() ??
              '人物'
            get().pushToast(`已將此人臉指派給「${label}」`, 'success')
          } catch (err) {
            get().pushToast(`指派人臉失敗：${String(err)}`, 'error')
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
        const label = get().persons.find((p) => p.id === resolvedPersonId)?.name ?? '人物'
        get().pushToast(`已將此人臉指派給「${label}」`, 'success')
      },
      unassignFace: async (mediaId, faceId) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast('模擬模式已示意移出群組', 'info')
          return
        }
        try {
          await backend.unassignFace(Number(faceId))
          await Promise.all([
            get().refreshPersons(),
            get().loadFacesForMedia(mediaId),
          ])
          if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
            void get().reloadMediaForCurrentView()
          }
          get().pushToast('已將此人臉移出原群組並獨立為未命名人物', 'success')
        } catch (err) {
          get().pushToast(`移出群組失敗：${String(err)}`, 'error')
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
          get().pushToast('已忽略此誤偵測人臉', 'info')
          return
        }
        try {
          await backend.ignoreFace(Number(faceId), true)
          await Promise.all([
            get().refreshPersons(),
            get().loadFacesForMedia(mediaId),
          ])
          if (get().activeView === 'person-detail' || get().activeView === 'people-filter') {
            void get().reloadMediaForCurrentView()
          }
          get().pushToast('已忽略此誤偵測人臉', 'info')
        } catch (err) {
          get().pushToast(`忽略人臉失敗：${String(err)}`, 'error')
        }
      },

      togglePlugin: (pluginId) => {
        const plugin = get().plugins.find((p) => p.id === pluginId)
        if (!plugin || !plugin.installed) return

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
                `${refreshed?.enabled ? '已啟用' : '已停用'}外掛「${plugin.name}」`,
                'success',
              )
            })
            .catch((err) => {
              get().pushToast(`切換外掛失敗：${String(err)}`, 'error')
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
        get().pushToast(`${nextEnabled ? '已啟用' : '已停用'}外掛「${plugin.name}」`, 'success')
      },
      recheckPlugins: async () => {
        if (get().backendMode !== 'tauri') {
          get().pushToast('已重新檢查模擬外掛狀態', 'info')
          return
        }
        try {
          const updated = await backend.getPlugins()
          set({ plugins: updated })
          get().pushToast('已完成外掛狀態與健康檢查', 'success')
        } catch (err) {
          get().pushToast(`檢查外掛失敗：${String(err)}`, 'error')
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
            executablePath ? '已更新外掛執行檔路徑並完成偵測' : '已重設為自動偵測 PATH',
            'success',
          )
        } catch (err) {
          get().pushToast(`設定執行檔失敗：${String(err)}`, 'error')
        }
      },
      installPluginMock: (pluginId) => {
        const plugin = get().plugins.find((p) => p.id === pluginId)
        if (!plugin) return
        get().pushToast(`「${plugin.name}」將於 ${plugin.phaseLabel ?? '後續階段'} 正式推出`, 'info')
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
      setCacheDirPath: async (path, migrateExisting = false) => {
        if (get().backendMode !== 'tauri') {
          const nextDir = path?.trim() || get().defaultCacheDir
          set({ cacheDir: nextDir, isCustomCacheDir: Boolean(path?.trim()) })
          get().pushToast(`已模擬變更快取路徑：${nextDir}`, 'success')
          return true
        }
        try {
          const stats = await backend.setCacheDir(path, migrateExisting)
          set({
            cacheDir: stats.cacheDir,
            defaultCacheDir: stats.defaultCacheDir,
            isCustomCacheDir: stats.isCustom,
            cacheFileCount: stats.fileCount,
            cacheTotalBytes: stats.totalBytes,
            cacheLimitGb: stats.limitGb,
          })
          get().pushToast(
            migrateExisting
              ? `已搬移快取並更新路徑為「${stats.cacheDir}」`
              : path
                ? `已切換快取路徑為「${stats.cacheDir}」（原快取保留未刪）`
                : '已重設為預設快取目錄',
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(`變更快取路徑失敗：${String(err)}`, 'error')
          return false
        }
      },
      setAiModelsDirPath: async (path, migrateExisting = false) => {
        if (get().backendMode !== 'tauri') {
          get().pushToast('模擬模式不支援變更模型目錄', 'info')
          return false
        }
        try {
          const overview = await backend.setAiModelsDir(path, migrateExisting)
          set({ storageOverview: overview })
          await Promise.all([
            get().refreshAiState(),
            backend.getPlugins().then((p) => set({ plugins: p })).catch(() => {}),
          ])
          get().pushToast(
            migrateExisting
              ? `已搬移模型並更新目錄為「${overview.aiModels.dir}」`
              : path
                ? `已切換模型目錄為「${overview.aiModels.dir}」（原檔案保留未刪）`
                : '已重設為預設模型目錄',
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(`變更 AI 模型目錄失敗：${String(err)}`, 'error')
          return false
        }
      },
      clearCacheNow: async () => {
        if (get().backendMode !== 'tauri') {
          get().pushToast('已清理模擬縮圖快取（釋放 1.42 GB）', 'success')
          return
        }
        try {
          const freed = await backend.clearCache()
          await get().refreshCacheStats()
          const mb = (freed / (1024 * 1024)).toFixed(1)
          get().pushToast(`已清理縮圖快取（釋放 ${mb} MB）`, 'success')
        } catch (err) {
          get().pushToast(`清理快取失敗：${String(err)}`, 'error')
        }
      },
      addLibraryRoot: async (path) => {
        const trimmed = path.trim()
        if (!trimmed) return
        if (get().backendMode !== 'tauri') {
          set((s) => ({
            libraryRoots: [
              ...s.libraryRoots,
              {
                id: `root-${Date.now()}`,
                path: trimmed,
                label: trimmed,
                enabled: true,
                folderCount: 0,
                mediaCount: 0,
              },
            ],
          }))
          get().pushToast(`已新增圖庫根目錄「${trimmed}」（模擬）`, 'success')
          return
        }
        try {
          const added = await backend.addLibraryRoot(trimmed)
          const [roots, rootFolders] = await Promise.all([
            backend.getLibraryRoots(),
            backend.getFolderChildren(null, false),
          ])
          let folderMap = { ...get().folders }
          for (const rf of rootFolders) {
            const rfId = String(rf.id)
            if (!folderMap[rfId]) {
              folderMap[rfId] = mapFolderToUi(rf, [])
            }
          }
          set({ libraryRoots: roots.map(mapRootToUi), folders: folderMap })
          get().pushToast(`已新增圖庫根目錄「${added.path}」`, 'success')
          if (added.rootFolderId != null) {
            get().navigateToFolder(String(added.rootFolderId))
          }
        } catch (err) {
          get().pushToast(`新增根目錄失敗：${String(err)}`, 'error')
        }
      },
      removeLibraryRoot: async (rootId) => {
        if (get().backendMode !== 'tauri') {
          set((s) => ({ libraryRoots: s.libraryRoots.filter((r) => r.id !== rootId) }))
          return
        }
        try {
          await backend.removeLibraryRoot(Number(rootId))
          const roots = await backend.getLibraryRoots()
          const nextFolders = { ...get().folders }
          for (const [k, f] of Object.entries(nextFolders)) {
            if (f.rootId === rootId) delete nextFolders[k]
          }
          set({
            libraryRoots: roots.map(mapRootToUi),
            folders: nextFolders,
            activeView: 'all',
            activeFolderId: '',
          })
          await get().reloadMediaForCurrentView()
          get().pushToast('已移除圖庫根目錄（未刪除硬碟原檔）', 'info')
        } catch (err) {
          get().pushToast(`移除根目錄失敗：${String(err)}`, 'error')
        }
      },
      saveOriginalCopy: async (mediaId) => {
        const item = get().mediaItems.find((m) => m.id === mediaId)
        if (!item) return
        if (get().backendMode !== 'tauri') {
          get().pushToast(`模擬：另存原檔副本「${item.filename}」`, 'success')
          return
        }
        const dest = await saveFileDialog(item.filename)
        if (!dest) return
        try {
          await backend.saveOriginalCopy(Number(mediaId), dest)
          get().pushToast(`已另存原檔副本（${item.ext.toUpperCase().replace('.', '')}）`, 'success')
        } catch (err) {
          get().pushToast(`另存原檔失敗：${String(err)}`, 'error')
        }
      },
      copyImageToClipboard: async (mediaId) => {
        const item = get().mediaItems.find((m) => m.id === mediaId)
        if (!item) return
        if (get().backendMode !== 'tauri') {
          get().pushToast(`模擬：已複製「${item.filename}」至剪貼簿`, 'success')
          return
        }
        try {
          await backend.copyImageToClipboard(Number(mediaId))
          get().pushToast(`已複製影像至剪貼簿：${item.filename}`, 'success')
        } catch (err) {
          get().pushToast(`複製影像失敗：${String(err)}`, 'error')
        }
      },
      openWithExternalApp: (path) => {
        if (get().backendMode === 'tauri') {
          void backend.openWithExternalApp(path).catch((err) => {
            get().pushToast(`無法以外部程式開啟：${String(err)}`, 'error')
          })
        } else {
          get().pushToast(`模擬：以外部系統程式開啟 ${path}`, 'info')
        }
      },
      revealInExplorer: (path) => {
        if (get().backendMode === 'tauri') {
          void backend.revealInExplorer(path).catch((err) => {
            get().pushToast(`開啟檔案總管失敗：${String(err)}`, 'error')
          })
        } else {
          get().pushToast(`模擬：在檔案總管中顯示 ${path}`, 'info')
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
        hardwareMode: s.hardwareMode,
        cpuThreadLimit: s.cpuThreadLimit,
        pauseAiOnBrowse: s.pauseAiOnBrowse,
        cacheLimitGb: s.cacheLimitGb,
      }),
    },
  ),
)

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.location.reload()
  })
}
