import { useState } from 'react'
import { FolderOutput, FolderPlus, Images, Pencil, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useT } from '@/i18n'
import { backend } from '@/lib/backend'
import { useBicasaStore } from '@/stores/useBicasaStore'
import type { Album } from '@/types/bicasa'

export function AlbumsView() {
  const t = useT()
  const backendMode = useBicasaStore((s) => s.backendMode)
  const albums = useBicasaStore((s) => s.albums)
  const albumMediaIdsMap = useBicasaStore((s) => s.albumMediaIdsMap)
  const navigateToAlbumDetail = useBicasaStore((s) => s.navigateToAlbumDetail)
  const createAlbum = useBicasaStore((s) => s.createAlbum)
  const renameAlbum = useBicasaStore((s) => s.renameAlbum)
  const deleteAlbum = useBicasaStore((s) => s.deleteAlbum)
  const openBatchExport = useBicasaStore((s) => s.openBatchExport)
  const pushToast = useBicasaStore((s) => s.pushToast)

  const [createOpen, setCreateOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [renamingAlbum, setRenamingAlbum] = useState<Album | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [deletingAlbum, setDeletingAlbum] = useState<Album | null>(null)
  const [busy, setBusy] = useState(false)

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!nameDraft.trim() || busy) return
    setBusy(true)
    const created = await createAlbum(nameDraft)
    setBusy(false)
    if (created) {
      setNameDraft('')
      setCreateOpen(false)
    }
  }

  const handleRename = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!renamingAlbum || !renameDraft.trim() || busy) return
    setBusy(true)
    const updated = await renameAlbum(renamingAlbum.id, renameDraft)
    setBusy(false)
    if (updated) {
      setRenamingAlbum(null)
    }
  }

  const handleDelete = async () => {
    if (!deletingAlbum || busy) return
    setBusy(true)
    await deleteAlbum(deletingAlbum.id)
    setBusy(false)
    setDeletingAlbum(null)
  }

  const handleExportAlbum = async (album: Album) => {
    if (backendMode === 'tauri') {
      try {
        const items = await backend.listAlbumMedia(Number(album.id), 'date-desc', 20000, 0)
        const ids = items.map((m) => String(m.id))
        if (ids.length === 0) {
          pushToast(t('albums.detailEmptyTitle'), 'info')
          return
        }
        openBatchExport(album.name, ids)
      } catch {
        pushToast(t('common.unknownError'), 'error')
      }
      return
    }
    const ids = albumMediaIdsMap[album.id] ?? []
    if (ids.length === 0) {
      pushToast(t('albums.detailEmptyTitle'), 'info')
      return
    }
    openBatchExport(album.name, ids)
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="flex-1 overflow-y-auto px-6 py-5 pb-20">
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
              {t('albums.title')}
            </h1>
            <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
              {t('albums.subtitle')}
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setNameDraft('')
              setCreateOpen(true)
            }}
          >
            <FolderPlus className="h-3.5 w-3.5" />
            {t('albums.createBtn')}
          </Button>
        </div>

        {albums.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-sidebar)]/40 px-6 py-20 text-center">
            <Images className="mb-3 h-7 w-7 text-[var(--text-muted)]" />
            <div className="text-[14px] font-medium text-[var(--text-primary)]">
              {t('albums.emptyTitle')}
            </div>
            <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
              {t('albums.emptyDesc')}
            </p>
            <Button
              variant="primary"
              size="sm"
              className="mt-4"
              onClick={() => {
                setNameDraft('')
                setCreateOpen(true)
              }}
            >
              <FolderPlus className="h-3.5 w-3.5" />
              {t('albums.createBtn')}
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {albums.map((album) => (
              <div
                key={album.id}
                onClick={() => navigateToAlbumDetail(album.id)}
                className="group relative flex flex-col overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)] cursor-pointer"
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-[var(--bg-tile-placeholder)]">
                  {album.coverThumbUrl ? (
                    <img
                      src={album.coverThumbUrl}
                      alt={album.name}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                      <Images className="h-8 w-8 opacity-50" />
                    </div>
                  )}

                  {/* Quick hover actions */}
                  <div className="absolute right-2 top-2 z-10 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setRenameDraft(album.name)
                        setRenamingAlbum(album)
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm hover:bg-black/80 cursor-pointer"
                      title={t('albums.renameBtn')}
                      aria-label={t('albums.renameBtn')}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleExportAlbum(album)
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm hover:bg-black/80 cursor-pointer"
                      title={t('albums.exportBtn')}
                      aria-label={t('albums.exportBtn')}
                    >
                      <FolderOutput className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setDeletingAlbum(album)
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm hover:bg-[var(--danger)] cursor-pointer"
                      title={t('albums.deleteBtn')}
                      aria-label={t('albums.deleteBtn')}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-col px-3.5 py-2.5">
                  <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                    {album.name}
                  </div>
                  <div className="mt-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">
                    {t('albums.itemCount', { count: album.itemCount.toLocaleString() })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Album Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-sm" onCloseAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{t('albums.createTitle')}</DialogTitle>
            <DialogDescription>{t('albums.createDesc')}</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleCreate(e)} className="space-y-4 px-5 pb-5">
            <div>
              <label
                htmlFor="create-album-name"
                className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]"
              >
                {t('albums.nameLabel')}
              </label>
              <input
                id="create-album-name"
                autoFocus
                maxLength={120}
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder={t('albums.namePlaceholder')}
                className="h-9 w-full rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setCreateOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={!nameDraft.trim() || busy}>
                {t('albums.createBtn')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename Album Dialog */}
      <Dialog
        open={Boolean(renamingAlbum)}
        onOpenChange={(open) => {
          if (!open) setRenamingAlbum(null)
        }}
      >
        <DialogContent className="max-w-sm" onCloseAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{t('albums.renameTitle')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={(e) => void handleRename(e)} className="space-y-4 px-5 pb-5">
            <input
              autoFocus
              maxLength={120}
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              className="h-9 w-full rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRenamingAlbum(null)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={!renameDraft.trim() || busy}
              >
                {t('albums.renameBtn')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Album Confirmation Dialog */}
      <Dialog
        open={Boolean(deletingAlbum)}
        onOpenChange={(open) => {
          if (!open && !busy) setDeletingAlbum(null)
        }}
      >
        <DialogContent className="max-w-md" onCloseAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>
              {deletingAlbum
                ? t('albums.deleteTitle', { name: deletingAlbum.name })
                : t('albums.deleteBtn')}
            </DialogTitle>
            <DialogDescription>{t('albums.deleteDesc')}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 px-5 pb-5">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDeletingAlbum(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void handleDelete()}>
              {t('albums.deleteConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
