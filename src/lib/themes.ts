import { t, type TranslateFn } from '@/i18n'

export type ThemeId = 'darkroom' | 'midnight' | 'warm-slate' | 'daylight'

export interface ThemeDefinition {
  id: ThemeId
  name: string
  subtitle: string
  appearance: 'dark' | 'light'
  swatches: {
    canvas: string
    sidebar: string
    surface: string
    accent: string
  }
  tokens: Record<string, string>
}

export const BICASA_THEMES: ThemeDefinition[] = [
  {
    id: 'darkroom',
    name: '中性',
    subtitle: '不偏色，適合判斷照片色調',
    appearance: 'dark',
    swatches: {
      canvas: '#111113',
      sidebar: '#18181b',
      surface: '#222227',
      accent: '#3b82f6',
    },
    tokens: {
      '--bg-canvas': '#111113',
      '--bg-sidebar': '#18181b',
      '--bg-toolbar': 'rgba(24, 24, 27, 0.78)',
      '--bg-surface': '#222227',
      '--bg-surface-hover': '#2a2a31',
      '--bg-elevated': '#1f1f24',
      '--bg-filmstrip': 'rgba(20, 20, 23, 0.95)',
      '--bg-tile-placeholder': '#1a1a1f',
      '--bg-track': 'rgba(255, 255, 255, 0.15)',
      '--bg-chip': 'rgba(255, 255, 255, 0.08)',
      '--border-subtle': 'rgba(255, 255, 255, 0.08)',
      '--border-strong': 'rgba(255, 255, 255, 0.16)',
      '--text-primary': '#f4f4f5',
      '--text-secondary': '#a1a1aa',
      '--text-muted': '#71717a',
      '--accent': '#3b82f6',
      '--accent-soft': 'rgba(59, 130, 246, 0.16)',
      '--accent-text': '#60a5fa',
      '--danger': '#ef4444',
      '--danger-soft': 'rgba(239, 68, 68, 0.14)',
      '--danger-text': '#f87171',
      '--success-soft': 'rgba(16, 185, 129, 0.15)',
      '--success-text': '#34d399',
      '--warning-soft': 'rgba(245, 158, 11, 0.14)',
      '--warning-border': 'rgba(245, 158, 11, 0.30)',
      '--warning-text': '#fbbf24',
      '--scrollbar-thumb': 'rgba(255, 255, 255, 0.12)',
      '--scrollbar-thumb-hover': 'rgba(255, 255, 255, 0.22)',
    },
  },
  {
    id: 'midnight',
    name: '純黑',
    subtitle: '深邃純黑畫布，極致照片對比度',
    appearance: 'dark',
    swatches: {
      canvas: '#09090b',
      sidebar: '#111114',
      surface: '#1a1a20',
      accent: '#3b82f6',
    },
    tokens: {
      '--bg-canvas': '#09090b',
      '--bg-sidebar': '#111114',
      '--bg-toolbar': 'rgba(17, 17, 20, 0.82)',
      '--bg-surface': '#1a1a20',
      '--bg-surface-hover': '#24242c',
      '--bg-elevated': '#16161c',
      '--bg-filmstrip': 'rgba(12, 12, 15, 0.96)',
      '--bg-tile-placeholder': '#141418',
      '--bg-track': 'rgba(255, 255, 255, 0.16)',
      '--bg-chip': 'rgba(255, 255, 255, 0.08)',
      '--border-subtle': 'rgba(255, 255, 255, 0.09)',
      '--border-strong': 'rgba(255, 255, 255, 0.18)',
      '--text-primary': '#f4f4f5',
      '--text-secondary': '#a1a1aa',
      '--text-muted': '#71717a',
      '--accent': '#3b82f6',
      '--accent-soft': 'rgba(59, 130, 246, 0.18)',
      '--accent-text': '#60a5fa',
      '--danger': '#ef4444',
      '--danger-soft': 'rgba(239, 68, 68, 0.15)',
      '--danger-text': '#f87171',
      '--success-soft': 'rgba(16, 185, 129, 0.15)',
      '--success-text': '#34d399',
      '--warning-soft': 'rgba(245, 158, 11, 0.14)',
      '--warning-border': 'rgba(245, 158, 11, 0.30)',
      '--warning-text': '#fbbf24',
      '--scrollbar-thumb': 'rgba(255, 255, 255, 0.14)',
      '--scrollbar-thumb-hover': 'rgba(255, 255, 255, 0.24)',
    },
  },
  {
    id: 'warm-slate',
    name: '暖灰',
    subtitle: '預設 · 溫潤石炭灰搭琥珀點綴，久看不刺眼',
    appearance: 'dark',
    swatches: {
      canvas: '#161514',
      sidebar: '#1e1c1a',
      surface: '#292623',
      accent: '#d97706',
    },
    tokens: {
      '--bg-canvas': '#161514',
      '--bg-sidebar': '#1e1c1a',
      '--bg-toolbar': 'rgba(30, 28, 26, 0.82)',
      '--bg-surface': '#292623',
      '--bg-surface-hover': '#35312d',
      '--bg-elevated': '#23201d',
      '--bg-filmstrip': 'rgba(24, 22, 20, 0.95)',
      '--bg-tile-placeholder': '#201e1c',
      '--bg-track': 'rgba(255, 248, 238, 0.16)',
      '--bg-chip': 'rgba(255, 248, 238, 0.08)',
      '--border-subtle': 'rgba(255, 248, 238, 0.08)',
      '--border-strong': 'rgba(255, 248, 238, 0.16)',
      '--text-primary': '#f5f2ec',
      '--text-secondary': '#b5aea4',
      '--text-muted': '#8a8379',
      '--accent': '#d97706',
      '--accent-soft': 'rgba(217, 119, 6, 0.18)',
      '--accent-text': '#fbbf24',
      '--danger': '#ef4444',
      '--danger-soft': 'rgba(239, 68, 68, 0.15)',
      '--danger-text': '#f87171',
      '--success-soft': 'rgba(16, 185, 129, 0.15)',
      '--success-text': '#34d399',
      '--warning-soft': 'rgba(245, 158, 11, 0.14)',
      '--warning-border': 'rgba(245, 158, 11, 0.30)',
      '--warning-text': '#fbbf24',
      '--scrollbar-thumb': 'rgba(255, 248, 238, 0.14)',
      '--scrollbar-thumb-hover': 'rgba(255, 248, 238, 0.24)',
    },
  },
  {
    id: 'daylight',
    name: '柔和',
    subtitle: '低眩光暖石紙色調，清晰層次適合日間瀏覽',
    appearance: 'light',
    swatches: {
      canvas: '#eae8e2',
      sidebar: '#dfdcd4',
      surface: '#f0eee8',
      accent: '#1e4e79',
    },
    tokens: {
      '--bg-canvas': '#eae8e2',
      '--bg-sidebar': '#dfdcd4',
      '--bg-toolbar': 'rgba(223, 220, 212, 0.92)',
      '--bg-surface': '#f0eee8',
      '--bg-surface-hover': '#d2cec4',
      '--bg-elevated': '#f5f3ee',
      '--bg-filmstrip': 'rgba(223, 220, 212, 0.96)',
      '--bg-tile-placeholder': '#d6d2c9',
      '--bg-track': 'rgba(28, 26, 23, 0.28)',
      '--bg-chip': 'rgba(28, 26, 23, 0.10)',
      '--border-subtle': 'rgba(28, 26, 23, 0.16)',
      '--border-strong': 'rgba(28, 26, 23, 0.28)',
      '--text-primary': '#1b1a17',
      '--text-secondary': '#3f3c36',
      '--text-muted': '#615d55',
      '--accent': '#1e4e79',
      '--accent-soft': 'rgba(30, 78, 121, 0.16)',
      '--accent-text': '#173f63',
      '--danger': '#b91c1c',
      '--danger-soft': 'rgba(185, 28, 28, 0.13)',
      '--danger-text': '#991b1b',
      '--success-soft': 'rgba(5, 150, 105, 0.13)',
      '--success-text': '#065f46',
      '--warning-soft': 'rgba(180, 83, 9, 0.12)',
      '--warning-border': 'rgba(180, 83, 9, 0.32)',
      '--warning-text': '#92400e',
      '--scrollbar-thumb': 'rgba(28, 26, 23, 0.24)',
      '--scrollbar-thumb-hover': 'rgba(28, 26, 23, 0.42)',
    },
  },
]

export function getThemeDefinition(themeId: ThemeId): ThemeDefinition {
  return (
    BICASA_THEMES.find((t) => t.id === themeId) ??
    BICASA_THEMES.find((t) => t.id === 'warm-slate') ??
    BICASA_THEMES[0]
  )
}

export function getLocalizedThemeName(themeId: ThemeId, translate: TranslateFn = t): string {
  switch (themeId) {
    case 'darkroom':
      return translate('themes.darkroom.name')
    case 'midnight':
      return translate('themes.midnight.name')
    case 'warm-slate':
      return translate('themes.warm-slate.name')
    case 'daylight':
      return translate('themes.daylight.name')
    default:
      return getThemeDefinition(themeId).name
  }
}

export function getLocalizedThemeSubtitle(themeId: ThemeId, translate: TranslateFn = t): string {
  switch (themeId) {
    case 'darkroom':
      return translate('themes.darkroom.subtitle')
    case 'midnight':
      return translate('themes.midnight.subtitle')
    case 'warm-slate':
      return translate('themes.warm-slate.subtitle')
    case 'daylight':
      return translate('themes.daylight.subtitle')
    default:
      return getThemeDefinition(themeId).subtitle
  }
}

export function applyTheme(themeId: ThemeId): void {
  const theme = getThemeDefinition(themeId)
  const root = document.documentElement

  for (const [key, value] of Object.entries(theme.tokens)) {
    root.style.setProperty(key, value)
  }

  root.dataset.theme = theme.id
  root.classList.remove('dark', 'light')
  root.classList.add(theme.appearance)
  root.style.colorScheme = theme.appearance

  if (document.body) {
    document.body.style.backgroundColor = theme.tokens['--bg-canvas']
  }
}
