export type MediaType = 'image' | 'video'

export type SortOption = 'date-desc' | 'date-asc' | 'name-asc' | 'size-desc'

export type ActiveView =
  | 'all'
  | 'favorites'
  | 'people'
  | 'folder'
  | 'person-detail'
  | 'people-filter'
  | 'memories'
  | 'memory-detail'
  | 'albums'
  | 'album-detail'

export type ExportStructure = 'preserve_tree' | 'flat'

export type SettingsTab = 'general' | 'storage' | 'plugins' | 'ai' | 'appearance' | 'about'

export type HardwareMode = 'directml' | 'cpu'

export type ClusterStrictness = 'strict' | 'balanced' | 'loose'

export type PersonFilterMode = 'and' | 'or'

export type AspectPreset = 'free' | 'original' | '1:1' | '4:3' | '3:2' | '16:9'

export type PluginCategory = 'decoder' | 'editor' | 'search'

export type LibraryRootStatus = 'online' | 'missing' | 'timeout'

export interface LibraryRootAvailability {
  rootId: number
  rootFolderId: number | null
  path: string
  status: LibraryRootStatus
}

export interface RelocateRootResult {
  rootId: number
  oldPath: string
  newPath: string
  updatedFolders: number
  updatedMedia: number
}

export interface RelocateFolderResult {
  folderId: number
  rootId: number
  oldPath: string
  newPath: string
  updatedFolders: number
  updatedMedia: number
}

export interface BatchRemovePersonMediaResult {
  removedFaces: number
  affectedMedia: number
  personDeleted: boolean
  newPersonId: number | null
}

export interface DbBackupResult {
  path: string
  sizeBytes: number
}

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
  personId: string | null
  personName?: string | null
  personIsUnnamed?: boolean | null
  bbox: FaceBbox
  confidence: number
  thumbUrl?: string
  modelProfile?: string | null
  isManual?: boolean
}

export interface Person {
  id: string
  name: string
  isUnnamed: boolean
  isHidden: boolean
  isFavorite?: boolean
  coverFaceId?: string | null
  coverAvatarUrl: string
  accentTone: string
  faceCount?: number
  photoCount?: number
  createdAt?: string
}

export interface Album {
  id: string
  name: string
  coverMediaId: string | null
  coverThumbUrl: string | null
  itemCount: number
  createdAt: string
  updatedAt: string
}

export type MemorySlot =
  | 'on_this_day'
  | 'this_week'
  | 'this_month'
  | 'person_spotlight'
  | 'revisit_moment'
  | 'year_in_review'

export interface MemoryCard {
  id: string
  slot: MemorySlot
  titleKey: string
  titleParams: Record<string, string>
  personId: string | null
  personName: string | null
  folderId: string | null
  folderName: string | null
  year: number | null
  month: number | null
  spanYears: number | null
  subtitleHint: string | null
  coverMediaId: string
  coverThumbUrl?: string | null
  mediaIds: string[]
  itemCount: number
  canShuffle: boolean
  dateKey: string
}

export interface MemoriesSettings {
  enabled: boolean
  lastSeenDate: string
}

export interface MemoriesOverview {
  enabled: boolean
  dateKey: string
  lastSeenDate: string
  hasUnseen: boolean
  cards: MemoryCard[]
}

export interface ClusterStats {
  totalFaces: number
  assignedFaces: number
  personCount: number
  strictness: ClusterStrictness
  threshold: number
  elapsedMs: number
}

export interface PersonFaceThumb {
  faceId: string
  mediaId: string
  confidence: number
  thumbUrl: string
}

export interface BatchExportPreview {
  totalFiles: number
  totalBytes: number
  editedCount: number
  spansMultipleRoots: boolean
  sampleOutputPaths: string[]
  targetValid: boolean
  targetError: string | null
  targetFreeBytes: number | null
  hasEnoughSpace: boolean
}

export interface BatchExportProgress {
  running: boolean
  done: boolean
  cancelled: boolean
  processed: number
  total: number
  exported: number
  skipped: number
  failed: number
  bytesWritten: number
  totalBytes: number
  currentFilename: string
  targetDir: string
  errors: string[]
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
  faceScanStatus?: 0 | 1 | 2 | 3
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

export interface AiProviderStatus {
  configuredMode: HardwareMode
  activeProvider: 'directml' | 'cpu' | 'unavailable'
  deviceName: string | null
  fallbackReason: string | null
  cpuThreadLimit: number
  pauseOnBrowse: boolean
}

export interface AiModelProfile {
  id: string
  name: string
  description: string
  recommended: boolean
  downloadUrl: string
  downloadSizeMb: number
  diskSizeMb: number
  detFilename: string
  recFilename: string
  installed: boolean
  active: boolean
  diskBytes: number
  installedAt: string | null
  sha256Map: Record<string, string> | null
}

export interface ModelDownloadProgress {
  profileId: string
  downloadedBytes: number
  totalBytes: number
  stage: 'downloading' | 'extracting' | 'verifying' | 'done' | 'error' | 'cancelled'
  error: string | null
}

export interface FaceScanProgress {
  running: boolean
  paused: boolean
  yielding: boolean
  processed: number
  total: number
  alreadyScanned: number
  overallTotal: number
  isResuming: boolean
  facesFound: number
  currentFilename: string
  activeProvider: string
  error: string | null
}

export interface FaceScanCounts {
  totalImages: number
  scannedImages: number
  pendingImages: number
  errorImages: number
  totalFaces: number
}

export interface StorageMigrationProgress {
  stage: 'scanning' | 'migrating' | 'committing' | 'cleaning' | 'done'
  processedFiles: number
  totalFiles: number
  processedBytes: number
  totalBytes: number
}

export interface StorageOverview {
  storageDir: string
  defaultStorageDir: string
  isCustomStorageDir: boolean
  hasLegacySplitPaths: boolean
  managedTotalBytes: number
  thumbCache: {
    cacheDir: string
    defaultCacheDir: string
    isCustom: boolean
    fileCount: number
    totalBytes: number
    limitGb: number
  }
  faceThumbs: {
    dir: string
    fileCount: number
    totalBytes: number
    totalFaces: number
    scannedImages: number
    pendingImages: number
    errorImages: number
  }
  aiModels: {
    dir: string
    defaultDir: string
    isCustom: boolean
    totalBytes: number
    activeProfile: string
    profiles: Array<{
      id: string
      name: string
      installed: boolean
      active: boolean
      diskBytes: number
    }>
  }
  database: {
    path: string
    totalBytes: number
  }
}

export interface LocaleMeta {
  code: string
  name: string
  nativeName: string
  author?: string
  schemaVersion?: number
}

export interface CustomLocalePack {
  meta: LocaleMeta
  strings: Record<string, string>
  coverage: number
}

export interface ViewReturnContext {
  view: ActiveView
  folderId: string
  personId: string | null
  personFilterIds: string[]
  personFilterMode: PersonFilterMode
  albumId: string | null
  memoryCardId: string | null
  scrollOffset: number
  lightboxMediaId: string | null
  selectedMediaId: string | null
  mediaLoadLimit: number
  label?: string
}

export type PersonReturnContext = ViewReturnContext
