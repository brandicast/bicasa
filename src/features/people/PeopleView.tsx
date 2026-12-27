import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Eye,
  EyeOff,
  Merge,
  Pencil,
  ScanFace,
  Settings,
  Users,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { backend } from '@/lib/backend'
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
  const selectedPersonIds = useBicasaStore((s) => s.selectedPersonIds)
  const personFilterMode = useBicasaStore((s) => s.personFilterMode)

  const startFaceScan = useBicasaStore((s) => s.startFaceScan)
  const openSettings = useBicasaStore((s) => s.openSettings)
  const ensurePersonsClustered = useBicasaStore((s) => s.ensurePersonsClustered)
  const savedPeopleScrollOffset = useBicasaStore((s) => s.savedPeopleScrollOffset)
  const setSavedPeopleScrollOffset = useBicasaStore((s) => s.setSavedPeopleScrollOffset)
  const navigateToPersonDetail = useBicasaStore((s) => s.navigateToPersonDetail)
  const navigateToPeopleFilter = useBicasaStore((s) => s.navigateToPeopleFilter)
  const toggleSelectPersonId = useBicasaStore((s) => s.toggleSelectPersonId)
  const clearSelectedPersonIds = useBicasaStore((s) => s.clearSelectedPersonIds)
  const setPersonFilterMode = useBicasaStore((s) => s.setPersonFilterMode)
  const renamePerson = useBicasaStore((s) => s.renamePerson)
  const mergePersons = useBicasaStore((s) => s.mergePersons)
  const toggleHidePerson = useBicasaStore((s) => s.toggleHidePerson)

  const scrollRef = useRef<HTMLDivElement>(null)
  const lastScrollTopRef = useRef(savedPeopleScrollOffset)
  const hasRestoredScrollRef = useRef(false)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null)
  const [mergeTargetId, setMergeTargetId] = useState<string>('')
  const [multiSelectMode, setMultiSelectMode] = useState(false)
  const [matchCount, setMatchCount] = useState<number>(0)
  const [isCounting, setIsCounting] = useState(false)

  // Seamlessly cluster any Phase 3A unassigned faces upon entering People view (no rescan needed)
  useEffect(() => {
    if (backendMode === 'tauri') {
      void ensurePersonsClustered()
    }
  }, [backendMode, ensurePersonsClustered])

  const photoCountByPerson = useMemo(() => {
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

  // Live count for multi-person AND/OR filter bar
  useEffect(() => {
    if (selectedPersonIds.length === 0) {
      setMatchCount(0)
      return
    }
    if (backendMode === 'tauri') {
      let active = true
      setIsCounting(true)
      const numericIds = selectedPersonIds.map(Number).filter((n) => !Number.isNaN(n))
      void backend
        .countMediaByPersons(numericIds, personFilterMode)
        .then((cnt) => {
          if (active) setMatchCount(cnt)
        })
        .catch(() => {
          if (active) setMatchCount(0)
        })
        .finally(() => {
          if (active) setIsCounting(false)
        })
      return () => {
        active = false
      }
    }
    const cnt = mediaItems.filter((m) => {
      const present = new Set(m.faces.map((f) => f.personId).filter(Boolean))
      return personFilterMode === 'and'
        ? selectedPersonIds.every((pid) => present.has(pid))
        : selectedPersonIds.some((pid) => present.has(pid))
    }).length
    setMatchCount(cnt)
  }, [backendMode, selectedPersonIds, personFilterMode, mediaItems])

  const hiddenCount = persons.filter((p) => p.isHidden).length
  const visiblePersons = showHiddenPersons ? persons : persons.filter((p) => !p.isHidden)
  const mergeSource = mergeSourceId ? persons.find((p) => p.id === mergeSourceId) ?? null : null
  const mergeCandidates = persons.filter((p) => p.id !== mergeSourceId)
  const selectedPersons = selectedPersonIds
    .map((id) => persons.find((p) => p.id === id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p))

  const activeModel = aiModels.find((m) => m.active) ?? null
  const scannedImages = faceScanCounts?.scannedImages ?? 0
  const pendingImages = faceScanCounts?.pendingImages ?? 0
  const totalFaces = faceScanCounts?.totalFaces ?? 0
  const isSelecting = multiSelectMode || selectedPersonIds.length > 0

  // Restore scroll position once per mount when persons list is rendered
  useLayoutEffect(() => {
    if (hasRestoredScrollRef.current) return
    if (visiblePersons.length === 0) return
    const el = scrollRef.current
    if (!el) return
    hasRestoredScrollRef.current = true
    if (savedPeopleScrollOffset > 0) {
      el.scrollTop = savedPeopleScrollOffset
      lastScrollTopRef.current = savedPeopleScrollOffset
    }
  }, [visiblePersons.length, savedPeopleScrollOffset])

  // Persist last scroll offset on unmount (when navigating to detail/filter)
  useEffect(() => {
    return () => {
      setSavedPeopleScrollOffset(lastScrollTopRef.current)
    }
  }, [setSavedPeopleScrollOffset])

  const openPersonDetail = (personId: string) => {
    if (scrollRef.current) {
      lastScrollTopRef.current = scrollRef.current.scrollTop
      setSavedPeopleScrollOffset(scrollRef.current.scrollTop)
    }
    navigateToPersonDetail(personId)
  }

  const openPeopleFilter = () => {
    if (scrollRef.current) {
      lastScrollTopRef.current = scrollRef.current.scrollTop
      setSavedPeopleScrollOffset(scrollRef.current.scrollTop)
    }
    navigateToPeopleFilter(selectedPersonIds, personFilterMode)
  }

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div
        ref={scrollRef}
        onScroll={(e) => {
          lastScrollTopRef.current = e.currentTarget.scrollTop
        }}
        className="flex-1 overflow-y-auto px-6 py-5 pb-24"
      >
        {/* Header */}
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
              人物
            </h1>
            <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
              {backendMode === 'tauri'
                ? '本機純 Rust 人臉分群。點擊頭像瀏覽個人相簿，勾選多位人物即可篩選合照 (AND) 或聯集 (OR)。'
                : '點擊頭像查看跨資料夾照片，亦可勾選多位人物體驗 AND / OR 篩選。'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {visiblePersons.length >= 2 && (
              <Button
                variant={isSelecting ? 'primary' : 'default'}
                size="sm"
                onClick={() => {
                  if (isSelecting) {
                    setMultiSelectMode(false)
                    clearSelectedPersonIds()
                  } else {
                    setMultiSelectMode(true)
                  }
                }}
              >
                <Users className="h-3.5 w-3.5" />
                {isSelecting ? '結束多選' : '多選合照篩選'}
              </Button>
            )}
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
        </div>

        {/* Inline Multi-Select Filter Bar (appears whenever >= 1 person is selected) */}
        {selectedPersons.length > 0 && (
          <div className="mb-5 flex flex-wrap items-center gap-3 rounded-[12px] border border-[var(--accent)]/40 bg-[var(--bg-sidebar)]/95 px-4 py-2.5 shadow-lg backdrop-blur-md">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {selectedPersons.map((p) => (
                <span
                  key={p.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] py-0.5 pl-1 pr-2 text-[12px] font-medium text-[var(--text-primary)]"
                >
                  {p.coverAvatarUrl ? (
                    <img
                      src={p.coverAvatarUrl}
                      alt={p.name}
                      className="h-5 w-5 rounded-full object-cover"
                    />
                  ) : (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-canvas)] text-[10px] text-[var(--text-muted)]">
                      人
                    </span>
                  )}
                  <span className="max-w-[110px] truncate">{p.name}</span>
                  <button
                    type="button"
                    onClick={() => toggleSelectPersonId(p.id)}
                    className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    aria-label={`移除 ${p.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>

            {selectedPersons.length >= 2 && (
              <div className="flex shrink-0 items-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
                <button
                  type="button"
                  onClick={() => setPersonFilterMode('and')}
                  className={cn(
                    'rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    personFilterMode === 'and'
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  交集 (AND · 合照)
                </button>
                <button
                  type="button"
                  onClick={() => setPersonFilterMode('or')}
                  className={cn(
                    'rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                    personFilterMode === 'or'
                      ? 'bg-[var(--accent)] text-white'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                  )}
                >
                  聯集 (OR · 任一人)
                </button>
              </div>
            )}

            <div className="flex shrink-0 items-center gap-2">
              <span className="tabular-nums text-[12px] font-medium text-[var(--text-secondary)]">
                {isCounting ? '計算中…' : `符合 ${matchCount.toLocaleString()} 張`}
              </span>
              <Button
                variant="primary"
                size="sm"
                onClick={openPeopleFilter}
              >
                檢視照片
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  clearSelectedPersonIds()
                  setMultiSelectMode(false)
                }}
              >
                清除選取
              </Button>
            </div>
          </div>
        )}

        {visiblePersons.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-sidebar)]/40 px-6 py-16 text-center">
            {!activeModel ? (
              <>
                <div className="text-[14px] font-medium text-[var(--text-primary)]">
                  尚未下載人臉辨識模型
                </div>
                <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
                  請先下載並啟用人臉辨識模型（提供高精度與輕量兩種選擇），即可開始偵測並自動分群照片中的人物。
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
                  {totalFaces > 0
                    ? '點擊下方按鈕即可立即執行純 Rust 人臉自動分群（無須重新掃描圖片）。'
                    : '目前沒有可顯示的人物群組（可能皆已隱藏或尚未偵測到人臉）。'}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  {totalFaces > 0 && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void ensurePersonsClustered()}
                    >
                      <ScanFace className="h-3.5 w-3.5" />
                      立即自動分群
                    </Button>
                  )}
                  {pendingImages > 0 && !faceScanProgress && (
                    <Button
                      variant="default"
                      size="sm"
                      onClick={() => void startFaceScan('all')}
                    >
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
              const isChecked = selectedPersonIds.includes(person.id)

              return (
                <div
                  key={person.id}
                  className={cn(
                    'group relative flex flex-col items-center rounded-[12px] border p-4 transition-colors',
                    isChecked
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/70 hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]/80',
                    person.isHidden && 'opacity-55',
                  )}
                >
                  {/* Multi-select checkbox (top-left) */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleSelectPersonId(person.id)
                    }}
                    className={cn(
                      'absolute left-2.5 top-2.5 z-10 flex h-5 w-5 items-center justify-center rounded-[5px] border transition-opacity cursor-pointer',
                      isChecked
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white opacity-100'
                        : isSelecting
                          ? 'border-[var(--border-strong)] bg-[var(--bg-canvas)]/80 text-transparent opacity-100 hover:border-[var(--accent)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]/80 text-transparent opacity-0 group-hover:opacity-100 hover:border-[var(--accent)]',
                    )}
                    title={isChecked ? '取消選取' : '勾選以進行多人臉篩選'}
                    aria-label={isChecked ? `取消選取 ${person.name}` : `選取 ${person.name}`}
                  >
                    <Check className="h-3 w-3" />
                  </button>

                  {/* Quick hover actions (top-right) */}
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
                    onClick={() => {
                      if (isSelecting) {
                        toggleSelectPersonId(person.id)
                      } else {
                        openPersonDetail(person.id)
                      }
                    }}
                    className={cn(
                      'relative mb-3 h-24 w-24 overflow-hidden rounded-full bg-[var(--bg-canvas)] ring-2 transition-transform duration-150 group-hover:scale-[1.03] cursor-pointer',
                      isChecked
                        ? 'ring-[var(--accent)]'
                        : 'ring-[var(--border-subtle)] group-hover:ring-[var(--accent)]/60',
                    )}
                  >
                    {person.coverAvatarUrl ? (
                      <img
                        src={person.coverAvatarUrl}
                        alt={person.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                        <ScanFace className="h-8 w-8" />
                      </div>
                    )}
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
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.preventDefault()
                            e.stopPropagation()
                            setEditingId(null)
                          }
                        }}
                        placeholder="輸入姓名（留空恢復未命名）"
                        className="h-7 min-w-0 flex-1 rounded-[5px] bg-[var(--bg-canvas)] px-2 text-center text-[12px] text-[var(--text-primary)] ring-1 ring-[var(--accent)] outline-none"
                      />
                      <button
                        type="submit"
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[5px] bg-[var(--accent)] text-white cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    </form>
                  ) : person.isUnnamed ? (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(person.id)
                        setNameDraft('')
                      }}
                      title="點擊直接命名"
                      className="group/name inline-flex max-w-full items-center gap-1 rounded px-1 text-[13px] font-medium italic text-[var(--text-secondary)] decoration-[var(--border-strong)] decoration-dashed underline-offset-4 hover:text-[var(--text-primary)] hover:underline cursor-text"
                    >
                      <span className="truncate">{person.name}</span>
                      <Pencil className="h-2.5 w-2.5 shrink-0 opacity-0 transition-opacity group-hover/name:opacity-80" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => openPersonDetail(person.id)}
                      className="max-w-full truncate text-[13px] font-medium text-[var(--text-primary)] cursor-pointer"
                    >
                      {person.name}
                    </button>
                  )}

                  <span className="mt-0.5 tabular-nums text-[11px] text-[var(--text-muted)]">
                    {count.toLocaleString()} 張照片
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Merge Person Dialog */}
      <Dialog open={Boolean(mergeSource)} onOpenChange={(o) => !o && setMergeSourceId(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>合併人物群組</DialogTitle>
            <DialogDescription>
              將「{mergeSource?.name}」所有偵測到的人臉歸併至另一位人物（會標記為手動確認並受保護）。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 px-5 pb-5">
            <div className="max-h-60 space-y-1.5 overflow-y-auto">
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
                  {cand.coverAvatarUrl ? (
                    <img
                      src={cand.coverAvatarUrl}
                      alt={cand.name}
                      className="h-9 w-9 rounded-full object-cover"
                    />
                  ) : (
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--bg-canvas)] text-[10px] text-[var(--text-muted)]">
                      人
                    </div>
                  )}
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
