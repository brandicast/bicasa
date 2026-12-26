import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  ActiveView,
  CropRecipe,
  FolderNode,
  HardwareMode,
  LibraryRoot,
  MediaItem,
  Person,
  PluginManifest,
  SettingsTab,
  SortOption,
  ToastMessage,
} from '@/types/bicasa'
import { applyTheme, getThemeDefinition, type ThemeId } from '@/lib/themes'
import {
  backend,
  isTauriRuntime,
  mapFolderToUi,
  mapMediaToUi,
  mapRootToUi,
  saveFileDialog,
  type BackendFolder,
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

let unlistenScanProgress: (() => void) | null = null
let unlistenSubtreeUpdated: (() => void) | null = null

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

  // Transient view & navigation state
  activeView: ActiveView
  activeFolderId: string
  activePersonId: string | null
  expandedFolders: string[]
  lazyLoadedFolders: string[]
  refreshingFolderId: string | null
  selectedMediaId: string | null
  userSelectedInView: boolean
  lightboxMediaId: string | null
  isCropMode: boolean
  inspectorWasOpenBeforeCrop: boolean
  showFaceOverlay: boolean
  savedGridScrollOffset: number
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
  toggleFolderExpanded: (folderId: string) => void
  refreshFolder: (folderId: string) => void
  startIndexRoot: (rootId: string) => void
  cancelIndexRoot: () => void

  // Viewer & Editor actions
  setSelectedMediaId: (id: string | null) => void
  openLightbox: (mediaId: string) => void
  closeLightbox: () => void
  stepLightbox: (delta: number, visibleIds: string[]) => void
  enterCropMode: () => void
  exitCropMode: () => void
  toggleFaceOverlay: () => void
  setSavedGridScrollOffset: (offset: number) => void

  // Media mutations
  toggleFavorite: (mediaId: string) => void
  saveCropRecipe: (mediaId: string, recipe: CropRecipe) => void
  resetCropRecipe: (mediaId: string) => void

  // People mutations
  renamePerson: (personId: string, newName: string) => void
  mergePersons: (sourceId: string, targetId: string) => void
  toggleHidePerson: (personId: string) => void
  setShowHiddenPersons: (show: boolean) => void
  assignFaceToPerson: (
    mediaId: string,
    faceId: string,
    targetPersonIdOrName: { personId?: string; newName?: string },
  ) => void

  // Plugins & settings
  togglePlugin: (pluginId: string) => void
  installPluginMock: (pluginId: string) => void
  setHardwareMode: (mode: HardwareMode) => void
  setCpuThreadLimit: (limit: number) => void
  setPauseAiOnBrowse: (enabled: boolean) => void
  toggleAiScanPaused: () => void
  setCacheLimitGb: (gb: number) => void
  setCacheDirPath: (path: string | null) => Promise<boolean>
  clearCacheNow: () => Promise<void>
  addLibraryRoot: (path: string) => Promise<void>
  removeLibraryRoot: (rootId: string) => Promise<void>
  saveOriginalCopy: (mediaId: string) => Promise<void>
  copyImageToClipboard: (mediaId: string) => Promise<void>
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
    }
  }

  return sortMediaItems(list, state.sortBy)
}

export const useBicasaStore = create<BicasaState>()(
  persist(
    (set, get) => ({
      backendMode: 'mock',
      isInitializing: false,
      isLoadingMedia: false,
      scanProgress: null,
      autoScanningFolderId: null,
      globalTotalMedia: 0,
      globalFavoriteCount: 0,
      unscannedFolderCount: 0,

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

      activeView: 'all',
      activeFolderId: 'folder-root',
      activePersonId: null,
      expandedFolders: ['folder-root', 'folder-2026'],
      lazyLoadedFolders: ['folder-root', 'folder-2026'],
      refreshingFolderId: null,
      selectedMediaId:
        [...INITIAL_MEDIA_ITEMS].sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0]?.id ?? null,
      userSelectedInView: false,
      lightboxMediaId: null,
      isCropMode: false,
      inspectorWasOpenBeforeCrop: false,
      showFaceOverlay: true,
      savedGridScrollOffset: 0,
      aiScanPaused: false,
      aiScanProgress: 74,
      showHiddenPersons: false,

      searchOpen: false,
      settingsOpen: false,
      settingsTab: 'general',

      libraryRoots: INITIAL_LIBRARY_ROOTS,
      folders: INITIAL_FOLDERS,
      mediaItems: INITIAL_MEDIA_ITEMS,
      persons: INITIAL_PERSONS,
      editRecipes: INITIAL_EDIT_RECIPES,
      plugins: INITIAL_PLUGINS,
      toasts: [],

      initApp: async () => {
        if (!isTauriRuntime()) return
        set({ isInitializing: true, backendMode: 'tauri' })

        try {
          if (unlistenScanProgress) {
            unlistenScanProgress()
            unlistenScanProgress = null
          }
          if (unlistenSubtreeUpdated) {
            unlistenSubtreeUpdated()
            unlistenSubtreeUpdated = null
          }
          unlistenSubtreeUpdated = await backend.onSubtreeUpdated(async (payload) => {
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
          })
          unlistenScanProgress = await backend.onScanProgress(async (payload) => {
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
          })

          const [rootsRaw, rootFoldersRaw, cache] = await Promise.all([
            backend.getLibraryRoots(),
            backend.getFolderChildren(null, false),
            backend.getCacheSettings(),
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
            mediaItems: [],
            editRecipes: {},
            selectedMediaId: null,
            userSelectedInView: false,
          })

          await Promise.all([
            get().reloadMediaForCurrentView(),
            get().refreshLibraryStats(),
            get().refreshFolderCounts(),
          ])
        } catch (err) {
          get().pushToast(`初始化本機圖庫失敗：${String(err)}`, 'error')
        } finally {
          set({ isInitializing: false })
        }
      },

      reloadMediaForCurrentView: async () => {
        const state = get()
        if (state.backendMode !== 'tauri') return
        if (state.activeView === 'people' || state.activeView === 'person-detail') return

        set({ isLoadingMedia: true })
        try {
          const scope =
            state.activeView === 'favorites'
              ? 'favorites'
              : state.activeView === 'folder' && state.activeFolderId
                ? 'folder'
                : 'all'
          const folderIdNum =
            scope === 'folder' ? Number(state.activeFolderId) : undefined
          const rawList = await backend.getMediaList({
            scope,
            folderId: folderIdNum ?? null,
            includeSubfolders: scope === 'folder',
            sortBy: state.sortBy,
            limit: 5000,
          })

          const nextItems: MediaItem[] = []
          const nextRecipes: Record<string, CropRecipe> = { ...state.editRecipes }
          for (const raw of rawList) {
            const { item, recipe } = mapMediaToUi(raw)
            nextItems.push(item)
            if (recipe) {
              nextRecipes[item.id] = recipe
            }
          }

          const sortedItems = sortMediaItems(nextItems, state.sortBy)
          const latest = get()
          const keepSelection =
            latest.userSelectedInView &&
            latest.selectedMediaId &&
            sortedItems.some((m) => m.id === latest.selectedMediaId)

          set({
            mediaItems: sortedItems,
            editRecipes: nextRecipes,
            selectedMediaId: keepSelection
              ? latest.selectedMediaId
              : sortedItems[0]?.id ?? null,
          })
        } catch (err) {
          get().pushToast(`讀取媒體清單失敗：${String(err)}`, 'error')
        } finally {
          set({ isLoadingMedia: false })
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

      toggleLeftSidebar: () => set((s) => ({ leftSidebarOpen: !s.leftSidebarOpen })),
      setLeftSidebarWidth: (w) =>
        set({ leftSidebarWidth: Math.min(360, Math.max(200, Math.round(w))) }),
      toggleRightInspector: () =>
        set((s) => (s.isCropMode ? s : { rightInspectorOpen: !s.rightInspectorOpen })),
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
        set({
          activeView: 'all',
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
        })
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      navigateToFavorites: () => {
        set({
          activeView: 'favorites',
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
        })
        if (get().backendMode === 'tauri') {
          void get().reloadMediaForCurrentView()
        }
      },
      navigateToPeople: () =>
        set({ activeView: 'people', lightboxMediaId: null, isCropMode: false }),
      navigateToFolder: (folderId) => {
        set((s) => ({
          activeView: 'folder',
          activeFolderId: folderId,
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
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

                // Option A (refined): Any non-root folder with <= 40 subfolders that still has
                // unscanned children automatically scans them in the background — even if the folder
                // itself contains loose photos (e.g. `1996\PIC00498.jpg` alongside 15 subfolders).
                const cur = get()
                const node = cur.folders[folderId]
                const hasUnscannedChild = children.some((c) => !c.lastScannedAt)
                if (
                  node &&
                  node.parentId !== null &&
                  cur.activeView === 'folder' &&
                  cur.activeFolderId === folderId &&
                  children.length > 0 &&
                  children.length <= 40 &&
                  hasUnscannedChild
                ) {
                  set({ autoScanningFolderId: folderId })
                  void backend.scanFolderSubtree(fidNum, 40).catch(() => {
                    set({ autoScanningFolderId: null })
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
      navigateToPersonDetail: (personId) =>
        set({
          activeView: 'person-detail',
          activePersonId: personId,
          lightboxMediaId: null,
          isCropMode: false,
          savedGridScrollOffset: 0,
          userSelectedInView: false,
          selectedMediaId: null,
        }),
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
        const folderName = get().folders[folderId]?.name ?? folderId
        set({ refreshingFolderId: folderId })

        if (get().backendMode === 'tauri') {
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
              void get().refreshFolderCounts()
              void get().refreshLibraryStats()
              get().pushToast(
                `已重新整理「${folderName}」（更新 ${res.updatedCount} 筆檔案）`,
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

      setSelectedMediaId: (id) =>
        set({ selectedMediaId: id, userSelectedInView: id !== null }),
      openLightbox: (mediaId) =>
        set({
          selectedMediaId: mediaId,
          userSelectedInView: true,
          lightboxMediaId: mediaId,
          isCropMode: false,
        }),
      closeLightbox: () =>
        set((s) => ({
          lightboxMediaId: null,
          isCropMode: false,
          rightInspectorOpen: s.isCropMode ? s.inspectorWasOpenBeforeCrop : s.rightInspectorOpen,
        })),
      stepLightbox: (delta, visibleIds) => {
        const current = get().lightboxMediaId
        if (!current || visibleIds.length === 0) return
        const idx = visibleIds.indexOf(current)
        if (idx === -1) return
        const nextIdx = (idx + delta + visibleIds.length) % visibleIds.length
        const nextId = visibleIds[nextIdx]
        set({ lightboxMediaId: nextId, selectedMediaId: nextId })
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
      toggleFaceOverlay: () => set((s) => ({ showFaceOverlay: !s.showFaceOverlay })),
      setSavedGridScrollOffset: (offset) => set({ savedGridScrollOffset: offset }),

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
      saveCropRecipe: (mediaId, recipe) => {
        set((s) => ({
          editRecipes: { ...s.editRecipes, [mediaId]: recipe },
        }))
        if (get().backendMode === 'tauri') {
          void backend
            .saveEditRecipe(Number(mediaId), JSON.stringify(recipe))
            .then(() => {
              get().pushToast('已非破壞性儲存裁切設定（原檔未變更）', 'success')
            })
            .catch((err) => {
              get().pushToast(`儲存編輯設定失敗：${String(err)}`, 'error')
            })
          return
        }
        get().pushToast('已非破壞性儲存裁切設定（原檔未變更）', 'success')
      },
      resetCropRecipe: (mediaId) => {
        set((s) => {
          const next = { ...s.editRecipes }
          delete next[mediaId]
          return { editRecipes: next }
        })
        if (get().backendMode === 'tauri') {
          void backend.resetEditRecipe(Number(mediaId)).catch(() => {})
        }
        get().pushToast('已還原為原始照片比例', 'info')
      },

      renamePerson: (personId, newName) => {
        const trimmed = newName.trim()
        if (!trimmed) return
        set((s) => ({
          persons: s.persons.map((p) =>
            p.id === personId ? { ...p, name: trimmed, isUnnamed: false } : p,
          ),
        }))
        get().pushToast(`已將人物重新命名為「${trimmed}」`, 'success')
      },
      mergePersons: (sourceId, targetId) => {
        if (sourceId === targetId) return
        const src = get().persons.find((p) => p.id === sourceId)
        const dst = get().persons.find((p) => p.id === targetId)
        if (!src || !dst) return
        set((s) => ({
          mediaItems: s.mediaItems.map((m) => ({
            ...m,
            faces: m.faces.map((f) =>
              f.personId === sourceId ? { ...f, personId: targetId } : f,
            ),
          })),
          persons: s.persons.filter((p) => p.id !== sourceId),
          activePersonId: s.activePersonId === sourceId ? targetId : s.activePersonId,
        }))
        get().pushToast(`已將「${src.name}」合併至「${dst.name}」`, 'success')
      },
      toggleHidePerson: (personId) => {
        const person = get().persons.find((p) => p.id === personId)
        if (!person) return
        set((s) => ({
          persons: s.persons.map((p) =>
            p.id === personId ? { ...p, isHidden: !p.isHidden } : p,
          ),
        }))
        get().pushToast(
          person.isHidden ? `已顯示「${person.name}」` : `已隱藏「${person.name}」`,
          'info',
        )
      },
      setShowHiddenPersons: (show) => set({ showHiddenPersons: show }),
      assignFaceToPerson: (mediaId, faceId, target) => {
        const { personId, newName } = target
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
                accentTone: '#3b82f6',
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

      togglePlugin: (pluginId) => {
        const plugin = get().plugins.find((p) => p.id === pluginId)
        if (!plugin || !plugin.installed) return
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
      installPluginMock: (pluginId) => {
        const plugin = get().plugins.find((p) => p.id === pluginId)
        if (!plugin) return
        get().pushToast(`「${plugin.name}」將於 ${plugin.phaseLabel ?? '後續階段'} 正式推出`, 'info')
      },
      setHardwareMode: (hardwareMode) => {
        set({ hardwareMode })
        get().pushToast(
          hardwareMode === 'directml'
            ? '推論後端已切換為 DirectML（自動支援 AMD / NVIDIA / Intel）'
            : '推論後端已強制切換為純 CPU 模式',
          'info',
        )
      },
      setCpuThreadLimit: (cpuThreadLimit) => set({ cpuThreadLimit }),
      setPauseAiOnBrowse: (pauseAiOnBrowse) => set({ pauseAiOnBrowse }),
      toggleAiScanPaused: () => set((s) => ({ aiScanPaused: !s.aiScanPaused })),
      setCacheLimitGb: (cacheLimitGb) => {
        set({ cacheLimitGb })
        if (get().backendMode === 'tauri') {
          void backend.setCacheLimitGb(cacheLimitGb).catch(() => {})
        }
      },
      setCacheDirPath: async (path) => {
        if (get().backendMode !== 'tauri') {
          const nextDir = path?.trim() || get().defaultCacheDir
          set({ cacheDir: nextDir, isCustomCacheDir: Boolean(path?.trim()) })
          get().pushToast(`已模擬變更快取路徑：${nextDir}`, 'success')
          return true
        }
        try {
          const stats = await backend.setCacheDir(path)
          set({
            cacheDir: stats.cacheDir,
            defaultCacheDir: stats.defaultCacheDir,
            isCustomCacheDir: stats.isCustom,
            cacheFileCount: stats.fileCount,
            cacheTotalBytes: stats.totalBytes,
            cacheLimitGb: stats.limitGb,
          })
          get().pushToast(
            path ? `快取路徑已更新為「${stats.cacheDir}」` : '快取路徑已重設為預設目錄',
            'success',
          )
          return true
        } catch (err) {
          get().pushToast(`變更快取路徑失敗：${String(err)}`, 'error')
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
        set((s) => ({ settingsOpen: true, settingsTab: tab ?? s.settingsTab }))
        if (get().backendMode === 'tauri') {
          void get().refreshCacheStats()
        }
      },
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      setSettingsTab: (settingsTab) => {
        set({ settingsTab })
        if (settingsTab === 'general' && get().backendMode === 'tauri') {
          void get().refreshCacheStats()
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
