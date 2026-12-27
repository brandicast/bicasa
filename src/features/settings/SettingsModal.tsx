import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Check,
  Cpu,
  Database,
  Download,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Keyboard,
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
import { BICASA_THEMES } from '@/lib/themes'
import {
  backend,
  pickDirectoryDialog,
  pickExecutableDialog,
  pickFileDialog,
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
import type { AiModelProfile, PluginCategory, SettingsTab } from '@/types/bicasa'

const CATEGORY_META: Record<PluginCategory, { title: string; subtitle: string }> = {
  decoder: {
    title: '媒體解碼外掛 (MediaDecoderPlugin)',
    subtitle: '讓核心保持輕量，按需支援 HEIC、RAW 與舊款 AVI/WMV 影音格式。',
  },
  editor: {
    title: '影像編輯外掛 (EditPlugin)',
    subtitle: '全數採用非破壞性 JSON Recipe 紀錄，不覆寫原始檔案。',
  },
  search: {
    title: '搜尋與 AI 提供者 (SearchProvider)',
    subtitle: '統一接入關鍵字 FTS5、人臉辨識與未來的 CLIP/LLM 語意搜圖。',
  },
}

const SHORTCUTS = [
  { key: '[', desc: '收合 / 展開左側邊欄（預設開）' },
  { key: 'i / ]', desc: '收合 / 展開右側 Metadata 資訊面板（預設收）' },
  { key: 'Enter / Space', desc: '從 Grid 開啟選中照片進入 Lightbox' },
  { key: 'Esc', desc: '退出裁切 / 關閉 Lightbox 返回 Grid / 關閉搜尋' },
  { key: '← / →', desc: 'Lightbox 切換上一張 / 下一張（Grid 移動焦點）' },
  { key: 'F', desc: '切換收藏（Favorite）' },
  { key: 'C', desc: '在 Lightbox 進入相片編輯模式' },
  { key: 'O', desc: '切換顯示 / 隱藏人臉框 Overlay' },
  { key: 'Ctrl+K', desc: '開啟統一搜尋 / 命令面板' },
  { key: 'Ctrl + 滾輪', desc: '在縮圖牆快速放大 / 縮小縮圖（連動頂部滑桿）' },
  { key: '0 / 1', desc: 'Lightbox 切換 Fit 適應視窗 / 100% 尺寸' },
]

function stageLabel(stage: string): string {
  switch (stage) {
    case 'downloading':
      return '下載中…'
    case 'extracting':
      return '安全解壓模型檔…'
    case 'verifying':
      return '計算 SHA-256 驗證…'
    case 'done':
      return '完成'
    case 'cancelled':
      return '已取消'
    case 'error':
      return '失敗'
    default:
      return stage
  }
}

export function SettingsModal() {
  const open = useBicasaStore((s) => s.settingsOpen)
  const tab = useBicasaStore((s) => s.settingsTab)
  const setSettingsOpen = useBicasaStore((s) => s.setSettingsOpen)
  const setSettingsTab = useBicasaStore((s) => s.setSettingsTab)

  const plugins = useBicasaStore((s) => s.plugins)
  const togglePlugin = useBicasaStore((s) => s.togglePlugin)
  const recheckPlugins = useBicasaStore((s) => s.recheckPlugins)
  const setPluginExecutable = useBicasaStore((s) => s.setPluginExecutable)

  const backendMode = useBicasaStore((s) => s.backendMode)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const folders = useBicasaStore((s) => s.folders)
  const libraryRoots = useBicasaStore((s) => s.libraryRoots)
  const addLibraryRoot = useBicasaStore((s) => s.addLibraryRoot)
  const removeLibraryRoot = useBicasaStore((s) => s.removeLibraryRoot)
  const startIndexRoot = useBicasaStore((s) => s.startIndexRoot)
  const gentleBgIndex = useBicasaStore((s) => s.gentleBgIndex)
  const setGentleBgIndex = useBicasaStore((s) => s.setGentleBgIndex)

  const cacheDir = useBicasaStore((s) => s.cacheDir)
  const defaultCacheDir = useBicasaStore((s) => s.defaultCacheDir)
  const isCustomCacheDir = useBicasaStore((s) => s.isCustomCacheDir)
  const cacheFileCount = useBicasaStore((s) => s.cacheFileCount)
  const cacheTotalBytes = useBicasaStore((s) => s.cacheTotalBytes)
  const cacheLimitGb = useBicasaStore((s) => s.cacheLimitGb)
  const setCacheLimitGb = useBicasaStore((s) => s.setCacheLimitGb)
  const commitCacheLimitGb = useBicasaStore((s) => s.commitCacheLimitGb)
  const setCacheDirPath = useBicasaStore((s) => s.setCacheDirPath)
  const setAiModelsDirPath = useBicasaStore((s) => s.setAiModelsDirPath)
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
  const pushToast = useBicasaStore((s) => s.pushToast)

  const [newRootPath, setNewRootPath] = useState('')
  const [cachePathDraft, setCachePathDraft] = useState(cacheDir)
  const [pendingCacheTarget, setPendingCacheTarget] = useState<{ path: string | null; label: string } | null>(null)
  const [isMigratingCache, setIsMigratingCache] = useState(false)
  const [modelsPathDraft, setModelsPathDraft] = useState(storageOverview?.aiModels.dir ?? '')
  const [pendingModelsTarget, setPendingModelsTarget] = useState<{ path: string | null; label: string } | null>(null)
  const [isMigratingModels, setIsMigratingModels] = useState(false)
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

  useEffect(() => {
    setCachePathDraft(cacheDir)
  }, [cacheDir, open])

  useEffect(() => {
    if (storageOverview?.aiModels.dir) {
      setModelsPathDraft(storageOverview.aiModels.dir)
    }
  }, [storageOverview?.aiModels.dir, open])

  useEffect(() => {
    setCpuThreadsDraft(cpuThreadLimit)
  }, [cpuThreadLimit, open])

  const requestCacheDirChange = (targetPath: string | null, label: string) => {
    if (backendMode === 'tauri' && cacheFileCount > 0) {
      setPendingCacheTarget({ path: targetPath, label })
      return
    }
    void setCacheDirPath(targetPath, false)
  }

  const confirmCacheDirChange = async (migrateExisting: boolean) => {
    if (!pendingCacheTarget || isMigratingCache) return
    setIsMigratingCache(true)
    try {
      await setCacheDirPath(pendingCacheTarget.path, migrateExisting)
      setPendingCacheTarget(null)
    } finally {
      setIsMigratingCache(false)
    }
  }

  const installedModelCount = storageOverview?.aiModels.profiles.filter((p) => p.installed).length ?? 0
  const modelsTotalBytes = storageOverview?.aiModels.totalBytes ?? 0

  const requestModelsDirChange = (targetPath: string | null, label: string) => {
    if (backendMode === 'tauri' && installedModelCount > 0) {
      setPendingModelsTarget({ path: targetPath, label })
      return
    }
    void setAiModelsDirPath(targetPath, false)
  }

  const confirmModelsDirChange = async (migrateExisting: boolean) => {
    if (!pendingModelsTarget || isMigratingModels) return
    setIsMigratingModels(true)
    try {
      const ok = await setAiModelsDirPath(pendingModelsTarget.path, migrateExisting)
      if (ok) setPendingModelsTarget(null)
    } finally {
      setIsMigratingModels(false)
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
      pushToast(`檢查既有模型資料失敗：${String(err)}`, 'error')
    }
  }

  const isAnyModelDownloading = Boolean(
    modelDownload &&
      (modelDownload.stage === 'downloading' ||
        modelDownload.stage === 'extracting' ||
        modelDownload.stage === 'verifying'),
  )
  const activeModel = aiModels.find((m) => m.active) ?? null
  const activeFolder = activeView === 'folder' ? folders[activeFolderId] ?? null : null
  const resolvedProvider = backendMode === 'tauri'
    ? (aiStatus?.activeProvider ?? 'unavailable')
    : hardwareMode

  const providerBadgeText = (() => {
    if (backendMode !== 'tauri') {
      return hardwareMode === 'directml' ? 'DirectML（模擬）' : '純 CPU 模式（模擬）'
    }
    if (!aiStatus) return '偵測中…'
    if (aiStatus.activeProvider === 'directml') {
      return `DirectML${aiStatus.deviceName ? ` · ${aiStatus.deviceName}` : ''}`
    }
    if (aiStatus.activeProvider === 'cpu') {
      return '純 CPU 模式'
    }
    return '後端不可用'
  })()

  return (
    <Dialog open={open} onOpenChange={setSettingsOpen}>
      <DialogContent className="top-[9vh] translate-y-0 animate-dialog-top-in flex h-[min(680px,82vh)] max-w-3xl flex-col overflow-hidden p-0">
        <DialogHeader className="border-b border-[var(--border-subtle)] px-6 py-4">
          <DialogTitle>設定</DialogTitle>
          <DialogDescription>
            管理圖庫根目錄、儲存與快取空間、外掛模組、AI 硬體加速與介面主題。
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
                圖庫
              </TabsTrigger>
              <TabsTrigger value="storage" className="gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                儲存與快取
              </TabsTrigger>
              <TabsTrigger value="plugins" className="gap-1.5">
                <Puzzle className="h-3.5 w-3.5" />
                外掛管理
              </TabsTrigger>
              <TabsTrigger value="ai" className="gap-1.5">
                <Cpu className="h-3.5 w-3.5" />
                AI 與硬體
              </TabsTrigger>
              <TabsTrigger value="appearance" className="gap-1.5">
                <Keyboard className="h-3.5 w-3.5" />
                外觀與快捷鍵
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {/* Tab 1: Library */}
            <TabsContent value="general" className="space-y-5">
              <section className="space-y-2.5">
                <h3 className="text-[13px] font-medium text-[var(--text-primary)]">圖庫根目錄</h3>

                <div className="space-y-2">
                  {libraryRoots.map((root) => (
                    <div
                      key={root.id}
                      className="flex items-center justify-between gap-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {root.path}
                        </div>
                        <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                          {root.folderCount} 個已索引資料夾 · {root.mediaCount} 個媒體項目
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {backendMode === 'tauri' && (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                startIndexRoot(root.id)
                                pushToast(`已開始背景掃描「${root.path}」`, 'info')
                              }}
                              title="遞迴掃描所有子目錄"
                            >
                              <RefreshCw className="h-3 w-3" />
                              掃描
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => void removeLibraryRoot(root.id)}
                              className="text-[var(--text-muted)] hover:text-[var(--danger-text)]"
                              title="從圖庫移除（不會刪除硬碟原檔）"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
                        )}
                        {backendMode !== 'tauri' && (
                          <span className="rounded bg-[var(--success-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--success-text)]">
                            模擬
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                  {libraryRoots.length === 0 && (
                    <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] px-4 py-5 text-center text-[12px] text-[var(--text-muted)]">
                      尚未加入任何圖庫根目錄，請點擊下方「瀏覽…」選擇資料夾，或直接輸入路徑後按「新增目錄」。
                    </div>
                  )}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void addLibraryRoot(newRootPath)
                    setNewRootPath('')
                  }}
                  className="flex gap-2"
                >
                  <input
                    id="new-library-root-path"
                    name="libraryRootPath"
                    value={newRootPath}
                    onChange={(e) => setNewRootPath(e.target.value)}
                    placeholder="輸入新目錄路徑，例如 D:\Photos 或 Z:\"
                    className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  {backendMode === 'tauri' && (
                    <Button
                      type="button"
                      variant="default"
                      size="md"
                      onClick={async () => {
                        const picked = await pickDirectoryDialog('選擇照片圖庫資料夾')
                        if (picked) setNewRootPath(picked)
                      }}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      瀏覽…
                    </Button>
                  )}
                  <Button type="submit" variant="primary" size="md" disabled={!newRootPath.trim()}>
                    <FolderPlus className="h-3.5 w-3.5" />
                    新增目錄
                  </Button>
                </form>

                {backendMode === 'tauri' && (
                  <div className="flex items-center justify-between gap-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3">
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-[var(--text-primary)]">
                        背景索引
                      </div>
                      <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                        以單執行緒搭配節流間隔（450ms）緩慢補齊未掃描子資料夾，避免拉高硬碟或 NAS 負載；關閉後僅在手動點開或按重新整理時才掃描。
                      </div>
                    </div>
                    <Switch
                      checked={gentleBgIndex}
                      onCheckedChange={(checked) => void setGentleBgIndex(checked)}
                      aria-label="背景索引"
                    />
                  </div>
                )}
              </section>
            </TabsContent>

            {/* Tab 2: Storage & Cache Overview */}
            <TabsContent value="storage" className="space-y-5">
              {/* 1. Thumbnails & Previews Cache */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                        縮圖與預覽快取
                      </h3>
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-medium',
                          isCustomCacheDir
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'bg-[var(--bg-chip)] text-[var(--text-muted)]',
                        )}
                      >
                        {isCustomCacheDir ? '自訂路徑' : '預設路徑'}
                      </span>
                    </div>
                    <p className="mt-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">
                      {backendMode === 'tauri'
                        ? `目前已快取 ${cacheFileCount} 個檔案 · 佔用 ${formatFileSize(cacheTotalBytes)}`
                        : '預設位於 %LOCALAPPDATA%\\Bicasa\\cache（支援自訂到其他 SSD 磁碟）'}
                    </p>
                  </div>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => void clearCacheNow()}
                  >
                    <Trash2 className="h-3 w-3" />
                    清理快取
                  </Button>
                </div>

                <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
                  <div className="flex gap-2">
                    <input
                      id="bicasa-cache-dir-input"
                      name="cacheDir"
                      value={cachePathDraft}
                      onChange={(e) => setCachePathDraft(e.target.value)}
                      placeholder="輸入縮圖快取資料夾路徑，例如 D:\BicasaCache"
                      className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    {backendMode === 'tauri' && (
                      <Button
                        type="button"
                        variant="default"
                        size="md"
                        onClick={async () => {
                          const picked = await pickDirectoryDialog('選擇縮圖與預覽快取目錄', cacheDir)
                          if (picked) setCachePathDraft(picked)
                        }}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        瀏覽…
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      disabled={isMigratingCache || !cachePathDraft.trim() || cachePathDraft.trim() === cacheDir}
                      onClick={() => requestCacheDirChange(cachePathDraft.trim(), cachePathDraft.trim())}
                    >
                      套用
                    </Button>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="truncate">預設位置：{defaultCacheDir}</span>
                    {isCustomCacheDir && (
                      <button
                        type="button"
                        disabled={isMigratingCache}
                        onClick={() => requestCacheDirChange(null, defaultCacheDir)}
                        className="inline-flex shrink-0 items-center gap-1 text-[var(--accent-text)] hover:underline cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        重設為預設
                      </button>
                    )}
                  </div>
                </div>

                <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[var(--text-secondary)]">縮圖快取 LRU 容量上限</span>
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

              <div className="h-px bg-[var(--border-subtle)]" />

              {/* 2. Independent Face Thumbnails & Scan Data */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <ScanFace className="h-4 w-4 text-[var(--accent-text)]" />
                      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                        人臉頭像與掃描資料
                      </h3>
                      <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                        不隨縮圖快取清除
                      </span>
                    </div>
                    <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                      {storageOverview?.faceThumbs.dir ?? '%LOCALAPPDATA%\\Bicasa\\face_thumbs'}
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {formatFileSize(storageOverview?.faceThumbs.totalBytes ?? 0)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {storageOverview?.faceThumbs.fileCount ?? 0} 個頭像檔
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2 text-center">
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                      {storageOverview?.faceThumbs.scannedImages ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">已掃描</div>
                  </div>
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                      {storageOverview?.faceThumbs.pendingImages ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">待掃描</div>
                  </div>
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                      {storageOverview?.faceThumbs.errorImages ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">失敗</div>
                  </div>
                  <div className="rounded-[8px] bg-[var(--bg-canvas)] px-2 py-2">
                    <div className="tabular-nums text-[13px] font-semibold text-[var(--accent-text)]">
                      {storageOverview?.faceThumbs.totalFaces ?? 0}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)]">偵測臉數</div>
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
                      重試失敗項
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => setConfirmClearAllFaces(true)}
                    >
                      <Trash2 className="h-3 w-3" />
                      清空人臉資料
                    </Button>
                  </div>
                )}
              </section>

              {/* 3. AI Models Storage */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Cpu className="h-4 w-4 text-[var(--accent-text)]" />
                      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                        AI 模型檔案
                      </h3>
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-medium',
                          storageOverview?.aiModels.isCustom
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'bg-[var(--bg-chip)] text-[var(--text-muted)]',
                        )}
                      >
                        {storageOverview?.aiModels.isCustom ? '自訂路徑' : '預設路徑'}
                      </span>
                      {storageOverview?.aiModels.activeProfile && (
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]">
                          使用中：{storageOverview.aiModels.activeProfile}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                      僅限本機磁碟或 SSD，不支援網路磁碟機或 UNC 路徑。
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                      {formatFileSize(modelsTotalBytes)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {installedModelCount} 組已安裝
                    </div>
                  </div>
                </div>

                <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3 space-y-2">
                  <div className="flex gap-2">
                    <input
                      id="bicasa-models-dir-input"
                      name="aiModelsDir"
                      value={modelsPathDraft}
                      onChange={(e) => setModelsPathDraft(e.target.value)}
                      placeholder="輸入 AI 模型存放路徑，例如 D:\BicasaModels"
                      className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                    {backendMode === 'tauri' && (
                      <Button
                        type="button"
                        variant="default"
                        size="md"
                        disabled={isMigratingModels || isAnyModelDownloading}
                        onClick={async () => {
                          const picked = await pickDirectoryDialog(
                            '選擇 AI 模型存放資料夾',
                            storageOverview?.aiModels.dir,
                          )
                          if (picked) setModelsPathDraft(picked)
                        }}
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        瀏覽…
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="primary"
                      size="md"
                      disabled={
                        isMigratingModels ||
                        isAnyModelDownloading ||
                        !modelsPathDraft.trim() ||
                        modelsPathDraft.trim() === (storageOverview?.aiModels.dir ?? '')
                      }
                      onClick={() =>
                        requestModelsDirChange(modelsPathDraft.trim(), modelsPathDraft.trim())
                      }
                    >
                      套用
                    </Button>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="truncate">
                      預設位置：{storageOverview?.aiModels.defaultDir ?? '%LOCALAPPDATA%\\Bicasa\\models'}
                    </span>
                    {storageOverview?.aiModels.isCustom && (
                      <button
                        type="button"
                        disabled={isMigratingModels || isAnyModelDownloading}
                        onClick={() =>
                          requestModelsDirChange(
                            null,
                            storageOverview.aiModels.defaultDir,
                          )
                        }
                        className="inline-flex shrink-0 items-center gap-1 text-[var(--accent-text)] hover:underline cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        重設為預設
                      </button>
                    )}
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
                            title={`移除 ${p.id}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                  </div>
                  <Button variant="default" size="sm" onClick={() => setSettingsTab('ai')}>
                    前往 AI 設定
                  </Button>
                </div>
              </section>

              {/* 4. Main Database (Read-only) */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-[var(--text-muted)]" />
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      主資料庫 (bicasa.db)
                    </h3>
                    <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                      唯讀
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                    {storageOverview?.database.path ?? '%LOCALAPPDATA%\\Bicasa\\bicasa.db'}
                  </p>
                </div>
                <div className="tabular-nums text-[13px] font-semibold text-[var(--text-primary)] shrink-0">
                  {formatFileSize(storageOverview?.database.totalBytes ?? 0)}
                </div>
              </section>
            </TabsContent>

            {/* Tab 3: Plugins */}
            <TabsContent value="plugins" className="space-y-6">
              <div className="flex items-center justify-between rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3.5 py-2.5">
                <div className="text-[12px] text-[var(--text-secondary)]">
                  系統會自動偵測 PATH 上的 FFmpeg / libheif / ImageMagick / dcraw，亦可為解碼外掛手動指定執行檔路徑。
                </div>
                <Button variant="default" size="sm" onClick={() => void recheckPlugins()} className="shrink-0 ml-3">
                  <RefreshCw className="h-3 w-3" />
                  重新檢查
                </Button>
              </div>

              {(['decoder', 'editor', 'search'] as PluginCategory[]).map((cat) => {
                const list = plugins.filter((p) => p.category === cat)
                return (
                  <section key={cat} className="space-y-2.5">
                    <div>
                      <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                        {CATEGORY_META[cat].title}
                      </h3>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {CATEGORY_META[cat].subtitle}
                      </p>
                    </div>
                    <div className="space-y-2">
                      {list.map((plugin) => (
                        <div
                          key={plugin.id}
                          className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5"
                        >
                          <div className="flex items-start justify-between gap-4">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                                  {plugin.name}
                                </span>
                                {plugin.builtIn && (
                                  <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    核心內建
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
                                    {plugin.healthStatus === 'healthy'
                                      ? '正常'
                                      : plugin.healthStatus === 'disabled'
                                        ? '已停用'
                                        : '未安裝'}
                                  </span>
                                )}
                              </div>
                              <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                                {plugin.description}
                              </p>
                              {plugin.healthDetail && (
                                <p className="truncate text-[11px] text-[var(--text-muted)]" title={plugin.healthDetail}>
                                  {plugin.healthDetail}
                                </p>
                              )}
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {plugin.capabilities.map((cap) => (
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
                                  {plugin.healthStatus === 'healthy' ? '管理模型' : '前往 AI 下載'}
                                </Button>
                              ) : plugin.installed ? (
                                <Switch
                                  checked={plugin.enabled}
                                  onCheckedChange={() => togglePlugin(plugin.id)}
                                  aria-label={`切換 ${plugin.name}`}
                                />
                              ) : plugin.healthStatus === 'planned' ? (
                                <span className="inline-flex items-center rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)] select-none">
                                  規劃中
                                </span>
                              ) : (
                                <span className="text-[11px] text-[var(--text-muted)]">待指定工具</span>
                              )}
                            </div>
                          </div>

                          {backendMode === 'tauri' && plugin.category === 'decoder' && (
                            <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={async () => {
                                  const exe = await pickExecutableDialog(`選擇 ${plugin.name} 執行檔`)
                                  if (exe) await setPluginExecutable(plugin.id, exe)
                                }}
                                className="text-[11px] text-[var(--text-secondary)]"
                              >
                                <FolderOpen className="h-3 w-3" />
                                指定執行檔路徑…
                              </Button>
                              {plugin.executablePath && (
                                <button
                                  type="button"
                                  onClick={() => void setPluginExecutable(plugin.id, null)}
                                  className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-text)] hover:underline cursor-pointer"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  改回自動偵測
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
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
                      ONNX Runtime 推論後端
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Windows 預設自動優先 DirectML（支援 AMD / NVIDIA / Intel 顯卡），無法啟用時無縫降級純 CPU。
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
                    <span className="leading-relaxed">{aiStatus.fallbackReason}</span>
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
                      自動偵測 · DirectML
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      推薦：支援 AMD / NVIDIA / Intel 顯卡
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
                      強制純 CPU 模式
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                      適合無獨顯筆電或排錯測試
                    </div>
                  </button>
                </div>

                <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-[var(--text-primary)]">CPU Worker 執行緒上限</span>
                      <span className="tabular-nums text-[var(--text-secondary)]">
                        {cpuThreadsDraft} 執行緒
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

                  <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                    <div>
                      <div className="text-[12px] font-medium text-[var(--text-primary)]">
                        捲動縮圖牆或播放影片時自動讓位
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        偵測瀏覽操作時暫停背景掃描 1.5 秒，確保介面維持 60fps。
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
                      人臉辨識模型（InsightFace ONNX）
                    </h3>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      同一時間僅使用一組模型；高精度與輕量模型的 512 維特徵空間互不相容。
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-3 py-2 text-[11px]">
                  <span className="truncate text-[var(--text-muted)]" title={storageOverview?.aiModels.dir}>
                    模型目錄：<span className="text-[var(--text-secondary)]">{storageOverview?.aiModels.dir ?? '%LOCALAPPDATA%\\Bicasa\\models'}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setSettingsTab('storage')}
                    className="shrink-0 text-[var(--accent-text)] hover:underline cursor-pointer"
                  >
                    變更位置
                  </button>
                </div>

                <div className="space-y-2.5">
                  {aiModels.map((model) => {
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
                                {model.name}
                              </span>
                              {model.recommended && (
                                <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]">
                                  推薦
                                </span>
                              )}
                              {model.active ? (
                                <span className="rounded bg-[var(--success-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--success-text)]">
                                  使用中
                                </span>
                              ) : model.installed ? (
                                <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  已安裝
                                </span>
                              ) : null}
                            </div>
                            <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                              {model.description}
                            </p>
                            <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                              下載約 ~{model.downloadSizeMb} MB · 磁碟實佔約{' '}
                              {model.installed
                                ? formatFileSize(model.diskBytes)
                                : `~${model.diskSizeMb} MB`}
                              {' · '}僅保留 {model.detFilename} + {model.recFilename}
                            </div>
                          </div>
                        </div>

                        {isDownloadingThis && modelDownload && (
                          <div className="space-y-1.5 rounded-[8px] bg-[var(--bg-canvas)] p-2.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-[var(--text-secondary)]">
                                {stageLabel(modelDownload.stage)}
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
                              取消下載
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
                                下載模型 (~{model.downloadSizeMb} MB)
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
                                手動匯入…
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
                                  設為使用中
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
                                重新匯入…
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
                                移除模型
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                  {aiModels.length === 0 && backendMode !== 'tauri' && (
                    <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] p-4 text-center text-[12px] text-[var(--text-muted)]">
                      模擬模式未載入本機 AI 模型清單；於桌面視窗執行時可下載或匯入 `buffalo_l` / `buffalo_sc`。
                    </div>
                  )}
                </div>
              </section>

              {/* Background Face Scan Control */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      背景人臉掃描佇列
                    </h3>
                    <p className="mt-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">
                      已掃描 {faceScanCounts?.scannedImages ?? 0} · 待掃描{' '}
                      {faceScanCounts?.pendingImages ?? 0} · 失敗 {faceScanCounts?.errorImages ?? 0} ·
                      偵測臉數 {faceScanCounts?.totalFaces ?? 0}
                    </p>
                  </div>
                </div>

                {faceScanProgress && (
                  <div className="space-y-1.5 rounded-[8px] bg-[var(--bg-canvas)] p-3">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[var(--text-secondary)]">
                        {faceScanProgress.paused
                          ? '已暫停'
                          : faceScanProgress.yielding
                            ? '瀏覽讓位中…'
                            : `掃描中（${faceScanProgress.activeProvider.toUpperCase()}）`}
                        {faceScanProgress.currentFilename ? ` · ${faceScanProgress.currentFilename}` : ''}
                      </span>
                      <span className="tabular-nums text-[var(--text-muted)]">
                        {faceScanProgress.processed}/{faceScanProgress.total} · {faceScanProgress.facesFound} 臉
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
                        style={{
                          width: `${
                            faceScanProgress.total > 0
                              ? Math.min(100, Math.round((faceScanProgress.processed / faceScanProgress.total) * 100))
                              : 5
                          }%`,
                        }}
                      />
                    </div>
                  </div>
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
                        掃描全部已索引圖片
                      </Button>
                      {activeFolder && (
                        <Button
                          variant="default"
                          size="sm"
                          disabled={!activeModel || backendMode !== 'tauri'}
                          onClick={() => void startFaceScan('folder', activeFolder.id)}
                        >
                          掃描目前資料夾「{activeFolder.name}」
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
                            繼續
                          </>
                        ) : (
                          <>
                            <Pause className="h-3.5 w-3.5" />
                            暫停
                          </>
                        )}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => void cancelFaceScan()}
                      >
                        <Square className="h-3 w-3 fill-current" />
                        停止掃描
                      </Button>
                    </>
                  )}
                </div>
              </section>

              {/* Face Clustering Strictness & Recluster */}
              <section className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div>
                  <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                    人物分群設定（純 Rust）
                  </h3>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                    調整餘弦相似度門檻。「重新分群」不會影響手動標記、已忽略人臉與已命名人物錨點，也無須重掃圖片。
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'strict' as const,
                        label: '嚴謹',
                        sub: '門檻 0.56 · 減少誤併',
                      },
                      {
                        id: 'balanced' as const,
                        label: '標準（推薦）',
                        sub: '門檻 0.50 · 平衡保守',
                      },
                      {
                        id: 'loose' as const,
                        label: '寬鬆',
                        sub: '門檻 0.44 · 跨年齡強',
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
                    變更嚴謹度後，點擊右側按鈕套用至現有自動分群。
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
                    {isReclustering ? '分群中…' : '重新分群'}
                  </Button>
                </div>
              </section>
            </TabsContent>

            {/* Tab 5: Appearance & Shortcuts */}
            <TabsContent value="appearance" className="space-y-5">
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <Palette className="h-3.5 w-3.5 text-[var(--accent-text)]" />
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">介面主題 (Theme)</h3>
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    CSS Tokens 架構，日後可無痛擴充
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
                              {theme.name}
                            </span>
                            <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                              {theme.appearance === 'light' ? '亮色' : '暗色'}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                            {theme.subtitle}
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
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">預設顯示檔名</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      關閉時縮圖牆最乾淨，亦可從頂部工具列隨時切換。
                    </div>
                  </div>
                  <Switch checked={showFilenames} onCheckedChange={toggleShowFilenames} />
                </div>

                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[var(--text-primary)]">縮圖牆預設大小</span>
                    <span className="tabular-nums text-[var(--text-secondary)]">每列 {gridColumns} 張</span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className="text-[10px] text-[var(--text-muted)]">小</span>
                    <Slider
                      min={3}
                      max={10}
                      step={1}
                      value={[13 - gridColumns]}
                      onValueChange={([v]) => setGridColumns(13 - v)}
                    />
                    <span className="text-[10px] text-[var(--text-muted)]">大</span>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-[13px] font-medium text-[var(--text-primary)]">鍵盤快捷鍵</h3>
                <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                  {SHORTCUTS.map((sc) => (
                    <div key={sc.key} className="flex items-center justify-between px-3.5 py-2 text-[12px]">
                      <span className="text-[var(--text-secondary)]">{sc.desc}</span>
                      <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-0.5 font-sans text-[11px] font-medium text-[var(--text-primary)]">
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

      {/* AI Models Directory Migration Confirmation Modal */}
      <Dialog
        open={Boolean(pendingModelsTarget)}
        onOpenChange={(o) => {
          if (!o && !isMigratingModels) setPendingModelsTarget(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>變更 AI 模型存放目錄</DialogTitle>
            <DialogDescription>
              目標路徑：{pendingModelsTarget?.label}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              目前模型目錄內有 <span className="tabular-nums font-medium text-[var(--text-primary)]">{installedModelCount}</span> 組已安裝模型（{formatFileSize(modelsTotalBytes)}）。請選擇切換方式：
            </p>
            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                disabled={isMigratingModels}
                onClick={() => void confirmModelsDirChange(true)}
                className="w-full"
              >
                {isMigratingModels
                  ? '搬移模型中…'
                  : `搬移現有模型（${formatFileSize(modelsTotalBytes)}）`}
              </Button>
              <Button
                variant="default"
                disabled={isMigratingModels}
                onClick={() => void confirmModelsDirChange(false)}
                className="w-full"
              >
                僅切換路徑（保留舊檔）
              </Button>
              <Button
                variant="ghost"
                disabled={isMigratingModels}
                onClick={() => setPendingModelsTarget(null)}
                className="w-full"
              >
                取消
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Cache Directory Migration Confirmation Modal */}
      <Dialog
        open={Boolean(pendingCacheTarget)}
        onOpenChange={(o) => {
          if (!o && !isMigratingCache) setPendingCacheTarget(null)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>變更縮圖與預覽快取目錄</DialogTitle>
            <DialogDescription>
              目標路徑：{pendingCacheTarget?.label}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              目前快取目錄內有 <span className="tabular-nums font-medium text-[var(--text-primary)]">{cacheFileCount}</span> 個檔案（{formatFileSize(cacheTotalBytes)}）。請選擇切換方式：
            </p>
            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                disabled={isMigratingCache}
                onClick={() => void confirmCacheDirChange(true)}
                className="w-full"
              >
                {isMigratingCache
                  ? '搬移快取中…'
                  : `搬移現有快取（${formatFileSize(cacheTotalBytes)}）`}
              </Button>
              <Button
                variant="default"
                disabled={isMigratingCache}
                onClick={() => void confirmCacheDirChange(false)}
                className="w-full"
              >
                僅切換路徑（保留舊檔）
              </Button>
              <Button
                variant="ghost"
                disabled={isMigratingCache}
                onClick={() => setPendingCacheTarget(null)}
                className="w-full"
              >
                取消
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
            <DialogTitle>InsightFace 模型授權提醒</DialogTitle>
            <DialogDescription>
              即將下載 {licenseConfirmModel?.name}（約 ~{licenseConfirmModel?.downloadSizeMb} MB）
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              InsightFace 官方預訓練模型（`buffalo_l` / `buffalo_sc`）授權條款為<strong className="text-[var(--text-primary)]">僅限非商業研究與個人使用</strong>。解壓時僅會擷取必要的偵測與辨識 ONNX 檔並自動刪除壓縮暫存檔。
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setLicenseConfirmModel(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const target = licenseConfirmModel
                  setLicenseConfirmModel(null)
                  if (target) void downloadAiModel(target.id)
                }}
              >
                我已了解，開始下載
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
            <DialogTitle>手動匯入 {importTargetModel?.id}</DialogTitle>
            <DialogDescription>
              可選擇官方 ZIP 壓縮檔，或一對本機 .onnx 模型檔。
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <Button
              variant="primary"
              className="w-full"
              onClick={async () => {
                if (!importTargetModel) return
                const zp = await pickFileDialog(`選擇 ${importTargetModel.id}.zip`, [
                  { name: 'ZIP 壓縮檔 (*.zip)', extensions: ['zip'] },
                ])
                if (!zp) return
                const ok = await importAiModel({ profileId: importTargetModel.id, zipPath: zp })
                if (ok) setImportTargetModel(null)
              }}
            >
              <Upload className="h-3.5 w-3.5" />
              選擇本機 {importTargetModel?.id}.zip…
            </Button>

            <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <div className="h-px flex-1 bg-[var(--border-subtle)]" />
              <span>或分別選擇 ONNX 檔案</span>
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
                  placeholder="尚未選擇"
                  className="h-7 min-w-0 flex-1 rounded bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] border border-[var(--border-subtle)]"
                />
                <Button
                  variant="default"
                  size="sm"
                  onClick={async () => {
                    const fp = await pickFileDialog('選擇偵測模型 .onnx', [
                      { name: 'ONNX 模型 (*.onnx)', extensions: ['onnx'] },
                    ])
                    if (fp) setImportDetPath(fp)
                  }}
                >
                  選擇
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <span className="w-24 shrink-0 truncate text-[var(--text-secondary)]">
                  {importTargetModel?.recFilename}
                </span>
                <input
                  readOnly
                  value={importRecPath}
                  placeholder="尚未選擇"
                  className="h-7 min-w-0 flex-1 rounded bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-primary)] border border-[var(--border-subtle)]"
                />
                <Button
                  variant="default"
                  size="sm"
                  onClick={async () => {
                    const fp = await pickFileDialog('選擇辨識模型 .onnx', [
                      { name: 'ONNX 模型 (*.onnx)', extensions: ['onnx'] },
                    ])
                    if (fp) setImportRecPath(fp)
                  }}
                >
                  選擇
                </Button>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setImportTargetModel(null)}>
                取消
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
                匯入這組模型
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
            <DialogTitle>移除模型「{removeTargetModel?.id}」</DialogTitle>
            <DialogDescription>
              刪除本機模型檔案以釋放磁碟空間（會先停止進行中的人臉掃描）。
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
                同時清空資料庫內既有人臉紀錄、人物分群與 `face_thumbs/` 頭像檔（預設不勾選，保留資料）
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRemoveTargetModel(null)}>
                取消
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
                確認移除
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
            <DialogTitle>切換作用中模型確認</DialogTitle>
            <DialogDescription>
              即將切換至 {switchConfirmModel?.name}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <div className="flex items-start gap-2.5 rounded-[8px] border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3 text-[12px] text-[var(--warning-text)] leading-relaxed">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                高精度與輕量模型特徵不相容，切換將清除既有掃描結果、頭像與人物分群並需重新掃描。
              </span>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setSwitchConfirmModel(null)}>
                取消
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const target = switchConfirmModel
                  setSwitchConfirmModel(null)
                  if (target) void switchAiModel(target.id, true)
                }}
              >
                確認清除並切換
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Clear All Face Data Confirmation Modal */}
      <Dialog open={confirmClearAllFaces} onOpenChange={setConfirmClearAllFaces}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>清空所有人臉資料</DialogTitle>
            <DialogDescription>
              此操作不會刪除任何原始照片或已下載的 AI 模型。
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              將清除資料庫中的所有 `faces`、`persons` 紀錄、重置照片掃描狀態為待掃描，並清空 `face_thumbs/` 內所有裁切頭像檔。
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setConfirmClearAllFaces(false)}>
                取消
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmClearAllFaces(false)
                  void resetFaceData('all')
                }}
              >
                確認清空
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  )
}
