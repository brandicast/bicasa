(function () {
  var THEMES = {
    darkroom: {
      appearance: 'dark',
      bgCanvas: '#111113',
      textPrimary: '#f4f4f5',
      textMuted: '#71717a',
      borderSubtle: 'rgba(255, 255, 255, 0.08)',
      accent: '#3b82f6',
    },
    midnight: {
      appearance: 'dark',
      bgCanvas: '#09090b',
      textPrimary: '#f4f4f5',
      textMuted: '#71717a',
      borderSubtle: 'rgba(255, 255, 255, 0.09)',
      accent: '#3b82f6',
    },
    'warm-slate': {
      appearance: 'dark',
      bgCanvas: '#161514',
      textPrimary: '#f5f2ec',
      textMuted: '#8a8379',
      borderSubtle: 'rgba(255, 248, 238, 0.08)',
      accent: '#d97706',
    },
    daylight: {
      appearance: 'light',
      bgCanvas: '#eae8e2',
      textPrimary: '#1b1a17',
      textMuted: '#615d55',
      borderSubtle: 'rgba(28, 26, 23, 0.16)',
      accent: '#1e4e79',
    },
  }

  var themeId = 'warm-slate'
  try {
    var raw = window.localStorage.getItem('bicasa-v2-ui-prefs')
    if (raw) {
      var parsed = JSON.parse(raw)
      if (parsed && parsed.state && parsed.state.themeId && THEMES[parsed.state.themeId]) {
        themeId = parsed.state.themeId
      }
    }
  } catch (_e) {
    // Fallback to default warm-slate
  }

  var t = THEMES[themeId] || THEMES['warm-slate']
  var root = document.documentElement
  root.dataset.theme = themeId
  root.classList.remove('dark', 'light')
  root.classList.add(t.appearance)
  root.style.colorScheme = t.appearance
  root.style.backgroundColor = t.bgCanvas
  root.style.setProperty('--bg-canvas', t.bgCanvas)
  root.style.setProperty('--text-primary', t.textPrimary)
  root.style.setProperty('--text-muted', t.textMuted)
  root.style.setProperty('--border-subtle', t.borderSubtle)
  root.style.setProperty('--accent', t.accent)
})()
