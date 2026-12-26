export type MediaType = 'image' | 'video'

export type SortOption = 'date-desc' | 'date-asc' | 'name-asc' | 'size-desc'

export type ActiveView = 'all' | 'favorites' | 'people' | 'folder' | 'person-detail'

export type SettingsTab = 'general' | 'plugins' | 'ai' | 'appearance'

export type HardwareMode = 'directml' | 'cpu'

export type AspectPreset = 'free' | 'original' | '1:1' | '4:3' | '3:2' | '16:9'

export type PluginCategory = 'decoder' | 'editor' | 'search'

export interface LibraryRoot {
  id: string
  path: string
  label: string
  enabled: boolean
  folderCount: number
  mediaCount: number
  rootFolderId?: string
}

export interface FolderNode {
  id: string
  rootId: string
  parentId: string | null
  name: string
  fullPath: string
  childrenIds: string[]
  lastScannedAt?: string
  hasSubfolders?: boolean
  directMediaCount?: number
  subtreeMediaCount?: number
  unscannedSubtreeCount?: number
  /** Simulates lazy directory expansion for NAS folders */
  lazyHintCount?: number
}

export interface ExifInfo {
  camera?: string
  lens?: string
  focalLength?: string
  aperture?: string
  shutterSpeed?: string
  iso?: number
  colorSpace?: string
  codec?: string
}

export interface FaceBbox {
  /** Normalized 0..1 coordinates relative to original image */
  x: number
  y: number
  w: number
  h: number
}

export interface FaceDetection {
  id: string
  personId: string
  bbox: FaceBbox
  confidence: number
}

export interface Person {
  id: string
  name: string
  isUnnamed: boolean
  isHidden: boolean
  coverAvatarUrl: string
  accentTone: string
}

export interface CropRecipe {
  x: number
  y: number
  w: number
  h: number
  aspectPreset: AspectPreset
  straightenDeg: number
  rotate90: 0 | 90 | 180 | 270
  updatedAt: string
}

export interface MediaItem {
  id: string
  folderId: string
  fullPath: string
  filename: string
  ext: string
  mediaType: MediaType
  decoderPluginId?: string
  width: number
  height: number
  sizeBytes: number
  durationMs?: number
  takenAt: string
  exif?: ExifInfo
  isFavorite: boolean
  faces: FaceDetection[]
  thumbUrl: string
  fullUrl: string
  title?: string
  scenePalette?: {
    primary: string
    secondary: string
    accent: string
  }
  aiCaptionPlaceholder?: string
}

export interface PluginManifest {
  id: string
  name: string
  version: string
  category: PluginCategory
  description: string
  enabled: boolean
  installed: boolean
  builtIn?: boolean
  phaseLabel?: string
  capabilities: string[]
  healthStatus: 'healthy' | 'disabled' | 'missing' | 'planned'
  healthDetail?: string
  installHint?: string
  executablePath?: string
}

export interface FolderTrailStep {
  id: string
  name: string
  fullPath: string
}

export interface ToastMessage {
  id: string
  message: string
  tone: 'info' | 'success' | 'error'
}
