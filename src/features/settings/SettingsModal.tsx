import { useEffect, useState } from 'react'
import bicasaIcon from '@/assets/bicasa-icon-64.png'
import {
  AlertTriangle,
  Check,
  Cpu,
  Database,
  Download,
  FileCode2,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  HardDrive,
  Info,
  Keyboard,
  Loader2,
  Palette,
  Pause,
  Play,
  Puzzle,
  RefreshCw,
  RotateCcw,
  ScanFace,
  Square,
  Trash2,
  Upload,
} from 'lucide-react'
import { useLocale, useT, type TranslateFn } from '@/i18n'
import { localizeAiModel, localizeBackendError, localizePlugin } from '@/i18n/localizeBackend'
import {
  BICASA_THEMES,
  getLocalizedThemeName,
  getLocalizedThemeSubtitle,
} from '@/lib/themes'
import {
  backend,
  formatBackupDefaultFilename,
  pickDirectoryDialog,
  pickExecutableDialog,
  pickFileDialog,
  pickJsonFileDialog,
  saveDbBackupDialog,
  saveJsonFileDialog,
} from '@/lib/backend'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Switch } from '@/components/ui/switch'
import { Slider } from '@/components/ui/slider'
import { Button } from '@/components/ui/button'
import { cn, formatFileSize } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type {
  AiModelProfile,
  LibraryRoot,
  PluginCategory,
  SettingsTab,
  StorageMigrationProgress,
} from '@/types/bicasa'

function stageLabel(stage: string, translate: TranslateFn): string {
  switch (stage) {
    case 'downloading':
      return translate('settings.stageDownloading')
    case 'extracting':
      return translate('settings.stageExtracting')
    case 'verifying':
      return translate('settings.stageVerifying')
    case 'done':
      return translate('settings.stageDone')
    case 'cancelled':
      return translate('settings.stageCancelled')
    case 'error':
      return translate('settings.stageError')
    default:
      return stage
  }
}

export function SettingsModal() {
  const t = useT()
  const { localePref, resolvedLocale, customLocales } = useLocale()
  const open = useBicasaStore((s) => s.settingsOpen)
  const tab = useBicasaStore((s) => s.settingsTab)
  const setSettingsOpen = useBicasaStore((s) => s.setSettingsOpen)
  const setSettingsTab = useBicasaStore((s) => s.setSettingsTab)

  const plugins = useBicasaStore((s) => s.plugins)
  const togglePlugin = useBicasaStore((s) => s.togglePlugin)
  const recheckPlugins = useBicasaStore((s) => s.recheckPlugins)
  const setPluginExecutable = useBicasaStore((s) => s.setPluginExecutable)

  const backendMode = useBicasaStore((s) => s.backendMode)
  const appVersion = useBicasaStore((s) => s.appVersion)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const folders = useBicasaStore((s) => s.folders)
  const libraryRoots = useBicasaStore((s) => s.libraryRoots)
  const libraryRootStatuses = useBicasaStore((s) => s.libraryRootStatuses)
  const isCheckingRoots = useBicasaStore((s) => s.isCheckingRoots)
  const addLibraryRoot = useBicasaStore((s) => s.addLibraryRoot)
  const removeLibraryRoot = useBicasaStore((s) => s.removeLibraryRoot)
  const recheckLibraryRoots = useBicasaStore((s) => s.recheckLibraryRoots)
  const relocateLibraryRoot = useBicasaStore((s) => s.relocateLibraryRoot)
  const startIndexRoot = useBicasaStore((s) => s.startIndexRoot)
  const gentleBgIndex = useBicasaStore((s) => s.gentleBgIndex)
  const setGentleBgIndex = useBicasaStore((s) => s.setGentleBgIndex)
  const memoriesEnabled = useBicasaStore((s) => s.memoriesEnabled)
  const setMemoriesEnabled = useBicasaStore((s) => s.setMemoriesEnabled)

  const cacheDir = useBicasaStore((s) => s.cacheDir)
  const isCustomCacheDir = useBicasaStore((s) => s.isCustomCacheDir)
  const cacheFileCount = useBicasaStore((s) => s.cacheFileCount)
  const cacheTotalBytes = useBicasaStore((s) => s.cacheTotalBytes)
  const cacheLimitGb = useBicasaStore((s) => s.cacheLimitGb)
  const setCacheLimitGb = useBicasaStore((s) => s.setCacheLimitGb)
  const commitCacheLimitGb = useBicasaStore((s) => s.commitCacheLimitGb)
  const setStorageDirPath = useBicasaStore((s) => s.setStorageDirPath)
  const clearCacheNow = useBicasaStore((s) => s.clearCacheNow)
  const storageOverview = useBicasaStore((s) => s.storageOverview)

  const hardwareMode = useBicasaStore((s) => s.hardwareMode)
  const cpuThreadLimit = useBicasaStore((s) => s.cpuThreadLimit)
  const pauseAiOnBrowse = useBicasaStore((s) => s.pauseAiOnBrowse)
  const aiStatus = useBicasaStore((s) => s.aiStatus)
  const aiModels = useBicasaStore((s) => s.aiModels)
  const modelDownload = useBicasaStore((s) => s.modelDownload)
  const faceScanProgress = useBicasaStore((s) => s.faceScanProgress)
  const faceScanCounts = useBicasaStore((s) => s.faceScanCounts)
  const clusterStrictness = useBicasaStore((s) => s.clusterStrictness)
  const isReclustering = useBicasaStore((s) => s.isReclustering)

  const updateAiSettings = useBicasaStore((s) => s.updateAiSettings)
  const setClusterStrictness = useBicasaStore((s) => s.setClusterStrictness)
  const reclusterFaces = useBicasaStore((s) => s.reclusterFaces)
  const downloadAiModel = useBicasaStore((s) => s.downloadAiModel)
  const cancelAiModelDownload = useBicasaStore((s) => s.cancelAiModelDownload)
  const importAiModel = useBicasaStore((s) => s.importAiModel)
  const removeAiModel = useBicasaStore((s) => s.removeAiModel)
  const switchAiModel = useBicasaStore((s) => s.switchAiModel)
  const startFaceScan = useBicasaStore((s) => s.startFaceScan)
  const pauseFaceScan = useBicasaStore((s) => s.pauseFaceScan)
  const resumeFaceScan = useBicasaStore((s) => s.resumeFaceScan)
  const cancelFaceScan = useBicasaStore((s) => s.cancelFaceScan)
  const resetFaceData = useBicasaStore((s) => s.resetFaceData)

  const showFilenames = useBicasaStore((s) => s.showFilenames)
  const toggleShowFilenames = useBicasaStore((s) => s.toggleShowFilenames)
  const gridColumns = useBicasaStore((s) => s.gridColumns)
  const setGridColumns = useBicasaStore((s) => s.setGridColumns)
  const themeId = useBicasaStore((s) => s.themeId)
  const setThemeId = useBicasaStore((s) => s.setThemeId)
  const setLocalePref = useBicasaStore((s) => s.setLocalePref)
  const refreshCustomLocales = useBicasaStore((s) => s.refreshCustomLocales)
  const importCustomLocale = useBicasaStore((s) => s.importCustomLocale)
  const deleteCustomLocale = useBicasaStore((s) => s.deleteCustomLocale)
  const exportLocaleTemplate = useBicasaStore((s) => s.exportLocaleTemplate)
  const openLocalesDir = useBicasaStore((s) => s.openLocalesDir)
  const pushToast = useBicasaStore((s) => s.pushToast)

  const categoryMeta: Record<PluginCategory, { title: string; subtitle: string }> = {
    decoder: {
      title: t('settings.pluginCatDecoderTitle'),
      subtitle: t('settings.pluginCatDecoderSubtitle'),
    },
    editor: {
      title: t('settings.pluginCatEditorTitle'),
      subtitle: t('settings.pluginCatEditorSubtitle'),
    },
    search: {
      title: t('settings.pluginCatSearchTitle'),
      subtitle: t('settings.pluginCatSearchSubtitle'),
    },
  }

  const shortcuts = [
    { key: '[', desc: t('settings.shortcutLeftSidebar') },
    { key: 'i / ]', desc: t('settings.shortcutRightInspector') },
    { key: 'Enter / Space', desc: t('settings.shortcutOpenLightbox') },
    { key: 'Esc', desc: t('settings.shortcutEscape') },
    { key: '← / →', desc: t('settings.shortcutArrows') },
    { key: 'Ctrl+A', desc: t('settings.shortcutSelectAll') },
    { key: 'Alt+← / Mouse 4', desc: t('settings.shortcutBackReturn') },
    { key: 'F', desc: t('settings.shortcutFavorite') },
    { key: 'C', desc: t('settings.shortcutCrop') },
    { key: 'O', desc: t('settings.shortcutFaceOverlay') },
    { key: 'Ctrl+K', desc: t('settings.shortcutSearch') },
    { key: 'Ctrl + Wheel', desc: t('settings.shortcutCtrlWheel') },
    { key: '0 / 1', desc: t('settings.shortcutZoom') },
  ]

  const resolvedLocaleLabel = (() => {
    if (resolvedLocale === 'zh-TW') return '繁體中文 (zh-TW)'
    if (resolvedLocale === 'en') return 'English (en)'
    const pack = customLocales.find((p) => p.meta.code.toLowerCase() === resolvedLocale.toLowerCase())
    return pack ? `${pack.meta.nativeName} (${pack.meta.code})` : resolvedLocale
  })()

  const [newRootPath, setNewRootPath] = useState('')
  const [newlyAddedRoot, setNewlyAddedRoot] = useState<LibraryRoot | null>(null)
  const [storagePathDraft, setStoragePathDraft] = useState(
    storageOverview?.storageDir ?? '%LOCALAPPDATA%\\Bicasa',
  )
  const [pendingStorageTarget, setPendingStorageTarget] = useState<{ path: string | null; label: string } | null>(null)
  const [isMigratingStorage, setIsMigratingStorage] = useState(false)
  const [migrationProgress, setMigrationProgress] = useState<StorageMigrationProgress | null>(null)
  const [isBackingUpDb, setIsBackingUpDb] = useState(false)
  const [cpuThreadsDraft, setCpuThreadsDraft] = useState(cpuThreadLimit)

  // AI confirmation dialogs
  const [licenseConfirmModel, setLicenseConfirmModel] = useState<AiModelProfile | null>(null)
  const [importTargetModel, setImportTargetModel] = useState<AiModelProfile | null>(null)
  const [importDetPath, setImportDetPath] = useState('')
  const [importRecPath, setImportRecPath] = useState('')
  const [removeTargetModel, setRemoveTargetModel] = useState<AiModelProfile | null>(null)
  const [removeClearFaceData, setRemoveClearFaceData] = useState(false)
  const [switchConfirmModel, setSwitchConfirmModel] = useState<AiModelProfile | null>(null)
  const [confirmClearAllFaces, setConfirmClearAllFaces] = useState(false)
  const [noticesOpen, setNoticesOpen] = useState(false)
  const [noticesText, setNoticesText] = useState<string | null>(null)
  const [noticesLoading, setNoticesLoading] = useState(false)
  const [noticesError, setNoticesError] = useState<string | null>(null)

  useEffect(() => {
    if (!noticesOpen || noticesText !== null) return
    let cancelled = false
    setNoticesLoading(true)
    setNoticesError(null)
    void (async () => {
      try {
        const content =
          backendMode === 'tauri'
            ? await backend.getThirdPartyNotices()
            : t('settings.noticesMockBody')
        if (!cancelled) {
          setNoticesText(content)
        }
      } catch (err) {
        if (!cancelled) {
          setNoticesError(localizeBackendError(err, t))
        }
      } finally {
        if (!cancelled) {
          setNoticesLoading(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [noticesOpen, noticesText, backendMode, t])

  useEffect(() => {
    setStoragePathDraft(storageOverview?.storageDir ?? '%LOCALAPPDATA%\\Bicasa')
  }, [storageOverview?.storageDir, open])

  useEffect(() => {
    setCpuThreadsDraft(cpuThreadLimit)
  }, [cpuThreadLimit, open])

  useEffect(() => {
    if (backendMode !== 'tauri' || !pendingStorageTarget) {
      setMigrationProgress(null)
      return
    }
    let disposed = false
    let unlisten: (() => void) | null = null
    void backend
      .onStorageMigrationProgress((payload) => {
        if (!disposed) {
          setMigrationProgress(payload)
        }
      })
      .then((fn) => {
        if (disposed) {
          fn()
        } else {
          unlisten = fn
        }
      })
      .catch(() => {})
    return () => {
      disposed = true
      if (unlisten) unlisten()
      setMigrationProgress(null)
    }
  }, [backendMode, pendingStorageTarget])

  const currentStorageDir = storageOverview?.storageDir ?? '%LOCALAPPDATA%\\Bicasa'
  const defaultStorageDir = storageOverview?.defaultStorageDir ?? '%LOCALAPPDATA%\\Bicasa'
  const isCustomStorageDir = storageOverview?.isCustomStorageDir ?? isCustomCacheDir
  const hasLegacySplitPaths = storageOverview?.hasLegacySplitPaths ?? false
  const faceThumbFileCount = storageOverview?.faceThumbs.fileCount ?? 0
  const installedModelCount = storageOverview?.aiModels.profiles.filter((p) => p.installed).length ?? 0
  const modelsTotalBytes = storageOverview?.aiModels.totalBytes ?? 0
  const managedTotalBytes =
    storageOverview?.managedTotalBytes ??
    cacheTotalBytes + (storageOverview?.faceThumbs.totalBytes ?? 0) + modelsTotalBytes
  const hasExistingManagedData =
    cacheFileCount > 0 || faceThumbFileCount > 0 || installedModelCount > 0

  const requestStorageDirChange = (targetPath: string | null, label: string) => {
    if (backendMode === 'tauri' && hasExistingManagedData) {
      setPendingStorageTarget({ path: targetPath, label })
      return
    }
    void setStorageDirPath(targetPath, false)
  }

  const confirmStorageDirChange = async (migrateExisting: boolean) => {
    if (!pendingStorageTarget || isMigratingStorage) return
    setMigrationProgress(null)
    setIsMigratingStorage(true)
    try {
      const ok = await setStorageDirPath(pendingStorageTarget.path, migrateExisting)
      if (ok) setPendingStorageTarget(null)
    } finally {
      setIsMigratingStorage(false)
      setMigrationProgress(null)
    }
  }

  const handleRequestSwitchModel = async (model: AiModelProfile) => {
    if (backendMode !== 'tauri') return
    try {
      const hasOther = await backend.hasOtherModelFaceData(model.id)
      if (hasOther) {
        setSwitchConfirmModel(model)
      } else {
        await switchAiModel(model.id, false)
      }
    } catch (err) {
      pushToast(t('toast.checkOtherModelFailed', { error: localizeBackendError(err, t) }), 'error')
    }
  }

  const isAnyModelDownloading = Boolean(
    modelDownload &&
      (modelDownload.stage === 'downloading' ||
        modelDownload.stage === 'extracting' ||
        modelDownload.stage === 'verifying'),
  )
  const isStorageChangeBusy =
    isMigratingStorage || isAnyModelDownloading || Boolean(faceScanProgress?.running)
  const activeModel = aiModels.find((m) => m.active) ?? null
  const activeFolder = activeView === 'folder' ? folders[activeFolderId] ?? null : null
  const resolvedProvider = backendMode === 'tauri'
    ? (aiStatus?.activeProvider ?? 'unavailable')
    : hardwareMode

  const providerBadgeText = (() => {
    if (backendMode !== 'tauri') {
      return hardwareMode === 'directml' ? t('settings.providerMockDml') : t('settings.providerMockCpu')
    }
    if (!aiStatus) return t('settings.providerProbing')
    if (aiStatus.activeProvider === 'directml') {
      return `DirectML${aiStatus.deviceName ? ` · ${aiStatus.deviceName}` : ''}`
    }
    if (aiStatus.activeProvider === 'cpu') {
      return t('settings.providerCpu')
    }
    return t('settings.providerUnavailable')
  })()

  return (
    <Dialog open={open} onOpenChange={setSettingsOpen}>
      <DialogContent className="top-[9vh] translate-y-0 animate-dialog-top-in flex h-[min(680px,82vh)] max-w-3xl flex-col overflow-hidden p-0">
        <DialogHeader className="border-b border-[var(--border-subtle)] px-6 py-4">
          <DialogTitle>{t('settings.title')}</DialogTitle>
          <DialogDescription>
            {t('settings.description')}
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setSettingsTab(v as SettingsTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="shrink-0 border-b border-[var(--border-subtle)] px-6 py-3 overflow-x-auto">
            <TabsList>
              <TabsTrigger value="general" className="gap-1.5">
                <FolderOpen className="h-3.5 w-3.5" />
                {t('settings.tabLibrary')}
              </TabsTrigger>
              <TabsTrigger value="storage" className="gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                {t('settings.tabStorage')}
              </TabsTrigger>
              <TabsTrigger value="plugins" className="gap-1.5">
                <Puzzle className="h-3.5 w-3.5" />
                {t('settings.tabPlugins')}
              </TabsTrigger>
              <TabsTrigger value="ai" className="gap-1.5">
                <Cpu className="h-3.5 w-3.5" />
                {t('settings.tabAi')}
              </TabsTrigger>
              <TabsTrigger value="appearance" className="gap-1.5">
                <Keyboard className="h-3.5 w-3.5" />
                {t('settings.tabAppearance')}
              </TabsTrigger>
              <TabsTrigger value="about" className="gap-1.5">
                <Info className="h-3.5 w-3.5" />
                {t('settings.tabAbout')}
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {/* Tab 1: Library */}
            <TabsContent value="general" className="space-y-5">
              <section className="space-y-2.5">
                <h3 className="text-[13px] font-medium text-[var(--text-primary)]">{t('settings.libraryRootsTitle')}</h3>

                <div className="space-y-2">
                  {libraryRoots.map((root) => {
                    const status = libraryRootStatuses[root.id]
                    const isOffline = status === 'missing' || status === 'timeout'
                    return (
                    <div
                      key={root.id}
                      className={cn(
                        'flex flex-wrap items-center justify-between gap-3 rounded-[10px] border px-3.5 py-2.5',
                        isOffline
                          ? 'border-[var(--warning-border)] bg-[var(--warning-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]',
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                            {root.path}
                          </span>
                          {isOffline && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-[5px] border border-[var(--warning-border)] bg-[var(--bg-canvas)]/60 px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning-text)]">
                              <AlertTriangle className="h-3 w-3" />
                              {status === 'timeout'
                                ? t('settings.rootStatusTimeout')
                                : t('settings.rootStatusMissing')}
                            </span>
                          )}
                        </div>
                        <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                          {t('settings.rootStats', { folders: root.folderCount, media: root.mediaCount })}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {backendMode === 'tauri' && (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={isCheckingRoots}
                              onClick={() => void recheckLibraryRoots()}
                              title={t('settings.recheckRootTitle')}
                            >
                              <RefreshCw className={cn('h-3 w-3', isCheckingRoots && 'animate-spin')} />
                              {t('grid.offlineRecheckBtn')}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={async () => {
                                const picked = await pickDirectoryDialog(
                                  t('settings.relocateRootDialogTitleNamed', { name: root.label }),
                                )
                                if (picked) {
                                  await relocateLibraryRoot(root.id, picked)
                                }
                              }}
                              title={t('settings.relocateRootTitle')}
                            >
                              <FolderOpen className="h-3 w-3" />
                              {t('settings.relocateButton')}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                startIndexRoot(root.id, 'quick')
                                pushToast(t('toast.scanStartBg', { path: root.path }), 'info')
                              }}
                              title={t('settings.scanSubdirsTitle')}
                            >
                              <RefreshCw className="h-3 w-3" />
                              {t('settings.scanButton')}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                startIndexRoot(root.id, 'deep')
                                pushToast(t('toast.scanStartBg', { path: root.path }), 'info')
                              }}
                              title={t('settings.deepScanSubdirsTitle')}
                            >
                              <RefreshCw className="h-3 w-3" />
                              {t('settings.deepScanButton')}
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => void removeLibraryRoot(root.id)}
                              className="text-[var(--text-muted)] hover:text-[var(--danger-text)]"
                              title={t('settings.removeRootTitle')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                        {backendMode !== 'tauri' && (
                          <span className="rounded bg-[var(--success-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--success-text)]">
                            {t('common.simulated')}
                          </span>
                        )}
                      </div>
                    </div>
                    )
                  })}
                  {libraryRoots.length === 0 && (
                    <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] px-4 py-5 text-center text-[12px] text-[var(--text-muted)]">
                      {t('settings.noRoots')}
                    </div>
                  )}
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault()
                    const added = await addLibraryRoot(newRootPath)
                    if (added) {
                      setNewRootPath('')
                      setNewlyAddedRoot(added)
                    }
                  }}
                  className="flex gap-2"
                >
                  <input
                    id="new-library-root-path"
                    name="libraryRootPath"
                    value={newRootPath}
                    onChange={(e) => setNewRootPath(e.target.value)}
                    placeholder={t('settings.newRootPlaceholder')}
                    className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  {backendMode === 'tauri' && (
                    <Button
                      type="button"
                      variant="default"
                      size="md"
                      onClick={async () => {
                        const picked = await pickDirectoryDialog(t('settings.pickRootTitle'))
                        if (picked) setNewRootPath(picked)
                      }}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      {t('common.browse')}
                    </Button>
                  )}
                  <Button type="submit" variant="primary" size="md" disabled={!newRootPath.trim()}>
                    <FolderPlus className="h-3.5 w-3.5" />
                    {t('settings.addRootButton')}
                  </Button>
                </form>

                {backendMode === 'tauri' && (
                  <div className="flex items-center justify-between gap-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-[var(--text-primary)]">
                        {t('settings.gentleIndexTitle')}
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        {t('settings.gentleIndexDesc')}
                      </div>
                    </div>
                    <Switch
                      checked={gentleBgIndex}
                      onCheckedChange={(checked) => void setGentleBgIndex(checked)}
                      aria-label={t('settings.gentleIndexTitle')}
                    />
                  </div>
                )}

                <div className="flex items-center justify-between gap-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      {t('settings.memoriesTitle')}
                    </div>
                    <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {t('settings.memoriesDesc')}
                    </div>
                  </div>
                  <Switch
                    checked={memoriesEnabled}
                    onCheckedChange={(checked) => void setMemoriesEnabled(checked)}
                    aria-label={t('settings.memoriesTitle')}
                  />
                </div>
              </section>
            </TabsContent>

            {/* Tab 2: Storage & Cache Overview */}
            <TabsContent value="storage" className="space-y-4">
              {/* Top Unified Card: Cache & AI Data Directory */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <HardDrive className="h-4 w-4 text-[var(--accent-text)]" />
                      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                        {t('settings.storageDirTitle')}
                      </h3>
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-medium',
                          isCustomStorageDir
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'bg-[var(--bg-chip)] text-[var(--text-muted)]',
                        )}
                      >
                        {isCustomStorageDir ? t('common.customPath') : t('common.defaultPath')}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {t('settings.storageDirDesc')}
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {formatFileSize(managedTotalBytes)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {t('settings.storageManagedTotal')}
                    </div>
                  </div>
                </div>

                {hasLegacySplitPaths && (
                  <div className="flex items-start gap-2 rounded-[8px] border border-[var(--warning-border)] bg-[var(--warning-soft)] px-3 py-2 text-[11px] leading-relaxed text-[var(--warning-text)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{t('settings.storageLegacySplitNotice')}</span>
                  </div>
                )}

                <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3 space-y-2">
                  <div className="flex gap-2">
                    <input
                      id="bicasa-storage-dir-input"
                      name="storageDir"
                      disabled={isStorageChangeBusy}
                      value={storagePathDraft}
                      onChange={(e) => setStoragePathDraft(e.target.value)}
                      placeholder={t('settings.storageDirPlaceholder')}
                      className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:opacity-60 disabled:cursor-not-allowed"
                    />
                    {backendMode === 'tauri' && (
                      <Button
                        type="button"
                        variant="default"
                        size="md"
                        disabled={isStorageChangeBusy}
                        onClick={async () => {
                          const picked = await pickDirectoryDialog(
                            t('settings.pickStorageDirTitle'),
                            currentStorageDir,
                          )
                          if (picked) setStoragePathDraft(picked)
                        }}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        {t('common.browse')}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      disabled={
                        isStorageChangeBusy ||
                        !storagePathDraft.trim() ||
                        (storagePathDraft.trim() === currentStorageDir && !hasLegacySplitPaths)
                      }
                      onClick={() =>
                        requestStorageDirChange(storagePathDraft.trim(), storagePathDraft.trim())
                      }
                    >
                      {t('common.apply')}
                    </Button>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="truncate">
                      {t('settings.defaultLocation', { path: defaultStorageDir })}
                    </span>
                    {(isCustomStorageDir || hasLegacySplitPaths) && (
                      <button
                        type="button"
                        disabled={isStorageChangeBusy}
                        onClick={() => requestStorageDirChange(null, defaultStorageDir)}
                        className="inline-flex shrink-0 items-center gap-1 text-[var(--accent-text)] hover:underline cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {t('common.resetToDefault')}
                      </button>
                    )}
                  </div>
                </div>
              </section>

              {/* 1. Thumbnails & Previews Cache (Read-only subpath + limit slider + clear) */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.thumbCacheTitle')}
                    </h3>
                    <p
                      className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]"
                      title={storageOverview?.thumbCache.cacheDir ?? cacheDir}
                    >
                      {storageOverview?.thumbCache.cacheDir ?? cacheDir}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <div className="text-right tabular-nums">
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        {formatFileSize(cacheTotalBytes)}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {t('settings.thumbCacheFileCount', { count: cacheFileCount })}
                      </div>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => void clearCacheNow()}
                    >
                      <Trash2 className="h-3 w-3" />
                      {t('settings.clearCache')}
                    </Button>
                  </div>
                </div>

                <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3 space-y-2">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[var(--text-secondary)]">{t('settings.cacheLimitLabel')}</span>
                    <span className="tabular-nums font-medium text-[var(--text-primary)]">
                      {cacheLimitGb} GB
                    </span>
                  </div>
                  <Slider
                    min={2}
                    max={32}
                    step={2}
                    value={[cacheLimitGb]}
                    onValueChange={([v]) => setCacheLimitGb(v)}
                    onValueCommit={([v]) => void commitCacheLimitGb(v)}
                  />
                </div>
              </section>

              {/* 2. Independent Face Thumbnails & Scan Data */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <ScanFace className="h-4 w-4 text-[var(--accent-text)]" />
                      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                        {t('settings.faceDataTitle')}
                      </h3>
                      <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                        {t('settings.faceDataBadge')}
                      </span>
                    </div>
                    <p
                      className="mt-1 truncate text-[11px] text-[var(--text-muted)]"
                      title={storageOverview?.faceThumbs.dir ?? '%LOCALAPPDATA%\\Bicasa\\face_thumbs'}
                    >
                      {storageOverview?.faceThumbs.dir ?? '%LOCALAPPDATA%\\Bicasa\\face_thumbs'}
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {formatFileSize(storageOverview?.faceThumbs.totalBytes ?? 0)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {t('settings.faceThumbFiles', { count: faceThumbFileCount })}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                      {storageOverview?.faceThumbs.scannedImages ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">{t('settings.statScanned')}</div>
                  </div>
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                      {storageOverview?.faceThumbs.pendingImages ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">{t('settings.statPending')}</div>
                  </div>
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                      {storageOverview?.faceThumbs.errorImages ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">{t('settings.statErrors')}</div>
                  </div>
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--accent-text)]">
                      {storageOverview?.faceThumbs.totalFaces ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">{t('settings.statFaces')}</div>
                  </div>
                </div>

                {backendMode === 'tauri' && (
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    <Button
                      variant="default"
                      size="sm"
                      disabled={(storageOverview?.faceThumbs.errorImages ?? 0) === 0}
                      onClick={() => void resetFaceData('errors_only')}
                    >
                      <RotateCcw className="h-3 w-3" />
                      {t('settings.retryFailed')}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => setConfirmClearAllFaces(true)}
                    >
                      <Trash2 className="h-3 w-3" />
                      {t('settings.clearAllFaceData')}
                    </Button>
                  </div>
                )}
              </section>

              {/* 3. AI Models Cache (Read-only subpath + installed models list) */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Cpu className="h-4 w-4 text-[var(--accent-text)]" />
                      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                        {t('settings.aiModelsStorageTitle')}
                      </h3>
                      {storageOverview?.aiModels.activeProfile && (
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]">
                          {t('common.active')}: {storageOverview.aiModels.activeProfile}
                        </span>
                      )}
                    </div>
                    <p
                      className="mt-1 truncate text-[11px] text-[var(--text-muted)]"
                      title={storageOverview?.aiModels.dir ?? '%LOCALAPPDATA%\\Bicasa\\models'}
                    >
                      {storageOverview?.aiModels.dir ?? '%LOCALAPPDATA%\\Bicasa\\models'}
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {formatFileSize(modelsTotalBytes)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {t('settings.aiModelsInstalledCount', { count: installedModelCount })}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {(storageOverview?.aiModels.profiles ?? [])
                      .filter((p) => p.installed)
                      .map((p) => (
                        <span
                          key={p.id}
                          className="inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-secondary)]"
                        >
                          <span>{p.id}</span>
                          <span className="tabular-nums text-[var(--text-muted)]">
                            {formatFileSize(p.diskBytes)}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const target = aiModels.find((m) => m.id === p.id)
                              if (target) {
                                setRemoveClearFaceData(false)
                                setRemoveTargetModel(target)
                              }
                            }}
                            className="text-[var(--text-muted)] hover:text-[var(--danger-text)] cursor-pointer"
                            title={t('settings.removeModelTitle', { id: p.id })}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                  </div>
                  <Button variant="default" size="sm" onClick={() => setSettingsTab('ai')}>
                    {t('settings.goAiTab')}
                  </Button>
                </div>
              </section>

              {/* 4. Main Database (Read-only) */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-[var(--text-muted)]" />
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.databaseTitle')}
                    </h3>
                    <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                      {t('common.readOnly')}
                    </span>
                  </div>
                  <p
                    className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]"
                    title={storageOverview?.database.path ?? '%LOCALAPPDATA%\\Bicasa\\bicasa.db'}
                  >
                    {storageOverview?.database.path ?? '%LOCALAPPDATA%\\Bicasa\\bicasa.db'}
                  </p>
                  <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                    {t('settings.databaseDesc')}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                    {formatFileSize(storageOverview?.database.totalBytes ?? 0)}
                  </div>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={isBackingUpDb || backendMode !== 'tauri'}
                    onClick={async () => {
                      const dest = await saveDbBackupDialog(
                        formatBackupDefaultFilename(),
                        t('settings.backupDbDialogTitle'),
                      )
                      if (!dest) return
                      setIsBackingUpDb(true)
                      try {
                        const res = await backend.backupDatabaseToPath(dest)
                        pushToast(
                          t('toast.dbBackupDone', { size: formatFileSize(res.sizeBytes) }),
                          'success',
                        )
                      } catch (err) {
                        pushToast(
                          t('toast.dbBackupFailed', { error: localizeBackendError(err, t) }),
                          'error',
                        )
                      } finally {
                        setIsBackingUpDb(false)
                      }
                    }}
                  >
                    {isBackingUpDb ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Download className="h-3 w-3" />
                    )}
                    {t('settings.backupDbButton')}
                  </Button>
                </div>
              </section>
            </TabsContent>

            {/* Tab 3: Plugins */}
            <TabsContent value="plugins" className="space-y-6">
              <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3.5 py-2.5">
                <div className="text-[12px] text-[var(--text-secondary)]">
                  {t('settings.pluginsHint')}
                </div>
                <Button variant="default" size="sm" onClick={() => void recheckPlugins()} className="shrink-0">
                  <RefreshCw className="h-3 w-3" />
                  {t('settings.recheckPlugins')}
                </Button>
              </div>

              {(['decoder', 'editor', 'search'] as PluginCategory[]).map((cat) => {
                const list = plugins.filter((p) => p.category === cat)
                return (
                  <section key={cat} className="space-y-2.5">
                    <div>
                      <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                        {categoryMeta[cat].title}
                      </h3>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {categoryMeta[cat].subtitle}
                      </p>
                    </div>
                    <div className="space-y-2">
                      {list.map((plugin) => {
                        const lp = localizePlugin(plugin, t)
                        return (
                        <div
                          key={plugin.id}
                          className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
                        >
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                                  {lp.name}
                                </span>
                                {plugin.builtIn && (
                                  <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    {t('settings.pluginBuiltIn')}
                                  </span>
                                )}
                                {plugin.healthStatus !== 'planned' && (
                                  <span
                                    className={cn(
                                      'rounded px-1.5 py-0.5 text-[10px] font-medium',
                                      plugin.healthStatus === 'healthy' && 'bg-[var(--success-soft)] text-[var(--success-text)]',
                                      plugin.healthStatus === 'disabled' && 'bg-[var(--warning-soft)] text-[var(--warning-text)]',
                                      plugin.healthStatus === 'missing' && 'bg-[var(--danger-soft)] text-[var(--danger-text)]',
                                    )}
                                  >
                                    {lp.healthStatusLabel}
                                  </span>
                                )}
                              </div>
                              <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                                {lp.description}
                              </p>
                              {lp.healthDetail && (
                                <p className="truncate text-[11px] text-[var(--text-muted)]" title={lp.healthDetail}>
                                  {lp.healthDetail}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {lp.capabilities.map((cap) => (
                                  <span
                                    key={cap}
                                    className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]"
                                  >
                                    {cap}
                                  </span>
                                ))}
                              </div>
                            </div>

                            <div className="shrink-0 pt-0.5">
                              {plugin.id === 'search-faces' ? (
                                <Button
                                  variant={plugin.healthStatus === 'healthy' ? 'default' : 'primary'}
                                  size="sm"
                                  onClick={() => setSettingsTab('ai')}
                                >
                                  <Cpu className="h-3 w-3" />
                                  {plugin.healthStatus === 'healthy'
                                    ? t('settings.pluginManageModels')
                                    : t('settings.pluginGoDownloadAi')}
                                </Button>
                              ) : plugin.installed ? (
                                <Switch
                                  checked={plugin.enabled}
                                  onCheckedChange={() => togglePlugin(plugin.id)}
                                  aria-label={t('settings.pluginToggleAria', { name: lp.name })}
                                />
                              ) : plugin.healthStatus === 'planned' ? (
                                <span className="inline-flex items-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] select-none">
                                  {t('settings.pluginStatusPlanned')}
                                </span>
                              ) : (
                                <span className="text-[11px] text-[var(--text-muted)]">
                                  {t('settings.pluginAwaitingTool')}
                                </span>
                              )}
                            </div>
                          </div>

                          {backendMode === 'tauri' && plugin.category === 'decoder' && (
                            <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  const exe = await pickExecutableDialog(
                                    t('settings.pluginPickExeTitle', { name: lp.name }),
                                  )
                                  if (exe) await setPluginExecutable(plugin.id, exe)
                                }}
                                className="text-[11px] text-[var(--text-secondary)]"
                              >
                                <FolderOpen className="h-3 w-3" />
                                {t('settings.pluginPickExe')}
                              </Button>
                              {plugin.executablePath && (
                                <button
                                  type="button"
                                  onClick={() => void setPluginExecutable(plugin.id, null)}
                                  className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-text)] hover:underline cursor-pointer"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  {t('settings.pluginResetAutoDetect')}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        )
                      })}
                    </div>
                  </section>
                )
              })}
            </TabsContent>

            {/* Tab 4: AI & Hardware */}
            <TabsContent value="ai" className="space-y-5">
              {/* Runtime Provider Card */}
              <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.aiRuntimeTitle')}
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {t('settings.aiRuntimeDesc')}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'inline-flex max-w-[260px] shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium',
                      resolvedProvider === 'directml'
                        ? 'bg-[var(--success-soft)] text-[var(--success-text)]'
                        : resolvedProvider === 'cpu'
                          ? 'bg-[var(--warning-soft)] text-[var(--warning-text)]'
                          : 'bg-[var(--bg-chip)] text-[var(--text-muted)]',
                    )}
                    title={providerBadgeText}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        resolvedProvider === 'directml'
                          ? 'bg-[var(--success-text)]'
                          : resolvedProvider === 'cpu'
                            ? 'bg-[var(--warning-text)]'
                            : 'bg-[var(--text-muted)]',
                      )}
                    />
                    <span className="truncate">{providerBadgeText}</span>
                  </span>
                </div>

                {aiStatus?.fallbackReason && (
                  <div className="flex items-start gap-2 rounded-[8px] border border-[var(--warning-border)] bg-[var(--warning-soft)] px-3 py-2 text-[11px] text-[var(--warning-text)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="leading-relaxed">
                      {localizeBackendError(aiStatus.fallbackReason, t)}
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void updateAiSettings({
                        hardwareMode: 'directml',
                        cpuThreadLimit,
                        pauseOnBrowse: pauseAiOnBrowse,
                      })
                    }
                    className={cn(
                      'rounded-[8px] border p-3 text-left transition-colors cursor-pointer',
                      hardwareMode === 'directml'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      {t('settings.hwModeDmlTitle')}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      {t('settings.hwModeDmlDesc')}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void updateAiSettings({
                        hardwareMode: 'cpu',
                        cpuThreadLimit,
                        pauseOnBrowse: pauseAiOnBrowse,
                      })
                    }
                    className={cn(
                      'rounded-[8px] border p-3 text-left transition-colors cursor-pointer',
                      hardwareMode === 'cpu'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      {t('settings.hwModeCpuTitle')}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      {t('settings.hwModeCpuDesc')}
                    </div>
                  </button>
                </div>

                <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-[var(--text-primary)]">{t('settings.cpuThreadsLabel')}</span>
                      <span className="tabular-nums text-[var(--text-secondary)]">
                        {t('settings.cpuThreadsValue', { count: cpuThreadsDraft })}
                      </span>
                    </div>
                    <Slider
                      min={1}
                      max={8}
                      step={1}
                      value={[cpuThreadsDraft]}
                      onValueChange={([v]) => setCpuThreadsDraft(v)}
                      onValueCommit={([v]) =>
                        void updateAiSettings({
                          hardwareMode,
                          cpuThreadLimit: v,
                          pauseOnBrowse: pauseAiOnBrowse,
                        })
                      }
                    />
                  </div>

                  <div className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] pt-3">
                    <div>
                      <div className="text-[12px] font-medium text-[var(--text-primary)]">
                        {t('settings.pauseAiOnBrowseTitle')}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        {t('settings.pauseAiOnBrowseDesc')}
                      </div>
                    </div>
                    <Switch
                      checked={pauseAiOnBrowse}
                      onCheckedChange={(checked) =>
                        void updateAiSettings({
                          hardwareMode,
                          cpuThreadLimit,
                          pauseOnBrowse: checked,
                        })
                      }
                    />
                  </div>
                </div>
              </div>

              {/* Face Recognition Models */}
              <section className="space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.faceModelsTitle')}
                    </h3>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {t('settings.faceModelsDesc')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3 py-2 text-[11px]">
                  <span className="truncate text-[var(--text-muted)]" title={storageOverview?.aiModels.dir}>
                    {t('settings.modelsDirLabel')}
                    <span className="text-[var(--text-secondary)]">
                      {storageOverview?.aiModels.dir ?? '%LOCALAPPDATA%\\Bicasa\\models'}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSettingsTab('storage')}
                    className="shrink-0 text-[var(--accent-text)] hover:underline cursor-pointer"
                  >
                    {t('settings.changeLocation')}
                  </button>
                </div>

                <div className="space-y-2.5">
                  {aiModels.map((model) => {
                    const lm = localizeAiModel(model, t)
                    const isDownloadingThis =
                      modelDownload?.profileId === model.id &&
                      (modelDownload.stage === 'downloading' ||
                        modelDownload.stage === 'extracting' ||
                        modelDownload.stage === 'verifying')
                    const pct =
                      isDownloadingThis && modelDownload && modelDownload.totalBytes > 0
                        ? Math.min(
                            100,
                            Math.round((modelDownload.downloadedBytes / modelDownload.totalBytes) * 100),
                          )
                        : 0

                    return (
                      <div
                        key={model.id}
                        className={cn(
                          'rounded-[10px] border p-4 space-y-3',
                          model.active
                            ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/30'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]',
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[13px] font-medium text-[var(--text-primary)]">
                                {lm.name}
                              </span>
                              {model.recommended && (
                                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]">
                                  {t('common.recommended')}
                                </span>
                              )}
                              {model.active ? (
                                <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--success-text)]">
                                  {t('common.active')}
                                </span>
                              ) : model.installed ? (
                                <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  {t('common.installed')}
                                </span>
                              ) : null}
                            </div>
                            <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                              {lm.description}
                            </p>
                            <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                              {t('settings.modelMetaLine', {
                                download: model.downloadSizeMb,
                                disk: model.installed
                                  ? formatFileSize(model.diskBytes)
                                  : `~${model.diskSizeMb} MB`,
                                det: model.detFilename,
                                rec: model.recFilename,
                              })}
                            </div>
                          </div>
                        </div>

                        {isDownloadingThis && modelDownload && (
                          <div className="space-y-1.5 rounded-[8px] bg-[var(--bg-canvas)] p-2.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-[var(--text-secondary)]">
                                {stageLabel(modelDownload.stage, t)}
                              </span>
                              <span className="tabular-nums text-[var(--text-muted)]">
                                {formatFileSize(modelDownload.downloadedBytes)} /{' '}
                                {formatFileSize(modelDownload.totalBytes)} ({pct}%)
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                              <div
                                className="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          {isDownloadingThis ? (
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => void cancelAiModelDownload()}
                            >
                              <Square className="h-3 w-3 fill-current" />
                              {t('settings.cancelDownload')}
                            </Button>
                          ) : !model.installed ? (
                            <>
                              <Button
                                variant="primary"
                                size="sm"
                                disabled={isAnyModelDownloading || backendMode !== 'tauri'}
                                onClick={() => setLicenseConfirmModel(model)}
                              >
                                <Download className="h-3 w-3" />
                                {t('settings.downloadModel', { size: model.downloadSizeMb })}
                              </Button>
                              <Button
                                variant="default"
                                size="sm"
                                disabled={isAnyModelDownloading || backendMode !== 'tauri'}
                                onClick={() => {
                                  setImportTargetModel(model)
                                  setImportDetPath('')
                                  setImportRecPath('')
                                }}
                              >
                                <Upload className="h-3 w-3" />
                                {t('settings.manualImport')}
                              </Button>
                            </>
                          ) : (
                            <>
                              {!model.active && (
                                <Button
                                  variant="primary"
                                  size="sm"
                                  onClick={() => void handleRequestSwitchModel(model)}
                                >
                                  {t('settings.setActiveModel')}
                                </Button>
                              )}
                              <Button
                                variant="default"
                                size="sm"
                                onClick={() => {
                                  setImportTargetModel(model)
                                  setImportDetPath('')
                                  setImportRecPath('')
                                }}
                              >
                                <Upload className="h-3 w-3" />
                                {t('settings.reimportModel')}
                              </Button>
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => {
                                  setRemoveClearFaceData(false)
                                  setRemoveTargetModel(model)
                                }}
                              >
                                <Trash2 className="h-3 w-3" />
                                {t('settings.removeModel')}
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {aiModels.length === 0 && backendMode !== 'tauri' && (
                    <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] p-4 text-center text-[12px] text-[var(--text-muted)]">
                      {t('settings.aiModelsMockHint')}
                    </div>
                  )}
                </div>
              </section>

              {/* Background Face Scan Control */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.faceQueueTitle')}
                    </h3>
                    <p className="mt-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">
                      {t('settings.faceQueueStats', {
                        scanned: faceScanCounts?.scannedImages ?? 0,
                        pending: faceScanCounts?.pendingImages ?? 0,
                        errors: faceScanCounts?.errorImages ?? 0,
                        faces: faceScanCounts?.totalFaces ?? 0,
                      })}
                    </p>
                  </div>
                </div>

                {faceScanProgress ? (() => {
                  const isResuming = faceScanProgress.isResuming && faceScanProgress.overallTotal > 0
                  const displayDone = isResuming
                    ? Math.min(
                        faceScanProgress.overallTotal,
                        faceScanProgress.alreadyScanned + faceScanProgress.processed,
                      )
                    : faceScanProgress.processed
                  const displayTotal = isResuming
                    ? faceScanProgress.overallTotal
                    : faceScanProgress.total
                  const percent =
                    displayTotal > 0
                      ? Math.min(100, Math.round((displayDone / displayTotal) * 100))
                      : 5
                  return (
                    <div className="space-y-1.5 rounded-[8px] bg-[var(--bg-canvas)] p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[var(--text-secondary)]">
                          {faceScanProgress.paused
                            ? t('sidebar.faceScanPaused')
                            : faceScanProgress.yielding
                              ? t('sidebar.faceScanYielding')
                              : isResuming
                                ? t('settings.faceQueueScanningResuming', {
                                    provider: faceScanProgress.activeProvider.toUpperCase(),
                                  })
                                : t('settings.faceQueueScanning', {
                                    provider: faceScanProgress.activeProvider.toUpperCase(),
                                  })}
                          {faceScanProgress.currentFilename ? ` · ${faceScanProgress.currentFilename}` : ''}
                        </span>
                        <span className="tabular-nums text-[var(--text-muted)]">
                          {displayDone}/{displayTotal} · {faceScanProgress.facesFound}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                        <div
                          className={cn(
                            'h-full rounded-full transition-all duration-150',
                            faceScanProgress.paused || faceScanProgress.yielding
                              ? 'bg-[var(--text-muted)]'
                              : 'bg-[var(--accent)]',
                          )}
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    </div>
                  )
                })() : (
                  (faceScanCounts?.scannedImages ?? 0) > 0 &&
                  (faceScanCounts?.pendingImages ?? 0) > 0 && (
                    <div className="space-y-1.5 rounded-[8px] bg-[var(--bg-canvas)] p-3">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[var(--text-secondary)]">
                          {t('settings.faceQueueStaticResuming')}
                        </span>
                        <span className="tabular-nums text-[var(--text-muted)]">
                          {faceScanCounts?.scannedImages ?? 0}/
                          {faceScanCounts?.totalImages ??
                            (faceScanCounts?.scannedImages ?? 0) +
                              (faceScanCounts?.pendingImages ?? 0)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                        <div
                          className="h-full rounded-full bg-[var(--accent)]/80"
                          style={{
                            width: `${(() => {
                              const scanned = faceScanCounts?.scannedImages ?? 0
                              const total =
                                faceScanCounts?.totalImages ??
                                scanned + (faceScanCounts?.pendingImages ?? 0)
                              return total > 0 ? Math.min(100, Math.round((scanned / total) * 100)) : 0
                            })()}%`,
                          }}
                        />
                      </div>
                    </div>
                  )
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {!faceScanProgress ? (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!activeModel || backendMode !== 'tauri'}
                        onClick={() => void startFaceScan('all')}
                      >
                        <ScanFace className="h-3.5 w-3.5" />
                        {(faceScanCounts?.scannedImages ?? 0) > 0 &&
                        (faceScanCounts?.pendingImages ?? 0) > 0
                          ? t('settings.continueScanRemaining', {
                              count: (faceScanCounts?.pendingImages ?? 0).toLocaleString(),
                            })
                          : t('people.scanAllIndexed')}
                      </Button>
                      {activeFolder && (
                        <Button
                          variant="default"
                          size="sm"
                          disabled={!activeModel || backendMode !== 'tauri'}
                          onClick={() => void startFaceScan('folder', activeFolder.id)}
                        >
                          {t('settings.scanCurrentFolder', { name: activeFolder.name })}
                        </Button>
                      )}
                    </>
                  ) : (
                    <>
                      <Button
                        variant="default"
                        size="sm"
                        onClick={() =>
                          void (faceScanProgress.paused ? resumeFaceScan() : pauseFaceScan())
                        }
                      >
                        {faceScanProgress.paused ? (
                          <>
                            <Play className="h-3.5 w-3.5 fill-current" />
                            {t('common.resume')}
                          </>
                        ) : (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            {t('common.pause')}
                          </>
                        )}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => void cancelFaceScan()}
                      >
                        <Square className="h-3 w-3 fill-current" />
                        {t('sidebar.stopScan')}
                      </Button>
                    </>
                  )}
                </div>
              </section>

              {/* Face Clustering Strictness & Recluster */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div>
                  <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                    {t('settings.clusterTitle')}
                  </h3>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    {t('settings.clusterDesc')}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'strict' as const,
                        label: t('settings.clusterStrict'),
                        sub: t('settings.clusterStrictSub'),
                      },
                      {
                        id: 'balanced' as const,
                        label: t('settings.clusterBalanced'),
                        sub: t('settings.clusterBalancedSub'),
                      },
                      {
                        id: 'loose' as const,
                        label: t('settings.clusterLoose'),
                        sub: t('settings.clusterLooseSub'),
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void setClusterStrictness(opt.id)}
                      className={cn(
                        'rounded-[8px] border p-2.5 text-left transition-colors cursor-pointer',
                        clusterStrictness === opt.id
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-hover)]',
                      )}
                    >
                      <div className="text-[12px] font-medium text-[var(--text-primary)]">
                        {opt.label}
                      </div>
                      <div className="mt-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                        {opt.sub}
                      </div>
                    </button>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t('settings.clusterHint')}
                  </span>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={
                      backendMode !== 'tauri' ||
                      isReclustering ||
                      Boolean(faceScanProgress) ||
                      (faceScanCounts?.totalFaces ?? 0) === 0
                    }
                    onClick={() => void reclusterFaces(clusterStrictness)}
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', isReclustering && 'animate-spin')} />
                    {isReclustering ? t('settings.reclustering') : t('settings.recluster')}
                  </Button>
                </div>
              </section>
            </TabsContent>

            {/* Tab 5: Appearance & Shortcuts */}
            <TabsContent value="appearance" className="space-y-5">
              {/* Interface Language Section (topmost per Phase 3C spec) */}
              <section className="space-y-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Globe className="h-4 w-4 text-[var(--accent-text)]" />
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.languageTitle')}
                    </h3>
                  </div>
                  <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent-text)]">
                    {t('settings.languageActiveBadge', { label: resolvedLocaleLabel })}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {/* Follow System */}
                  <button
                    type="button"
                    onClick={() => setLocalePref('auto')}
                    className={cn(
                      'flex items-center justify-between gap-2.5 rounded-[8px] border px-3 py-2.5 text-left transition-colors cursor-pointer',
                      localePref === 'auto'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-[var(--text-primary)]">
                        {t('settings.languageAutoName')}
                      </div>
                      <div className="mt-0.5 text-[10px] leading-snug text-[var(--text-muted)]">
                        {t('settings.languageAutoDesc')}
                      </div>
                    </div>
                    {localePref === 'auto' && (
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                        <Check className="h-2.5 w-2.5" />
                      </span>
                    )}
                  </button>

                  {/* Traditional Chinese */}
                  <button
                    type="button"
                    onClick={() => setLocalePref('zh-TW')}
                    className={cn(
                      'flex items-center justify-between gap-2.5 rounded-[8px] border px-3 py-2.5 text-left transition-colors cursor-pointer',
                      localePref === 'zh-TW'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          繁體中文 (zh-TW)
                        </span>
                        <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[9px] text-[var(--text-muted)]">
                          {t('settings.languageBuiltIn')}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                        Traditional Chinese · 100%
                      </div>
                    </div>
                    {localePref === 'zh-TW' && (
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                        <Check className="h-2.5 w-2.5" />
                      </span>
                    )}
                  </button>

                  {/* English */}
                  <button
                    type="button"
                    onClick={() => setLocalePref('en')}
                    className={cn(
                      'flex items-center justify-between gap-2.5 rounded-[8px] border px-3 py-2.5 text-left transition-colors cursor-pointer',
                      localePref === 'en'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                          English (en)
                        </span>
                        <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[9px] text-[var(--text-muted)]">
                          {t('settings.languageBuiltIn')}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                        English · 100%
                      </div>
                    </div>
                    {localePref === 'en' && (
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                        <Check className="h-2.5 w-2.5" />
                      </span>
                    )}
                  </button>

                  {/* Imported Custom Locale Packs */}
                  {customLocales.map((pack) => {
                    const isSelected =
                      localePref.toLowerCase() === pack.meta.code.toLowerCase()
                    return (
                      <div
                        key={pack.meta.code}
                        onClick={() => setLocalePref(pack.meta.code)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setLocalePref(pack.meta.code)
                          }
                        }}
                        className={cn(
                          'flex items-center justify-between gap-2 rounded-[8px] border px-3 py-2.5 text-left transition-colors cursor-pointer',
                          isSelected
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                              {pack.meta.nativeName} ({pack.meta.code})
                            </span>
                            <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1.5 py-0.5 tabular-nums text-[9px] text-[var(--text-secondary)]">
                              {t('settings.languageCoverage', { pct: pack.coverage })}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                            {pack.meta.name}
                            {pack.meta.author ? ` · ${pack.meta.author}` : ''}
                            {` · ${t('settings.languageCustom')}`}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          {isSelected && (
                            <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                              <Check className="h-2.5 w-2.5" />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              void deleteCustomLocale(pack.meta.code)
                            }}
                            title={t('settings.languageDeleteTitle', { code: pack.meta.code })}
                            aria-label={t('settings.languageDeleteTitle', { code: pack.meta.code })}
                            className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger-text)] transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Language pack actions */}
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={async () => {
                      if (backendMode !== 'tauri') {
                        await importCustomLocale('')
                        return
                      }
                      const picked = await pickJsonFileDialog(t('settings.languageImportDialogTitle'))
                      if (picked) {
                        await importCustomLocale(picked)
                      }
                    }}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {t('settings.languageImport')}
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={async () => {
                      if (backendMode !== 'tauri') {
                        await exportLocaleTemplate(null)
                        return
                      }
                      const dest = await saveJsonFileDialog(
                        'en.json',
                        t('settings.languageExportDialogTitle'),
                      )
                      if (dest) {
                        await exportLocaleTemplate(dest)
                      }
                    }}
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    {t('settings.languageExportTemplate')}
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => void openLocalesDir()}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t('settings.languageOpenDir')}
                  </Button>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => void refreshCustomLocales(true)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('settings.languageReload')}
                  </Button>
                </div>
              </section>

              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Palette className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      {t('settings.themeTitle')}
                    </h3>
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t('settings.themeHint')}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {BICASA_THEMES.map((theme) => {
                    const active = themeId === theme.id
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => setThemeId(theme.id)}
                        className={cn(
                          'group relative flex items-center gap-3 rounded-[10px] border p-3 text-left transition-colors cursor-pointer',
                          active
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-hover)]',
                        )}
                      >
                        <div
                          className="flex h-12 w-16 shrink-0 overflow-hidden rounded-[6px] border border-black/20 shadow-inner"
                          style={{ backgroundColor: theme.swatches.canvas }}
                        >
                          <div
                            className="h-full w-4 border-r border-black/15"
                            style={{ backgroundColor: theme.swatches.sidebar }}
                          />
                          <div className="flex flex-1 flex-col gap-1 p-1.5">
                            <div
                              className="h-1.5 w-5 rounded-full"
                              style={{ backgroundColor: theme.swatches.accent }}
                            />
                            <div className="grid flex-1 grid-cols-2 gap-1">
                              <div
                                className="rounded-[2px]"
                                style={{ backgroundColor: theme.swatches.surface }}
                              />
                              <div
                                className="rounded-[2px]"
                                style={{ backgroundColor: theme.swatches.surface }}
                              />
                            </div>
                          </div>
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                              {getLocalizedThemeName(theme.id, t)}
                            </span>
                            <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              {theme.appearance === 'light'
                                ? t('settings.themeLight')
                                : t('settings.themeDark')}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-secondary)]">
                            {getLocalizedThemeSubtitle(theme.id, t)}
                          </p>
                        </div>

                        {active && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                            <Check className="h-3 w-3" />
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </section>

              <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3.5">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      {t('settings.showFilenamesTitle')}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {t('settings.showFilenamesDesc')}
                    </div>
                  </div>
                  <Switch checked={showFilenames} onCheckedChange={toggleShowFilenames} />
                </div>

                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[var(--text-primary)]">{t('settings.defaultGridColsTitle')}</span>
                    <span className="tabular-nums text-[var(--text-secondary)]">
                      {t('settings.defaultGridColsValue', { cols: gridColumns })}
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="text-[10px] text-[var(--text-muted)]">{t('common.small')}</span>
                    <Slider
                      min={3}
                      max={10}
                      step={1}
                      value={[13 - gridColumns]}
                      onValueChange={([v]) => setGridColumns(13 - v)}
                    />
                    <span className="text-[10px] text-[var(--text-muted)]">{t('common.large')}</span>
                  </div>
                </div>
              </div>
            </TabsContent>

            {/* Tab 6: About & Keyboard Shortcuts */}
            <TabsContent value="about" className="space-y-5">
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <img
                      src={bicasaIcon}
                      alt=""
                      draggable={false}
                      className="h-6 w-6 shrink-0 select-none"
                    />
                    <h3 className="text-[14px] font-semibold tracking-tight text-[var(--text-primary)]">
                      {t('settings.aboutTitle')}
                    </h3>
                  </div>
                  <span className="rounded-full bg-[var(--bg-chip)] px-2.5 py-0.5 tabular-nums text-[11px] font-medium text-[var(--text-secondary)]">
                    v{appVersion || '0.4.0'}
                  </span>
                </div>

                <div className="space-y-1.5 text-[12px] text-[var(--text-secondary)]">
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[var(--text-muted)]">{t('settings.aboutPublisherLabel')}</span>
                    <span className="font-medium text-[var(--text-primary)]">brandicast</span>
                  </div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="text-[var(--text-muted)]">{t('settings.aboutLicenseLabel')}</span>
                    <span className="text-right text-[var(--text-primary)]">{t('settings.aboutLicenseValue')}</span>
                  </div>
                </div>

                <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {t('settings.aboutPrivacySummary')}
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {t('settings.aboutCopyright')}
                  </span>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => setNoticesOpen(true)}
                  >
                    <FileText className="h-3.5 w-3.5" />
                    {t('settings.aboutViewNotices')}
                  </Button>
                </div>
              </section>

              <div className="space-y-2">
                <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                  {t('settings.shortcutsTitle')}
                </h3>
                <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  {shortcuts.map((sc) => (
                    <div key={sc.key} className="flex items-center justify-between gap-4 px-3.5 py-2 text-[12px]">
                      <span className="text-[var(--text-secondary)]">{sc.desc}</span>
                      <kbd className="shrink-0 whitespace-nowrap rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-0.5 font-sans text-[11px] font-medium text-[var(--text-primary)]">
                        {sc.key}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            </TabsContent>
          </div>
        </Tabs>
      </DialogContent>

      {/* Choose Indexing Mode After Adding Library Root */}
      <Dialog
        open={Boolean(newlyAddedRoot)}
        onOpenChange={(o) => !o && setNewlyAddedRoot(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.indexModeDialogTitle')}</DialogTitle>
            <DialogDescription className="break-all">
              {t('settings.indexModeDialogDesc', { path: newlyAddedRoot?.path ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-3.5">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {t('settings.indexModeDialogBody')}
            </p>
            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                className="h-auto w-full flex-col items-start gap-0.5 py-2.5 text-left"
                onClick={async () => {
                  if (!gentleBgIndex) {
                    await setGentleBgIndex(true)
                  } else {
                    pushToast(t('toast.gentleIndexOn'), 'info')
                  }
                  setNewlyAddedRoot(null)
                }}
              >
                <span className="text-[12px] font-medium">
                  {t('settings.indexModeGentleBtn')}
                </span>
                <span className="text-[11px] font-normal opacity-85">
                  {t('settings.indexModeGentleDesc')}
                </span>
              </Button>
              <Button
                variant="default"
                className="h-auto w-full flex-col items-start gap-0.5 py-2.5 text-left"
                onClick={() => {
                  const target = newlyAddedRoot
                  setNewlyAddedRoot(null)
                  if (target) {
                    startIndexRoot(target.id)
                    pushToast(t('toast.scanStartBg', { path: target.path }), 'info')
                  }
                }}
              >
                <span className="text-[12px] font-medium text-[var(--text-primary)]">
                  {t('settings.indexModeFastBtn')}
                </span>
                <span className="text-[11px] font-normal text-[var(--text-secondary)]">
                  {t('settings.indexModeFastDesc')}
                </span>
              </Button>
              <Button
                variant="ghost"
                className="w-full"
                onClick={() => setNewlyAddedRoot(null)}
              >
                {t('settings.indexModeManualBtn')}
              </Button>
            </div>
            <p className="border-t border-[var(--border-subtle)] pt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
              {t('settings.indexModeAiNote')}
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* Unified Storage Directory Migration Confirmation Modal */}
      <Dialog
        open={Boolean(pendingStorageTarget)}
        onOpenChange={(o) => {
          if (!o && !isMigratingStorage) setPendingStorageTarget(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.migrateStorageTitle')}</DialogTitle>
            <DialogDescription>
              {t('settings.migrateStorageDesc', { path: pendingStorageTarget?.label ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {t('settings.migrateStorageBody', {
                size: formatFileSize(managedTotalBytes),
              })}
            </p>
            <ul className="space-y-1 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-[11px] tabular-nums text-[var(--text-secondary)]">
              <li className="flex justify-between gap-3">
                <span>{t('settings.thumbCacheTitle')}</span>
                <span className="text-[var(--text-muted)]">
                  {t('settings.migrateStorageThumbsItem', {
                    count: cacheFileCount,
                    size: formatFileSize(cacheTotalBytes),
                  })}
                </span>
              </li>
              <li className="flex justify-between gap-3">
                <span>{t('settings.faceDataTitle')}</span>
                <span className="text-[var(--text-muted)]">
                  {t('settings.migrateStorageFacesItem', {
                    count: faceThumbFileCount,
                    size: formatFileSize(storageOverview?.faceThumbs.totalBytes ?? 0),
                  })}
                </span>
              </li>
              <li className="flex justify-between gap-3">
                <span>{t('settings.aiModelsStorageTitle')}</span>
                <span className="text-[var(--text-muted)]">
                  {t('settings.migrateStorageModelsItem', {
                    count: installedModelCount,
                    size: formatFileSize(modelsTotalBytes),
                  })}
                </span>
              </li>
            </ul>
            {isMigratingStorage && (() => {
              const stage = migrationProgress?.stage ?? 'scanning'
              const stageText =
                stage === 'scanning'
                  ? t('settings.migrationStageScanning')
                  : stage === 'migrating'
                    ? t('settings.migrationStageMigrating')
                    : stage === 'committing'
                      ? t('settings.migrationStageCommitting')
                      : stage === 'cleaning'
                        ? t('settings.migrationStageCleaning')
                        : t('settings.migrationStageDone')
              const totalFiles = migrationProgress?.totalFiles ?? 0
              const processedFiles = migrationProgress?.processedFiles ?? 0
              const totalBytes = migrationProgress?.totalBytes ?? 0
              const processedBytes = migrationProgress?.processedBytes ?? 0
              const pct =
                stage === 'done' || stage === 'committing' || stage === 'cleaning'
                  ? 100
                  : totalBytes > 0
                    ? Math.min(100, Math.round((processedBytes / totalBytes) * 100))
                    : totalFiles > 0
                      ? Math.min(100, Math.round((processedFiles / totalFiles) * 100))
                      : 0
              return (
                <div className="space-y-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-[var(--text-primary)]">{stageText}</span>
                    <span className="tabular-nums text-[var(--text-muted)]">{pct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                    <div
                      className={cn(
                        'h-full rounded-full bg-[var(--accent)] transition-all duration-150',
                        stage === 'scanning' && 'animate-pulse',
                      )}
                      style={{ width: `${Math.max(stage === 'scanning' ? 12 : 4, pct)}%` }}
                    />
                  </div>
                  {totalFiles > 0 && (
                    <div className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                      {t('settings.migrationProgressDetail', {
                        done: processedFiles,
                        total: totalFiles,
                        doneSize: formatFileSize(processedBytes),
                        totalSize: formatFileSize(totalBytes),
                      })}
                    </div>
                  )}
                </div>
              )
            })()}
            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                disabled={isMigratingStorage}
                onClick={() => void confirmStorageDirChange(true)}
                className="w-full"
              >
                {isMigratingStorage
                  ? t('settings.migratingStorage')
                  : t('settings.migrateStorageButton', { size: formatFileSize(managedTotalBytes) })}
              </Button>
              <Button
                variant="default"
                disabled={isMigratingStorage}
                onClick={() => void confirmStorageDirChange(false)}
                className="w-full"
              >
                {t('settings.switchStoragePathOnly')}
              </Button>
              <Button
                variant="ghost"
                disabled={isMigratingStorage}
                onClick={() => setPendingStorageTarget(null)}
                className="w-full"
              >
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* InsightFace Non-Commercial License Notice Modal */}
      <Dialog
        open={Boolean(licenseConfirmModel)}
        onOpenChange={(o) => !o && setLicenseConfirmModel(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.licenseTitle')}</DialogTitle>
            <DialogDescription>
              {t('settings.licenseDesc', {
                name: licenseConfirmModel ? localizeAiModel(licenseConfirmModel, t).name : '',
                size: licenseConfirmModel?.downloadSizeMb ?? 0,
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {t('settings.licenseBody')}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setLicenseConfirmModel(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const target = licenseConfirmModel
                  setLicenseConfirmModel(null)
                  if (target) void downloadAiModel(target.id)
                }}
              >
                {t('settings.licenseConfirm')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Manual Model Import Modal */}
      <Dialog
        open={Boolean(importTargetModel)}
        onOpenChange={(o) => !o && setImportTargetModel(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.importModelTitle', { id: importTargetModel?.id ?? '' })}</DialogTitle>
            <DialogDescription>
              {t('settings.importModelDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <Button
              variant="primary"
              className="w-full"
              onClick={async () => {
                if (!importTargetModel) return
                const zp = await pickFileDialog(
                  t('settings.importPickZipTitle', { id: importTargetModel.id }),
                  [{ name: t('common.zipFilterName'), extensions: ['zip'] }],
                )
                if (!zp) return
                const ok = await importAiModel({ profileId: importTargetModel.id, zipPath: zp })
                if (ok) setImportTargetModel(null)
              }}
            >
              <Upload className="h-3.5 w-3.5" />
              {t('settings.importPickZipBtn', { id: importTargetModel?.id ?? '' })}
            </Button>

            <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <div className="h-px flex-1 bg-[var(--border-subtle)]" />
              <span>{t('settings.importOrOnnx')}</span>
              <div className="h-px flex-1 bg-[var(--border-subtle)]" />
            </div>

            <div className="space-y-2 text-[12px]">
              <div className="flex items-center gap-2">
                <span className="w-24 shrink-0 truncate text-[var(--text-secondary)]">
                  {importTargetModel?.detFilename}
                </span>
                <input
                  readOnly
                  value={importDetPath}
                  placeholder={t('settings.importNotSelected')}
                  className="h-7 min-w-0 flex-1 rounded bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] border border-[var(--border-subtle)]"
                />
                <Button
                  variant="default"
                  size="sm"
                  onClick={async () => {
                    const fp = await pickFileDialog(t('settings.importPickDetTitle'), [
                      { name: t('common.onnxFilterName'), extensions: ['onnx'] },
                    ])
                    if (fp) setImportDetPath(fp)
                  }}
                >
                  {t('common.select')}
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-24 shrink-0 truncate text-[var(--text-secondary)]">
                  {importTargetModel?.recFilename}
                </span>
                <input
                  readOnly
                  value={importRecPath}
                  placeholder={t('settings.importNotSelected')}
                  className="h-7 min-w-0 flex-1 rounded bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] border border-[var(--border-subtle)]"
                />
                <Button
                  variant="default"
                  size="sm"
                  onClick={async () => {
                    const fp = await pickFileDialog(t('settings.importPickRecTitle'), [
                      { name: t('common.onnxFilterName'), extensions: ['onnx'] },
                    ])
                    if (fp) setImportRecPath(fp)
                  }}
                >
                  {t('common.select')}
                </Button>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setImportTargetModel(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={!importDetPath || !importRecPath}
                onClick={async () => {
                  if (!importTargetModel) return
                  const ok = await importAiModel({
                    profileId: importTargetModel.id,
                    detPath: importDetPath,
                    recPath: importRecPath,
                  })
                  if (ok) setImportTargetModel(null)
                }}
              >
                {t('settings.importPairBtn')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Remove Model Confirmation Modal */}
      <Dialog
        open={Boolean(removeTargetModel)}
        onOpenChange={(o) => !o && setRemoveTargetModel(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.removeModelDialogTitle', { id: removeTargetModel?.id ?? '' })}</DialogTitle>
            <DialogDescription>
              {t('settings.removeModelDialogDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <label className="flex items-start gap-2.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-[12px] cursor-pointer">
              <input
                type="checkbox"
                checked={removeClearFaceData}
                onChange={(e) => setRemoveClearFaceData(e.target.checked)}
                className="mt-0.5 accent-[var(--danger)]"
              />
              <span className="leading-relaxed text-[var(--text-secondary)]">
                {t('settings.removeModelClearFaces')}
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRemoveTargetModel(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const target = removeTargetModel
                  const clear = removeClearFaceData
                  setRemoveTargetModel(null)
                  if (target) void removeAiModel(target.id, clear)
                }}
              >
                {t('settings.removeModelConfirm')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Switch Incompatible Model Confirmation Modal */}
      <Dialog
        open={Boolean(switchConfirmModel)}
        onOpenChange={(o) => !o && setSwitchConfirmModel(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.switchModelTitle')}</DialogTitle>
            <DialogDescription>
              {t('settings.switchModelDesc', {
                name: switchConfirmModel ? localizeAiModel(switchConfirmModel, t).name : '',
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <div className="flex items-start gap-2.5 rounded-[8px] border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3 text-[12px] text-[var(--warning-text)] leading-relaxed">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {t('settings.switchModelWarning')}
              </span>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setSwitchConfirmModel(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const target = switchConfirmModel
                  setSwitchConfirmModel(null)
                  if (target) void switchAiModel(target.id, true)
                }}
              >
                {t('settings.switchModelConfirm')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Clear All Face Data Confirmation Modal */}
      <Dialog open={confirmClearAllFaces} onOpenChange={setConfirmClearAllFaces}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('settings.clearFacesTitle')}</DialogTitle>
            <DialogDescription>
              {t('settings.clearFacesDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {t('settings.clearFacesBody')}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirmClearAllFaces(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmClearAllFaces(false)
                  void resetFaceData('all')
                }}
              >
                {t('settings.clearFacesConfirm')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Third-Party Open Source & Redistributable Notices Modal */}
      <Dialog open={noticesOpen} onOpenChange={setNoticesOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('settings.noticesDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('settings.noticesDialogDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <div className="max-h-[56vh] overflow-y-auto rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
              {noticesLoading ? (
                <div className="text-[12px] text-[var(--text-muted)]">
                  {t('settings.noticesLoading')}
                </div>
              ) : noticesError ? (
                <div className="text-[12px] text-[var(--danger-text)]">
                  {t('settings.noticesLoadFailed', { error: noticesError })}
                </div>
              ) : (
                <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {noticesText}
                </pre>
              )}
            </div>
            <div className="flex justify-end">
              <Button variant="default" onClick={() => setNoticesOpen(false)}>
                {t('common.close')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  )
}
