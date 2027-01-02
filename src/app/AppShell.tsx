import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BicasaLoader } from '@/components/BicasaLoader'
import { applyTheme } from '@/lib/themes'
import { useLocale } from '@/i18n'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ToastViewport } from '@/components/ui/toast'
import { LeftSidebar } from '@/components/LeftSidebar'
import { TopToolbar } from '@/components/TopToolbar'
import { MetadataInspector } from '@/components/MetadataInspector'
import { PhotoGrid } from '@/features/library/PhotoGrid'
import { LightboxView } from '@/features/lightbox/LightboxView'
import { CropEditor } from '@/features/editor/CropEditor'
import { PeopleView } from '@/features/people/PeopleView'
import { RenameMergeDialog } from '@/features/people/RenameMergeDialog'
import { MemoriesView } from '@/features/albums/MemoriesView'
import { AlbumsView } from '@/features/albums/AlbumsView'
import { AddToAlbumDialog } from '@/features/albums/AddToAlbumDialog'
import { SettingsModal } from '@/features/settings/SettingsModal'
import { SearchModal } from '@/features/search/SearchModal'
import { BatchExportModal } from '@/features/export/BatchExportModal'
import { getVisibleMediaItems, useBicasaStore } from '@/stores/useBicasaStore'
import { useGlobalShortcuts } from './useGlobalShortcuts'

function ResizeHandle({
  side,
  onDrag,
}: {
  side: 'left' | 'right'
  onDrag: (clientX: number) => void
}) {
  const [dragging, setDragging] = useState(false)
  const activeRef = useRef(false)

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      onPointerDown={(e) => {
        activeRef.current = true
        setDragging(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!activeRef.current) return
        onDrag(e.clientX)
      }}
      onPointerUp={() => {
        activeRef.current = false
        setDragging(false)
      }}
      onPointerCancel={() => {
        activeRef.current = false
        setDragging(false)
      }}
      className="group relative z-30 w-0 shrink-0 cursor-col-resize select-none"
    >
      <div
        className={`absolute inset-y-0 w-[5px] -translate-x-1/2 transition-colors duration-120 ${
          dragging
            ? 'bg-[var(--accent)]/60'
            : 'bg-transparent group-hover:bg-[var(--border-strong)]'
        }`}
        data-side={side}
      />
    </div>
  )
}

export default function AppShell() {
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const folders = useBicasaStore((s) => s.folders)
  const activeView = useBicasaStore((s) => s.activeView)
  const activeFolderId = useBicasaStore((s) => s.activeFolderId)
  const activePersonId = useBicasaStore((s) => s.activePersonId)
  const personFilterIds = useBicasaStore((s) => s.personFilterIds)
  const personFilterMode = useBicasaStore((s) => s.personFilterMode)
  const activeAlbumId = useBicasaStore((s) => s.activeAlbumId)
  const albumMediaIdsMap = useBicasaStore((s) => s.albumMediaIdsMap)
  const activeMemoryCardId = useBicasaStore((s) => s.activeMemoryCardId)
  const memoriesOverview = useBicasaStore((s) => s.memoriesOverview)
  const sortBy = useBicasaStore((s) => s.sortBy)
  const memorySortBy = useBicasaStore((s) => s.memorySortBy)
  const gridColumns = useBicasaStore((s) => s.gridColumns)
  const leftSidebarOpen = useBicasaStore((s) => s.leftSidebarOpen)
  const rightInspectorOpen = useBicasaStore((s) => s.rightInspectorOpen)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const isCropMode = useBicasaStore((s) => s.isCropMode)
  const themeId = useBicasaStore((s) => s.themeId)
  const backendMode = useBicasaStore((s) => s.backendMode)
  const isInitializing = useBicasaStore((s) => s.isInitializing)
  const initApp = useBicasaStore((s) => s.initApp)
  // Subscribe AppShell to locale changes so non-hook helpers stay in sync
  useLocale()

  useEffect(() => {
    applyTheme(themeId)
  }, [themeId])

  useEffect(() => {
    void initApp()
  }, [initApp])

  // Disable WebView2's built-in browser context menu (which offered saving .webp thumbs & "Inspect")
  // everywhere except text inputs so our native darkroom context menu feels like a true desktop app.
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
    }
    window.addEventListener('contextmenu', onContextMenu)
    return () => window.removeEventListener('contextmenu', onContextMenu)
  }, [])

  const setLeftSidebarWidth = useBicasaStore((s) => s.setLeftSidebarWidth)
  const setRightInspectorWidth = useBicasaStore((s) => s.setRightInspectorWidth)

  // Lightbox zoom state shared cleanly with TopToolbar and keyboard shortcuts
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })

  const resetZoom = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  const zoomTo100 = useCallback(() => {
    setZoom((prev) => (prev >= 1.9 ? 1 : 2))
    setPan({ x: 0, y: 0 })
  }, [])

  // Always reset zoom/pan whenever switching or closing Lightbox items
  useEffect(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [lightboxMediaId])

  const visibleItems = useMemo(
    () =>
      getVisibleMediaItems({
        backendMode,
        mediaItems,
        folders,
        activeView,
        activeFolderId,
        activePersonId,
        personFilterIds,
        personFilterMode,
        activeAlbumId,
        albumMediaIdsMap,
        activeMemoryCardId,
        memoriesOverview,
        sortBy,
        memorySortBy,
      }),
    [
      backendMode,
      mediaItems,
      folders,
      activeView,
      activeFolderId,
      activePersonId,
      personFilterIds,
      personFilterMode,
      activeAlbumId,
      albumMediaIdsMap,
      activeMemoryCardId,
      memoriesOverview,
      sortBy,
      memorySortBy,
    ],
  )

  const visibleIds = useMemo(() => visibleItems.map((m) => m.id), [visibleItems])

  useGlobalShortcuts({
    visibleIds,
    gridColumns,
    onZoomReset: resetZoom,
    onZoom100: zoomTo100,
  })

  if (backendMode === 'tauri' && isInitializing) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-3.5 bg-[var(--bg-canvas)] text-[var(--text-muted)] select-none">
        <BicasaLoader size="md" />
        <span className="text-[12px] font-medium tracking-[0.14em] text-[var(--text-muted)]">
          Bicasa
        </span>
      </div>
    )
  }

  return (
    <TooltipProvider delayDuration={350}>
      <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        {/* Left Sidebar (default OPEN per DESIGN.md) */}
        <LeftSidebar />
        {leftSidebarOpen && (
          <ResizeHandle side="left" onDrag={(x) => setLeftSidebarWidth(x)} />
        )}

        {/* Center Column: Top Glass Toolbar + Main Canvas */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TopToolbar
            zoomPercent={Math.round(zoom * 100)}
            onResetZoom={resetZoom}
            visibleIds={visibleIds}
          />

          <main className="relative min-h-0 flex-1 overflow-hidden">
            {/* Keep PhotoGrid / PeopleView mounted underneath Lightbox & Crop so scroll position is preserved pixel-for-pixel */}
            <div className="h-full w-full" aria-hidden={Boolean(lightboxMediaId)}>
              {activeView === 'people' ? (
                <PeopleView />
              ) : activeView === 'memories' ? (
                <MemoriesView />
              ) : activeView === 'albums' ? (
                <AlbumsView />
              ) : (
                <PhotoGrid items={visibleItems} />
              )}
            </div>

            {lightboxMediaId && (
              <div className="absolute inset-0 z-10 flex flex-col bg-[var(--bg-canvas)]">
                {isCropMode ? (
                  <CropEditor />
                ) : (
                  <LightboxView
                    items={visibleItems}
                    zoom={zoom}
                    setZoom={setZoom}
                    pan={pan}
                    setPan={setPan}
                  />
                )}
              </div>
            )}
          </main>
        </div>

        {/* Right Metadata Inspector (default COLLAPSED per DESIGN.md) */}
        {rightInspectorOpen && !isCropMode && (
          <ResizeHandle
            side="right"
            onDrag={(x) => setRightInspectorWidth(window.innerWidth - x)}
          />
        )}
        <MetadataInspector />

        {/* Global Modals & Toasts */}
        <SearchModal />
        <BatchExportModal />
        <RenameMergeDialog />
        <AddToAlbumDialog />
        <SettingsModal />
        <ToastViewport />
      </div>
    </TooltipProvider>
  )
}
