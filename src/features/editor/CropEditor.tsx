import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Download,
  RotateCcw,
  RotateCw,
  ArrowLeftRight,
  AlertTriangle,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useT } from '@/i18n'
import { localizeBackendError } from '@/i18n/localizeBackend'
import { backend, bicasaRawMediaUrl, saveFileDialog } from '@/lib/backend'
import { cn, formatFileSize } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { AspectPreset, CropRecipe } from '@/types/bicasa'

type DragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w'

const PRESET_LIST: Array<{ key: AspectPreset; ratio?: number }> = [
  { key: 'free' },
  { key: 'original' },
  { key: '1:1', ratio: 1 },
  { key: '4:3', ratio: 4 / 3 },
  { key: '3:2', ratio: 3 / 2 },
  { key: '16:9', ratio: 16 / 9 },
]

function clamp(val: number, min: number, max: number) {
  return Math.max(min, Math.min(max, val))
}

export function CropEditor() {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const lightboxMediaId = useBicasaStore((s) => s.lightboxMediaId)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const editRecipes = useBicasaStore((s) => s.editRecipes)
  const rightInspectorWidth = useBicasaStore((s) => s.rightInspectorWidth)
  const saveCropRecipe = useBicasaStore((s) => s.saveCropRecipe)
  const resetCropRecipe = useBicasaStore((s) => s.resetCropRecipe)
  const exitCropMode = useBicasaStore((s) => s.exitCropMode)
  const reloadMediaForCurrentView = useBicasaStore((s) => s.reloadMediaForCurrentView)
  const pushToast = useBicasaStore((s) => s.pushToast)

  const item = lightboxMediaId ? mediaItems.find((m) => m.id === lightboxMediaId) ?? null : null
  const existing = item ? editRecipes[item.id] : undefined

  const [crop, setCrop] = useState({
    x: existing?.x ?? 0,
    y: existing?.y ?? 0,
    w: existing?.w ?? 1,
    h: existing?.h ?? 1,
  })
  const [aspectPreset, setAspectPreset] = useState<AspectPreset>(existing?.aspectPreset ?? 'free')
  const [portraitSwap, setPortraitSwap] = useState(false)
  const [straightenDeg, setStraightenDeg] = useState(existing?.straightenDeg ?? 0)
  const [rotate90, setRotate90] = useState<0 | 90 | 180 | 270>(existing?.rotate90 ?? 0)
  const [showGrid, setShowGrid] = useState(false)
  const gridFadeTimerRef = useRef<number | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportFormat, setExportFormat] = useState<'jpg' | 'png' | 'webp'>('jpg')
  const [exportQuality, setExportQuality] = useState(92)
  const [isExporting, setIsExporting] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [overwriteConfirm, setOverwriteConfirm] = useState(false)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null)
  const [stageSize, setStageSize] = useState({ w: 640, h: 480 })

  const stageRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    handle: DragHandle
    startX: number
    startY: number
    initial: { x: number; y: number; w: number; h: number }
  } | null>(null)

  const itemId = item?.id ?? null

  useEffect(() => {
    setNaturalSize(null)
  }, [itemId])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = (w: number, h: number) => {
      setStageSize({
        w: Math.max(120, w - 56),
        h: Math.max(120, h - 56),
      })
    }
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        update(entry.contentRect.width, entry.contentRect.height)
      }
    })
    observer.observe(el)
    update(el.clientWidth, el.clientHeight)
    return () => observer.disconnect()
  }, [itemId])

  const natW = naturalSize?.w || item?.width || 1
  const natH = naturalSize?.h || item?.height || 1
  const rotated = rotate90 % 180 !== 0
  const effW = rotated ? natH : natW
  const effH = rotated ? natW : natH
  const fitScale = Math.min(stageSize.w / effW, stageSize.h / effH)
  const frameW = Math.max(1, Math.floor(effW * fitScale))
  const frameH = Math.max(1, Math.floor(effH * fitScale))

  const imageAspect = useMemo(() => {
    if (!item) return 4 / 3
    return effW / effH
  }, [item, effW, effH])

  if (!item) return null

  const outputWidth = Math.max(1, Math.round(effW * crop.w))
  const outputHeight = Math.max(1, Math.round(effH * crop.h))
  const exportFilename = item.filename.replace(/(\.[^.]+)$/, `_cropped.${exportFormat}`)
  const canOverwriteOriginal = ['.jpg', '.jpeg', '.png', '.webp'].includes(item.ext.toLowerCase())
  const absStraighten = Math.abs(straightenDeg)
  const straightenZoom =
    absStraighten <= 0.05
      ? 1
      : (Math.cos((absStraighten * Math.PI) / 180) +
          Math.max(effW / effH, effH / effW) * Math.sin((absStraighten * Math.PI) / 180)) *
        1.002
  const rawImageUrl =
    backendMode === 'tauri' ? bicasaRawMediaUrl(item.id) : item.fullUrl

  const buildCurrentRecipe = (): CropRecipe => ({
    x: Number(crop.x.toFixed(4)),
    y: Number(crop.y.toFixed(4)),
    w: Number(crop.w.toFixed(4)),
    h: Number(crop.h.toFixed(4)),
    aspectPreset,
    straightenDeg: Number(straightenDeg.toFixed(1)),
    rotate90,
    updatedAt: new Date().toISOString(),
  })

  const handleExportCopy = async () => {
    const recipe = buildCurrentRecipe()
    if (backendMode !== 'tauri') {
      setExportOpen(false)
      pushToast(t('toast.exportCopyMock', { filename: exportFilename }), 'success')
      return
    }
    const dest = await saveFileDialog(exportFilename, t('editor.saveCropCopyTitle'))
    if (!dest) return
    setIsExporting(true)
    try {
      const res = await backend.exportEditedMedia({
        mediaId: Number(item.id),
        recipeJson: JSON.stringify(recipe),
        destPath: dest,
        format: exportFormat,
        quality: exportQuality,
        overwriteOriginal: false,
      })
      setExportOpen(false)
      pushToast(
        t('toast.exportCopyDone', {
          w: res.width,
          h: res.height,
          size: formatFileSize(res.sizeBytes),
        }),
        'success',
      )
    } catch (err) {
      pushToast(t('toast.exportCopyFailed', { error: localizeBackendError(err, t) }), 'error')
    } finally {
      setIsExporting(false)
    }
  }

  const handleOverwriteOriginal = async () => {
    if (!overwriteConfirm) return
    const recipe = buildCurrentRecipe()
    setIsExporting(true)
    try {
      const res = await backend.exportEditedMedia({
        mediaId: Number(item.id),
        recipeJson: JSON.stringify(recipe),
        destPath: item.fullPath,
        format: exportFormat,
        quality: exportQuality,
        overwriteOriginal: true,
      })
      setExportOpen(false)
      setOverwriteConfirm(false)
      await reloadMediaForCurrentView()
      exitCropMode()
      pushToast(t('toast.overwriteDone', { w: res.width, h: res.height }), 'success')
    } catch (err) {
      pushToast(t('toast.overwriteFailed', { error: localizeBackendError(err, t) }), 'error')
    } finally {
      setIsExporting(false)
    }
  }

  useEffect(() => {
    return () => {
      if (gridFadeTimerRef.current !== null) {
        window.clearTimeout(gridFadeTimerRef.current)
      }
    }
  }, [])

  const revealGrid = () => {
    if (gridFadeTimerRef.current !== null) {
      window.clearTimeout(gridFadeTimerRef.current)
      gridFadeTimerRef.current = null
    }
    setShowGrid(true)
  }

  const scheduleHideGrid = () => {
    if (gridFadeTimerRef.current !== null) {
      window.clearTimeout(gridFadeTimerRef.current)
    }
    gridFadeTimerRef.current = window.setTimeout(() => {
      gridFadeTimerRef.current = null
      setShowGrid(false)
    }, 250)
  }

  const applyAspectPreset = (preset: AspectPreset, swapped = portraitSwap) => {
    setAspectPreset(preset)
    if (preset === 'free') return
    if (preset === 'original') {
      setCrop({ x: 0, y: 0, w: 1, h: 1 })
      return
    }
    const def = PRESET_LIST.find((p) => p.key === preset)
    const targetRatio = def?.ratio ? (swapped ? 1 / def.ratio : def.ratio) : imageAspect
    // Maximal inscribed centered rectangle inside 1x1 normalized image canvas
    const normRatio = targetRatio / imageAspect
    let nextW = 1
    let nextH = 1 / normRatio
    if (nextH > 1) {
      nextH = 1
      nextW = normRatio
    }
    setCrop({
      x: (1 - nextW) / 2,
      y: (1 - nextH) / 2,
      w: nextW,
      h: nextH,
    })
  }

  const startDrag = (handle: DragHandle, e: React.PointerEvent) => {
    e.stopPropagation()
    revealGrid()
    dragRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      initial: { ...crop },
    }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current
    const rect = frameRef.current?.getBoundingClientRect()
    if (!drag || !rect) return

    const dx = (e.clientX - drag.startX) / rect.width
    const dy = (e.clientY - drag.startY) / rect.height
    const init = drag.initial
    const minSize = 0.12

    if (drag.handle === 'move') {
      setCrop({
        x: clamp(init.x + dx, 0, 1 - init.w),
        y: clamp(init.y + dy, 0, 1 - init.h),
        w: init.w,
        h: init.h,
      })
      return
    }

    if (aspectPreset !== 'free') {
      setAspectPreset('free')
    }

    let left = init.x
    let top = init.y
    let right = init.x + init.w
    let bottom = init.y + init.h

    if (drag.handle.includes('w')) left = clamp(init.x + dx, 0, right - minSize)
    if (drag.handle.includes('e')) right = clamp(init.x + init.w + dx, left + minSize, 1)
    if (drag.handle.includes('n')) top = clamp(init.y + dy, 0, bottom - minSize)
    if (drag.handle.includes('s')) bottom = clamp(init.y + init.h + dy, top + minSize, 1)

    setCrop({
      x: left,
      y: top,
      w: right - left,
      h: bottom - top,
    })
  }

  const onPointerUp = () => {
    if (dragRef.current) {
      dragRef.current = null
      scheduleHideGrid()
    }
  }

  const handleApply = async () => {
    if (isSaving) return
    const recipe: CropRecipe = {
      x: Number(crop.x.toFixed(4)),
      y: Number(crop.y.toFixed(4)),
      w: Number(crop.w.toFixed(4)),
      h: Number(crop.h.toFixed(4)),
      aspectPreset,
      straightenDeg: Number(straightenDeg.toFixed(1)),
      rotate90,
      updatedAt: new Date().toISOString(),
    }
    setIsSaving(true)
    try {
      await saveCropRecipe(item.id, recipe)
      exitCropMode()
    } finally {
      setIsSaving(false)
    }
  }

  const handleReset = async () => {
    if (isSaving) return
    setIsSaving(true)
    try {
      setCrop({ x: 0, y: 0, w: 1, h: 1 })
      setAspectPreset('free')
      setStraightenDeg(0)
      setRotate90(0)
      await resetCropRecipe(item.id)
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-[var(--bg-canvas)]">
      {/* Interactive Crop Canvas */}
      <div
        ref={stageRef}
        className="relative flex flex-1 min-w-0 min-h-0 items-center justify-center p-7 select-none overflow-hidden"
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {/* Outer frame has NO overflow-hidden so L-corner handles never clip at 100% full-bleed */}
        <div
          ref={frameRef}
          className="relative shrink-0"
          style={{ width: frameW, height: frameH }}
        >
          {/* Inner visual-only layer clips rotated image and dimmed mask cleanly */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[2px] bg-black/20 shadow-2xl">
            <img
              src={rawImageUrl}
              alt={item.filename}
              draggable={false}
              onLoad={(e) => {
                const nw = e.currentTarget.naturalWidth
                const nh = e.currentTarget.naturalHeight
                if (nw > 0 && nh > 0) {
                  setNaturalSize({ w: nw, h: nh })
                }
              }}
              className="pointer-events-none absolute left-1/2 top-1/2 max-w-none max-h-none select-none"
              style={{
                width: rotated ? frameH : frameW,
                height: rotated ? frameW : frameH,
                transform: `translate(-50%, -50%) scale(${straightenZoom}) rotate(${rotate90 + straightenDeg}deg)`,
              }}
            />

            {/* Dimmed mask outside crop box */}
            <div
              className="pointer-events-none absolute bg-black/68"
              style={{ left: 0, right: 0, top: 0, height: `${crop.y * 100}%` }}
            />
            <div
              className="pointer-events-none absolute bg-black/68"
              style={{ left: 0, right: 0, top: `${(crop.y + crop.h) * 100}%`, bottom: 0 }}
            />
            <div
              className="pointer-events-none absolute bg-black/68"
              style={{ left: 0, width: `${crop.x * 100}%`, top: `${crop.y * 100}%`, height: `${crop.h * 100}%` }}
            />
            <div
              className="pointer-events-none absolute bg-black/68"
              style={{
                left: `${(crop.x + crop.w) * 100}%`,
                right: 0,
                top: `${crop.y * 100}%`,
                height: `${crop.h * 100}%`,
              }}
            />
          </div>

          {/* Draggable Crop Box with interactive Rule of Thirds */}
          <div
            onPointerDown={(e) => startDrag('move', e)}
            className="absolute border border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.5)] cursor-move"
            style={{
              left: `${crop.x * 100}%`,
              top: `${crop.y * 100}%`,
              width: `${crop.w * 100}%`,
              height: `${crop.h * 100}%`,
            }}
          >
            {/* Rule of thirds gridlines (hidden at rest, fades in on drag/straighten) */}
            <div
              className={cn(
                'pointer-events-none absolute inset-0 transition-opacity',
                showGrid ? 'opacity-100 duration-150' : 'opacity-0 duration-300',
              )}
            >
              <div className="absolute left-1/3 top-0 bottom-0 w-px bg-white/40" />
              <div className="absolute left-2/3 top-0 bottom-0 w-px bg-white/40" />
              <div className="absolute top-1/3 left-0 right-0 h-px bg-white/40" />
              <div className="absolute top-2/3 left-0 right-0 h-px bg-white/40" />
            </div>

            {/* Corner handles */}
            {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
              <div
                key={corner}
                onPointerDown={(e) => startDrag(corner, e)}
                className={cn(
                  'absolute h-4 w-4 border-white drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]',
                  corner === 'nw' && '-left-[1px] -top-[1px] border-l-[3px] border-t-[3px] cursor-nwse-resize',
                  corner === 'ne' && '-right-[1px] -top-[1px] border-r-[3px] border-t-[3px] cursor-nesw-resize',
                  corner === 'sw' && '-left-[1px] -bottom-[1px] border-l-[3px] border-b-[3px] cursor-nesw-resize',
                  corner === 'se' && '-right-[1px] -bottom-[1px] border-r-[3px] border-b-[3px] cursor-nwse-resize',
                )}
              />
            ))}

            {/* Edge handles */}
            <div onPointerDown={(e) => startDrag('n', e)} className="absolute -top-1 left-6 right-6 h-2 cursor-ns-resize" />
            <div onPointerDown={(e) => startDrag('s', e)} className="absolute -bottom-1 left-6 right-6 h-2 cursor-ns-resize" />
            <div onPointerDown={(e) => startDrag('w', e)} className="absolute -left-1 top-6 bottom-6 w-2 cursor-ew-resize" />
            <div onPointerDown={(e) => startDrag('e', e)} className="absolute -right-1 top-6 bottom-6 w-2 cursor-ew-resize" />
          </div>
        </div>
      </div>

      {/* Right Crop Plugin Tool Panel */}
      <aside
        className="chrome-select-none flex h-full shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-sidebar)]"
        style={{ width: rightInspectorWidth }}
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
          <div className="min-w-0">
            <div className="text-[13px] font-medium text-[var(--text-primary)] leading-tight">
              {t('editor.panelTitle')}
            </div>
            <div className="text-[10px] text-[var(--text-muted)]">{t('editor.panelSubtitle')}</div>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={exitCropMode} aria-label={t('editor.closeAria')}>
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-5">
          {/* Aspect Ratio Presets */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                {t('editor.aspectPresets')}
              </span>
              <button
                type="button"
                onClick={() => {
                  const next = !portraitSwap
                  setPortraitSwap(next)
                  if (aspectPreset !== 'free' && aspectPreset !== 'original' && aspectPreset !== '1:1') {
                    applyAspectPreset(aspectPreset, next)
                  }
                }}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                title={t('editor.toggleOrientationTitle')}
              >
                <ArrowLeftRight className="h-3 w-3" />
                {portraitSwap ? t('editor.orientationPortrait') : t('editor.orientationLandscape')}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {PRESET_LIST.map((preset) => (
                <button
                  key={preset.key}
                  type="button"
                  onClick={() => applyAspectPreset(preset.key)}
                  className={cn(
                    'h-8 rounded-[6px] border text-[12px] font-medium transition-colors cursor-pointer',
                    aspectPreset === preset.key
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)]',
                  )}
                >
                  {preset.key === 'free'
                    ? t('editor.presetFree')
                    : preset.key === 'original'
                      ? t('editor.presetOriginal')
                      : preset.key}
                </button>
              ))}
            </div>
          </div>

          {/* Straighten Slider */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--text-secondary)]">{t('editor.straighten')}</span>
              <button
                type="button"
                onClick={() => setStraightenDeg(0)}
                className="tabular-nums text-[12px] font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] cursor-pointer"
                title={t('editor.straightenResetTitle')}
              >
                {straightenDeg > 0 ? `+${straightenDeg.toFixed(1)}°` : `${straightenDeg.toFixed(1)}°`}
              </button>
            </div>
            <div className="relative flex items-center py-1">
              <div className="pointer-events-none absolute left-1/2 top-1/2 h-2.5 w-[1.5px] -translate-x-1/2 -translate-y-1/2 rounded bg-[var(--border-strong)]" />
              <div className="relative z-10 w-full">
                <Slider
                  hideRange
                  min={-45}
                  max={45}
                  step={0.5}
                  value={[straightenDeg]}
                  onValueChange={([v]) => {
                    revealGrid()
                    setStraightenDeg(v)
                  }}
                  onValueCommit={() => scheduleHideGrid()}
                  aria-label={t('editor.straighten')}
                />
              </div>
              {straightenDeg !== 0 && (
                <div
                  className="pointer-events-none absolute top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-[var(--accent)]"
                  style={{
                    left: straightenDeg >= 0 ? '50%' : `${((straightenDeg + 45) / 90) * 100}%`,
                    width: `${(Math.abs(straightenDeg) / 90) * 100}%`,
                  }}
                />
              )}
            </div>
            <div className="flex justify-between tabular-nums text-[10px] text-[var(--text-muted)]">
              <span>-45°</span>
              <span>0°</span>
              <span>+45°</span>
            </div>
          </div>

          {/* 90° Rotation */}
          <div className="space-y-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              {t('editor.rotate90')}
            </span>
            <div className="flex gap-1.5">
              <Button
                variant="default"
                size="sm"
                className="flex-1 whitespace-nowrap"
                onClick={() => setRotate90((r) => (((r + 270) % 360) as 0 | 90 | 180 | 270))}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('editor.rotateLeft')}
              </Button>
              <Button
                variant="default"
                size="sm"
                className="flex-1 whitespace-nowrap"
                onClick={() => setRotate90((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))}
              >
                <RotateCw className="h-3.5 w-3.5" />
                {t('editor.rotateRight')}
              </Button>
            </div>
          </div>

          {/* Estimated Output Dimensions */}
          <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--text-secondary)]">{t('editor.estimatedOutput')}</span>
              <span className="tabular-nums font-medium text-[var(--text-primary)]">
                {outputWidth} × {outputHeight}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>{rotated ? t('editor.rotatedOriginalSize') : t('editor.originalSize')}</span>
              <span className="tabular-nums">
                {effW} × {effH}
              </span>
            </div>
          </div>
        </div>

        {/* Sticky Actions */}
        <div className="shrink-0 space-y-2 border-t border-[var(--border-subtle)] p-3.5">
          <Button variant="primary" className="w-full whitespace-nowrap" onClick={() => void handleApply()} disabled={isSaving}>
            <Check className="h-4 w-4" />
            {isSaving ? t('editor.saving') : t('editor.applyNonDestructive')}
          </Button>
          <div className="flex gap-2">
            <Button variant="default" size="sm" className="flex-1 whitespace-nowrap" onClick={() => void handleReset()} disabled={isSaving}>
              <RotateCcw className="h-3 w-3" />
              {t('editor.resetOriginal')}
            </Button>
            <Button variant="outline" size="sm" className="flex-1 whitespace-nowrap" onClick={() => setExportOpen(true)}>
              <Download className="h-3 w-3" />
              {t('editor.saveAs')}
            </Button>
          </div>
        </div>
      </aside>

      {/* Non-destructive Export Confirmation Modal */}
      <Dialog
        open={exportOpen}
        onOpenChange={(o) => {
          setExportOpen(o)
          if (!o) setOverwriteConfirm(false)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('editor.exportDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('editor.exportDialogDesc')}
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-4">
            {/* Format selector */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">{t('editor.outputFormat')}</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(['jpg', 'png', 'webp'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setExportFormat(fmt)}
                    className={cn(
                      'h-8 rounded-[6px] border text-[12px] font-medium uppercase transition-colors cursor-pointer',
                      exportFormat === fmt
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                    )}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
            </div>

            {/* Quality slider for lossy formats */}
            {exportFormat !== 'png' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="text-[var(--text-secondary)]">{t('editor.quality')}</span>
                  <span className="tabular-nums font-medium text-[var(--text-primary)]">
                    {exportQuality}%
                  </span>
                </div>
                <Slider
                  min={60}
                  max={100}
                  step={1}
                  value={[exportQuality]}
                  onValueChange={([v]) => setExportQuality(v)}
                />
              </div>
            )}

            <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-1.5 text-[12px]">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--text-secondary)]">{t('editor.suggestedFilename')}</span>
                <span className="truncate font-medium text-[var(--text-primary)]">{exportFilename}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-secondary)]">{t('editor.outputResolution')}</span>
                <span className="tabular-nums text-[var(--text-primary)]">
                  {outputWidth} × {outputHeight} px
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setExportOpen(false)} disabled={isExporting}>
                {t('common.cancel')}
              </Button>
              <Button variant="primary" onClick={() => void handleExportCopy()} disabled={isExporting}>
                <Download className="h-3.5 w-3.5" />
                {isExporting ? t('editor.exporting') : t('editor.chooseLocationExport')}
              </Button>
            </div>

            {/* Optional explicitly-confirmed overwrite original section */}
            {backendMode === 'tauri' &&
              (canOverwriteOriginal ? (
                <div className="rounded-[8px] border border-[rgba(239,68,68,0.28)] bg-[var(--danger-soft)] p-3 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--danger-text)]">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {t('editor.overwriteSectionTitle')}
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--danger-text)]">
                    {t('editor.overwriteWarning')}
                  </p>
                  <label className="flex items-start gap-2 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                    <input
                      id="confirm-overwrite-original"
                      name="confirmOverwrite"
                      type="checkbox"
                      checked={overwriteConfirm}
                      onChange={(e) => setOverwriteConfirm(e.target.checked)}
                      className="mt-0.5 accent-[#ef4444]"
                    />
                    <span>{t('editor.overwriteConfirmLabel', { filename: item.filename })}</span>
                  </label>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={!overwriteConfirm || isExporting}
                    onClick={() => void handleOverwriteOriginal()}
                    className="w-full"
                  >
                    {t('editor.overwriteButton')}
                  </Button>
                </div>
              ) : (
                <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {t('editor.overwriteUnsupported', { ext: item.ext.toUpperCase() })}
                </div>
              ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
