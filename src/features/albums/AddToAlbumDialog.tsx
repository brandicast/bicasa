import { useEffect, useState } from 'react'
import { Check, FolderPlus, Images } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'

export function AddToAlbumDialog() {
  const t = useT()
  const targetMediaIds = useBicasaStore((s) => s.addToAlbumDialogMediaIds)
  const albums = useBicasaStore((s) => s.albums)
  const closeAddToAlbumDialog = useBicasaStore((s) => s.closeAddToAlbumDialog)
  const getMediaAlbumIds = useBicasaStore((s) => s.getMediaAlbumIds)
  const addMediaToAlbum = useBicasaStore((s) => s.addMediaToAlbum)
  const removeMediaFromAlbum = useBicasaStore((s) => s.removeMediaFromAlbum)
  const createAlbum = useBicasaStore((s) => s.createAlbum)

  const [memberIds, setMemberIds] = useState<Set<string>>(new Set())
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)

  const isOpen = Boolean(targetMediaIds && targetMediaIds.length > 0)
  const isSingle = targetMediaIds?.length === 1

  useEffect(() => {
    if (!targetMediaIds || targetMediaIds.length === 0) {
      setMemberIds(new Set())
      setNewName('')
      return
    }
    if (targetMediaIds.length === 1) {
      let active = true
      void getMediaAlbumIds(targetMediaIds[0]).then((ids) => {
        if (active) setMemberIds(new Set(ids))
      })
      return () => {
        active = false
      }
    }
    setMemberIds(new Set())
  }, [targetMediaIds, getMediaAlbumIds])

  const handleToggleAlbum = async (albumId: string) => {
    if (!targetMediaIds || busy) return
    setBusy(true)
    try {
      if (isSingle) {
        if (memberIds.has(albumId)) {
          await removeMediaFromAlbum(albumId, targetMediaIds)
          setMemberIds((prev) => {
            const next = new Set(prev)
            next.delete(albumId)
            return next
          })
        } else {
          await addMediaToAlbum(albumId, targetMediaIds)
          setMemberIds((prev) => {
            const next = new Set(prev)
            next.add(albumId)
            return next
          })
        }
      } else {
        await addMediaToAlbum(albumId, targetMediaIds)
        closeAddToAlbumDialog()
      }
    } finally {
      setBusy(false)
    }
  }

  const handleQuickCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!targetMediaIds || !newName.trim() || busy) return
    setBusy(true)
    try {
      const created = await createAlbum(newName, targetMediaIds)
      if (created) {
        setNewName('')
        setMemberIds((prev) => {
          const next = new Set(prev)
          next.add(created.id)
          return next
        })
        if (!isSingle) {
          closeAddToAlbumDialog()
        }
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) closeAddToAlbumDialog()
      }}
    >
      <DialogContent className="max-w-md" onCloseAutoFocus={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4 text-[var(--accent-text)]" />
            <span>{t('addToAlbum.title')}</span>
          </DialogTitle>
          <DialogDescription>
            {isSingle
              ? t('addToAlbum.descSingle')
              : t('addToAlbum.descMulti', { count: targetMediaIds?.length ?? 0 })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-5 pb-5">
          {/* Quick Create */}
          <form onSubmit={(e) => void handleQuickCreate(e)} className="flex gap-2">
            <input
              maxLength={120}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={t('addToAlbum.quickCreatePlaceholder')}
              className="h-8 min-w-0 flex-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
            <Button type="submit" variant="primary" size="sm" disabled={!newName.trim() || busy}>
              {t('addToAlbum.quickCreateBtn')}
            </Button>
          </form>

          {/* Existing Albums List */}
          {albums.length === 0 ? (
            <div className="rounded-[8px] border border-dashed border-[var(--border-strong)] px-4 py-6 text-center text-[12px] text-[var(--text-muted)]">
              {t('addToAlbum.noAlbums')}
            </div>
          ) : (
            <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
              {albums.map((album) => {
                const checked = isSingle && memberIds.has(album.id)
                return (
                  <button
                    key={album.id}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleToggleAlbum(album.id)}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-[8px] border px-2.5 py-2 text-left transition-colors cursor-pointer',
                      checked
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]',
                    )}
                  >
                    <div className="h-9 w-12 shrink-0 overflow-hidden rounded-[5px] bg-[var(--bg-canvas)]">
                      {album.coverThumbUrl ? (
                        <img
                          src={album.coverThumbUrl}
                          alt={album.name}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                          <Images className="h-4 w-4 opacity-50" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                        {album.name}
                      </div>
                      <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                        {t('albums.itemCount', { count: album.itemCount.toLocaleString() })}
                      </div>
                    </div>
                    {isSingle && (
                      <div
                        className={cn(
                          'flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
                          checked
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                            : 'border-[var(--border-strong)] text-transparent',
                        )}
                      >
                        <Check className="h-3 w-3" />
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          )}

          <div className="flex justify-end">
            <Button variant="ghost" size="sm" onClick={closeAddToAlbumDialog}>
              {t('common.done')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
