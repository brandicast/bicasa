import { useMemo, useState } from 'react'
import { Check, Eye, EyeOff, Merge, Pencil, ScanFace, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { useBicasaStore } from '@/stores/useBicasaStore'

export function PeopleView() {
  const backendMode = useBicasaStore((s) => s.backendMode)
  const persons = useBicasaStore((s) => s.persons)
  const mediaItems = useBicasaStore((s) => s.mediaItems)
  const showHiddenPersons = useBicasaStore((s) => s.showHiddenPersons)
  const setShowHiddenPersons = useBicasaStore((s) => s.setShowHiddenPersons)
  const aiModels = useBicasaStore((s) => s.aiModels)
  const faceScanCounts = useBicasaStore((s) => s.faceScanCounts)
  const faceScanProgress = useBicasaStore((s) => s.faceScanProgress)
  const startFaceScan = useBicasaStore((s) => s.startFaceScan)
  const openSettings = useBicasaStore((s) => s.openSettings)
  const navigateToPersonDetail = useBicasaStore((s) => s.navigateToPersonDetail)
  const renamePerson = useBicasaStore((s) => s.renamePerson)
  const mergePersons = useBicasaStore((s) => s.mergePersons)
  const toggleHidePerson = useBicasaStore((s) => s.toggleHidePerson)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null)
  const [mergeTargetId, setMergeTargetId] = useState<string>('')

  const photoCountByPerson = useMemo(() => {
    const map = new Map<string, number>()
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
  }, [mediaItems])

  const hiddenCount = persons.filter((p) => p.isHidden).length
  const visiblePersons = showHiddenPersons ? persons : persons.filter((p) => !p.isHidden)
  const mergeSource = mergeSourceId ? persons.find((p) => p.id === mergeSourceId) ?? null : null
  const mergeCandidates = persons.filter((p) => p.id !== mergeSourceId)

  const activeModel = aiModels.find((m) => m.active) ?? null
  const scannedImages = faceScanCounts?.scannedImages ?? 0
  const pendingImages = faceScanCounts?.pendingImages ?? 0
  const totalFaces = faceScanCounts?.totalFaces ?? 0

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-[var(--bg-canvas)] px-6 py-5">
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
            人物 (Faces-book)
          </h1>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
            {backendMode === 'tauri'
              ? '透過本機 AI 辨識照片中的人臉，支援跨資料夾管理與檢視。'
              : '模擬人臉分群介面。點擊頭像查看跨資料夾照片，亦可重新命名、合併或隱藏群組。'}
          </p>
        </div>

        {hiddenCount > 0 && (
          <Button
            variant="default"
            size="sm"
            onClick={() => setShowHiddenPersons(!showHiddenPersons)}
          >
            {showHiddenPersons ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {showHiddenPersons ? '隱藏已封存人物' : `顯示已隱藏人物 (${hiddenCount})`}
          </Button>
        )}
      </div>

      {visiblePersons.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-sidebar)]/40 px-6 py-16 text-center">
          {!activeModel ? (
            <>
              <div className="text-[14px] font-medium text-[var(--text-primary)]">
                尚未下載人臉辨識模型
              </div>
              <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
                請先下載並啟用人臉辨識模型（提供高精度與輕量兩種選擇），即可開始偵測照片中的人臉並顯示偵測框。
              </p>
              {backendMode === 'tauri' && (
                <Button
                  variant="primary"
                  size="sm"
                  className="mt-4"
                  onClick={() => openSettings('ai')}
                >
                  <Settings className="h-3.5 w-3.5" />
                  前往下載人臉模型
                </Button>
              )}
            </>
          ) : scannedImages === 0 ? (
            <>
              <div className="text-[14px] font-medium text-[var(--text-primary)]">
                模型已就緒，尚未執行人臉掃描
              </div>
              <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
                你可以點擊下方按鈕掃描全部已索引圖片、前往「設定 → AI 與硬體」，或在
                <strong className="font-medium text-[var(--text-secondary)]">
                  左側資料夾樹對任意資料夾按右鍵 → 掃描此資料夾人臉
                </strong>
                開始掃描。
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={Boolean(faceScanProgress)}
                  onClick={() => void startFaceScan('all')}
                >
                  <ScanFace className="h-3.5 w-3.5" />
                  {faceScanProgress
                    ? `掃描中（${faceScanProgress.processed}/${faceScanProgress.total}）`
                    : '掃描全部已索引圖片'}
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => openSettings('ai')}
                >
                  前往 AI 與硬體設定
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="tabular-nums text-[14px] font-medium text-[var(--text-primary)]">
                已掃描 {scannedImages.toLocaleString()} 張圖片，共偵測到 {totalFaces.toLocaleString()} 張人臉
              </div>
              <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
                開啟已掃描的照片並按{' '}
                <kbd className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-sans text-[11px] font-medium text-[var(--text-primary)]">
                  O
                </kbd>{' '}
                可檢視偵測框，人物自動分群功能即將開放。
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {pendingImages > 0 && !faceScanProgress && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void startFaceScan('all')}
                  >
                    <ScanFace className="h-3.5 w-3.5" />
                    繼續掃描剩餘圖片 ({pendingImages.toLocaleString()})
                  </Button>
                )}
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => openSettings('ai')}
                >
                  管理 AI 掃描設定
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
      /* Circular Portrait Grid */
      <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {visiblePersons.map((person) => {
          const count = photoCountByPerson.get(person.id) ?? 0
          const isEditing = editingId === person.id

          return (
            <div
              key={person.id}
              className={cn(
                'group relative flex flex-col items-center rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/70 p-4 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]/80',
                person.isHidden && 'opacity-55',
              )}
            >
              {/* Quick hover actions */}
              <div className="absolute right-2 top-2 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(person.id)
                    setNameDraft(person.isUnnamed ? '' : person.name)
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer"
                  title="重新命名"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMergeSourceId(person.id)
                    setMergeTargetId(persons.find((p) => p.id !== person.id)?.id ?? '')
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer"
                  title="合併人物"
                >
                  <Merge className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => toggleHidePerson(person.id)}
                  className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-chip)] hover:text-[var(--text-primary)] cursor-pointer"
                  title={person.isHidden ? '取消隱藏' : '隱藏人物'}
                >
                  {person.isHidden ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                </button>
              </div>

              <button
                type="button"
                onClick={() => navigateToPersonDetail(person.id)}
                className="relative mb-3 h-24 w-24 overflow-hidden rounded-full ring-2 ring-[var(--border-subtle)] transition-transform duration-150 group-hover:scale-[1.03] group-hover:ring-[var(--accent)]/60 cursor-pointer"
              >
                <img
                  src={person.coverAvatarUrl}
                  alt={person.name}
                  className="h-full w-full object-cover"
                />
              </button>

              {isEditing ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    renamePerson(person.id, nameDraft)
                    setEditingId(null)
                  }}
                  className="flex w-full items-center gap-1"
                >
                  <input
                    id={`person-rename-${person.id}`}
                    name="personName"
                    autoFocus
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    placeholder="輸入姓名"
                    className="h-7 min-w-0 flex-1 rounded-[5px] bg-[var(--bg-canvas)] px-2 text-center text-[12px] text-[var(--text-primary)] ring-1 ring-[var(--accent)] outline-none"
                  />
                  <button
                    type="submit"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] text-white cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => navigateToPersonDetail(person.id)}
                  className={cn(
                    'max-w-full truncate text-[13px] font-medium cursor-pointer',
                    person.isUnnamed ? 'text-[var(--text-secondary)] italic' : 'text-[var(--text-primary)]',
                  )}
                >
                  {person.name}
                </button>
              )}

              <span className="mt-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">
                {count} 張照片
              </span>
            </div>
          )
        })}
      </div>
      )}

      {/* Merge Person Dialog */}
      <Dialog open={Boolean(mergeSource)} onOpenChange={(o) => !o && setMergeSourceId(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>合併人物群組</DialogTitle>
            <DialogDescription>
              將「{mergeSource?.name}」所有偵測到的人臉歸併至另一位人物。
            </DialogDescription>
          </DialogHeader>
          <div className="px-5 pb-5 space-y-3">
            <div className="max-h-60 overflow-y-auto space-y-1.5">
              {mergeCandidates.map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  onClick={() => setMergeTargetId(cand.id)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-[8px] border p-2 text-left transition-colors cursor-pointer',
                    mergeTargetId === cand.id
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)]',
                  )}
                >
                  <img
                    src={cand.coverAvatarUrl}
                    alt={cand.name}
                    className="h-9 w-9 rounded-full object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {cand.name}
                    </div>
                    <div className="tabular-nums text-[11px] text-[var(--text-muted)]">
                      {photoCountByPerson.get(cand.id) ?? 0} 張照片
                    </div>
                  </div>
                </button>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setMergeSourceId(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={!mergeSourceId || !mergeTargetId}
                onClick={() => {
                  if (mergeSourceId && mergeTargetId) {
                    mergePersons(mergeSourceId, mergeTargetId)
                  }
                  setMergeSourceId(null)
                }}
              >
                確認合併
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
