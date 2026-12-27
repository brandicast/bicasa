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
import { useT } from '@/i18n'
import { localizePersonName } from '@/i18n/localizeBackend'
import { useBicasaStore } from '@/stores/useBicasaStore'

export function RenameMergeDialog() {
  const t = useT()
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
  const sourceDisplayName = localizePersonName(sourcePerson.name, sourcePerson.isUnnamed, t)
  const targetDisplayName = localizePersonName(targetPerson.name, targetPerson.isUnnamed, t)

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
            <span>{t('renameMerge.title')}</span>
          </DialogTitle>
          <DialogDescription>
            {t('renameMerge.desc', {
              name: pending.proposedName,
              count: targetCount.toLocaleString(),
            })}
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
                    alt={sourceDisplayName}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                    <ScanFace className="h-6 w-6" />
                  </div>
                )}
              </div>
              <div className="max-w-full truncate text-[12px] font-medium text-[var(--text-primary)]">
                {sourceDisplayName}
              </div>
              <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                {t(sourceCount === 1 ? 'people.photoCountOne' : 'people.photoCount', {
                  count: sourceCount.toLocaleString(),
                })}
              </div>
            </div>

            <ArrowRight className="h-5 w-5 shrink-0 text-[var(--accent-text)]" />

            <div className="flex min-w-0 flex-1 flex-col items-center text-center">
              <div className="mb-2 h-16 w-16 overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-2 ring-[var(--accent)]/60">
                {targetPerson.coverAvatarUrl ? (
                  <img
                    src={targetPerson.coverAvatarUrl}
                    alt={targetDisplayName}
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
                  {targetDisplayName}
                </span>
                {targetPerson.isHidden && (
                  <span className="shrink-0 rounded bg-[var(--bg-chip)] px-1 py-0.5 text-[9px] text-[var(--text-muted)]">
                    {t('renameMerge.hiddenBadge')}
                  </span>
                )}
              </div>
              <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                {t(targetCount === 1 ? 'people.photoCountOne' : 'people.photoCount', {
                  count: targetCount.toLocaleString(),
                })}
              </div>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {t('renameMerge.note', { name: targetDisplayName })}
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={clearPendingRenameMerge}>
              {t('common.cancel')}
            </Button>
            <Button variant="default" size="sm" onClick={keepPendingRenameDuplicate}>
              {t('renameMerge.keepSeparate')}
            </Button>
            <Button variant="primary" size="sm" onClick={confirmPendingRenameMerge}>
              {t('renameMerge.confirmMerge')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
