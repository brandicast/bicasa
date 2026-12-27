import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  EyeOff,
  Loader2,
  Pause,
  Play,
  Puzzle,
  ScanFace,
  UserMinus,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MediaContextMenu } from '@/components/MediaContextMenu'
import { backend, withUrlParam } from '@/lib/backend'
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
                此舊格式影片檔案較大（如 MiniDV 影帶），內建轉碼需要較長時間並占用快取磁碟空間。建議直接使用外部播放器秒開。
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => openWithExternalApp(item.fullPath)}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  外部播放器秒開（推薦）
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => setAllowLargeTranscode(true)}
                >
                  仍要內建轉碼播放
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
                ? '此舊式影片格式需要啟用「FFmpeg 影音轉碼外掛」才能內建播放。'
                : '內建播放器無法解碼此影片格式或轉碼失敗。',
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
              {isLegacyExt || useTranscode ? '正在轉碼預覽影片…' : '載入影片中…'}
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
                    setLoadError('已取消內建轉碼，你可以改用外部播放器開啟。')
                  }
                }}
                className="border-white/25 bg-black/50 text-white hover:bg-black/75"
              >
                取消轉碼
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
              外部程式開啟
            </Button>
          </div>
        )}

        {!loadError && (
          <div className="absolute bottom-3 left-3 right-3 flex items-center gap-3 rounded-[8px] border border-white/10 bg-[#141418]/85 px-3 py-2 backdrop-blur-md">
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-white hover:bg-white/10 cursor-pointer"
              aria-label={playing ? '暫停' : '播放'}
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
                const t = Number(e.target.value)
                if (videoRef.current) videoRef.current.currentTime = t
                setElapsedSec(t)
              }}
              className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/20 accent-[var(--accent)]"
              aria-label="影片播放進度"
            />

            <span className="tabular-nums text-[11px] text-white/55">
              {formatDuration(durationSec * 1000)}
            </span>

            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-white/80 hover:bg-white/10 hover:text-white cursor-pointer"
              aria-label={muted ? '取消靜音' : '靜音'}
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
            aria-label="播放影片"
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
            aria-label={playing ? '暫停' : '播放'}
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
            aria-label="影片播放進度"
          />

          <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
            {formatDuration(durationSec * 1000)}
          </span>

          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-white/10 hover:text-white cursor-pointer"
            aria-label={muted ? '取消靜音' : '靜音'}
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        </div>

        <span className="absolute left-3 top-3 rounded-[4px] bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white/80 backdrop-blur-sm">
          模擬播放 · {getExtensionLabel(item.ext)}（切離時自動停止音訊）
        </span>
      </div>
    </div>
  )
}

export function LightboxView({ items, zoom, setZoom, pan, setPan }: LightboxViewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const filmstripRef = useRef<HTMLDivElement>(null)
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const fileDragPendingRef = useRef<{ id: string; startX: number; startY: number } | null>(null)

  const backendMode = useBicasaStore((s) => s.backendMode)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const showFaceOverlay = useBicasaStore((s) => s.showFaceOverlay)
  const isScanningSingleFace = useBicasaStore((s) => s.isScanningSingleFace)
  const persons = useBicasaStore((s) => s.persons)
  const plugins = useBicasaStore((s) => s.plugins)
  const editRecipes = useBicasaStore((s) => s.editRecipes)

  const openLightbox = useBicasaStore((s) => s.openLightbox)
  const stepLightbox = useBicasaStore((s) => s.stepLightbox)
  const openSettings = useBicasaStore((s) => s.openSettings)
  const openWithExternalApp = useBicasaStore((s) => s.openWithExternalApp)
  const navigateToPersonDetail = useBicasaStore((s) => s.navigateToPersonDetail)
  const renamePerson = useBicasaStore((s) => s.renamePerson)
  const assignFaceToPerson = useBicasaStore((s) => s.assignFaceToPerson)
  const unassignFace = useBicasaStore((s) => s.unassignFace)
  const ignoreFace = useBicasaStore((s) => s.ignoreFace)
  const setPersonCoverFace = useBicasaStore((s) => s.setPersonCoverFace)
  const scanSingleMediaFace = useBicasaStore((s) => s.scanSingleMediaFace)

  const [activeFacePopoverId, setActiveFacePopoverId] = useState<string | null>(null)
  const [faceNameDraft, setFaceNameDraft] = useState('')
  const [reassignSearch, setReassignSearch] = useState('')
  const [showReassignList, setShowReassignList] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)

  const item = items.find((m) => m.id === lightboxMediaId) ?? null
  const visibleIds = items.map((m) => m.id)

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
    setShowReassignList(false)
    setReassignSearch('')
    setIsDragging(false)
    dragStartRef.current = null
  }, [lightboxMediaId, setZoom, setPan])

  // Auto-center active thumbnail inside filmstrip
  useEffect(() => {
    if (!lightboxMediaId || !filmstripRef.current) return
    const activeBtn = filmstripRef.current.querySelector(
      `[data-film-id="${lightboxMediaId}"]`,
    ) as HTMLElement | null
    activeBtn?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
  }, [lightboxMediaId])

  // Non-passive cursor-centered wheel zoom (prevents WebView2 browser zoom/scroll leaks)
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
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
    if (target.closest('button, input, [role="menu"]')) return
    if (zoom > 1.05) {
      setZoom(1)
      setPan({ x: 0, y: 0 })
    } else {
      setZoom(2)
    }
  }

  if (!item) return null

  const decoderPlugin = item.decoderPluginId
    ? plugins.find((p) => p.id === item.decoderPluginId)
    : undefined
  const isBlockedByMissingPlugin = Boolean(decoderPlugin && !decoderPlugin.enabled)

  const recipe = editRecipes[item.id]
  const isEdited = hasCropChanges(recipe)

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
              aria-label="上一張"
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
              aria-label="下一張"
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
              需要「{decoderPlugin.name}」才能預覽 {getExtensionLabel(item.ext)}
            </h3>
            <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              Bicasa 核心保持輕量，冷門與舊式媒體格式透過可選裝外掛解碼。啟用後此檔案會立刻解鎖，也不會造成破圖或崩潰。
            </p>
            <div className="mt-5 flex items-center gap-2">
              <Button variant="primary" onClick={() => openSettings('plugins')}>
                <Puzzle className="h-3.5 w-3.5" />
                前往外掛管理啟用
              </Button>
              <Button
                variant="default"
                onClick={() => openWithExternalApp(item.fullPath)}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                外部程式開啟
              </Button>
            </div>
          </div>
        ) : item.mediaType === 'video' ? (
          backendMode === 'tauri' ? <RealVideoPlayer key={item.id} item={item} /> : <MockVideoPlayer item={item} />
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
              {showFaceOverlay && !isEdited && item.faces.length > 0 && (
                <div className="pointer-events-none absolute inset-0">
                  {item.faces.map((face) => {
                    const person = face.personId
                      ? persons.find((p) => p.id === face.personId)
                      : undefined
                    const isOpen = activeFacePopoverId === face.id
                    const displayLabel = person?.name ?? face.personName ?? '未分類人臉'
                    const confPercent = Math.round(face.confidence * 100)
                    const reassignCandidates = persons.filter((p) => {
                      if (p.id === face.personId) return false
                      const q = reassignSearch.trim().toLowerCase()
                      return !q || p.name.toLowerCase().includes(q)
                    })
                    return (
                      <div
                        key={face.id}
                        className="pointer-events-auto absolute"
                        style={{
                          left: `${face.bbox.x * 100}%`,
                          top: `${face.bbox.y * 100}%`,
                          width: `${face.bbox.w * 100}%`,
                          height: `${face.bbox.h * 100}%`,
                        }}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            if (isOpen) {
                              setActiveFacePopoverId(null)
                              setShowReassignList(false)
                            } else {
                              setActiveFacePopoverId(face.id)
                              setShowReassignList(false)
                              setReassignSearch('')
                              setFaceNameDraft(
                                person && !person.isUnnamed ? person.name : '',
                              )
                            }
                          }}
                          className={cn(
                            'group/face relative h-full w-full rounded-[6px] border transition-colors cursor-pointer',
                            isOpen
                              ? 'border-[var(--accent)] bg-[var(--accent)]/10 shadow-[0_0_0_1px_rgba(59,130,246,0.6)]'
                              : 'border-white/55 bg-transparent hover:border-[var(--accent)] hover:bg-[var(--accent)]/10',
                          )}
                          title={`${displayLabel}（信心度 ${confPercent}%）`}
                          aria-label={displayLabel}
                        >
                          <span className="absolute -bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[4px] border border-white/15 bg-[#141418]/90 px-1.5 py-0.5 text-[11px] font-medium text-white shadow-md backdrop-blur-md">
                            {displayLabel}
                          </span>
                        </button>

                        {isOpen && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute left-1/2 top-[calc(100%+28px)] z-30 w-60 -translate-x-1/2 rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 p-3 shadow-2xl backdrop-blur-md space-y-2"
                          >
                            {/* Header with thumbnail + confidence */}
                            <div className="flex items-center gap-2">
                              {(face.thumbUrl ?? person?.coverAvatarUrl) && (
                                <img
                                  src={face.thumbUrl ?? person?.coverAvatarUrl}
                                  alt={displayLabel}
                                  className="h-8 w-8 shrink-0 rounded-full object-cover ring-1 ring-[var(--border-subtle)]"
                                />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                  {displayLabel}
                                </div>
                                <div className="tabular-nums text-[10px] text-[var(--text-muted)]">
                                  信心度 {confPercent}%{face.isManual ? ' · 手動標記' : ''}
                                </div>
                              </div>
                            </div>

                            {/* Inline rename or create new person */}
                            <form
                              onSubmit={(e) => {
                                e.preventDefault()
                                if (person) {
                                  renamePerson(person.id, faceNameDraft)
                                } else if (faceNameDraft.trim()) {
                                  void assignFaceToPerson(item.id, face.id, {
                                    newName: faceNameDraft.trim(),
                                  })
                                }
                                setActiveFacePopoverId(null)
                              }}
                              className="flex items-center gap-1"
                            >
                              <input
                                id="face-rename-input"
                                name="faceName"
                                autoFocus
                                value={faceNameDraft}
                                onChange={(e) => setFaceNameDraft(e.target.value)}
                                placeholder={person ? '修改姓名…' : '輸入新姓名建立人物…'}
                                className="h-7 min-w-0 flex-1 rounded-[5px] bg-[var(--bg-canvas)] px-2 text-[12px] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] focus:ring-[var(--accent)] outline-none"
                              />
                              <button
                                type="submit"
                                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] text-white cursor-pointer"
                                title={person ? '儲存姓名' : '建立並指派'}
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                            </form>

                            {/* Reassign to existing person picker */}
                            <div className="space-y-1">
                              <button
                                type="button"
                                onClick={() => setShowReassignList((v) => !v)}
                                className="w-full rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                              >
                                {showReassignList ? '收合人物清單' : '改派給其他既有人物…'}
                              </button>
                              {showReassignList && (
                                <div className="space-y-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
                                  <input
                                    id="face-reassign-search"
                                    name="faceReassignSearch"
                                    value={reassignSearch}
                                    onChange={(e) => setReassignSearch(e.target.value)}
                                    placeholder="篩選人物或輸入新名字…"
                                    className="h-6 w-full rounded bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] outline-none"
                                  />
                                  <div className="max-h-32 overflow-y-auto space-y-0.5">
                                    {reassignCandidates.map((cand) => (
                                      <button
                                        key={cand.id}
                                        type="button"
                                        onClick={() => {
                                          void assignFaceToPerson(item.id, face.id, {
                                            personId: cand.id,
                                          })
                                          setActiveFacePopoverId(null)
                                        }}
                                        className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-[11px] text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                                      >
                                        {cand.coverAvatarUrl ? (
                                          <img
                                            src={cand.coverAvatarUrl}
                                            alt={cand.name}
                                            className="h-5 w-5 shrink-0 rounded-full object-cover"
                                          />
                                        ) : (
                                          <span className="h-5 w-5 shrink-0 rounded-full bg-[var(--bg-surface)]" />
                                        )}
                                        <span className="truncate">{cand.name}</span>
                                      </button>
                                    ))}
                                    {reassignSearch.trim() && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          void assignFaceToPerson(item.id, face.id, {
                                            newName: reassignSearch.trim(),
                                          })
                                          setActiveFacePopoverId(null)
                                        }}
                                        className="w-full rounded px-1.5 py-1 text-left text-[11px] font-medium text-[var(--accent-text)] hover:bg-[var(--accent-soft)] cursor-pointer"
                                      >
                                        + 建立新人物「{reassignSearch.trim()}」
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>

                            {/* Navigation & Correction Actions */}
                            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
                              {person && (
                                <button
                                  type="button"
                                  onClick={() => navigateToPersonDetail(person.id)}
                                  className="w-full rounded-[5px] bg-[var(--bg-surface)] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                                >
                                  查看「{person.name}」所有照片
                                </button>
                              )}
                              {person && backendMode === 'tauri' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void setPersonCoverFace(person.id, face.id)
                                    setActiveFacePopoverId(null)
                                  }}
                                  className="w-full rounded-[5px] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                                >
                                  設為此人封面頭像
                                </button>
                              )}
                              {person && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void unassignFace(item.id, face.id)
                                    setActiveFacePopoverId(null)
                                  }}
                                  className="flex w-full items-center justify-center gap-1 rounded-[5px] py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                                >
                                  <UserMinus className="h-3 w-3" />
                                  不是這個人（移出群組）
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  void ignoreFace(item.id, face.id)
                                  setActiveFacePopoverId(null)
                                }}
                                className="flex w-full items-center justify-center gap-1 rounded-[5px] py-1 text-[11px] text-[var(--danger-text)] hover:bg-[var(--danger-soft)] cursor-pointer"
                              >
                                <EyeOff className="h-3 w-3" />
                                忽略誤偵測
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* Subtle corner scan trigger when Face Overlay is ON and current photo has not been scanned yet */}
            {showFaceOverlay &&
              backendMode === 'tauri' &&
              !isEdited &&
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
                  <span>{isScanningSingleFace ? '偵測中…' : '偵測此照片人臉'}</span>
                </button>
              )}
          </div>
        )}
      </div>

      {/* Bottom Filmstrip (auto-dims subtly when pointer moves away) */}
      <div className="chrome-select-none shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-filmstrip)] px-3 py-2 opacity-85 transition-opacity duration-200 hover:opacity-100">
        <div
          ref={filmstripRef}
          className="mx-auto flex max-w-full items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          {items.map((thumb) => {
            const active = thumb.id === item.id
            return (
              <button
                key={thumb.id}
                data-film-id={thumb.id}
                type="button"
                onClick={() => openLightbox(thumb.id)}
                className={cn(
                  'relative h-12 w-16 shrink-0 overflow-hidden rounded-[4px] bg-[var(--bg-tile-placeholder)] transition-all duration-150 cursor-pointer',
                  active
                    ? 'opacity-100 ring-2 ring-[var(--accent)] scale-[1.03]'
                    : 'opacity-50 hover:opacity-90',
                )}
                title={thumb.filename}
              >
                <img
                  src={thumb.thumbUrl}
                  alt={thumb.filename}
                  loading="lazy"
                  draggable={false}
                  className="h-full w-full object-cover"
                />
                {thumb.mediaType === 'video' && (
                  <span className="absolute bottom-0.5 right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-black/70 text-white">
                    <Play className="h-2 w-2 fill-current" />
                  </span>
                )}
              </button>
            )
          })}
        </div>
      </div>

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
