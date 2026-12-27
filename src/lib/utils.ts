import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { getHtmlLang, getResolvedLocale } from '@/i18n'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${yyyy}/${mm}/${dd} ${hh}:${min}`
}

export function formatShortDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const resolved = getResolvedLocale()
  if (resolved === 'zh-TW') {
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
  }
  const tag = resolved === 'en' ? 'en-US' : getHtmlLang()
  try {
    return new Intl.DateTimeFormat(tag, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(d)
  } catch {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(d)
  }
}

export function getExtensionLabel(ext: string): string {
  return ext.replace(/^\./, '').toUpperCase()
}

export const LEGACY_VIDEO_EXTENSIONS = new Set([
  '.avi',
  '.wmv',
  '.mkv',
  '.mts',
  '.m2ts',
  '.mov',
  '.3gp',
  '.3g2',
  '.rm',
  '.rmvb',
  '.mpg',
  '.mpeg',
  '.m2v',
  '.vob',
  '.m4v',
  '.asf',
  '.flv',
  '.dv',
])

const SPECIAL_IMAGE_EXTENSIONS = new Set([
  '.heic',
  '.heif',
  '.cr3',
  '.cr2',
  '.arw',
  '.nef',
  '.dng',
  '.raf',
  '.tif',
  '.tiff',
])

export function isLegacyVideoExt(ext: string): boolean {
  return LEGACY_VIDEO_EXTENSIONS.has(ext.toLowerCase())
}

export function isSpecialMediaExt(ext: string): boolean {
  const lower = ext.toLowerCase()
  return LEGACY_VIDEO_EXTENSIONS.has(lower) || SPECIAL_IMAGE_EXTENSIONS.has(lower)
}

export function hasCropChanges(recipe?: {
  x: number
  y: number
  w: number
  h: number
  straightenDeg: number
  rotate90: number
} | null): boolean {
  if (!recipe) return false
  return (
    Math.abs(recipe.x) > 0.002 ||
    Math.abs(recipe.y) > 0.002 ||
    Math.abs(recipe.w - 1) > 0.002 ||
    Math.abs(recipe.h - 1) > 0.002 ||
    Math.abs(recipe.straightenDeg) > 0.1 ||
    recipe.rotate90 % 360 !== 0
  )
}
