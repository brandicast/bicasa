import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertCircle,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  EyeOff,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  Puzzle,
  RefreshCw,
  ScanFace,
  UserMinus,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MediaContextMenu } from '@/components/MediaContextMenu'
import { projectFaceBbox } from '@/features/lightbox/faceProjection'
import { PersonNameCombobox } from '@/features/people/PersonNameCombobox'
import { useT } from '@/i18n'
import { localizeFaceLabel, localizePlugin } from '@/i18n/localizeBackend'
import { backend, pickDirectoryDialog, withUrlParam } from '@/lib/backend'
import { cn, formatDuration, formatFileSize, getExtensionLabel, hasCropChanges, isLegacyVideoExt } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { MediaItem } from '@/types/bicasa'

interface LightboxViewProps {
  items: MediaItem[]
  zoom: number
  setZoom: (z: number) => void
  pan: { x: number; y: number }
  setPan: (p: { x: number; y: number }) => void
}

const LARGE_TRANSCODE_BYTES = 400 * 1024 * 1024

function RealVideoPlayer({ item }: { item: MediaItem }) {
  const t = useT()
  const videoRef = useRef<HTMLVideoElement>(null)
  const plugins = useBicasaStore((s) => s.plugins)
  const openWithExternalApp = useBicasaStore((s) => s.openWithExternalApp)
  const pauseAiOnBrowse = useBicasaStore((s) => s.pauseAiOnBrowse)
  const lastBrowseNotifyRef = useRef(0)
  const ffmpegEnabled = Boolean(plugins.find((p) => p.id === 'decoder-ffmpeg')?.enabled)
  const isLegacyExt = isLegacyVideoExt(item.ext)

  const [playing, setPlaying] = useState(true)
  const [muted, setMuted] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [durationSec, setDurationSec] = useState(Math.max(1, Math.floor((item.durationMs ?? 1000) / 1000)))
  const [useTranscode, setUseTranscode] = useState(false)
  const [allowLargeTranscode, setAllowLargeTranscode] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const needsLargeConfirm =
    isLegacyExt && item.sizeBytes > LARGE_TRANSCODE_BYTES && !allowLargeTranscode
  const activeSrc = useTranscode ? withUrlParam(item.fullUrl, 'transcode', '1') : item.fullUrl

  useEffect(() => {
    if (needsLargeConfirm) return
    const el = videoRef.current
    if (!el) return
    setIsLoading(true)
    setLoadError(null)
    el.src = activeSrc
    el.load()
    el.play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false))
    return () => {
      // Guarantee immediate audio stop and stream release when switching/closing Lightbox
      el.pause()
      el.removeAttribute('src')
      el.load()
    }
  }, [activeSrc, needsLargeConfirm])

  const togglePlay = () => {
    const el = videoRef.current
    if (!el || loadError) return
    if (el.paused) {
      el.play().then(() => setPlaying(true)).catch(() => {})
    } else {
      el.pause()
      setPlaying(false)
    }
  }

  const triggerTranscodeFallback = () => {
    if (!useTranscode && !isLegacyExt && ffmpegEnabled) {
      setUseTranscode(true)
      setIsLoading(true)
      setLoadError(null)
      return true
    }
    return false
  }

  if (needsLargeConfirm) {
    return (
      <div className="relative flex h-full w-full min-w-0 max-h-full max-w-full flex-col items-center justify-center px-6 py-4 overflow-hidden">
        <div className="relative flex min-h-[280px] min-w-[400px] max-h-[calc(100vh-200px)] max-w-full items-center justify-center overflow-hidden rounded-[8px] bg-black shadow-[0_20px_60px_rgba(0,0,0,0.65)] ring-1 ring-white/10">
          <img
            src={item.thumbUrl}
            alt={item.filename}
            draggable={false}
            className="block max-h-[calc(100vh-200px)] max-w-full w-auto h-auto object-contain opacity-45 blur-[1px]"
          />
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-[10px] border border-white/15 bg-[#141418]/90 px-6 py-5 text-center shadow-2xl backdrop-blur-md">
              <span className="rounded-[4px] bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-semibold tracking-wide text-[var(--warning-text)] ring-1 ring-[var(--warning-border)]">
                {getExtensionLabel(item.ext)} · {formatFileSize(item.sizeBytes)}
              </span>
              <p className="text-[12px] leading-relaxed text-white/85">
                {t('lightbox.largeVideoDesc')}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => openWithExternalApp(item.fullPath)}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t('lightbox.openExternalRecommended')}
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => setAllowLargeTranscode(true)}
                >
                  {t('lightbox.transcodeAnyway')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex h-full w-full min-w-0 max-h-full max-w-full flex-col items-center justify-center px-6 py-4 overflow-hidden">
      <div
        className={cn(
          'relative flex max-h-[calc(100vh-200px)] max-w-full items-center justify-center overflow-hidden rounded-[8px] bg-black shadow-[0_20px_60px_rgba(0,0,0,0.65)] ring-1 ring-white/10',
          (isLoading || loadError) && 'min-h-[240px] min-w-[360px]',
        )}
      >
        <video
          ref={videoRef}
          muted={muted}
          playsInline
          preload="auto"
          onClick={togglePlay}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onCanPlay={() => {
            setIsLoading(false)
            setLoadError(null)
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration
            if (Number.isFinite(d) && d > 0) setDurationSec(d)
            if (e.currentTarget.videoWidth === 0) {
              triggerTranscodeFallback()
            }
          }}
          onLoadedData={(e) => {
            if (e.currentTarget.videoWidth === 0) {
              triggerTranscodeFallback()
            } else {
              setIsLoading(false)
            }
          }}
          onError={() => {
            if (triggerTranscodeFallback()) return
            setIsLoading(false)
            setPlaying(false)
            setLoadError(
              isLegacyExt && !ffmpegEnabled
                ? t('lightbox.errorNeedFfmpeg')
                : t('lightbox.errorDecodeFailed'),
            )
          }}
          onTimeUpdate={(e) => {
            setElapsedSec(e.currentTarget.currentTime)
            if (pauseAiOnBrowse && !e.currentTarget.paused) {
              const now = Date.now()
              if (now - lastBrowseNotifyRef.current >= 500) {
                lastBrowseNotifyRef.current = now
                void backend.notifyUserBrowsingActivity().catch(() => {})
              }
            }
          }}
          className={cn(
            'block max-h-[calc(100vh-200px)] max-w-full w-auto h-auto object-contain cursor-pointer',
            loadError && 'hidden',
          )}
        />

        {isLoading && !loadError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/55 text-white/85 backdrop-blur-[2px]">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
            <span className="text-[12px] font-medium">
              {isLegacyExt || useTranscode ? t('lightbox.transcodingPreview') : t('lightbox.loadingVideo')}
            </span>
            {(isLegacyExt || useTranscode) && (
              <Button
                variant="outline"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation()
                  void backend.cancelVideoTranscodes().catch(() => {})
                  const el = videoRef.current
                  if (el) {
                    el.pause()
                    el.removeAttribute('src')
                    el.load()
                  }
                  if (isLegacyExt && item.sizeBytes > LARGE_TRANSCODE_BYTES) {
                    setAllowLargeTranscode(false)
                  } else {
                    setIsLoading(false)
                    setLoadError(t('lightbox.transcodeCancelled'))
                  }
                }}
                className="border-white/25 bg-black/50 text-white hover:bg-black/75"
              >
                {t('lightbox.cancelTranscode')}
              </Button>
            )}
          </div>
        )}

        {loadError && (
          <div className="flex max-w-sm flex-col items-center gap-3 px-6 py-8 text-center">
            <AlertCircle className="h-7 w-7 text-[var(--warning-text)]" />
            <p className="text-[12px] leading-relaxed text-white/85">{loadError}</p>
            <Button
              variant="default"
              size="sm"
              onClick={() => openWithExternalApp(item.fullPath)}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t('lightbox.openExternal')}
            </Button>
          </div>
        )}

        {!loadError && (
          <div className="absolute bottom-3 left-3 right-3 flex items-center gap-3 rounded-[8px] border border-white/10 bg-[#141418]/85 px-3 py-2 backdrop-blur-md">
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-white hover:bg-white/10 cursor-pointer"
              aria-label={playing ? t('lightbox.videoPause') : t('lightbox.videoPlay')}
            >
              {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
            </button>

            <span className="tabular-nums text-[11px] text-white/80">
              {formatDuration(elapsedSec * 1000)}
            </span>

            <input
              id="real-video-seek"
              name="videoSeek"
              type="range"
              min={0}
              max={durationSec}
              step={0.1}
              value={elapsedSec}
              onChange={(e) => {
                const tVal = Number(e.target.value)
                if (videoRef.current) videoRef.current.currentTime = tVal
                setElapsedSec(tVal)
              }}
              className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/20 accent-[var(--accent)]"
              aria-label={t('lightbox.videoSeekAria')}
            />

            <span className="tabular-nums text-[11px] text-white/55">
              {formatDuration(durationSec * 1000)}
            </span>

            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-white/80 hover:bg-white/10 hover:text-white cursor-pointer"
              aria-label={muted ? t('lightbox.videoUnmute') : t('lightbox.videoMute')}
            >
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function MockVideoPlayer({ item }: { item: MediaItem }) {
  const t = useT()
  const durationSec = Math.max(1, Math.floor((item.durationMs ?? 30000) / 1000))
  const [playing, setPlaying] = useState(true)
  const [muted, setMuted] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)

  // Guarantee playback stops and resets whenever media changes or Lightbox unmounts
  useEffect(() => {
    setElapsedSec(0)
    setPlaying(true)
    return () => {
      setPlaying(false)
    }
  }, [item.id])

  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => {
        if (prev >= durationSec) {
          setPlaying(false)
          return durationSec
        }
        return prev + 0.2
      })
    }, 200)
    return () => window.clearInterval(timer)
  }, [playing, durationSec])

  const progress = Math.min(100, (elapsedSec / durationSec) * 100)

  return (
    <div className="relative flex h-full w-full min-w-0 max-h-full max-w-full flex-col items-center justify-center px-6 py-4 overflow-hidden">
      <div className="relative flex max-h-[calc(100vh-200px)] max-w-full items-center justify-center overflow-hidden rounded-[8px] bg-black shadow-[0_20px_60px_rgba(0,0,0,0.65)] ring-1 ring-white/10">
        <img
          src={item.fullUrl}
          alt={item.filename}
          className="block max-h-[calc(100vh-200px)] max-w-full w-auto h-auto object-contain transition-transform duration-700"
          style={{
            transform: playing ? `scale(${1 + (progress / 100) * 0.06})` : 'scale(1)',
          }}
        />

        {/* Center play overlay when paused */}
        {!playing && (
          <button
            type="button"
            onClick={() => {
              if (elapsedSec >= durationSec) setElapsedSec(0)
              setPlaying(true)
            }}
            className="absolute inset-0 flex items-center justify-center bg-black/30 cursor-pointer"
            aria-label={t('lightbox.mockPlayVideo')}
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-black/70 text-white backdrop-blur-md ring-1 ring-white/20">
              <Play className="h-6 w-6 translate-x-0.5 fill-current" />
            </div>
          </button>
        )}

        {/* Minimal darkroom video control bar */}
        <div className="absolute bottom-3 left-3 right-3 flex items-center gap-3 rounded-[8px] border border-white/10 bg-[#141418]/85 px-3 py-2 backdrop-blur-md">
          <button
            type="button"
            onClick={() => {
              if (!playing && elapsedSec >= durationSec) setElapsedSec(0)
              setPlaying((p) => !p)
            }}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-white hover:bg-white/10 cursor-pointer"
            aria-label={playing ? t('lightbox.videoPause') : t('lightbox.videoPlay')}
          >
            {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
          </button>

          <span className="tabular-nums text-[11px] text-[var(--text-secondary)]">
            {formatDuration(elapsedSec * 1000)}
          </span>

          <input
            type="range"
            min={0}
            max={durationSec}
            step={0.1}
            value={elapsedSec}
            onChange={(e) => setElapsedSec(Number(e.target.value))}
            className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/20 accent-[var(--accent)]"
            aria-label={t('lightbox.videoSeekAria')}
          />

          <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
            {formatDuration(durationSec * 1000)}
          </span>

          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-white/10 hover:text-white cursor-pointer"
            aria-label={muted ? t('lightbox.videoUnmute') : t('lightbox.videoMute')}
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        </div>

        <span className="absolute left-3 top-3 rounded-[4px] bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white/80 backdrop-blur-sm">
          {t('lightbox.mockVideoBadge', { ext: getExtensionLabel(item.ext) })}
        </span>
      </div>
    </div>
  )
}

export function LightboxView({ items, zoom, setZoom, pan, setPan }: LightboxViewProps) {
  const t = useT()
  const stageRef = useRef<HTMLDivElement>(null)
  const filmstripRef = useRef<HTMLDivElement>(null)
  const faceBoxRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const popoverRef = useRef<HTMLDivElement>(null)
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const fileDragPendingRef = useRef<{ id: string; startX: number; startY: number } | null>(null)

  const backendMode = useBicasaStore((s) => s.backendMode)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const isLoadingMedia = useBicasaStore((s) => s.isLoadingMedia)
  const showFaceOverlay = useBicasaStore((s) => s.showFaceOverlay)
  const isScanningSingleFace = useBicasaStore((s) => s.isScanningSingleFace)
  const persons = useBicasaStore((s) => s.persons)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const folders = useBicasaStore((s) => s.folders)
  const selectedPhotoFolderTrail = useBicasaStore((s) => s.selectedPhotoFolderTrail)
  const libraryRoots = useBicasaStore((s) => s.libraryRoots)
  const libraryRootStatuses = useBicasaStore((s) => s.libraryRootStatuses)
  const isCheckingRoots = useBicasaStore((s) => s.isCheckingRoots)
  const plugins = useBicasaStore((s) => s.plugins)
  const editRecipes = useBicasaStore((s) => s.editRecipes)

  const openLightbox = useBicasaStore((s) => s.openLightbox)
  const closeLightbox = useBicasaStore((s) => s.closeLightbox)
  const stepLightbox = useBicasaStore((s) => s.stepLightbox)
  const openSettings = useBicasaStore((s) => s.openSettings)
  const openWithExternalApp = useBicasaStore((s) => s.openWithExternalApp)
  const recheckLibraryRoots = useBicasaStore((s) => s.recheckLibraryRoots)
  const relocateLibraryRoot = useBicasaStore((s) => s.relocateLibraryRoot)
  const relocateFolder = useBicasaStore((s) => s.relocateFolder)
  const refreshFolder = useBicasaStore((s) => s.refreshFolder)
  const navigateToPersonDetail = useBicasaStore((s) => s.navigateToPersonDetail)
  const renamePerson = useBicasaStore((s) => s.renamePerson)
  const assignFaceToPerson = useBicasaStore((s) => s.assignFaceToPerson)
  const unassignFace = useBicasaStore((s) => s.unassignFace)
  const ignoreFace = useBicasaStore((s) => s.ignoreFace)
  const setPersonCoverFace = useBicasaStore((s) => s.setPersonCoverFace)
  const scanSingleMediaFace = useBicasaStore((s) => s.scanSingleMediaFace)

  const [activeFacePopoverId, setActiveFacePopoverId] = useState<string | null>(null)
  const [popoverPos, setPopoverPos] = useState<{ left: number; top: number } | null>(null)
  const [faceNameDraft, setFaceNameDraft] = useState('')
  const [faceActionScope, setFaceActionScope] = useState<'group' | 'single'>('group')
  const [isDragging, setIsDragging] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const [imageLoadError, setImageLoadError] = useState(false)

  const item = items.find((m) => m.id === lightboxMediaId) ?? null
  const visibleIds = useMemo(() => items.map((m) => m.id), [items])
  const activeItemIdx = useMemo(
    () => (lightboxMediaId ? items.findIndex((m) => m.id === lightboxMediaId) : -1),
    [items, lightboxMediaId],
  )
  const FILMSTRIP_ITEM_W = 64
  const FILMSTRIP_GAP = 6
  const FILMSTRIP_STRIDE = FILMSTRIP_ITEM_W + FILMSTRIP_GAP
  const filmstripVirtualizer = useVirtualizer({
    horizontal: true,
    count: items.length,
    getScrollElement: () => filmstripRef.current,
    estimateSize: () => FILMSTRIP_STRIDE,
    overscan: 10,
  })
  const totalFilmstripWidth =
    items.length > 0 ? Math.max(0, filmstripVirtualizer.getTotalSize() - FILMSTRIP_GAP) : 0
  const recipe = item ? editRecipes[item.id] : undefined
  const isEdited = hasCropChanges(recipe)
  const canShowFaceOverlay = showFaceOverlay && (backendMode === 'tauri' || !isEdited)
  const projectedFaces =
    item && canShowFaceOverlay
      ? item.faces.flatMap((face) => {
          const bbox =
            backendMode === 'tauri' && isEdited && recipe
              ? projectFaceBbox(face.bbox, recipe, item.width, item.height)
              : face.bbox
          return bbox ? [{ face, bbox }] : []
        })
      : []
  const activeFace =
    canShowFaceOverlay
      ? (projectedFaces.find((entry) => entry.face.id === activeFacePopoverId)?.face ?? null)
      : null

  // Keep latest zoom/pan/item in refs for non-passive native wheel listener
  const zoomRef = useRef(zoom)
  const panRef = useRef(pan)
  const itemRef = useRef(item)
  zoomRef.current = zoom
  panRef.current = pan
  itemRef.current = item

  // Reset zoom/pan, drag state, and close face popover whenever switching media
  useEffect(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
    setActiveFacePopoverId(null)
    setFaceNameDraft('')
    setFaceActionScope('group')
    setIsDragging(false)
    setImageLoadError(false)
    dragStartRef.current = null
  }, [lightboxMediaId, item?.fullUrl, setZoom, setPan])

  // Auto-center active thumbnail inside virtualized filmstrip
  useEffect(() => {
    if (activeItemIdx < 0) return
    filmstripVirtualizer.scrollToIndex(activeItemIdx, { align: 'center', behavior: 'auto' })
  }, [activeItemIdx, filmstripVirtualizer])

  // Clear face popover state immediately if overlay cannot be shown or active face disappears (e.g. cropped out)
  useEffect(() => {
    if (!canShowFaceOverlay || (activeFacePopoverId !== null && !activeFace)) {
      setActiveFacePopoverId(null)
      setFaceNameDraft('')
      setFaceActionScope('group')
    }
  }, [canShowFaceOverlay, activeFacePopoverId, activeFace])

  // Capture-phase Esc closes active face popover before exiting Lightbox
  useEffect(() => {
    if (!activeFace) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const s = useBicasaStore.getState()
      if (s.pendingRenameMerge || s.searchOpen || s.settingsOpen || s.batchExportOpen) return
      e.preventDefault()
      e.stopPropagation()
      setActiveFacePopoverId(null)
      setFaceNameDraft('')
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [activeFace])

  // Global outside-click dismiss for portaled face popover (covers toolbar, sidebar, filmstrip)
  useEffect(() => {
    if (!activeFace) return
    const onPointerDown = (e: PointerEvent) => {
      const s = useBicasaStore.getState()
      if (s.pendingRenameMerge || s.searchOpen || s.settingsOpen || s.batchExportOpen) return
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-face-popover]') || target?.closest('[data-face-box]')) return
      setActiveFacePopoverId(null)
      setFaceNameDraft('')
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [activeFace])

  // Position & clamp portaled face popover relative to the face-box screen rect
  useLayoutEffect(() => {
    if (!activeFace) {
      setPopoverPos(null)
      return
    }
    const updatePosition = () => {
      const anchorEl = faceBoxRefs.current.get(activeFace.id)
      const popEl = popoverRef.current
      if (!anchorEl || !popEl) return
      const rect = anchorEl.getBoundingClientRect()
      const popW = popEl.offsetWidth || 256
      const popH = popEl.offsetHeight || 280
      const margin = 12
      const topMin = 56
      const preferredTop = rect.bottom + 28
      const flippedTop = rect.top - popH - 10
      const fitsBelow = preferredTop + popH <= window.innerHeight - margin
      const rawTop = fitsBelow ? preferredTop : flippedTop
      const maxTop = Math.max(topMin, window.innerHeight - popH - margin)
      const maxLeft = Math.max(margin, window.innerWidth - popW - margin)
      const clampedTop = Math.round(Math.min(Math.max(topMin, rawTop), maxTop))
      const clampedLeft = Math.round(
        Math.min(Math.max(margin, rect.left + rect.width / 2 - popW / 2), maxLeft),
      )
      setPopoverPos((prev) =>
        prev && prev.left === clampedLeft && prev.top === clampedTop
          ? prev
          : { left: clampedLeft, top: clampedTop },
      )
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    const popEl = popoverRef.current
    const ro =
      popEl && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(updatePosition)
        : null
    if (ro && popEl) ro.observe(popEl)
    return () => {
      window.removeEventListener('resize', updatePosition)
      ro?.disconnect()
    }
  }, [activeFace, faceActionScope, faceNameDraft, zoom, pan.x, pan.y, persons.length])

  // Non-passive cursor-centered wheel zoom (prevents WebView2 browser zoom/scroll leaks)
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement | null)?.closest('[data-face-popover]')) {
        return
      }
      const curItem = itemRef.current
      if (!curItem || curItem.mediaType === 'video') return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const curZoom = zoomRef.current
      const curPan = panRef.current

      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      const nextZoom = Math.min(4, Math.max(1, Number((curZoom * factor).toFixed(3))))
      if (nextZoom === 1) {
        setZoom(1)
        setPan({ x: 0, y: 0 })
        return
      }
      const cx = e.clientX - (rect.left + rect.width / 2)
      const cy = e.clientY - (rect.top + rect.height / 2)
      const ratio = nextZoom / curZoom
      setPan({
        x: cx - (cx - curPan.x) * ratio,
        y: cy - (cy - curPan.y) * ratio,
      })
      setZoom(nextZoom)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [setZoom, setPan])

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement
    if (
      activeFacePopoverId !== null &&
      !target.closest('[data-face-popover]') &&
      !target.closest('[data-face-box]')
    ) {
      setActiveFacePopoverId(null)
      setFaceNameDraft('')
      if (!target.closest('button') && !target.closest('[role="menu"]')) {
        return
      }
    }
    if (target.closest('button') || target.closest('input') || target.closest('[role="menu"]')) return
    if (zoom <= 1) {
      if (backendMode === 'tauri' && item && target.tagName === 'IMG') {
        fileDragPendingRef.current = { id: item.id, startX: e.clientX, startY: e.clientY }
      }
      return
    }
    setIsDragging(true)
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (fileDragPendingRef.current && e.buttons === 1) {
      const pending = fileDragPendingRef.current
      const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY)
      if (dist > 10) {
        fileDragPendingRef.current = null
        void backend.startFileDrag(Number(pending.id)).catch(() => {})
      }
      return
    }
    if (!dragStartRef.current) return
    setPan({
      x: dragStartRef.current.panX + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.panY + (e.clientY - dragStartRef.current.y),
    })
  }

  const handlePointerUp = () => {
    setIsDragging(false)
    dragStartRef.current = null
    fileDragPendingRef.current = null
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!item || item.mediaType === 'video') return
    // Ignore double-clicks on navigation arrows, buttons, inputs, or menus!
    const target = e.target as HTMLElement
    if (target.closest('button, input, [role="menu"], [data-face-popover], [data-face-box]')) return
    if (zoom > 1.05) {
      setZoom(1)
      setPan({ x: 0, y: 0 })
    } else {
      setZoom(2)
    }
  }

  if (!item) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] px-6 text-center">
        {isLoadingMedia ? (
          <>
            <Loader2 className="h-6 w-6 animate-spin text-[var(--accent)]" />
            <p className="text-[12px] text-[var(--text-secondary)]">{t('lightbox.loadingPhoto')}</p>
          </>
        ) : (
          <>
            <AlertTriangle className="h-7 w-7 text-[var(--warning-text)]" />
            <p className="text-[13px] font-medium text-[var(--text-primary)]">
              {t('lightbox.mediaNotFoundTitle')}
            </p>
            <Button variant="default" size="sm" onClick={closeLightbox}>
              {t('lightbox.backToGridBtn')}
            </Button>
          </>
        )}
      </div>
    )
  }

  const decoderPlugin = item.decoderPluginId
    ? plugins.find((p) => p.id === item.decoderPluginId)
    : undefined
  const isBlockedByMissingPlugin = Boolean(decoderPlugin && !decoderPlugin.enabled)

  const owningRoot = (() => {
    const folderRootId = folders[item.folderId]?.rootId
    if (folderRootId) {
      const hit = libraryRoots.find((r) => r.id === folderRootId)
      if (hit) return hit
    }
    const normTarget = item.fullPath.replace(/\//g, '\\').toLowerCase()
    let best: (typeof libraryRoots)[number] | null = null
    let bestLen = -1
    for (const r of libraryRoots) {
      const normRoot = r.path.replace(/\//g, '\\').toLowerCase()
      const prefix = normRoot.endsWith('\\') ? normRoot : `${normRoot}\\`
      if (
        (normTarget === normRoot || normTarget.startsWith(prefix)) &&
        normRoot.length > bestLen
      ) {
        best = r
        bestLen = normRoot.length
      }
    }
    return best
  })()
  const owningRootStatus = owningRoot ? libraryRootStatuses[owningRoot.id] : undefined
  const isOwningRootOffline = owningRootStatus === 'missing' || owningRootStatus === 'timeout'
  const itemFolder = folders[item.folderId] ?? null
  const trailLast =
    selectedPhotoFolderTrail.length > 0 &&
    selectedPhotoFolderTrail[selectedPhotoFolderTrail.length - 1].id === item.folderId
      ? selectedPhotoFolderTrail[selectedPhotoFolderTrail.length - 1]
      : null
  const itemDirNorm = item.fullPath.replace(/\//g, '\\').replace(/\\[^\\]*$/, '')
  const rootPathNorm = owningRoot ? owningRoot.path.replace(/\//g, '\\').replace(/\\+$/, '') : ''
  const isSubfolderItem = itemFolder
    ? itemFolder.parentId !== null
    : selectedPhotoFolderTrail.length > 1 && Boolean(trailLast)
      ? true
      : Boolean(
          owningRoot &&
            itemDirNorm.length > 0 &&
            itemDirNorm.toLowerCase() !== rootPathNorm.toLowerCase(),
        )
  const itemFolderName =
    itemFolder?.name ??
    trailLast?.name ??
    itemDirNorm.split('\\').filter(Boolean).pop() ??
    item.folderId

  const activePerson = activeFace?.personId
    ? persons.find((p) => p.id === activeFace.personId)
    : undefined
  const activeDisplayLabel = activeFace
    ? localizeFaceLabel(activePerson, activeFace, t)
    : ''
  const activeConfPercent = activeFace ? Math.round(activeFace.confidence * 100) : 0
  const activePersonCount = activePerson
    ? backendMode === 'tauri'
      ? (activePerson.photoCount ?? activePerson.faceCount ?? 1)
      : Math.max(
          1,
          mediaItems.filter((m) => m.faces.some((f) => f.personId === activePerson.id)).length,
        )
    : 0

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] overflow-hidden">
      {/* Main Darkroom Stage */}
      <div
        ref={stageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setContextMenu({ x: e.clientX, y: e.clientY })
        }}
        className={cn(
          'group relative flex flex-1 min-h-0 items-center justify-center overflow-hidden select-none',
          zoom > 1 && item.mediaType === 'image' ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default',
        )}
      >
        {/* Left/Right hover arrows */}
        {items.length > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                stepLightbox(-1, visibleIds)
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute left-5 top-1/2 z-20 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#18181b]/65 text-white/90 opacity-0 backdrop-blur-md transition-[opacity,background-color,transform] duration-150 hover:scale-105 hover:bg-[#18181b]/90 hover:text-white group-hover:opacity-100 cursor-pointer"
              aria-label={t('lightbox.prevAria')}
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                stepLightbox(1, visibleIds)
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute right-5 top-1/2 z-20 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#18181b]/65 text-white/90 opacity-0 backdrop-blur-md transition-[opacity,background-color,transform] duration-150 hover:scale-105 hover:bg-[#18181b]/90 hover:text-white group-hover:opacity-100 cursor-pointer"
              aria-label={t('lightbox.nextAria')}
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          </>
        )}

        {/* Stage Content */}
        {isBlockedByMissingPlugin && decoderPlugin ? (
          <div className="mx-6 flex max-w-md flex-col items-center rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-7 text-center shadow-2xl">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-[10px] bg-[var(--warning-soft)] text-[var(--warning-text)] ring-1 ring-[var(--warning-border)]">
              <Puzzle className="h-6 w-6" />
            </div>
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {t('lightbox.pluginRequiredTitle', {
                name: localizePlugin(decoderPlugin, t).name,
                ext: getExtensionLabel(item.ext),
              })}
            </h3>
            <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {t('lightbox.pluginRequiredDesc')}
            </p>
            <div className="mt-5 flex items-center gap-2">
              <Button variant="primary" onClick={() => openSettings('plugins')}>
                <Puzzle className="h-3.5 w-3.5" />
                {t('lightbox.goEnablePlugin')}
              </Button>
              <Button
                variant="default"
                onClick={() => openWithExternalApp(item.fullPath)}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t('lightbox.openExternal')}
              </Button>
            </div>
          </div>
        ) : item.mediaType === 'video' ? (
          backendMode === 'tauri' ? <RealVideoPlayer key={item.id} item={item} /> : <MockVideoPlayer item={item} />
        ) : isOwningRootOffline || imageLoadError ? (
          <div className="mx-6 flex max-w-md flex-col items-center rounded-[12px] border border-[var(--warning-border)] bg-[var(--bg-sidebar)] p-7 text-center shadow-2xl">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-[10px] bg-[var(--warning-soft)] text-[var(--warning-text)] ring-1 ring-[var(--warning-border)]">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
              {isOwningRootOffline
                ? owningRootStatus === 'timeout'
                  ? t('lightbox.offlineTimeoutTitle')
                  : t('lightbox.offlineMissingTitle')
                : t('lightbox.imageLoadErrorTitle')}
            </h3>
            <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {isOwningRootOffline
                ? owningRootStatus === 'timeout'
                  ? t('lightbox.offlineTimeoutDesc')
                  : t('lightbox.offlineMissingDesc')
                : t('lightbox.imageLoadErrorDesc')}
            </p>
            <p
              className="mt-2 w-full truncate rounded-[6px] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]"
              title={item.fullPath}
            >
              {item.fullPath}
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              {isOwningRootOffline && owningRoot && backendMode === 'tauri' ? (
                <>
                  <Button
                    variant="primary"
                    onClick={async () => {
                      const picked = await pickDirectoryDialog(
                        t('settings.relocateRootDialogTitleNamed', { name: owningRoot.label }),
                      )
                      if (picked) {
                        const ok = await relocateLibraryRoot(owningRoot.id, picked)
                        if (ok) setImageLoadError(false)
                      }
                    }}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {t('lightbox.relocateRootBtn', { name: owningRoot.label })}
                  </Button>
                  <Button
                    variant="default"
                    disabled={isCheckingRoots}
                    onClick={async () => {
                      await recheckLibraryRoots()
                      setImageLoadError(false)
                    }}
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', isCheckingRoots && 'animate-spin')} />
                    {t('grid.offlineRecheckBtn')}
                  </Button>
                </>
              ) : backendMode === 'tauri' ? (
                <>
                  {isSubfolderItem && (
                    <Button
                      variant="primary"
                      onClick={async () => {
                        const picked = await pickDirectoryDialog(
                          t('settings.relocateFolderDialogTitleNamed', { name: itemFolderName }),
                        )
                        if (picked) {
                          const ok = await relocateFolder(item.folderId, picked)
                          if (ok) setImageLoadError(false)
                        }
                      }}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      {t('lightbox.relocateFolderBtn', { name: itemFolderName })}
                    </Button>
                  )}
                  <Button
                    variant="default"
                    onClick={() => refreshFolder(item.folderId)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('lightbox.refreshFolderBtn')}
                  </Button>
                  <Button variant="ghost" onClick={() => setImageLoadError(false)}>
                    {t('lightbox.retryLoadBtn')}
                  </Button>
                </>
              ) : (
                <Button variant="default" onClick={() => setImageLoadError(false)}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('lightbox.retryLoadBtn')}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div
            className="relative flex h-full w-full min-w-0 items-center justify-center px-10 py-4"
            style={{
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            }}
          >
            <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
              <img
                key={item.id}
                src={item.fullUrl}
                alt={item.filename}
                draggable={false}
                onError={() => setImageLoadError(true)}
                className="block max-h-[calc(100vh-156px)] max-w-full w-auto h-auto rounded-[2px] object-contain shadow-[0_24px_80px_rgba(0,0,0,0.65)]"
                style={
                  backendMode === 'mock' && isEdited && recipe
                    ? {
                        transform: `rotate(${recipe.rotate90 + recipe.straightenDeg}deg)`,
                      }
                    : undefined
                }
              />

              {/* Pure HTML/SVG Face Detection Overlay */}
              {canShowFaceOverlay && projectedFaces.length > 0 && (
                <div className="pointer-events-none absolute inset-0">
                  {projectedFaces.map(({ face, bbox }) => {
                    const person = face.personId
                      ? persons.find((p) => p.id === face.personId)
                      : undefined
                    const isOpen = activeFacePopoverId === face.id
                    const displayLabel = localizeFaceLabel(person, face, t)
                    const confPercent = Math.round(face.confidence * 100)
                    return (
                      <div
                        key={face.id}
                        className="pointer-events-auto absolute"
                        style={{
                          left: `${bbox.x * 100}%`,
                          top: `${bbox.y * 100}%`,
                          width: `${bbox.w * 100}%`,
                          height: `${bbox.h * 100}%`,
                        }}
                      >
                        <button
                          ref={(el) => {
                            if (el) faceBoxRefs.current.set(face.id, el)
                            else faceBoxRefs.current.delete(face.id)
                          }}
                          type="button"
                          data-face-box="true"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (isOpen) {
                              setActiveFacePopoverId(null)
                              setFaceNameDraft('')
                            } else {
                              const defaultScope: 'group' | 'single' = person
                                ? person.isUnnamed
                                  ? 'group'
                                  : 'single'
                                : 'single'
                              setActiveFacePopoverId(face.id)
                              setFaceActionScope(defaultScope)
                              setFaceNameDraft('')
                            }
                          }}
                          className={cn(
                            'group/face relative h-full w-full rounded-[6px] border transition-colors cursor-pointer',
                            isOpen
                              ? 'border-[var(--accent)] bg-[var(--accent)]/10 shadow-[0_0_0_1px_rgba(59,130,246,0.6)]'
                              : 'border-white/55 bg-transparent hover:border-[var(--accent)] hover:bg-[var(--accent)]/10',
                          )}
                          title={t('lightbox.faceTooltip', { label: displayLabel, pct: confPercent })}
                          aria-label={displayLabel}
                        >
                          <span
                            className="absolute left-1/2 whitespace-nowrap rounded-[4px] border border-white/15 bg-[#141418]/90 px-1.5 py-0.5 text-[11px] font-medium text-white shadow-md backdrop-blur-md"
                            style={{
                              top: `calc(100% + ${1 + 4 / zoom}px)`,
                              transform: `translateX(-50%) scale(${1 / zoom})`,
                              transformOrigin: 'top center',
                            }}
                          >
                            {displayLabel}
                          </span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Subtle corner scan trigger when Face Overlay is ON and current photo has not been scanned yet */}
            {showFaceOverlay &&
              backendMode === 'tauri' &&
              item.faces.length === 0 &&
              (item.faceScanStatus === 0 || item.faceScanStatus === 3 || item.faceScanStatus === undefined) && (
                <button
                  type="button"
                  disabled={isScanningSingleFace}
                  onClick={(e) => {
                    e.stopPropagation()
                    void scanSingleMediaFace(item.id)
                  }}
                  className="absolute right-6 top-4 z-20 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#141418]/80 px-3 py-1.5 text-[11px] font-medium text-white shadow-lg backdrop-blur-md hover:bg-[#141418]/95 cursor-pointer"
                >
                  {isScanningSingleFace ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  ) : (
                    <ScanFace className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isScanningSingleFace ? t('lightbox.detecting') : t('lightbox.detectThisPhoto')}
                  </span>
                </button>
              )}
          </div>
        )}
      </div>

      {/* Bottom Filmstrip (horizontally virtualized; auto-dims subtly when pointer moves away) */}
      <div className="chrome-select-none shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-filmstrip)] px-3 py-2 opacity-85 transition-opacity duration-200 hover:opacity-100">
        <div
          ref={filmstripRef}
          className="h-14 w-full overflow-x-auto overflow-y-hidden"
        >
          <div
            className="relative mx-auto h-full"
            style={{ width: `${totalFilmstripWidth}px` }}
          >
            {filmstripVirtualizer.getVirtualItems().map((vItem) => {
              const thumb = items[vItem.index]
              if (!thumb) return null
              const active = thumb.id === item.id
              return (
                <button
                  key={thumb.id}
                  data-film-id={thumb.id}
                  type="button"
                  onClick={() => openLightbox(thumb.id)}
                  style={{
                    transform: `translateX(${vItem.start}px)`,
                    width: `${FILMSTRIP_ITEM_W}px`,
                  }}
                  className={cn(
                    'absolute left-0 top-1 h-12 overflow-hidden rounded-[4px] bg-[var(--bg-tile-placeholder)] transition-opacity duration-150 cursor-pointer',
                    active
                      ? 'z-10 opacity-100 ring-2 ring-[var(--accent)]'
                      : 'opacity-50 hover:opacity-90',
                  )}
                  title={thumb.filename}
                >
                  <img
                    src={thumb.thumbUrl}
                    alt={thumb.filename}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    className="h-full w-full object-cover"
                  />
                  {thumb.mediaType === 'video' && (
                    <span className="pointer-events-none absolute bottom-0.5 right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-black/70 text-white">
                      <Play className="h-2 w-2 fill-current" />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {activeFace &&
        createPortal(
          <div
            ref={popoverRef}
            data-face-popover="true"
            onClick={(e) => e.stopPropagation()}
            className="fixed z-40 w-64 max-h-[calc(100vh-68px)] overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 p-3 shadow-2xl backdrop-blur-md space-y-2.5"
            style={
              popoverPos
                ? { left: popoverPos.left, top: popoverPos.top }
                : { left: -9999, top: -9999, opacity: 0, pointerEvents: 'none' }
            }
          >
            {/* Header with thumbnail + confidence */}
            <div className="flex items-center gap-2">
              {(activeFace.thumbUrl ?? activePerson?.coverAvatarUrl) && (
                <img
                  src={activeFace.thumbUrl ?? activePerson?.coverAvatarUrl}
                  alt={activeDisplayLabel}
                  className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-[var(--border-subtle)]"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {activeDisplayLabel}
                </div>
                <div className="tabular-nums text-[10px] text-[var(--text-muted)]">
                  {activeFace.isManual
                    ? t('lightbox.faceConfidenceManual', { pct: activeConfPercent })
                    : t('inspector.confidence', { pct: activeConfPercent })}
                </div>
              </div>
            </div>

            {/* Scope switch when face belongs to a person */}
            {activePerson && (
              <div className="grid grid-cols-2 gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setFaceActionScope('group')
                    if (!activePerson.isUnnamed && faceNameDraft === '') {
                      setFaceNameDraft(activePerson.name)
                    }
                  }}
                  className={cn(
                    'truncate rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    faceActionScope === 'group'
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {t('lightbox.faceScopeGroup', { count: activePersonCount })}
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setFaceActionScope('single')
                    if (!activePerson.isUnnamed && faceNameDraft === activePerson.name) {
                      setFaceNameDraft('')
                    }
                  }}
                  className={cn(
                    'truncate rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    faceActionScope === 'single'
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {t('lightbox.faceScopeSingle')}
                </button>
              </div>
            )}

            {/* Unified Smart Person Name Combobox */}
            <PersonNameCombobox
              key={`${activeFace.id}-${faceActionScope}`}
              inputId="face-rename-input"
              inputName="faceName"
              value={faceNameDraft}
              onChange={setFaceNameDraft}
              excludePersonId={activePerson?.id ?? null}
              dropdownMode="inline"
              autoCancelOnBlur={false}
              autoFocus
              focusReady={Boolean(popoverPos)}
              allowEmptySubmit={Boolean(activePerson && faceActionScope === 'group' && !activePerson.isUnnamed)}
              createRowMode={activePerson && faceActionScope === 'group' ? 'name' : 'create'}
              placeholder={
                !activePerson
                  ? t('lightbox.faceNewNamePlaceholder')
                  : faceActionScope === 'group'
                    ? t('lightbox.faceInputPlaceholderGroup')
                    : t('lightbox.faceInputPlaceholderSingle')
              }
              submitTitle={
                activePerson && faceActionScope === 'group'
                  ? t('lightbox.faceSaveNameTitle')
                  : t('lightbox.faceCreateAssignTitle')
              }
              onSelectPerson={(cand) => {
                if (activePerson && faceActionScope === 'group') {
                  renamePerson(activePerson.id, cand.name, { preferredTargetId: cand.id })
                } else {
                  void assignFaceToPerson(item.id, activeFace.id, { personId: cand.id })
                }
                setActiveFacePopoverId(null)
                setFaceNameDraft('')
              }}
              onSubmitText={(raw) => {
                const trimmed = raw.trim()
                if (activePerson && faceActionScope === 'group') {
                  if (!trimmed && activePerson.isUnnamed) {
                    setActiveFacePopoverId(null)
                    setFaceNameDraft('')
                    return
                  }
                  if (!activePerson.isUnnamed && trimmed === activePerson.name) {
                    setActiveFacePopoverId(null)
                    setFaceNameDraft('')
                    return
                  }
                  renamePerson(activePerson.id, trimmed)
                } else {
                  if (!trimmed) return
                  if (
                    activePerson &&
                    !activePerson.isUnnamed &&
                    activePerson.name.trim().toLowerCase() === trimmed.toLowerCase()
                  ) {
                    setActiveFacePopoverId(null)
                    setFaceNameDraft('')
                    return
                  }
                  const exactMatch = persons.find(
                    (p) =>
                      !p.isUnnamed &&
                      p.id !== activeFace.personId &&
                      p.name.trim().toLowerCase() === trimmed.toLowerCase(),
                  )
                  if (exactMatch) {
                    void assignFaceToPerson(item.id, activeFace.id, { personId: exactMatch.id })
                  } else {
                    void assignFaceToPerson(item.id, activeFace.id, { newName: trimmed })
                  }
                }
                setActiveFacePopoverId(null)
                setFaceNameDraft('')
              }}
              onCancel={() => {
                setActiveFacePopoverId(null)
                setFaceNameDraft('')
              }}
            />

            {/* Navigation & Correction Actions */}
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
              {activePerson && (
                <button
                  type="button"
                  onClick={() => navigateToPersonDetail(activePerson.id)}
                  className="w-full rounded-[5px] bg-[var(--bg-surface)] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {t('lightbox.faceViewAllPhotos', { name: activeDisplayLabel })}
                </button>
              )}
              {activePerson && backendMode === 'tauri' && (
                <button
                  type="button"
                  onClick={() => {
                    void setPersonCoverFace(activePerson.id, activeFace.id)
                    setActiveFacePopoverId(null)
                  }}
                  className="w-full rounded-[5px] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {t('lightbox.faceSetCover')}
                </button>
              )}
              {activePerson && (
                <button
                  type="button"
                  onClick={() => {
                    void unassignFace(item.id, activeFace.id)
                    setActiveFacePopoverId(null)
                  }}
                  className="flex w-full items-center justify-center gap-1 rounded-[5px] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <UserMinus className="h-3 w-3" />
                  {t('lightbox.faceUnassign')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void ignoreFace(item.id, activeFace.id)
                  setActiveFacePopoverId(null)
                }}
                className="flex w-full items-center justify-center gap-1 rounded-[5px] py-1 text-[11px] text-[var(--danger-text)] hover:bg-[var(--danger-soft)] cursor-pointer"
              >
                <EyeOff className="h-3 w-3" />
                {t('lightbox.faceIgnore')}
              </button>
            </div>
          </div>,
          document.body,
        )}

      {contextMenu && (
        <MediaContextMenu
          item={item}
          x={contextMenu.x}
          y={contextMenu.y}
          inLightbox
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}
