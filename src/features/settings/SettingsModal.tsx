import { useEffect, useState } from 'react'
import {
  Check,
  Cpu,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Keyboard,
  Palette,
  Puzzle,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { BICASA_THEMES } from '@/lib/themes'
import { pickDirectoryDialog, pickExecutableDialog } from '@/lib/backend'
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
import type { PluginCategory, SettingsTab } from '@/types/bicasa'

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

export function SettingsModal() {
  const open = useBicasaStore((s) => s.settingsOpen)
  const tab = useBicasaStore((s) => s.settingsTab)
  const setSettingsOpen = useBicasaStore((s) => s.setSettingsOpen)
  const setSettingsTab = useBicasaStore((s) => s.setSettingsTab)

  const plugins = useBicasaStore((s) => s.plugins)
  const togglePlugin = useBicasaStore((s) => s.togglePlugin)
  const recheckPlugins = useBicasaStore((s) => s.recheckPlugins)
  const setPluginExecutable = useBicasaStore((s) => s.setPluginExecutable)
  const installPluginMock = useBicasaStore((s) => s.installPluginMock)

  const backendMode = useBicasaStore((s) => s.backendMode)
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
  const clearCacheNow = useBicasaStore((s) => s.clearCacheNow)

  const hardwareMode = useBicasaStore((s) => s.hardwareMode)
  const setHardwareMode = useBicasaStore((s) => s.setHardwareMode)
  const cpuThreadLimit = useBicasaStore((s) => s.cpuThreadLimit)
  const setCpuThreadLimit = useBicasaStore((s) => s.setCpuThreadLimit)
  const pauseAiOnBrowse = useBicasaStore((s) => s.pauseAiOnBrowse)
  const setPauseAiOnBrowse = useBicasaStore((s) => s.setPauseAiOnBrowse)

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

  useEffect(() => {
    setCachePathDraft(cacheDir)
  }, [cacheDir, open])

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

  return (
    <Dialog open={open} onOpenChange={setSettingsOpen}>
      <DialogContent className="flex max-h-[82vh] max-w-3xl flex-col overflow-hidden p-0">
        <DialogHeader className="border-b border-[var(--border-subtle)] px-6 py-4">
          <DialogTitle>設定</DialogTitle>
          <DialogDescription>
            管理圖庫根目錄、快取路徑、可擴充外掛模組、AI 硬體加速與介面主題。
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(v) => setSettingsTab(v as SettingsTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="shrink-0 border-b border-[var(--border-subtle)] px-6 py-3">
            <TabsList>
              <TabsTrigger value="general" className="gap-1.5">
                <HardDrive className="h-3.5 w-3.5" />
                一般與圖庫
              </TabsTrigger>
              <TabsTrigger value="plugins" className="gap-1.5">
                <Puzzle className="h-3.5 w-3.5" />
                外掛管理
              </TabsTrigger>
              <TabsTrigger value="ai" className="gap-1.5">
                <Cpu className="h-3.5 w-3.5" />
                AI 與硬體加速
              </TabsTrigger>
              <TabsTrigger value="appearance" className="gap-1.5">
                <Keyboard className="h-3.5 w-3.5" />
                外觀與快捷鍵
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {/* Tab 1: General & Library */}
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
                          <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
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

              <div className="h-px bg-[var(--border-subtle)]" />

              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                        縮圖與預覽快取目錄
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

                {/* Configurable Cache Path Editor */}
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
                          if (picked) {
                            setCachePathDraft(picked)
                          }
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
                    <span className="text-[var(--text-secondary)]">快取容量上限</span>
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
            </TabsContent>

            {/* Tab 2: Plugins */}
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
                                <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                                  v{plugin.version}
                                </span>
                                {plugin.builtIn && (
                                  <span className="rounded bg-[var(--bg-chip)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                    核心內建
                                  </span>
                                )}
                                {plugin.phaseLabel && (
                                  <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--accent-text)]">
                                    {plugin.phaseLabel}
                                  </span>
                                )}
                                <span
                                  className={cn(
                                    'rounded px-1.5 py-0.5 text-[10px] font-medium',
                                    plugin.healthStatus === 'healthy' && 'bg-emerald-500/15 text-emerald-500',
                                    plugin.healthStatus === 'disabled' && 'bg-amber-500/15 text-amber-500',
                                    plugin.healthStatus === 'missing' && 'bg-rose-500/15 text-rose-400',
                                    plugin.healthStatus === 'planned' && 'bg-[var(--bg-chip)] text-[var(--text-muted)]',
                                  )}
                                >
                                  {plugin.healthStatus === 'healthy'
                                    ? '正常'
                                    : plugin.healthStatus === 'disabled'
                                      ? '已停用'
                                      : plugin.healthStatus === 'missing'
                                        ? '未安裝'
                                        : '規劃中'}
                                </span>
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
                              {plugin.installed ? (
                                <Switch
                                  checked={plugin.enabled}
                                  onCheckedChange={() => togglePlugin(plugin.id)}
                                  aria-label={`切換 ${plugin.name}`}
                                />
                              ) : plugin.phaseLabel ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => installPluginMock(plugin.id)}
                                >
                                  <Sparkles className="h-3 w-3" />
                                  敬請期待
                                </Button>
                              ) : (
                                <span className="text-[11px] text-[var(--text-muted)]">待指定工具</span>
                              )}
                            </div>
                          </div>

                          {/* Custom executable path picker for external decoder plugins */}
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

            {/* Tab 3: AI & Hardware */}
            <TabsContent value="ai" className="space-y-5">
              <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-[13px] font-medium text-[var(--text-primary)]">
                      ONNX Runtime 推論後端
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Windows 預設自動優先 DirectML（原生支援 AMD / NVIDIA / Intel），無法啟用時無縫退回 CPU。
                    </p>
                  </div>
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium',
                      hardwareMode === 'directml'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-amber-500/15 text-amber-400',
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        hardwareMode === 'directml' ? 'bg-emerald-400' : 'bg-amber-400',
                      )}
                    />
                    {hardwareMode === 'directml' ? 'DirectML (AMD)' : '純 CPU 模式'}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setHardwareMode('directml')}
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
                    onClick={() => setHardwareMode('cpu')}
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
              </div>

              <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[var(--text-primary)]">背景 CPU Worker 執行緒上限</span>
                    <span className="tabular-nums text-[var(--text-secondary)]">
                      {cpuThreadLimit} 執行緒
                    </span>
                  </div>
                  <Slider
                    min={1}
                    max={8}
                    step={1}
                    value={[cpuThreadLimit]}
                    onValueChange={([v]) => setCpuThreadLimit(v)}
                  />
                </div>

                <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                  <div>
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      捲動縮圖牆或播放影片時自動讓位
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      暫停背景 AI 佇列，確保瀏覽相簿永遠維持 60fps。
                    </div>
                  </div>
                  <Switch checked={pauseAiOnBrowse} onCheckedChange={setPauseAiOnBrowse} />
                </div>
              </div>
            </TabsContent>

            {/* Tab 4: Appearance & Shortcuts */}
            <TabsContent value="appearance" className="space-y-5">
              {/* Theme Picker */}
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
                        {/* Mini UI swatch preview */}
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
    </Dialog>
  )
}
