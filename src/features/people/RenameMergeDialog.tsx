import { useMemo } from 'react'
import { ArrowRight, Merge, ScanFace } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useBicasaStore } from '@/stores/useBicasaStore'

export function RenameMergeDialog() {
  const pending = useBicasaStore((s) => s.pendingRenameMerge)
  const persons = useBicasaStore((s) => s.persons)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const backendMode = useBicasaStore((s) => s.backendMode)
  const confirmPendingRenameMerge = useBicasaStore((s) => s.confirmPendingRenameMerge)
  const keepPendingRenameDuplicate = useBicasaStore((s) => s.keepPendingRenameDuplicate)
  const clearPendingRenameMerge = useBicasaStore((s) => s.clearPendingRenameMerge)

  const sourcePerson = pending
    ? persons.find((p) => p.id === pending.sourcePersonId) ?? null
    : null
  const targetPerson = pending
    ? persons.find((p) => p.id === pending.targetPersonId) ?? null
    : null

  const counts = useMemo(() => {
    const map = new Map<string, number>()
    if (backendMode === 'tauri') {
      for (const p of persons) {
        map.set(p.id, p.photoCount ?? 0)
      }
      return map
    }
    for (const item of mediaItems) {
      const uniqueIds = new Set(
        item.faces
          .map((f) => f.personId)
          .filter((pid): pid is string => pid !== null),
      )
      for (const pid of uniqueIds) {
        map.set(pid, (map.get(pid) ?? 0) + 1)
      }
    }
    return map
  }, [backendMode, persons, mediaItems])

  if (!pending || !sourcePerson || !targetPerson) {
    return null
  }

  const sourceCount = counts.get(sourcePerson.id) ?? 0
  const targetCount = counts.get(targetPerson.id) ?? 0

  return (
    <Dialog
      open={Boolean(pending)}
      onOpenChange={(open) => {
        if (!open) clearPendingRenameMerge()
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Merge className="h-4 w-4 text-[var(--accent-text)]" />
            <span>發現同名人物</span>
          </DialogTitle>
          <DialogDescription>
            已有另一位名為「{pending.proposedName}」的人物（
            <span className="tabular-nums">{targetCount.toLocaleString()}</span>{' '}
            張照片），是否要合併為同一位人物？
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-5 pb-5">
          {/* Two-person visual comparison */}
          <div className="flex items-center justify-center gap-4 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-4">
            <div className="flex min-w-0 flex-1 flex-col items-center text-center">
              <div className="mb-2 h-16 w-16 overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-2 ring-[var(--border-strong)]">
                {sourcePerson.coverAvatarUrl ? (
                  <img
                    src={sourcePerson.coverAvatarUrl}
                    alt={sourcePerson.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                    <ScanFace className="h-6 w-6" />
                  </div>
                )}
              </div>
              <div className="max-w-full truncate text-[12px] font-medium text-[var(--text-primary)]">
                {sourcePerson.name}
              </div>
              <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                {sourceCount.toLocaleString()} 張照片
              </div>
            </div>

            <ArrowRight className="h-5 w-5 shrink-0 text-[var(--accent-text)]" />

            <div className="flex min-w-0 flex-1 flex-col items-center text-center">
              <div className="mb-2 h-16 w-16 overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-2 ring-[var(--accent)]/60">
                {targetPerson.coverAvatarUrl ? (
                  <img
                    src={targetPerson.coverAvatarUrl}
                    alt={targetPerson.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                    <ScanFace className="h-6 w-6" />
                  </div>
                )}
              </div>
              <div className="flex max-w-full items-center justify-center gap-1">
                <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                  {targetPerson.name}
                </span>
                {targetPerson.isHidden && (
                  <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1 py-0.5 text-[9px] text-[var(--text-muted)]">
                    已隱藏
                  </span>
                )}
              </div>
              <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                {targetCount.toLocaleString()} 張照片
              </div>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            合併後將把左側所有非忽略人臉歸併至「{targetPerson.name}」，並標記為手動確認以免重新分群時拆散。
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={clearPendingRenameMerge}>
              取消
            </Button>
            <Button variant="default" size="sm" onClick={keepPendingRenameDuplicate}>
              仍保留為獨立人物
            </Button>
            <Button variant="primary" size="sm" onClick={confirmPendingRenameMerge}>
              確認合併
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
