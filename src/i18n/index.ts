import { useSyncExternalStore } from 'react'
import zhTwLocale from './locales/zh-TW.json'
import enLocale from './locales/en.json'
import type { CustomLocalePack } from '@/types/bicasa'

export type TranslationKey = keyof typeof zhTwLocale.strings
export type TranslationParams = Record<string, string | number>

const ZH_TW_STRINGS = zhTwLocale.strings satisfies Record<TranslationKey, string>
const EN_STRINGS = enLocale.strings satisfies Record<TranslationKey, string>

// Compile-time check: fail tsc if en.json contains extra keys not present in zh-TW.json
type AssertNoExtraEnKeys = [Exclude<keyof typeof enLocale.strings, TranslationKey>] extends [never]
  ? true
  : never
const _exactKeyParityCheck: AssertNoExtraEnKeys = true
void _exactKeyParityCheck

export const BUILTIN_LOCALES = {
  'zh-TW': {
    meta: zhTwLocale._meta,
    strings: ZH_TW_STRINGS,
  },
  en: {
    meta: enLocale._meta,
    strings: EN_STRINGS,
  },
} as const

export const ENGLISH_TEMPLATE_JSON = JSON.stringify(enLocale, null, 2)

const STORAGE_KEY = 'bicasa-v2-ui-prefs'
const EN_KEYS = Object.keys(EN_STRINGS) as TranslationKey[]

export type TranslateFn = (key: TranslationKey, params?: TranslationParams) => string

interface I18nSnapshot {
  localePref: string
  resolvedLocale: string
  customLocales: CustomLocalePack[]
  t: TranslateFn
}

const PLACEHOLDER_RE = /\{([A-Za-z0-9_]+)\}/g

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template
  return template.replace(PLACEHOLDER_RE, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name])
    }
    return match
  })
}

export function computeLocaleCoverage(strings: Record<string, string>): number {
  const total = EN_KEYS.length
  if (total === 0) return 0
  let matched = 0
  for (const key of EN_KEYS) {
    const val = strings[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      matched += 1
    }
  }
  if (matched === 0) return 0
  if (matched === total) return 100
  return Math.min(99, Math.max(1, Math.round((matched / total) * 100)))
}

export function isBuiltInLocale(code: string): code is 'zh-TW' | 'en' {
  return code === 'zh-TW' || code === 'en'
}

export function isReservedLocaleCode(code: string): boolean {
  const norm = code.trim().toLowerCase().replace(/_/g, '-')
  return norm === 'auto' || norm === 'zh-tw' || norm === 'en'
}

export function resolveLocale(pref: string, customPacks: CustomLocalePack[]): string {
  if (pref === 'zh-TW' || pref === 'en') {
    return pref
  }
  if (pref !== 'auto') {
    const prefNorm = pref.trim().toLowerCase().replace(/_/g, '-')
    const matched = customPacks.find(
      (p) => p.meta.code.toLowerCase().replace(/_/g, '-') === prefNorm,
    )
    if (matched) return matched.meta.code
  }

  // 'auto' (or missing custom pack fallback): inspect navigator.languages
  if (typeof navigator !== 'undefined') {
    const candidates =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []

    for (const raw of candidates) {
      const norm = raw.trim().toLowerCase().replace(/_/g, '-')
      if (!norm) continue
      if (
        norm === 'zh-tw' ||
        norm === 'zh-hk' ||
        norm === 'zh-mo' ||
        norm === 'zh-hant' ||
        norm.startsWith('zh-hant-') ||
        norm.startsWith('zh-tw-') ||
        norm.startsWith('zh-hk-') ||
        norm.startsWith('zh-mo-')
      ) {
        return 'zh-TW'
      }
      if (norm === 'en' || norm.startsWith('en-')) {
        return 'en'
      }
      // Exact case-insensitive match against imported custom packs
      const exactPack = customPacks.find(
        (p) => p.meta.code.toLowerCase().replace(/_/g, '-') === norm,
      )
      if (exactPack) return exactPack.meta.code

      // Language prefix match (e.g. ja-JP -> ja)
      const base = norm.split('-')[0]
      if (base) {
        const prefixPack = customPacks.find(
          (p) => p.meta.code.toLowerCase().replace(/_/g, '-') === base,
        )
        if (prefixPack) return prefixPack.meta.code
      }
    }
  }

  // Default fallback for any unmapped system locale is English
  return 'en'
}

export function toHtmlLang(resolved: string): string {
  if (resolved === 'zh-TW') return 'zh-Hant-TW'
  if (resolved === 'en') return 'en'
  return resolved.replace(/_/g, '-')
}

function getActiveCustomMap(
  resolved: string,
  customPacks: CustomLocalePack[],
): Record<string, string> | null {
  if (resolved === 'zh-TW' || resolved === 'en') return null
  const found = customPacks.find(
    (p) => p.meta.code.toLowerCase() === resolved.toLowerCase(),
  )
  return found ? found.strings : null
}

function makeTranslator(
  resolved: string,
  customPacks: CustomLocalePack[],
): TranslateFn {
  const customMap = getActiveCustomMap(resolved, customPacks)
  return (key: TranslationKey, params?: TranslationParams): string => {
    let raw: string | undefined
    if (resolved === 'zh-TW') {
      raw = ZH_TW_STRINGS[key]
    } else if (customMap) {
      const candidate = customMap[key]
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        raw = candidate
      }
    }
    if (!raw || raw.trim().length === 0) {
      raw = EN_STRINGS[key]
    }
    if (!raw || raw.trim().length === 0) {
      raw = ZH_TW_STRINGS[key]
    }
    if (!raw || raw.trim().length === 0) {
      raw = key
    }
    return interpolate(raw, params)
  }
}

function readInitialLocalePref(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'auto'
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return 'auto'
    const parsed = JSON.parse(raw) as { state?: { localePref?: unknown } }
    const val = parsed?.state?.localePref
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  } catch {
    // ignore storage read errors
  }
  return 'auto'
}

function syncDocumentLang(resolved: string): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = toHtmlLang(resolved)
  }
}

const listeners = new Set<() => void>()

let currentPref = readInitialLocalePref()
let currentCustomLocales: CustomLocalePack[] = []
let currentResolved = resolveLocale(currentPref, currentCustomLocales)
let currentSnapshot: I18nSnapshot = {
  localePref: currentPref,
  resolvedLocale: currentResolved,
  customLocales: currentCustomLocales,
  t: makeTranslator(currentResolved, currentCustomLocales),
}

syncDocumentLang(currentResolved)

function rebuildSnapshot(force = false): void {
  const nextResolved = resolveLocale(currentPref, currentCustomLocales)
  const changed =
    force ||
    nextResolved !== currentSnapshot.resolvedLocale ||
    currentPref !== currentSnapshot.localePref ||
    currentCustomLocales !== currentSnapshot.customLocales

  if (!changed) return

  currentResolved = nextResolved
  currentSnapshot = {
    localePref: currentPref,
    resolvedLocale: nextResolved,
    customLocales: currentCustomLocales,
    t: makeTranslator(nextResolved, currentCustomLocales),
  }
  syncDocumentLang(nextResolved)
  for (const listener of listeners) {
    listener()
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('languagechange', () => {
    if (currentPref === 'auto') {
      rebuildSnapshot(true)
    }
  })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): I18nSnapshot {
  return currentSnapshot
}

export function setI18nLocalePref(pref: string): void {
  const next = pref?.trim() || 'auto'
  if (next === currentPref) return
  currentPref = next
  rebuildSnapshot(true)
}

export function setI18nCustomLocales(packs: CustomLocalePack[]): void {
  currentCustomLocales = packs
  rebuildSnapshot(true)
}

export function getLocalePref(): string {
  return currentSnapshot.localePref
}

export function getResolvedLocale(): string {
  return currentSnapshot.resolvedLocale
}

export function getHtmlLang(): string {
  return toHtmlLang(currentSnapshot.resolvedLocale)
}

export function getLocaleDisplayName(code: string, customPacks: CustomLocalePack[] = currentCustomLocales): string {
  if (code === 'auto') return t('settings.languageAutoName')
  if (code === 'zh-TW') return BUILTIN_LOCALES['zh-TW'].meta.nativeName
  if (code === 'en') return BUILTIN_LOCALES.en.meta.nativeName
  const hit = customPacks.find((p) => p.meta.code.toLowerCase() === code.toLowerCase())
  return hit ? `${hit.meta.nativeName} (${hit.meta.code})` : code
}

export function t(key: TranslationKey, params?: TranslationParams): string {
  return currentSnapshot.t(key, params)
}

export function tSafe(key: TranslationKey, fallback: string, params?: TranslationParams): string {
  try {
    return currentSnapshot.t(key, params)
  } catch {
    return interpolate(fallback, params)
  }
}

export function useT(): TranslateFn {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot).t
}

export function useLocale(): {
  localePref: string
  resolvedLocale: string
  customLocales: CustomLocalePack[]
} {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return {
    localePref: snap.localePref,
    resolvedLocale: snap.resolvedLocale,
    customLocales: snap.customLocales,
  }
}
