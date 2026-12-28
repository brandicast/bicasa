import { useEffect } from 'react'
import { useBicasaStore } from '@/stores/useBicasaStore'

interface ShortcutHandlers {
  visibleIds: string[]
  gridColumns: number
  onZoomReset: () => void
  onZoom100: () => void
}

export function useGlobalShortcuts({
  visibleIds,
  gridColumns,
  onZoomReset,
  onZoom100,
}: ShortcutHandlers) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      const isSliderFocused = Boolean(target?.closest('[role="slider"]'))

      // Ctrl+K works even from inside inputs
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        const s = useBicasaStore.getState()
        s.setSearchOpen(!s.searchOpen)
        return
      }

      if (isTyping) return

      const s = useBicasaStore.getState()

      // Escape cascades cleanly
      if (e.key === 'Escape') {
        if (s.pendingRenameMerge) {
          s.clearPendingRenameMerge()
          return
        }
        if (s.searchOpen) {
          s.setSearchOpen(false)
          return
        }
        if (s.batchExportOpen) {
          s.closeBatchExport()
          return
        }
        if (s.settingsOpen) {
          s.setSettingsOpen(false)
          return
        }
        if (s.isCropMode) {
          s.exitCropMode()
          return
        }
        if (s.lightboxMediaId) {
          s.closeLightbox()
          return
        }
        if (s.activeView === 'person-detail' || s.activeView === 'people-filter') {
          s.navigateBackFromPersonView()
          return
        }
        return
      }

      // If modal is open, ignore background shortcuts
      if (s.searchOpen || s.settingsOpen || s.batchExportOpen || s.pendingRenameMerge) return

      const key = e.key.toLowerCase()

      if (e.key === '[') {
        e.preventDefault()
        s.toggleLeftSidebar()
        return
      }
      if (key === 'i' || e.key === ']') {
        e.preventDefault()
        s.toggleRightInspector()
        return
      }
      if (key === 'f' && !e.ctrlKey && !e.metaKey) {
        const targetId = s.lightboxMediaId ?? s.selectedMediaId
        if (targetId) {
          e.preventDefault()
          s.toggleFavorite(targetId)
        }
        return
      }
      if (key === 'c' && !e.ctrlKey && !e.metaKey) {
        if (s.lightboxMediaId && !s.isCropMode) {
          e.preventDefault()
          s.enterCropMode()
        }
        return
      }
      if (key === 'o' && !e.ctrlKey && !e.metaKey) {
        if (s.lightboxMediaId && !s.isCropMode) {
          e.preventDefault()
          s.toggleFaceOverlay()
        }
        return
      }
      if (e.key === '0' && s.lightboxMediaId && !s.isCropMode) {
        e.preventDefault()
        onZoomReset()
        return
      }
      if (e.key === '1' && s.lightboxMediaId && !s.isCropMode) {
        e.preventDefault()
        onZoom100()
        return
      }

      // Lightbox navigation
      if (s.lightboxMediaId && !s.isCropMode) {
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          s.stepLightbox(1, visibleIds)
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault()
          s.stepLightbox(-1, visibleIds)
        }
        return
      }

      // Grid navigation & open (skip arrow keys when a slider handle is focused)
      if (s.activeView !== 'people' && !s.lightboxMediaId && !isSliderFocused && visibleIds.length > 0) {
        const currentIdx = s.selectedMediaId ? visibleIds.indexOf(s.selectedMediaId) : -1
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          const next = currentIdx < visibleIds.length - 1 ? currentIdx + 1 : 0
          s.setSelectedMediaId(visibleIds[next])
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault()
          const next = currentIdx > 0 ? currentIdx - 1 : visibleIds.length - 1
          s.setSelectedMediaId(visibleIds[next])
        } else if (e.key === 'ArrowDown') {
          e.preventDefault()
          const next = Math.min(visibleIds.length - 1, Math.max(0, currentIdx) + gridColumns)
          s.setSelectedMediaId(visibleIds[next])
        } else if (e.key === 'ArrowUp') {
          e.preventDefault()
          const next = Math.max(0, Math.max(0, currentIdx) - gridColumns)
          s.setSelectedMediaId(visibleIds[next])
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          const id = s.selectedMediaId ?? visibleIds[0]
          s.openLightbox(id)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visibleIds, gridColumns, onZoomReset, onZoom100])
}
