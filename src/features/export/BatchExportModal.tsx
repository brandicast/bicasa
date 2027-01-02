import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  FolderOpen,
  FolderOutput,
  HardDrive,
  Loader2,
  Square,
  XCircle,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useT } from '@/i18n'
import { localizeBackendError } from '@/i18n/localizeBackend'
import { backend, pickDirectoryDialog } from '@/lib/backend'
import { cn, formatFileSize } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { BatchExportPreview, ExportStructure } from '@/types/bicasa'

export function BatchExportModal() {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const open = useBicasaStore((s) => s.batchExportOpen)
  const title = useBicasaStore((s) => s.batchExportTitle)
  const mediaIds = useBicasaStore((s) => s.batchExportMediaIds)
  const progress = useBicasaStore((s) => s.batchExportProgress)
  const closeBatchExport = useBicasaStore((s) => s.closeBatchExport)
  const cancelBatchExport = useBicasaStore((s) => s.cancelBatchExport)
  const pushToast = useBicasaStore((s) => s.pushToast)

  const [targetDir, setTargetDir] = useState('')
  const [applyCropRecipes, setApplyCropRecipes] = useState(false)
  const [conflictMode, setConflictMode] = useState<'skip' | 'rename'>('skip')
  const [exportStructure, setExportStructure] = useState<ExportStructure>('preserve_tree')
  const [preview, setPreview] = useState<BatchExportPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [isStarting, setIsStarting] = useState(false)

  const isRunning = Boolean(progress?.running)
  const isDone = Boolean(progress?.done)

  // Reset transient options when newly opened (unless a job is actively running)
  useEffect(() => {
    if (!open || isRunning) return
    setPreviewError(null)
    if (!isDone) {
      setApplyCropRecipes(false)
      setConflictMode('skip')
      setExportStructure('preserve_tree')
    }
  }, [open, isRunning, isDone])

  // Debounced live preview & target validation
  useEffect(() => {
    if (!open || isRunning || isDone) return
    if (backendMode !== 'tauri') {
      setPreview({
        totalFiles: mediaIds.length,
        totalBytes: mediaIds.length * 6 * 1024 * 1024,
        editedCount: 0,
        spansMultipleRoots: false,
        sampleOutputPaths:
          exportStructure === 'flat'
            ? ['DSC04812_法觀寺暮色.jpg', 'DSC04825_鴨川散步.jpg', 'DSC04812_法觀寺暮色_1.jpg']
            : ['2026\\京都旅行\\DSC04812_法觀寺暮色.jpg', '2026\\京都旅行\\DSC04825_鴨川散步.jpg'],
        targetValid: targetDir.trim().length > 0 && !targetDir.trim().startsWith('\\\\'),
        targetError: targetDir.trim().startsWith('\\\\')
          ? t('batchExport.mockUncBlocked')
          : null,
        targetFreeBytes: 120 * 1024 * 1024 * 1024,
        hasEnoughSpace: true,
      })
      return
    }

    let cancelled = false
    const numericIds = mediaIds.map(Number).filter((n) => !Number.isNaN(n))
    const timer = window.setTimeout(() => {
      setPreviewLoading(true)
      setPreviewError(null)
      void backend
        .previewBatchExport(numericIds, targetDir.trim() || null, exportStructure)
        .then((res) => {
          if (!cancelled) setPreview(res)
        })
        .catch((err) => {
          if (!cancelled) setPreviewError(localizeBackendError(err, t))
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false)
        })
    }, targetDir.trim() ? 180 : 0)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, backendMode, mediaIds, targetDir, exportStructure, isRunning, isDone, t])

  const handleBrowse = async () => {
    const picked = await pickDirectoryDialog(t('batchExport.pickTargetTitle'), targetDir || undefined)
    if (picked) {
      setTargetDir(picked)
    }
  }

  const handleStart = async () => {
    if (!targetDir.trim() || !preview?.targetValid || !preview.hasEnoughSpace) return
    if (backendMode !== 'tauri') {
      pushToast(t('toast.batchExportMockStarted', { count: mediaIds.length, dir: targetDir }), 'success')
      closeBatchExport()
      return
    }
    const numericIds = mediaIds.map(Number).filter((n) => !Number.isNaN(n))
    setIsStarting(true)
    try {
      await backend.startBatchExport({
        mediaIds: numericIds,
        targetDir: targetDir.trim(),
        applyCropRecipes,
        conflictMode,
        exportStructure,
      })
    } catch (err) {
      pushToast(t('toast.batchExportStartFailed', { error: localizeBackendError(err, t) }), 'error')
    } finally {
      setIsStarting(false)
    }
  }

  const handleOpenFolder = () => {
    const dir = progress?.targetDir || targetDir.trim()
    if (!dir) return
    void backend.openExportFolder(dir).catch((err) => {
      pushToast(t('toast.openFolderFailed', { error: localizeBackendError(err, t) }), 'error')
    })
  }

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : 0

  const canStart =
    !isStarting &&
    !previewLoading &&
    Boolean(targetDir.trim()) &&
    Boolean(preview?.targetValid) &&
    Boolean(preview?.hasEnoughSpace) &&
    (preview?.totalFiles ?? 0) > 0

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !isRunning) {
          useBicasaStore.setState({ batchExportOpen: false, batchExportProgress: null })
        }
      }}
    >
      <DialogContent className="max-w-lg" hideCloseButton={isRunning}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderOutput className="h-4 w-4 text-[var(--accent-text)]" />
            <span>{t('batchExport.title')}</span>
          </DialogTitle>
          <DialogDescription>
            {title ? t('batchExport.descScope', { title }) : t('batchExport.descDefault')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-5 pb-5">
          {isRunning && progress ? (
            /* Running Progress View */
            <div className="space-y-4">
              <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="inline-flex items-center gap-2 font-medium text-[var(--text-primary)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                    {t('batchExport.running')}
                  </span>
                  <span className="tabular-nums text-[var(--text-secondary)]">
                    {progress.processed} / {progress.total} ({pct}%)
                  </span>
                </div>

                <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-track)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)] transition-all duration-150"
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                  <span className="truncate">{progress.currentFilename || t('batchExport.preparing')}</span>
                  <span className="shrink-0 tabular-nums">
                    {formatFileSize(progress.bytesWritten)} / {formatFileSize(progress.totalBytes)}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-1 text-center text-[11px] tabular-nums">
                  <div className="rounded-[6px] bg-[var(--bg-canvas)] py-1.5">
                    <span className="text-[var(--success-text)] font-semibold">{progress.exported}</span>
                    <span className="ml-1 text-[var(--text-muted)]">{t('batchExport.statSuccess')}</span>
                  </div>
                  <div className="rounded-[6px] bg-[var(--bg-canvas)] py-1.5">
                    <span className="text-[var(--warning-text)] font-semibold">{progress.skipped}</span>
                    <span className="ml-1 text-[var(--text-muted)]">{t('batchExport.statSkipped')}</span>
                  </div>
                  <div className="rounded-[6px] bg-[var(--bg-canvas)] py-1.5">
                    <span className="text-[var(--danger-text)] font-semibold">{progress.failed}</span>
                    <span className="ml-1 text-[var(--text-muted)]">{t('batchExport.statFailed')}</span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end">
                <Button variant="danger" size="sm" onClick={() => void cancelBatchExport()}>
                  <Square className="h-3 w-3 fill-current" />
                  {t('batchExport.cancelExport')}
                </Button>
              </div>
            </div>
          ) : isDone && progress ? (
            /* Completed / Cancelled Summary View */
            <div className="space-y-4">
              <div
                className={cn(
                  'flex items-start gap-3 rounded-[10px] border p-4',
                  progress.cancelled
                    ? 'border-[var(--warning-border)] bg-[var(--warning-soft)]'
                    : progress.failed > 0
                      ? 'border-[var(--danger)]/30 bg-[var(--danger-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--success-soft)]',
                )}
              >
                {progress.cancelled ? (
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--warning-text)]" />
                ) : progress.failed > 0 ? (
                  <XCircle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--danger-text)]" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success-text)]" />
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                    {progress.cancelled
                      ? t('batchExport.doneCancelled')
                      : progress.failed > 0
                        ? t('batchExport.donePartial')
                        : t('batchExport.doneOk')}
                  </div>
                  <div className="tabular-nums text-[12px] text-[var(--text-secondary)]">
                    {t('batchExport.summaryLine', {
                      exported: progress.exported,
                      skipped: progress.skipped,
                      failed: progress.failed,
                      bytes: formatFileSize(progress.bytesWritten),
                    })}
                  </div>
                  <div className="truncate text-[11px] text-[var(--text-muted)]" title={progress.targetDir}>
                    {t('batchExport.targetLocation', { dir: progress.targetDir })}
                  </div>
                </div>
              </div>

              {progress.errors.length > 0 && (
                <div className="max-h-28 overflow-y-auto rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[11px] text-[var(--danger-text)] space-y-1">
                  {progress.errors.map((err, i) => (
                    <div key={i} className="break-all">
                      • {localizeBackendError(err, t)}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-end gap-2">
                {backendMode === 'tauri' && (
                  <Button variant="default" size="sm" onClick={handleOpenFolder}>
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t('batchExport.openTargetFolder')}
                  </Button>
                )}
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    useBicasaStore.setState({ batchExportOpen: false, batchExportProgress: null })
                  }
                >
                  {t('common.done')}
                </Button>
              </div>
            </div>
          ) : (
            /* Configuration Form */
            <>
              {/* Target directory picker */}
              <div className="space-y-2">
                <label
                  htmlFor="batch-export-target-dir"
                  className="block text-[12px] font-medium text-[var(--text-primary)]"
                >
                  {t('batchExport.targetLabel')}
                </label>
                <div className="flex gap-2">
                  <input
                    id="batch-export-target-dir"
                    name="exportTargetDir"
                    value={targetDir}
                    onChange={(e) => setTargetDir(e.target.value)}
                    placeholder={t('batchExport.targetPlaceholder')}
                    className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                  />
                  {backendMode === 'tauri' && (
                    <Button type="button" variant="default" size="md" onClick={() => void handleBrowse()}>
                      <FolderOpen className="h-3.5 w-3.5" />
                      {t('common.browse')}
                    </Button>
                  )}
                </div>

                {previewError && (
                  <div className="text-[11px] text-[var(--danger-text)]">{previewError}</div>
                )}

                {targetDir.trim() && preview?.targetError && (
                  <div className="flex items-start gap-1.5 rounded-[7px] border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2.5 py-2 text-[11px] text-[var(--danger-text)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="leading-relaxed">{localizeBackendError(preview.targetError, t)}</span>
                  </div>
                )}

                {targetDir.trim() && preview?.targetValid && !preview.hasEnoughSpace && (
                  <div className="flex items-start gap-1.5 rounded-[7px] border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2.5 py-2 text-[11px] text-[var(--danger-text)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="tabular-nums leading-relaxed">
                      {t('batchExport.spaceInsufficient', {
                        needed: formatFileSize(preview.totalBytes),
                        free:
                          preview.targetFreeBytes != null
                            ? formatFileSize(preview.targetFreeBytes)
                            : t('common.unknown'),
                      })}
                    </span>
                  </div>
                )}
              </div>

              {/* Summary Metrics */}
              {preview && (
                <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2.5">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-[6px] bg-[var(--bg-canvas)] px-2 py-2">
                      <div className="tabular-nums text-[14px] font-semibold text-[var(--text-primary)]">
                        {preview.totalFiles.toLocaleString()}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">{t('batchExport.metricFiles')}</div>
                    </div>
                    <div className="rounded-[6px] bg-[var(--bg-canvas)] px-2 py-2">
                      <div className="tabular-nums text-[14px] font-semibold text-[var(--text-primary)]">
                        {formatFileSize(preview.totalBytes)}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">{t('batchExport.metricTotalSize')}</div>
                    </div>
                    <div className="rounded-[6px] bg-[var(--bg-canvas)] px-2 py-2">
                      <div className="inline-flex items-center justify-center gap-1 tabular-nums text-[14px] font-semibold text-[var(--text-primary)]">
                        <HardDrive className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        {preview.targetFreeBytes != null ? formatFileSize(preview.targetFreeBytes) : '—'}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)]">{t('batchExport.metricFreeSpace')}</div>
                    </div>
                  </div>

                  {preview.sampleOutputPaths.length > 0 && (
                    <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[var(--text-secondary)]">
                          {t('batchExport.sampleStructure')}
                        </span>
                        {preview.spansMultipleRoots && (
                          <span className="rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning-text)]">
                            {t('batchExport.multiRootTag')}
                          </span>
                        )}
                      </div>
                      <div className="rounded-[6px] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--text-muted)] space-y-0.5 overflow-hidden">
                        {preview.sampleOutputPaths.map((p, i) => (
                          <div key={i} className="truncate">
                            {targetDir.trim()
                              ? `${targetDir.trim().replace(/[\\/]$/, '')}\\`
                              : t('batchExport.targetFolderPlaceholderToken')}
                            <span className="text-[var(--text-secondary)]">{p}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Export Options */}
              <div className="space-y-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    id="batch-export-apply-crop"
                    type="checkbox"
                    checked={applyCropRecipes}
                    onChange={(e) => setApplyCropRecipes(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--accent)]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-medium text-[var(--text-primary)]">
                      {t('batchExport.applyCropLabel')}
                      {preview && preview.editedCount > 0 && (
                        <span className="ml-1.5 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 tabular-nums text-[10px] text-[var(--accent-text)]">
                          {t('batchExport.editedBadge', { count: preview.editedCount })}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {t('batchExport.applyCropDesc')}
                    </div>
                  </div>
                </label>

                <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">
                    {t('batchExport.structureTitle')}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setExportStructure('preserve_tree')}
                      className={cn(
                        'rounded-[7px] border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer',
                        exportStructure === 'preserve_tree'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]',
                      )}
                    >
                      <div className="font-medium">{t('batchExport.structurePreserveTitle')}</div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                        {t('batchExport.structurePreserveDesc')}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setExportStructure('flat')}
                      className={cn(
                        'rounded-[7px] border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer',
                        exportStructure === 'flat'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]',
                      )}
                    >
                      <div className="font-medium">{t('batchExport.structureFlatTitle')}</div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                        {t('batchExport.structureFlatDesc')}
                      </div>
                    </button>
                  </div>
                  {exportStructure === 'flat' && (
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {t('batchExport.flatCollisionHint')}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                  <div className="text-[12px] font-medium text-[var(--text-primary)]">{t('batchExport.conflictTitle')}</div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setConflictMode('skip')}
                      className={cn(
                        'rounded-[7px] border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer',
                        conflictMode === 'skip'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]',
                      )}
                    >
                      <div className="font-medium">{t('batchExport.conflictSkipTitle')}</div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                        {t('batchExport.conflictSkipDesc')}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConflictMode('rename')}
                      className={cn(
                        'rounded-[7px] border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer',
                        conflictMode === 'rename'
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]',
                      )}
                    >
                      <div className="font-medium">{t('batchExport.conflictRenameTitle')}</div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                        {t('batchExport.conflictRenameDesc')}
                      </div>
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  onClick={() =>
                    useBicasaStore.setState({ batchExportOpen: false, batchExportProgress: null })
                  }
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  variant="primary"
                  disabled={!canStart}
                  onClick={() => void handleStart()}
                >
                  {isStarting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t('batchExport.startExport')}
                </Button>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
