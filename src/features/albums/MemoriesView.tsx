import { RefreshCw, Settings, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useT } from '@/i18n'
import { localizeMemoryTitle } from '@/i18n/localizeBackend'
import { useBicasaStore } from '@/stores/useBicasaStore'

export function MemoriesView() {
  const t = useT()
  const memoriesOverview = useBicasaStore((s) => s.memoriesOverview)
  const memoriesCoverUrls = useBicasaStore((s) => s.memoriesCoverUrls)
  const navigateToMemoryDetail = useBicasaStore((s) => s.navigateToMemoryDetail)
  const shuffleMemories = useBicasaStore((s) => s.shuffleMemories)
  const openSettings = useBicasaStore((s) => s.openSettings)

  const cards = (memoriesOverview?.cards ?? []).filter(
    (c) => c.itemCount > 0 && c.mediaIds.length > 0,
  )
  const hasAnyShuffle = cards.some((c) => c.canShuffle)

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="flex-1 overflow-y-auto px-6 py-5 pb-20">
        {/* Header */}
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4.5 w-4.5 text-[var(--accent)]" />
              <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
                {t('memories.title')}
              </h1>
            </div>
            <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
              {t('memories.subtitle')}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {hasAnyShuffle && (
              <Button variant="default" size="sm" onClick={() => void shuffleMemories()}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t('memories.shuffleAll')}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => openSettings('general')}>
              <Settings className="h-3.5 w-3.5" />
              {t('memories.settingsBtn')}
            </Button>
          </div>
        </div>

        {cards.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-sidebar)]/40 px-6 py-20 text-center">
            <Sparkles className="mb-3 h-7 w-7 text-[var(--text-muted)]" />
            <div className="text-[14px] font-medium text-[var(--text-primary)]">
              {t('memories.emptyTitle')}
            </div>
            <p className="mt-1.5 max-w-md text-[12px] leading-relaxed text-[var(--text-muted)]">
              {t('memories.emptyDesc')}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map((card) => {
              const title = localizeMemoryTitle(card, t)
              const coverUrl = card.coverThumbUrl ?? memoriesCoverUrls[card.coverMediaId] ?? null
              const subtitleParts: string[] = [
                t('memories.itemCount', { count: card.itemCount.toLocaleString() }),
              ]
              if (card.slot === 'on_this_day' && card.spanYears && card.spanYears > 0) {
                subtitleParts.push(t('memories.spanYears', { years: card.spanYears }))
              } else if (card.year) {
                subtitleParts.push(t('memories.yearHint', { year: card.year }))
              }

              return (
                <article
                  key={card.id}
                  onClick={() => navigateToMemoryDetail(card.id)}
                  className="group relative flex flex-col overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] transition-all duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)] cursor-pointer"
                >
                  <div className="relative aspect-[16/10] w-full overflow-hidden bg-[var(--bg-tile-placeholder)]">
                    {coverUrl ? (
                      <img
                        src={coverUrl}
                        alt={title}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                        <Sparkles className="h-8 w-8 opacity-60" />
                      </div>
                    )}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/70 via-black/25 to-transparent" />
                    {card.slot === 'year_in_review' && (
                      <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/55 px-2 py-0.5 text-[10px] font-medium text-white/95 backdrop-blur-sm">
                        <Sparkles className="h-3 w-3 text-[#fbbf24]" />
                        <span>{t('memories.seasonalBadge')}</span>
                      </div>
                    )}
                    <div className="absolute inset-x-3 bottom-2.5 flex items-end justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="truncate text-[15px] font-semibold text-white drop-shadow-sm">
                          {title}
                        </h2>
                        <div className="tabular-nums text-[11px] text-white/85">
                          {subtitleParts.join(' · ')}
                        </div>
                      </div>
                    </div>
                    {card.canShuffle && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          void shuffleMemories()
                        }}
                        className="absolute right-2.5 top-2.5 z-10 inline-flex h-7 items-center gap-1 rounded-full border border-white/20 bg-black/55 px-2.5 text-[11px] font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/75 cursor-pointer"
                        title={t('memories.shuffleOne')}
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>{t('memories.shuffleOne')}</span>
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
