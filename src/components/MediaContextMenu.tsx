import { useEffect, useRef } from 'react'
import {
  ClipboardCopy,
  Copy,
  Download,
  FolderMinus,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  FolderTree,
  Heart,
  Image as ImageIcon,
  Info,
  Maximize2,
  SlidersHorizontal,
  UserMinus,
  X,
} from 'lucide-react'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { MediaItem } from '@/types/bicasa'

interface MediaContextMenuProps {
  item: MediaItem
  x: number
  y: number
  inLightbox?: boolean
  personRemovalContext?: {
    personName: string
    count: number
    onRemove: () => void
  }
  albumContext?: {
    albumId: string
    targetIds: string[]
    canSetCover: boolean
    onSetCover: () => void
    onRemove: () => void
  }
  targetIdsForAddAlbum?: string[]
  onClose: () => void
}

export function MediaContextMenu({
  item,
  x,
  y,
  inLightbox = false,
  personRemovalContext,
  albumContext,
  targetIdsForAddAlbum,
  onClose,
}: MediaContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const t = useT()

  const openLightbox = useBicasaStore((s) => s.openLightbox)
  const enterCropMode = useBicasaStore((s) => s.enterCropMode)
  const toggleFavorite = useBicasaStore((s) => s.toggleFavorite)
  const batchSetFavorite = useBicasaStore((s) => s.batchSetFavorite)
  const clearMediaSelection = useBicasaStore((s) => s.clearMediaSelection)
  const openBatchExport = useBicasaStore((s) => s.openBatchExport)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const openAddToAlbumDialog = useBicasaStore((s) => s.openAddToAlbumDialog)
  const setSelectedMediaId = useBicasaStore((s) => s.setSelectedMediaId)
  const setRightInspectorOpen = useBicasaStore((s) => s.setRightInspectorOpen)
  const saveOriginalCopy = useBicasaStore((s) => s.saveOriginalCopy)
  const copyImageToClipboard = useBicasaStore((s) => s.copyImageToClipboard)
  const revealInExplorer = useBicasaStore((s) => s.revealInExplorer)
  const revealMediaFolderInTree = useBicasaStore((s) => s.revealMediaFolderInTree)
  const pushToast = useBicasaStore((s) => s.pushToast)

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    const onScroll = () => onClose()

    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [onClose])

  const batchIds =
    !inLightbox && targetIdsForAddAlbum && targetIdsForAddAlbum.length >= 2
      ? targetIdsForAddAlbum
      : null
  const isBatchMenu = batchIds !== null

  // Viewport clamping with dynamic height so batch/single menus never clip off bottom edge
  const menuW = 248
  const menuH = isBatchMenu
    ? 260 + (personRemovalContext || albumContext ? 42 : 0)
    : !inLightbox && (personRemovalContext || albumContext)
      ? 448
      : 384
  const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - menuW - 8))
  const top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - menuH - 8))

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(item.fullPath)
      pushToast(t('toast.pathCopiedFile', { filename: item.filename }), 'success')
    } catch {
      pushToast(t('toast.pathFallback', { path: item.fullPath }), 'info')
    }
  }

  const rowClass =
    'flex w-full items-center gap-2.5 rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-surface-hover)] cursor-pointer'

  if (isBatchMenu && batchIds) {
    const idSet = new Set(batchIds)
    const batchItems = mediaItems.filter((m) => idSet.has(m.id))
    const anyUnfav = batchItems.some((m) => !m.isFavorite)
    const handleCopyBatchPaths = async () => {
      const joined = batchItems.map((m) => m.fullPath).join('\n')
      try {
        await navigator.clipboard.writeText(joined)
        pushToast(t('toast.pathsCopiedBatch', { count: batchItems.length }), 'success')
      } catch {
        pushToast(t('toast.pathFallback', { path: item.fullPath }), 'info')
      }
    }

    return (
      <div
        ref={menuRef}
        role="menu"
        onContextMenu={(e) => e.preventDefault()}
        style={{ left, top, width: menuW }}
        className="fixed z-[90] rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-[0_14px_40px_rgba(0,0,0,0.34)] backdrop-blur-md animate-fade-in chrome-select-none"
      >
        <div className="px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-muted)]">
          {t('inspector.multiSelectedTitle', { count: batchIds.length })}
        </div>
        <div className="my-1 h-px bg-[var(--border-subtle)]" />

        <button
          type="button"
          className={rowClass}
          onClick={() => {
            onClose()
            void batchSetFavorite(batchIds, anyUnfav)
          }}
        >
          <Heart
            className={cn(
              'h-3.5 w-3.5 shrink-0',
              anyUnfav ? 'text-[var(--text-secondary)]' : 'fill-[var(--danger)] text-[var(--danger)]',
            )}
          />
          <span className="flex-1 whitespace-nowrap">
            {anyUnfav ? t('batch.favoriteAll') : t('batch.unfavoriteAll')}
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">F</span>
        </button>

        <button
          type="button"
          className={rowClass}
          onClick={() => {
            openAddToAlbumDialog(batchIds)
            onClose()
          }}
        >
          <FolderPlus className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">{t('contextMenu.addToAlbum')}</span>
        </button>

        <button
          type="button"
          className={rowClass}
          onClick={() => {
            openBatchExport(
              t('inspector.multiSelectedTitle', { count: batchIds.length }),
              batchIds,
            )
            onClose()
          }}
        >
          <FolderOutput className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">{t('memories.exportBtn')}</span>
        </button>

        <button
          type="button"
          className={rowClass}
          onClick={() => {
            void handleCopyBatchPaths()
            onClose()
          }}
        >
          <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">
            {t('contextMenu.copyBatchPaths', { count: batchIds.length })}
          </span>
        </button>

        <button
          type="button"
          className={rowClass}
          onClick={() => {
            setRightInspectorOpen(true)
            onClose()
          }}
        >
          <Info className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">{t('contextMenu.inspectSelectionSummary')}</span>
          <span className="text-[10px] text-[var(--text-muted)]">i</span>
        </button>

        {(albumContext || personRemovalContext) && (
          <>
            <div className="my-1 h-px bg-[var(--border-subtle)]" />
            {albumContext && (
              <button
                type="button"
                className="flex w-full items-center gap-2.5 rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--danger-text)] transition-colors hover:bg-[var(--danger-soft)] cursor-pointer"
                onClick={() => {
                  onClose()
                  albumContext.onRemove()
                }}
              >
                <FolderMinus className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {t('contextMenu.removeMultipleFromAlbum', { count: albumContext.targetIds.length })}
                </span>
              </button>
            )}
            {personRemovalContext && (
              <button
                type="button"
                className="flex w-full items-center gap-2.5 rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--danger-text)] transition-colors hover:bg-[var(--danger-soft)] cursor-pointer"
                onClick={() => {
                  onClose()
                  personRemovalContext.onRemove()
                }}
              >
                <UserMinus className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">
                  {t('contextMenu.removeMultipleFromPerson', {
                    name: personRemovalContext.personName,
                    count: personRemovalContext.count,
                  })}
                </span>
              </button>
            )}
          </>
        )}

        <div className="my-1 h-px bg-[var(--border-subtle)]" />
        <button
          type="button"
          className={rowClass}
          onClick={() => {
            clearMediaSelection()
            onClose()
          }}
        >
          <X className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">{t('grid.clearSelection')}</span>
          <span className="text-[10px] text-[var(--text-muted)]">Esc</span>
        </button>
      </div>
    )
  }

  return (
    <div
      ref={menuRef}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
      style={{ left, top, width: menuW }}
      className="fixed z-[90] rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 shadow-[0_14px_40px_rgba(0,0,0,0.34)] backdrop-blur-md animate-fade-in chrome-select-none"
    >
      {!inLightbox && (
        <button
          type="button"
          className={rowClass}
          onClick={() => {
            openLightbox(item.id)
            onClose()
          }}
        >
          <Maximize2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">{t('contextMenu.openViewer')}</span>
          <span className="text-[10px] text-[var(--text-muted)]">Enter</span>
        </button>
      )}

      {item.mediaType === 'image' && (
        <button
          type="button"
          className={rowClass}
          onClick={() => {
            setSelectedMediaId(item.id)
            enterCropMode()
            onClose()
          }}
        >
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">{t('contextMenu.editPhoto')}</span>
          <span className="text-[10px] text-[var(--text-muted)]">C</span>
        </button>
      )}

      <button
        type="button"
        className={rowClass}
        onClick={() => {
          toggleFavorite(item.id)
          onClose()
        }}
      >
        <Heart
          className={cn(
            'h-3.5 w-3.5 shrink-0',
            item.isFavorite ? 'fill-[var(--danger)] text-[var(--danger)]' : 'text-[var(--text-secondary)]',
          )}
        />
        <span className="flex-1 whitespace-nowrap">
          {item.isFavorite ? t('contextMenu.removeFavorite') : t('contextMenu.addFavorite')}
        </span>
        <span className="text-[10px] text-[var(--text-muted)]">F</span>
      </button>

      <button
        type="button"
        className={rowClass}
        onClick={() => {
          const ids =
            targetIdsForAddAlbum && targetIdsForAddAlbum.length > 0
              ? targetIdsForAddAlbum
              : [item.id]
          openAddToAlbumDialog(ids)
          onClose()
        }}
      >
        <FolderPlus className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="flex-1 whitespace-nowrap">{t('contextMenu.addToAlbum')}</span>
      </button>

      <div className="my-1 h-px bg-[var(--border-subtle)]" />

      <button
        type="button"
        className={rowClass}
        onClick={() => {
          onClose()
          void saveOriginalCopy(item.id)
        }}
      >
        <Download className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="flex-1 whitespace-nowrap">{t('contextMenu.saveOriginalCopy')}</span>
        <span className="text-[10px] uppercase text-[var(--text-muted)]">
          {item.ext.replace('.', '')}
        </span>
      </button>

      {item.mediaType === 'image' && (
        <button
          type="button"
          className={rowClass}
          onClick={() => {
            onClose()
            void copyImageToClipboard(item.id)
          }}
        >
          <ClipboardCopy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          <span className="flex-1 whitespace-nowrap">{t('contextMenu.copyImage')}</span>
        </button>
      )}

      <button
        type="button"
        className={rowClass}
        onClick={() => {
          void handleCopyPath()
          onClose()
        }}
      >
        <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="flex-1 whitespace-nowrap">{t('contextMenu.copyFilePath')}</span>
      </button>

      <button
        type="button"
        className={rowClass}
        onClick={() => {
          onClose()
          void revealMediaFolderInTree(item.id)
        }}
      >
        <FolderTree className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="flex-1 whitespace-nowrap">{t('contextMenu.revealInTree')}</span>
      </button>

      <button
        type="button"
        className={rowClass}
        onClick={() => {
          revealInExplorer(item.fullPath)
          onClose()
        }}
      >
        <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="flex-1 whitespace-nowrap">{t('contextMenu.revealInExplorer')}</span>
      </button>

      <div className="my-1 h-px bg-[var(--border-subtle)]" />

      <button
        type="button"
        className={rowClass}
        onClick={() => {
          setSelectedMediaId(item.id)
          setRightInspectorOpen(true)
          onClose()
        }}
      >
        <Info className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
        <span className="flex-1 whitespace-nowrap">{t('contextMenu.inspectInfo')}</span>
        <span className="text-[10px] text-[var(--text-muted)]">i</span>
      </button>

      {!inLightbox && albumContext && (
        <>
          <div className="my-1 h-px bg-[var(--border-subtle)]" />
          {albumContext.canSetCover && (
            <button
              type="button"
              className={rowClass}
              onClick={() => {
                onClose()
                albumContext.onSetCover()
              }}
            >
              <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span className="flex-1 whitespace-nowrap">{t('contextMenu.setAlbumCover')}</span>
            </button>
          )}
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--danger-text)] transition-colors hover:bg-[var(--danger-soft)] cursor-pointer"
            onClick={() => {
              onClose()
              albumContext.onRemove()
            }}
          >
            <FolderMinus className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {albumContext.targetIds.length > 1
                ? t('contextMenu.removeMultipleFromAlbum', {
                    count: albumContext.targetIds.length,
                  })
                : t('contextMenu.removeSingleFromAlbum')}
            </span>
          </button>
        </>
      )}

      {!inLightbox && personRemovalContext && (
        <>
          <div className="my-1 h-px bg-[var(--border-subtle)]" />
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-[5px] px-2.5 py-1.5 text-left text-[12px] text-[var(--danger-text)] transition-colors hover:bg-[var(--danger-soft)] cursor-pointer"
            onClick={() => {
              onClose()
              personRemovalContext.onRemove()
            }}
          >
            <UserMinus className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {personRemovalContext.count > 1
                ? t('contextMenu.removeMultipleFromPerson', {
                    name: personRemovalContext.personName,
                    count: personRemovalContext.count,
                  })
                : t('contextMenu.removeSingleFromPerson', {
                    name: personRemovalContext.personName,
                  })}
            </span>
          </button>
        </>
      )}
    </div>
  )
}
