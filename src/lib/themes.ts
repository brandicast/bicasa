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
    name: '中性暗房',
    subtitle: '預設 · 不偏色，適合判斷照片色調',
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
      '--scrollbar-thumb': 'rgba(255, 255, 255, 0.12)',
      '--scrollbar-thumb-hover': 'rgba(255, 255, 255, 0.22)',
    },
  },
  {
    id: 'midnight',
    name: '純黑 OLED',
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
      '--scrollbar-thumb': 'rgba(255, 255, 255, 0.14)',
      '--scrollbar-thumb-hover': 'rgba(255, 255, 255, 0.24)',
    },
  },
  {
    id: 'warm-slate',
    name: '暖灰暗房',
    subtitle: '溫潤石炭灰搭琥珀點綴，久看不刺眼',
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
      '--scrollbar-thumb': 'rgba(255, 248, 238, 0.14)',
      '--scrollbar-thumb-hover': 'rgba(255, 248, 238, 0.24)',
    },
  },
  {
    id: 'daylight',
    name: '明亮紙白',
    subtitle: '清爽日光藝廊風格，適合白天檢視',
    appearance: 'light',
    swatches: {
      canvas: '#f4f4f6',
      sidebar: '#ffffff',
      surface: '#ececf0',
      accent: '#2563eb',
    },
    tokens: {
      '--bg-canvas': '#f4f4f6',
      '--bg-sidebar': '#ffffff',
      '--bg-toolbar': 'rgba(255, 255, 255, 0.85)',
      '--bg-surface': '#ececf0',
      '--bg-surface-hover': '#e2e2e8',
      '--bg-elevated': '#ffffff',
      '--bg-filmstrip': 'rgba(248, 248, 250, 0.96)',
      '--bg-tile-placeholder': '#e4e4e7',
      '--bg-track': 'rgba(24, 24, 27, 0.15)',
      '--bg-chip': 'rgba(24, 24, 27, 0.07)',
      '--border-subtle': 'rgba(24, 24, 27, 0.09)',
      '--border-strong': 'rgba(24, 24, 27, 0.18)',
      '--text-primary': '#18181b',
      '--text-secondary': '#52525b',
      '--text-muted': '#71717a',
      '--accent': '#2563eb',
      '--accent-soft': 'rgba(37, 99, 235, 0.12)',
      '--accent-text': '#1d4ed8',
      '--danger': '#dc2626',
      '--danger-soft': 'rgba(220, 38, 38, 0.11)',
      '--scrollbar-thumb': 'rgba(24, 24, 27, 0.18)',
      '--scrollbar-thumb-hover': 'rgba(24, 24, 27, 0.32)',
    },
  },
]

export function getThemeDefinition(themeId: ThemeId): ThemeDefinition {
  return BICASA_THEMES.find((t) => t.id === themeId) ?? BICASA_THEMES[0]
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
