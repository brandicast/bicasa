import type {
  Album,
  CropRecipe,
  FolderNode,
  LibraryRoot,
  MediaItem,
  MemoriesOverview,
  MemoryCard,
  Person,
  PluginManifest,
} from '@/types/bicasa'
import {
  generateAvatarSvg,
  generateSceneSvg,
  type FaceRenderSpec,
  type SceneKind,
} from './mockArtGenerator'

export const INITIAL_LIBRARY_ROOTS: LibraryRoot[] = [
  {
    id: 'root-z',
    path: 'z:\\',
    label: 'NAS 相片圖庫 (z:\\)',
    enabled: true,
    folderCount: 2348,
    mediaCount: 64,
  },
]

export const INITIAL_FOLDERS: Record<string, FolderNode> = {
  'folder-root': {
    id: 'folder-root',
    rootId: 'root-z',
    parentId: null,
    name: 'z:\\',
    fullPath: 'z:\\',
    childrenIds: ['folder-2026', 'folder-2025', 'folder-raw'],
    lastScannedAt: '2026-12-26T14:20:00+08:00',
  },
  'folder-2026': {
    id: 'folder-2026',
    rootId: 'root-z',
    parentId: 'folder-root',
    name: '2026',
    fullPath: 'z:\\2026',
    childrenIds: ['folder-kyoto', 'folder-okinawa', 'folder-studio', 'folder-archive'],
    lastScannedAt: '2026-12-26T14:20:00+08:00',
  },
  'folder-kyoto': {
    id: 'folder-kyoto',
    rootId: 'root-z',
    parentId: 'folder-2026',
    name: '京都旅行',
    fullPath: 'z:\\2026\\京都旅行',
    childrenIds: [],
    lastScannedAt: '2026-12-26T14:20:00+08:00',
  },
  'folder-okinawa': {
    id: 'folder-okinawa',
    rootId: 'root-z',
    parentId: 'folder-2026',
    name: '沖繩海灘',
    fullPath: 'z:\\2026\\沖繩海灘',
    childrenIds: [],
    lastScannedAt: '2026-12-26T11:05:00+08:00',
  },
  'folder-studio': {
    id: 'folder-studio',
    rootId: 'root-z',
    parentId: 'folder-2026',
    name: '工作室日常',
    fullPath: 'z:\\2026\\工作室日常',
    childrenIds: [],
    lastScannedAt: '2026-12-25T21:40:00+08:00',
  },
  'folder-archive': {
    id: 'folder-archive',
    rootId: 'root-z',
    parentId: 'folder-2026',
    name: '老影片歸檔',
    fullPath: 'z:\\2026\\老影片歸檔',
    childrenIds: [],
    lastScannedAt: '2026-12-20T09:15:00+08:00',
  },
  'folder-2025': {
    id: 'folder-2025',
    rootId: 'root-z',
    parentId: 'folder-root',
    name: '2025',
    fullPath: 'z:\\2025',
    childrenIds: ['folder-tokyo', 'folder-taroko', 'folder-family'],
    lastScannedAt: '2026-12-18T17:30:00+08:00',
    lazyHintCount: 3,
  },
  'folder-tokyo': {
    id: 'folder-tokyo',
    rootId: 'root-z',
    parentId: 'folder-2025',
    name: '東京賞櫻',
    fullPath: 'z:\\2025\\東京賞櫻',
    childrenIds: [],
    lastScannedAt: '2026-12-18T17:30:00+08:00',
  },
  'folder-taroko': {
    id: 'folder-taroko',
    rootId: 'root-z',
    parentId: 'folder-2025',
    name: '花蓮太魯閣',
    fullPath: 'z:\\2025\\花蓮太魯閣',
    childrenIds: [],
    lastScannedAt: '2026-12-12T10:00:00+08:00',
  },
  'folder-family': {
    id: 'folder-family',
    rootId: 'root-z',
    parentId: 'folder-2025',
    name: '家庭聚餐',
    fullPath: 'z:\\2025\\家庭聚餐',
    childrenIds: [],
    lastScannedAt: '2026-12-08T19:45:00+08:00',
  },
  'folder-raw': {
    id: 'folder-raw',
    rootId: 'root-z',
    parentId: 'folder-root',
    name: 'RAW 精選',
    fullPath: 'z:\\RAW 精選',
    childrenIds: [],
    lastScannedAt: '2026-12-24T22:10:00+08:00',
  },
}

const PERSON_LOOKS: Record<string, Omit<FaceRenderSpec, 'bbox'> & { bg: string }> = {
  'p-brandon': {
    skin: '#e8c1a0',
    hair: '#242021',
    shirt: '#2e4a6b',
    hairStyle: 'short',
    glasses: true,
    smile: true,
    bg: '#334155',
  },
  'p-mei': {
    skin: '#f0cdb0',
    hair: '#2c1e1a',
    shirt: '#7c3e4b',
    hairStyle: 'long',
    smile: true,
    bg: '#523845',
  },
  'p-grandma': {
    skin: '#e5be9e',
    hair: '#9ca3af',
    shirt: '#4f5d4e',
    hairStyle: 'bun',
    glasses: true,
    smile: true,
    bg: '#3f4b44',
  },
  'p-leo': {
    skin: '#e3ba98',
    hair: '#1f1e22',
    shirt: '#4a5568',
    hairStyle: 'cap',
    smile: true,
    bg: '#3b4252',
  },
  'p-u1': {
    skin: '#ecc6a8',
    hair: '#3b2920',
    shirt: '#5d4b3c',
    hairStyle: 'short',
    smile: false,
    bg: '#443832',
  },
  'p-u2': {
    skin: '#f1d0b8',
    hair: '#201f26',
    shirt: '#3b4861',
    hairStyle: 'long',
    smile: false,
    bg: '#2f384a',
  },
  'p-kevin': { skin: '#e6c0a2', hair: '#1d1b1f', shirt: '#334e68', hairStyle: 'short', glasses: true, smile: true, bg: '#2f3e4d' },
  'p-hana': { skin: '#f2d2bc', hair: '#3a261f', shirt: '#7b4b5a', hairStyle: 'long', smile: true, bg: '#4f3841' },
  'p-uncle': { skin: '#dfb796', hair: '#57534e', shirt: '#4d5b49', hairStyle: 'short', glasses: true, smile: true, bg: '#3e483d' },
  'p-aunt': { skin: '#edc8aa', hair: '#44352f', shirt: '#6b4c5e', hairStyle: 'bun', smile: true, bg: '#4a3a44' },
  'p-kai': { skin: '#e2b895', hair: '#232024', shirt: '#4b5563', hairStyle: 'cap', smile: true, bg: '#374151' },
  'p-yuki': { skin: '#f4d5c0', hair: '#2e221e', shirt: '#3f5c6e', hairStyle: 'long', smile: true, bg: '#344450' },
  'p-david': { skin: '#e5bea0', hair: '#2f241d', shirt: '#5c4b3c', hairStyle: 'short', smile: true, bg: '#43382f' },
  'p-sofia': { skin: '#efd0b6', hair: '#4a3022', shirt: '#7c4d3e', hairStyle: 'long', glasses: true, smile: true, bg: '#523b34' },
  'p-min': { skin: '#ecc7a8', hair: '#1e1c21', shirt: '#3e544c', hairStyle: 'short', smile: true, bg: '#33423d' },
  'p-chloe': { skin: '#f3d4be', hair: '#543b2a', shirt: '#62486b', hairStyle: 'long', smile: true, bg: '#46374b' },
  'p-alex': { skin: '#e4bc9c', hair: '#292524', shirt: '#475569', hairStyle: 'cap', glasses: true, smile: false, bg: '#334155' },
  'p-nana': { skin: '#f1cfb4', hair: '#2d2320', shirt: '#754652', hairStyle: 'bun', smile: true, bg: '#4c343b' },
  'p-jason': { skin: '#e1b996', hair: '#1f1d20', shirt: '#3b4a5e', hairStyle: 'short', smile: true, bg: '#2e3847' },
  'p-eva': { skin: '#f0ccb2', hair: '#3b2821', shirt: '#4f5d52', hairStyle: 'long', smile: true, bg: '#3c453e' },
  'p-ray': { skin: '#e6c1a3', hair: '#302926', shirt: '#594a42', hairStyle: 'short', glasses: true, smile: false, bg: '#403632' },
  'p-u3': { skin: '#e8c3a5', hair: '#2a221d', shirt: '#4b5563', hairStyle: 'short', smile: false, bg: '#383e47' },
  'p-u4': { skin: '#f0cdb5', hair: '#35251f', shirt: '#5e4954', hairStyle: 'long', smile: false, bg: '#43363d' },
  'p-u5': { skin: '#e3b999', hair: '#1c1a1e', shirt: '#44524a', hairStyle: 'cap', smile: false, bg: '#343e38' },
}

export const INITIAL_PERSONS: Person[] = [
  {
    id: 'p-brandon',
    name: 'Brandon',
    isUnnamed: false,
    isHidden: false,
    isFavorite: true,
    coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-brandon'], PERSON_LOOKS['p-brandon'].bg),
    accentTone: '#3b82f6',
  },
  {
    id: 'p-mei',
    name: '小美',
    isUnnamed: false,
    isHidden: false,
    isFavorite: true,
    coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-mei'], PERSON_LOOKS['p-mei'].bg),
    accentTone: '#f472b6',
  },
  {
    id: 'p-grandma',
    name: '阿嬤',
    isUnnamed: false,
    isHidden: false,
    coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-grandma'], PERSON_LOOKS['p-grandma'].bg),
    accentTone: '#a78bfa',
  },
  {
    id: 'p-leo',
    name: 'Leo',
    isUnnamed: false,
    isHidden: false,
    coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-leo'], PERSON_LOOKS['p-leo'].bg),
    accentTone: '#34d399',
  },
  {
    id: 'p-u1',
    name: '未命名 #1',
    isUnnamed: true,
    isHidden: false,
    coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-u1'], PERSON_LOOKS['p-u1'].bg),
    accentTone: '#fbbf24',
  },
  {
    id: 'p-u2',
    name: '未命名 #2',
    isUnnamed: true,
    isHidden: false,
    coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-u2'], PERSON_LOOKS['p-u2'].bg),
    accentTone: '#94a3b8',
  },
  { id: 'p-kevin', name: 'Kevin', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-kevin'], PERSON_LOOKS['p-kevin'].bg), accentTone: '#60a5fa' },
  { id: 'p-hana', name: 'Hana', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-hana'], PERSON_LOOKS['p-hana'].bg), accentTone: '#fb7185' },
  { id: 'p-uncle', name: '阿舅', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-uncle'], PERSON_LOOKS['p-uncle'].bg), accentTone: '#4ade80' },
  { id: 'p-aunt', name: '阿姨', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-aunt'], PERSON_LOOKS['p-aunt'].bg), accentTone: '#c084fc' },
  { id: 'p-kai', name: 'Kai', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-kai'], PERSON_LOOKS['p-kai'].bg), accentTone: '#38bdf8' },
  { id: 'p-yuki', name: 'Yuki', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-yuki'], PERSON_LOOKS['p-yuki'].bg), accentTone: '#2dd4bf' },
  { id: 'p-david', name: 'David', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-david'], PERSON_LOOKS['p-david'].bg), accentTone: '#fb923c' },
  { id: 'p-sofia', name: 'Sofia', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-sofia'], PERSON_LOOKS['p-sofia'].bg), accentTone: '#f59e0b' },
  { id: 'p-min', name: '阿明', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-min'], PERSON_LOOKS['p-min'].bg), accentTone: '#34d399' },
  { id: 'p-chloe', name: 'Chloe', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-chloe'], PERSON_LOOKS['p-chloe'].bg), accentTone: '#a78bfa' },
  { id: 'p-alex', name: 'Alex', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-alex'], PERSON_LOOKS['p-alex'].bg), accentTone: '#64748b' },
  { id: 'p-nana', name: 'Nana', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-nana'], PERSON_LOOKS['p-nana'].bg), accentTone: '#f472b6' },
  { id: 'p-jason', name: 'Jason', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-jason'], PERSON_LOOKS['p-jason'].bg), accentTone: '#3b82f6' },
  { id: 'p-eva', name: 'Eva', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-eva'], PERSON_LOOKS['p-eva'].bg), accentTone: '#22c55e' },
  { id: 'p-ray', name: 'Ray', isUnnamed: false, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-ray'], PERSON_LOOKS['p-ray'].bg), accentTone: '#eab308' },
  { id: 'p-u3', name: '未命名 #3', isUnnamed: true, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-u3'], PERSON_LOOKS['p-u3'].bg), accentTone: '#94a3b8' },
  { id: 'p-u4', name: '未命名 #4', isUnnamed: true, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-u4'], PERSON_LOOKS['p-u4'].bg), accentTone: '#cbd5e1' },
  { id: 'p-u5', name: '未命名 #5', isUnnamed: true, isHidden: false, coverAvatarUrl: generateAvatarSvg(PERSON_LOOKS['p-u5'], PERSON_LOOKS['p-u5'].bg), accentTone: '#a8a29e' },
]

const CAMERAS = [
  {
    camera: 'Sony α7 IV',
    lens: 'FE 35mm F1.4 GM',
    focalLength: '35 mm',
    aperture: 'ƒ/1.8',
    shutterSpeed: '1/250 s',
    iso: 100,
    colorSpace: 'sRGB',
  },
  {
    camera: 'Fujifilm X-T5',
    lens: 'XF 23mm F1.4 R LM WR',
    focalLength: '23 mm',
    aperture: 'ƒ/2.0',
    shutterSpeed: '1/500 s',
    iso: 160,
    colorSpace: 'Display P3',
  },
  {
    camera: 'Ricoh GR IIIx',
    lens: '26.1mm F2.8',
    focalLength: '40 mm',
    aperture: 'ƒ/2.8',
    shutterSpeed: '1/125 s',
    iso: 400,
    colorSpace: 'sRGB',
  },
  {
    camera: 'iPhone 16 Pro',
    lens: 'Main 24mm f/1.78',
    focalLength: '24 mm',
    aperture: 'ƒ/1.8',
    shutterSpeed: '1/60 s',
    iso: 320,
    colorSpace: 'Display P3',
  },
  {
    camera: 'Canon EOS R6 II',
    lens: 'RF 50mm F1.2 L USM',
    focalLength: '50 mm',
    aperture: 'ƒ/1.4',
    shutterSpeed: '1/400 s',
    iso: 200,
    colorSpace: 'Adobe RGB',
  },
]

interface SeedItem {
  id: string
  folderId: string
  filename: string
  ext: string
  scene: SceneKind
  width: number
  height: number
  mediaType?: 'image' | 'video'
  durationMs?: number
  decoderPluginId?: string
  takenAt: string
  sizeMb: number
  fav?: boolean
  faces?: Array<{ personId: string; x: number; y: number; w: number; h: number }>
  camIdx: number
  caption?: string
}

const SEED_ITEMS: SeedItem[] = [
  // Kyoto (12)
  { id: 'm-01', folderId: 'folder-kyoto', filename: 'DSC04812_法觀寺暮色.jpg', ext: '.jpg', scene: 'kyoto-twilight', width: 6000, height: 4000, takenAt: '2026-11-18T17:42:10+08:00', sizeMb: 8.4, fav: true, camIdx: 0, caption: '八坂之塔黃昏點燈' },
  { id: 'm-02', folderId: 'folder-kyoto', filename: 'DSC04825_鴨川散步.jpg', ext: '.jpg', scene: 'portrait-warm', width: 4000, height: 6000, takenAt: '2026-11-18T18:10:22+08:00', sizeMb: 7.2, fav: true, camIdx: 0, faces: [{ personId: 'p-brandon', x: 0.24, y: 0.22, w: 0.25, h: 0.26 }, { personId: 'p-mei', x: 0.54, y: 0.26, w: 0.24, h: 0.25 }] },
  { id: 'm-03', folderId: 'folder-kyoto', filename: 'DSC04839_拉麵小巷.jpg', ext: '.jpg', scene: 'ramen-alley', width: 6000, height: 4000, takenAt: '2026-11-18T20:05:11+08:00', sizeMb: 9.1, camIdx: 2 },
  { id: 'm-04', folderId: 'folder-kyoto', filename: 'MOV_0142_祇園夜景.mp4', ext: '.mp4', mediaType: 'video', durationMs: 84000, scene: 'kyoto-twilight', width: 3840, height: 2160, takenAt: '2026-11-18T20:32:00+08:00', sizeMb: 128.4, fav: true, camIdx: 3 },
  { id: 'm-05', folderId: 'folder-kyoto', filename: 'DSCF3104_永觀堂紅葉橋.jpg', ext: '.jpg', scene: 'maple-bridge', width: 6000, height: 4000, takenAt: '2026-11-19T09:18:45+08:00', sizeMb: 10.2, fav: true, camIdx: 1 },
  { id: 'm-06', folderId: 'folder-kyoto', filename: 'DSCF3118_嵐山竹林晨光.jpg', ext: '.jpg', scene: 'golden-forest', width: 4000, height: 6000, takenAt: '2026-11-19T07:55:19+08:00', sizeMb: 8.8, camIdx: 1 },
  { id: 'm-07', folderId: 'folder-kyoto', filename: 'IMG_6041_藍瓶咖啡.heic', ext: '.heic', decoderPluginId: 'decoder-heic', scene: 'coffee-macro', width: 4032, height: 3024, takenAt: '2026-11-19T14:12:04+08:00', sizeMb: 3.1, camIdx: 3 },
  { id: 'm-08', folderId: 'folder-kyoto', filename: 'DSC04901_清水寺合照.jpg', ext: '.jpg', scene: 'maple-bridge', width: 6000, height: 4000, takenAt: '2026-11-19T15:30:22+08:00', sizeMb: 9.4, camIdx: 0, faces: [{ personId: 'p-mei', x: 0.36, y: 0.24, w: 0.22, h: 0.32 }, { personId: 'p-u1', x: 0.66, y: 0.29, w: 0.18, h: 0.27 }] },
  { id: 'm-09', folderId: 'folder-kyoto', filename: 'DSCF3145_富士山遠眺.jpg', ext: '.jpg', scene: 'fuji-dawn', width: 6000, height: 3375, takenAt: '2026-11-20T06:28:11+08:00', sizeMb: 7.9, fav: true, camIdx: 1 },
  { id: 'm-10', folderId: 'folder-kyoto', filename: 'DSC04944_建築幾何光影.webp', ext: '.webp', scene: 'minimal-arch', width: 4800, height: 3600, takenAt: '2026-11-20T11:22:09+08:00', sizeMb: 2.6, camIdx: 2 },
  { id: 'm-11', folderId: 'folder-kyoto', filename: 'DSC04968_街角肖像.jpg', ext: '.jpg', scene: 'portrait-warm', width: 4000, height: 5000, takenAt: '2026-11-20T16:15:40+08:00', sizeMb: 6.7, camIdx: 0, faces: [{ personId: 'p-leo', x: 0.32, y: 0.2, w: 0.32, h: 0.36 }] },
  { id: 'm-12', folderId: 'folder-kyoto', filename: 'MOV_0155_嵐山小火車.mp4', ext: '.mp4', mediaType: 'video', durationMs: 42000, scene: 'maple-bridge', width: 3840, height: 2160, takenAt: '2026-11-20T17:04:18+08:00', sizeMb: 64.2, camIdx: 3 },

  // Okinawa (10)
  { id: 'm-13', folderId: 'folder-okinawa', filename: 'OKN_0012_古宇利島海灣.jpg', ext: '.jpg', scene: 'okinawa-cove', width: 6000, height: 4000, takenAt: '2026-08-12T10:15:00+08:00', sizeMb: 8.1, fav: true, camIdx: 1 },
  { id: 'm-14', folderId: 'folder-okinawa', filename: 'OKN_0024_港邊夕陽.jpg', ext: '.jpg', scene: 'harbor-sunset', width: 6000, height: 3375, takenAt: '2026-08-12T18:22:30+08:00', sizeMb: 7.4, fav: true, camIdx: 0 },
  { id: 'm-15', folderId: 'folder-okinawa', filename: 'OKN_0031_沙灘合照.jpg', ext: '.jpg', scene: 'okinawa-cove', width: 6000, height: 4000, takenAt: '2026-08-13T14:40:00+08:00', sizeMb: 9.0, camIdx: 4, faces: [{ personId: 'p-brandon', x: 0.18, y: 0.25, w: 0.2, h: 0.3 }, { personId: 'p-mei', x: 0.42, y: 0.28, w: 0.19, h: 0.29 }, { personId: 'p-leo', x: 0.65, y: 0.24, w: 0.2, h: 0.31 }] },
  { id: 'm-16', folderId: 'folder-okinawa', filename: 'IMG_4412_海景咖啡.heic', ext: '.heic', decoderPluginId: 'decoder-heic', scene: 'coffee-macro', width: 4032, height: 4032, takenAt: '2026-08-13T16:12:00+08:00', sizeMb: 2.9, camIdx: 3 },
  { id: 'm-17', folderId: 'folder-okinawa', filename: 'OKN_0048_殘波岬晚霞.mp4', ext: '.mp4', mediaType: 'video', durationMs: 135000, scene: 'harbor-sunset', width: 3840, height: 2160, takenAt: '2026-08-13T18:45:00+08:00', sizeMb: 214.5, camIdx: 3 },
  { id: 'm-18', folderId: 'folder-okinawa', filename: 'OKN_0055_純白美術館.png', ext: '.png', scene: 'minimal-arch', width: 4000, height: 5000, takenAt: '2026-08-14T11:18:00+08:00', sizeMb: 12.1, camIdx: 2 },
  { id: 'm-19', folderId: 'folder-okinawa', filename: 'OKN_0063_翡翠礁岩.jpg', ext: '.jpg', scene: 'okinawa-cove', width: 4800, height: 3600, takenAt: '2026-08-14T13:33:00+08:00', sizeMb: 6.5, camIdx: 2 },
  { id: 'm-20', folderId: 'folder-okinawa', filename: 'OKN_0071_阿嬤看海.jpg', ext: '.jpg', scene: 'harbor-sunset', width: 4000, height: 5000, takenAt: '2026-08-14T17:58:00+08:00', sizeMb: 7.7, fav: true, camIdx: 4, faces: [{ personId: 'p-grandma', x: 0.31, y: 0.23, w: 0.31, h: 0.34 }] },
  { id: 'm-21', folderId: 'folder-okinawa', filename: 'OKN_0089_夜間食堂.jpg', ext: '.jpg', scene: 'ramen-alley', width: 6000, height: 4000, takenAt: '2026-08-14T20:20:00+08:00', sizeMb: 8.6, camIdx: 0 },
  { id: 'm-22', folderId: 'folder-okinawa', filename: 'OKN_0094_回程班機晨光.jpg', ext: '.jpg', scene: 'fuji-dawn', width: 6000, height: 4000, takenAt: '2026-08-15T07:10:00+08:00', sizeMb: 6.9, camIdx: 3 },

  // Studio (8)
  { id: 'm-23', folderId: 'folder-studio', filename: 'STD_0101_台北101藍調.jpg', ext: '.jpg', scene: 'taipei-bluehour', width: 6000, height: 4000, takenAt: '2026-12-10T18:12:00+08:00', sizeMb: 9.8, fav: true, camIdx: 0 },
  { id: 'm-24', folderId: 'folder-studio', filename: 'STD_0108_手沖拿鐵拉花.jpg', ext: '.jpg', scene: 'coffee-macro', width: 4000, height: 4000, takenAt: '2026-12-11T09:42:00+08:00', sizeMb: 5.4, camIdx: 2 },
  { id: 'm-25', folderId: 'folder-studio', filename: 'STD_0115_人像棚拍測試.jpg', ext: '.jpg', scene: 'portrait-warm', width: 4000, height: 6000, takenAt: '2026-12-12T15:20:00+08:00', sizeMb: 8.2, camIdx: 4, faces: [{ personId: 'p-brandon', x: 0.28, y: 0.2, w: 0.36, h: 0.34 }] },
  { id: 'm-26', folderId: 'folder-studio', filename: 'STD_0121_混凝土採光牆.png', ext: '.png', scene: 'minimal-arch', width: 6000, height: 4000, takenAt: '2026-12-14T13:05:00+08:00', sizeMb: 14.3, camIdx: 1 },
  { id: 'm-27', folderId: 'folder-studio', filename: 'STD_0130_工作夥伴肖像.jpg', ext: '.jpg', scene: 'portrait-warm', width: 4800, height: 3600, takenAt: '2026-12-15T17:10:00+08:00', sizeMb: 7.0, camIdx: 0, faces: [{ personId: 'p-u2', x: 0.35, y: 0.22, w: 0.26, h: 0.35 }] },
  { id: 'm-28', folderId: 'folder-studio', filename: 'STD_0138_窗邊晚霞.jpg', ext: '.jpg', scene: 'harbor-sunset', width: 6000, height: 3375, takenAt: '2026-12-18T17:28:00+08:00', sizeMb: 6.2, camIdx: 3 },
  { id: 'm-29', folderId: 'folder-studio', filename: 'STD_0145_設備開箱.mp4', ext: '.mp4', mediaType: 'video', durationMs: 58000, scene: 'minimal-arch', width: 1920, height: 1080, takenAt: '2026-12-21T11:30:00+08:00', sizeMb: 46.8, camIdx: 3 },
  { id: 'm-30', folderId: 'folder-studio', filename: 'STD_0152_象山夜色.jpg', ext: '.jpg', scene: 'taipei-bluehour', width: 4000, height: 6000, takenAt: '2026-12-24T19:50:00+08:00', sizeMb: 8.9, fav: true, camIdx: 0 },

  // Archive Old Videos (6) - AVI uses FFmpeg plugin (disabled by default!)
  { id: 'm-31', folderId: 'folder-archive', filename: 'MVI_2008_墾丁海邊.avi', ext: '.avi', mediaType: 'video', durationMs: 112000, decoderPluginId: 'decoder-ffmpeg', scene: 'home-video', width: 640, height: 480, takenAt: '2008-07-19T14:22:00+08:00', sizeMb: 84.5, camIdx: 4 },
  { id: 'm-32', folderId: 'folder-archive', filename: 'MVI_2010_除夕圍爐.avi', ext: '.avi', mediaType: 'video', durationMs: 245000, decoderPluginId: 'decoder-ffmpeg', scene: 'dinner-table', width: 640, height: 480, takenAt: '2010-02-13T19:40:00+08:00', sizeMb: 192.0, camIdx: 4, faces: [{ personId: 'p-grandma', x: 0.34, y: 0.25, w: 0.24, h: 0.34 }] },
  { id: 'm-33', folderId: 'folder-archive', filename: 'MVI_2012_合歡山賞雪.avi', ext: '.avi', mediaType: 'video', durationMs: 96000, decoderPluginId: 'decoder-ffmpeg', scene: 'snow-village', width: 1280, height: 720, takenAt: '2012-01-22T09:10:00+08:00', sizeMb: 146.2, camIdx: 4 },
  { id: 'm-34', folderId: 'folder-archive', filename: 'OLD_2014_家庭聚會.mp4', ext: '.mp4', mediaType: 'video', durationMs: 63000, scene: 'dinner-table', width: 1920, height: 1080, takenAt: '2014-09-08T18:55:00+08:00', sizeMb: 71.4, camIdx: 3 },
  { id: 'm-35', folderId: 'folder-archive', filename: 'OLD_2016_京都雪景.jpg', ext: '.jpg', scene: 'snow-village', width: 4800, height: 3200, takenAt: '2016-01-25T08:12:00+08:00', sizeMb: 4.3, camIdx: 1 },
  { id: 'm-36', folderId: 'folder-archive', filename: 'OLD_2017_港口日落.jpg', ext: '.jpg', scene: 'harbor-sunset', width: 4800, height: 3200, takenAt: '2017-10-04T17:44:00+08:00', sizeMb: 5.1, camIdx: 1 },

  // Tokyo Sakura (8)
  { id: 'm-37', folderId: 'folder-tokyo', filename: 'TKY_0201_目黑川櫻花.jpg', ext: '.jpg', scene: 'sakura-river', width: 6000, height: 4000, takenAt: '2025-04-03T10:20:00+08:00', sizeMb: 9.3, fav: true, camIdx: 0 },
  { id: 'm-38', folderId: 'folder-tokyo', filename: 'TKY_0214_河堤人像.jpg', ext: '.jpg', scene: 'sakura-river', width: 4000, height: 6000, takenAt: '2025-04-03T11:05:00+08:00', sizeMb: 7.6, camIdx: 0, faces: [{ personId: 'p-mei', x: 0.3, y: 0.22, w: 0.32, h: 0.32 }] },
  { id: 'm-39', folderId: 'folder-tokyo', filename: 'TKY_0228_新宿夜櫻.jpg', ext: '.jpg', scene: 'ramen-alley', width: 6000, height: 4000, takenAt: '2025-04-03T20:14:00+08:00', sizeMb: 8.7, camIdx: 2 },
  { id: 'm-40', folderId: 'folder-tokyo', filename: 'TKY_0240_河口湖曙光.jpg', ext: '.jpg', scene: 'fuji-dawn', width: 6000, height: 3375, takenAt: '2025-04-04T05:50:00+08:00', sizeMb: 8.0, fav: true, camIdx: 1 },
  { id: 'm-41', folderId: 'folder-tokyo', filename: 'TKY_0255_公園野餐.jpg', ext: '.jpg', scene: 'sakura-river', width: 6000, height: 4000, takenAt: '2025-04-04T13:30:00+08:00', sizeMb: 9.5, camIdx: 1, faces: [{ personId: 'p-leo', x: 0.24, y: 0.26, w: 0.22, h: 0.32 }, { personId: 'p-brandon', x: 0.56, y: 0.25, w: 0.22, h: 0.32 }] },
  { id: 'm-42', folderId: 'folder-tokyo', filename: 'TKY_0268_表參道建築.jpg', ext: '.jpg', scene: 'minimal-arch', width: 4000, height: 5000, takenAt: '2025-04-05T15:02:00+08:00', sizeMb: 6.4, camIdx: 2 },
  { id: 'm-43', folderId: 'folder-tokyo', filename: 'TKY_0277_清晨手沖.heic', ext: '.heic', decoderPluginId: 'decoder-heic', scene: 'coffee-macro', width: 4032, height: 3024, takenAt: '2025-04-06T08:19:00+08:00', sizeMb: 2.7, camIdx: 3 },
  { id: 'm-44', folderId: 'folder-tokyo', filename: 'TKY_0290_歸途藍調.jpg', ext: '.jpg', scene: 'taipei-bluehour', width: 6000, height: 4000, takenAt: '2025-04-06T18:35:00+08:00', sizeMb: 7.5, camIdx: 0 },

  // Taroko (6)
  { id: 'm-45', folderId: 'folder-taroko', filename: 'TRK_0010_燕子口峽谷.jpg', ext: '.jpg', scene: 'taroko-gorge', width: 6000, height: 4000, takenAt: '2025-10-11T09:12:00+08:00', sizeMb: 8.8, fav: true, camIdx: 1 },
  { id: 'm-46', folderId: 'folder-taroko', filename: 'TRK_0018_砂卡礑溪水.jpg', ext: '.jpg', scene: 'taroko-gorge', width: 4000, height: 6000, takenAt: '2025-10-11T11:25:00+08:00', sizeMb: 9.1, camIdx: 1 },
  { id: 'm-47', folderId: 'folder-taroko', filename: 'TRK_0029_林道光束.jpg', ext: '.jpg', scene: 'golden-forest', width: 6000, height: 4000, takenAt: '2025-10-11T14:02:00+08:00', sizeMb: 8.4, camIdx: 0 },
  { id: 'm-48', folderId: 'folder-taroko', filename: 'TRK_0037_七星潭日出.mp4', ext: '.mp4', mediaType: 'video', durationMs: 36000, scene: 'harbor-sunset', width: 3840, height: 2160, takenAt: '2025-10-12T05:58:00+08:00', sizeMb: 59.8, camIdx: 3 },
  { id: 'm-49', folderId: 'folder-taroko', filename: 'TRK_0045_峽谷合影.jpg', ext: '.jpg', scene: 'taroko-gorge', width: 6000, height: 4000, takenAt: '2025-10-12T10:30:00+08:00', sizeMb: 9.0, camIdx: 4, faces: [{ personId: 'p-brandon', x: 0.25, y: 0.24, w: 0.21, h: 0.31 }, { personId: 'p-grandma', x: 0.54, y: 0.26, w: 0.21, h: 0.31 }] },
  { id: 'm-50', folderId: 'folder-taroko', filename: 'TRK_0058_山嵐雪色.jpg', ext: '.jpg', scene: 'snow-village', width: 6000, height: 3375, takenAt: '2025-10-12T15:18:00+08:00', sizeMb: 7.3, camIdx: 2 },

  // Family Dinner (6)
  { id: 'm-51', folderId: 'folder-family', filename: 'FAM_0004_中秋團圓.jpg', ext: '.jpg', scene: 'dinner-table', width: 6000, height: 4000, takenAt: '2025-10-06T19:15:00+08:00', sizeMb: 8.6, fav: true, camIdx: 4, faces: [{ personId: 'p-grandma', x: 0.16, y: 0.22, w: 0.2, h: 0.3 }, { personId: 'p-brandon', x: 0.4, y: 0.2, w: 0.2, h: 0.31 }, { personId: 'p-mei', x: 0.64, y: 0.23, w: 0.2, h: 0.3 }] },
  { id: 'm-52', folderId: 'folder-family', filename: 'FAM_0012_阿嬤生日快樂.jpg', ext: '.jpg', scene: 'dinner-table', width: 4800, height: 3600, takenAt: '2025-06-21T20:02:00+08:00', sizeMb: 7.9, fav: true, camIdx: 4, faces: [{ personId: 'p-grandma', x: 0.36, y: 0.21, w: 0.26, h: 0.35 }] },
  { id: 'm-53', folderId: 'folder-family', filename: 'FAM_0019_切蛋糕.mp4', ext: '.mp4', mediaType: 'video', durationMs: 49000, scene: 'dinner-table', width: 1920, height: 1080, takenAt: '2025-06-21T20:10:00+08:00', sizeMb: 54.1, camIdx: 3 },
  { id: 'm-54', folderId: 'folder-family', filename: 'FAM_0026_飯後咖啡.jpg', ext: '.jpg', scene: 'coffee-macro', width: 4000, height: 4000, takenAt: '2025-06-21T20:55:00+08:00', sizeMb: 5.2, camIdx: 2 },
  { id: 'm-55', folderId: 'folder-family', filename: 'FAM_0034_陽台夜景.jpg', ext: '.jpg', scene: 'taipei-bluehour', width: 6000, height: 4000, takenAt: '2025-06-21T21:40:00+08:00', sizeMb: 7.1, camIdx: 0 },
  { id: 'm-56', folderId: 'folder-family', filename: 'FAM_0041_客廳合照.jpg', ext: '.jpg', scene: 'portrait-warm', width: 6000, height: 4000, takenAt: '2025-01-29T18:22:00+08:00', sizeMb: 8.3, camIdx: 4, faces: [{ personId: 'p-leo', x: 0.22, y: 0.23, w: 0.22, h: 0.32 }, { personId: 'p-u1', x: 0.56, y: 0.24, w: 0.22, h: 0.31 }] },

  // RAW Selected (8)
  { id: 'm-57', folderId: 'folder-raw', filename: '_MG_8801_雪村黎明.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'snow-village', width: 6000, height: 4000, takenAt: '2026-01-14T06:48:00+08:00', sizeMb: 31.4, fav: true, camIdx: 4 },
  { id: 'm-58', folderId: 'folder-raw', filename: '_MG_8814_紅葉光影.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'maple-bridge', width: 6000, height: 4000, takenAt: '2026-11-19T10:14:00+08:00', sizeMb: 33.8, camIdx: 4 },
  { id: 'm-59', folderId: 'folder-raw', filename: '_MG_8829_峽谷霧氣.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'taroko-gorge', width: 4000, height: 6000, takenAt: '2025-10-11T08:40:00+08:00', sizeMb: 29.6, camIdx: 4 },
  { id: 'm-60', folderId: 'folder-raw', filename: '_MG_8842_海岸暮光.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'harbor-sunset', width: 6000, height: 3375, takenAt: '2026-08-12T18:35:00+08:00', sizeMb: 30.2, camIdx: 4 },
  { id: 'm-61', folderId: 'folder-raw', filename: '_MG_8856_金光森林.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'golden-forest', width: 6000, height: 4000, takenAt: '2026-11-19T08:20:00+08:00', sizeMb: 34.1, camIdx: 4 },
  { id: 'm-62', folderId: 'folder-raw', filename: '_MG_8869_櫻花川畔.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'sakura-river', width: 6000, height: 4000, takenAt: '2025-04-03T09:50:00+08:00', sizeMb: 32.5, camIdx: 4 },
  { id: 'm-63', folderId: 'folder-raw', filename: '_MG_8881_法觀寺塔.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'kyoto-twilight', width: 4000, height: 6000, takenAt: '2026-11-18T17:52:00+08:00', sizeMb: 31.9, camIdx: 4 },
  { id: 'm-64', folderId: 'folder-raw', filename: '_MG_8895_肖像母版.cr3', ext: '.cr3', decoderPluginId: 'decoder-raw', scene: 'portrait-warm', width: 4000, height: 5000, takenAt: '2026-12-12T15:25:00+08:00', sizeMb: 28.7, camIdx: 4, faces: [{ personId: 'p-mei', x: 0.3, y: 0.21, w: 0.32, h: 0.33 }] },
]

export const INITIAL_MEDIA_ITEMS: MediaItem[] = SEED_ITEMS.map((seed) => {
  const folder = INITIAL_FOLDERS[seed.folderId]
  const renderFaces: FaceRenderSpec[] = (seed.faces ?? []).map((f) => ({
    ...PERSON_LOOKS[f.personId],
    bbox: { x: f.x, y: f.y, w: f.w, h: f.h },
  }))
  const { url, palette } = generateSceneSvg({
    id: seed.id,
    scene: seed.scene,
    width: seed.width,
    height: seed.height,
    faces: renderFaces,
  })
  const cam = CAMERAS[seed.camIdx]
  const isVideo = seed.mediaType === 'video'

  return {
    id: seed.id,
    folderId: seed.folderId,
    fullPath: `${folder.fullPath}\\${seed.filename}`,
    filename: seed.filename,
    ext: seed.ext,
    mediaType: isVideo ? 'video' : 'image',
    decoderPluginId: seed.decoderPluginId,
    width: seed.width,
    height: seed.height,
    sizeBytes: Math.round(seed.sizeMb * 1024 * 1024),
    durationMs: seed.durationMs,
    takenAt: seed.takenAt,
    exif: isVideo
      ? {
          camera: seed.ext === '.avi' ? 'Canon PowerShot S5 IS' : cam.camera,
          codec: seed.ext === '.avi' ? 'MJPEG / PCM (舊版)' : 'H.264 / AAC',
          colorSpace: 'Rec.709',
        }
      : cam,
    isFavorite: Boolean(seed.fav),
    faces: (seed.faces ?? []).map((f, idx) => ({
      id: `${seed.id}-f${idx}`,
      personId: f.personId,
      bbox: { x: f.x, y: f.y, w: f.w, h: f.h },
      confidence: Number((0.94 + ((idx + seed.id.length) % 5) * 0.01).toFixed(2)),
    })),
    thumbUrl: url,
    fullUrl: url,
    scenePalette: palette,
    aiCaptionPlaceholder: seed.caption,
  }
})

export const INITIAL_EDIT_RECIPES: Record<string, CropRecipe> = {
  'm-05': {
    x: 0.06,
    y: 0.06,
    w: 0.88,
    h: 0.88,
    aspectPreset: '16:9',
    straightenDeg: -1.5,
    rotate90: 0,
    updatedAt: '2026-12-22T21:10:00+08:00',
  },
  'm-13': {
    x: 0.08,
    y: 0.04,
    w: 0.84,
    h: 0.84,
    aspectPreset: '4:3',
    straightenDeg: 0.8,
    rotate90: 0,
    updatedAt: '2026-12-23T14:40:00+08:00',
  },
}

export const INITIAL_PLUGINS: PluginManifest[] = [
  {
    id: 'decoder-heic',
    name: 'HEIC / HEIF 解碼器',
    version: '1.2.0',
    category: 'decoder',
    description: '支援 iPhone 與現代相機拍攝的 .heic / .heif 靜態照片縮圖與檢視轉碼（libheif）。',
    enabled: true,
    installed: true,
    capabilities: ['.heic', '.heif'],
    healthStatus: 'healthy',
    installHint: 'Phase 2 將自動檢測本機 libheif / heif-convert。',
  },
  {
    id: 'decoder-raw',
    name: 'RAW 數位底片解碼器',
    version: '1.0.4',
    category: 'decoder',
    description: '優先抽取 .cr2 / .cr3 / .arw / .nef / .dng 內嵌 JPEG 預覽，全尺寸檢視時呼叫外部解碼。',
    enabled: true,
    installed: true,
    capabilities: ['.cr2', '.cr3', '.arw', '.nef', '.dng', '.raf'],
    healthStatus: 'healthy',
    installHint: '內建快速預覽抽取，可選接 RawTherapee CLI / LibRaw。',
  },
  {
    id: 'decoder-ffmpeg',
    name: 'FFmpeg 影音轉碼外掛',
    version: '0.9.1',
    category: 'decoder',
    description: '處理舊款 .avi / .wmv / .mkv / .mts 縮圖抽取與即時串流轉碼。預設關閉，方便體驗缺少外掛提示卡片。',
    enabled: false,
    installed: true,
    capabilities: ['.avi', '.wmv', '.mkv', '.mts', '.mov', 'HEVC'],
    healthStatus: 'disabled',
    installHint: '點擊右側開關即可即時啟用並解鎖老影片歸檔中的 .avi 預覽。',
  },
  {
    id: 'editor-crop',
    name: 'Crop 裁切與拉直',
    version: '1.0.0',
    category: 'editor',
    description: '第一個標準非破壞性 EditPlugin：支援自由/固定長寬比、三分線輔助、角度拉直與 90° 旋轉。',
    enabled: true,
    installed: true,
    builtIn: true,
    capabilities: ['非破壞性 Recipe', '比例鎖定', 'Straighten', '另存新檔匯出'],
    healthStatus: 'healthy',
  },
  {
    id: 'editor-tone',
    name: '基礎調圖與色彩',
    version: '0.1.0-plan',
    category: 'editor',
    description: '曝光、對比、高光陰影、色溫與飽和度滑桿（保留 EditPlugin 擴充位）。',
    enabled: false,
    installed: false,
    phaseLabel: 'Phase 4',
    capabilities: ['曝光/對比', '色溫/色調', '即時預覽'],
    healthStatus: 'planned',
  },
  {
    id: 'editor-esrgan',
    name: 'AI 影像放大 (Real-ESRGAN)',
    version: '0.1.0-plan',
    category: 'editor',
    description: '透過 ONNX Runtime DirectML 對老照片進行 2× / 4× 超解析度重建。',
    enabled: false,
    installed: false,
    phaseLabel: 'Phase 4',
    capabilities: ['ONNX DirectML', '2× / 4× 放大'],
    healthStatus: 'planned',
  },
  {
    id: 'search-fts5',
    name: '關鍵字全文搜尋 (FTS5)',
    version: '1.0.0',
    category: 'search',
    description: '即時搜尋檔名、中文資料夾路徑、副檔名、拍攝日期與相機機身型號。',
    enabled: true,
    installed: true,
    builtIn: true,
    capabilities: ['檔名/路徑', 'EXIF 相機', '日期區間'],
    healthStatus: 'healthy',
  },
  {
    id: 'search-faces',
    name: 'AI 人臉辨識與搜尋',
    version: '0.3.0-preview',
    category: 'search',
    description: 'SCRFD + ArcFace ONNX（DirectML 自動降級 CPU），跨資料夾找尋相同人物。',
    enabled: true,
    installed: true,
    phaseLabel: 'Phase 3',
    capabilities: ['人臉分群', '人物篩選', 'DirectML/CPU'],
    healthStatus: 'healthy',
  },
]

export const INITIAL_ALBUM_MEDIA_IDS: Record<string, string[]> = {
  'alb-kyoto': ['m-01', 'm-02', 'm-05', 'm-08', 'm-09'],
  'alb-summer': ['m-13', 'm-14', 'm-15', 'm-20'],
}

const mockMediaById = new Map(INITIAL_MEDIA_ITEMS.map((m) => [m.id, m]))

export const INITIAL_ALBUMS: Album[] = [
  {
    id: 'alb-kyoto',
    name: '京都紅葉精選',
    coverMediaId: 'm-05',
    coverThumbUrl: mockMediaById.get('m-05')?.thumbUrl ?? null,
    itemCount: INITIAL_ALBUM_MEDIA_IDS['alb-kyoto'].length,
    createdAt: '2026-11-22T10:00:00+08:00',
    updatedAt: '2026-12-20T18:30:00+08:00',
  },
  {
    id: 'alb-summer',
    name: '海島夏日',
    coverMediaId: 'm-13',
    coverThumbUrl: mockMediaById.get('m-13')?.thumbUrl ?? null,
    itemCount: INITIAL_ALBUM_MEDIA_IDS['alb-summer'].length,
    createdAt: '2026-08-20T09:15:00+08:00',
    updatedAt: '2026-12-10T21:00:00+08:00',
  },
]

const MOCK_TODAY_KEY = '2026-12-31'

export function buildMockMemoriesOverview(
  enabled: boolean,
  lastSeenDate: string,
  seedSalt = 0,
): MemoriesOverview {
  if (!enabled) {
    return {
      enabled: false,
      dateKey: MOCK_TODAY_KEY,
      lastSeenDate,
      hasUnseen: false,
      cards: [],
    }
  }

  const spotlightOptions: Array<{
    personId: string
    personName: string
    coverMediaId: string
    mediaIds: string[]
  }> = [
    {
      personId: 'p-mei',
      personName: '小美',
      coverMediaId: 'm-38',
      mediaIds: ['m-02', 'm-08', 'm-15', 'm-38', 'm-51', 'm-64'],
    },
    {
      personId: 'p-brandon',
      personName: 'Brandon',
      coverMediaId: 'm-25',
      mediaIds: ['m-02', 'm-15', 'm-25', 'm-41', 'm-49', 'm-51'],
    },
    {
      personId: 'p-grandma',
      personName: '阿嬤',
      coverMediaId: 'm-20',
      mediaIds: ['m-20', 'm-49', 'm-51', 'm-52'],
    },
  ]

  const revisitOptions: Array<{
    folderId: string
    folderName: string
    year: number
    coverMediaId: string
    mediaIds: string[]
  }> = [
    {
      folderId: 'folder-tokyo',
      folderName: '東京賞櫻',
      year: 2025,
      coverMediaId: 'm-37',
      mediaIds: ['m-37', 'm-38', 'm-39', 'm-40', 'm-41', 'm-42', 'm-43', 'm-44'],
    },
    {
      folderId: 'folder-taroko',
      folderName: '花蓮太魯閣',
      year: 2025,
      coverMediaId: 'm-45',
      mediaIds: ['m-45', 'm-46', 'm-47', 'm-49', 'm-50'],
    },
    {
      folderId: 'folder-family',
      folderName: '家庭聚餐',
      year: 2025,
      coverMediaId: 'm-51',
      mediaIds: ['m-51', 'm-52', 'm-54', 'm-55', 'm-56'],
    },
  ]

  const spot = spotlightOptions[Math.abs(seedSalt) % spotlightOptions.length]
  const rev = revisitOptions[Math.abs(seedSalt) % revisitOptions.length]

  const cards: MemoryCard[] = [
    {
      id: `on-this-day-${MOCK_TODAY_KEY}`,
      slot: 'on_this_day',
      titleKey: 'memories.slot.onThisDay',
      titleParams: { month: '12', day: '31', spanYears: '10' },
      personId: null,
      personName: null,
      folderId: null,
      folderName: null,
      year: 2016,
      month: 12,
      spanYears: 10,
      subtitleHint: '2016',
      coverMediaId: 'm-35',
      coverThumbUrl: mockMediaById.get('m-35')?.thumbUrl ?? null,
      mediaIds: ['m-35', 'm-36', 'm-57', 'm-58', 'm-59', 'm-60'],
      itemCount: 6,
      canShuffle: false,
      dateKey: MOCK_TODAY_KEY,
    },
    {
      id: `person-spotlight-${spot.personId}`,
      slot: 'person_spotlight',
      titleKey: 'memories.slot.personSpotlight',
      titleParams: { name: spot.personName },
      personId: spot.personId,
      personName: spot.personName,
      folderId: null,
      folderName: null,
      year: null,
      month: null,
      spanYears: null,
      subtitleHint: spot.personName,
      coverMediaId: spot.coverMediaId,
      coverThumbUrl: mockMediaById.get(spot.coverMediaId)?.thumbUrl ?? null,
      mediaIds: spot.mediaIds,
      itemCount: spot.mediaIds.length,
      canShuffle: true,
      dateKey: MOCK_TODAY_KEY,
    },
    {
      id: `revisit-folder-${rev.folderId}`,
      slot: 'revisit_moment',
      titleKey: 'memories.slot.revisitMoment',
      titleParams: { folder: rev.folderName, year: String(rev.year) },
      personId: null,
      personName: null,
      folderId: rev.folderId,
      folderName: rev.folderName,
      year: rev.year,
      month: null,
      spanYears: 1,
      subtitleHint: String(rev.year),
      coverMediaId: rev.coverMediaId,
      coverThumbUrl: mockMediaById.get(rev.coverMediaId)?.thumbUrl ?? null,
      mediaIds: rev.mediaIds,
      itemCount: rev.mediaIds.length,
      canShuffle: true,
      dateKey: MOCK_TODAY_KEY,
    },
    {
      id: `year-in-review-2026`,
      slot: 'year_in_review',
      titleKey: 'memories.slot.yearInReview',
      titleParams: { year: '2026' },
      personId: null,
      personName: null,
      folderId: null,
      folderName: null,
      year: 2026,
      month: null,
      spanYears: null,
      subtitleHint: '2026',
      coverMediaId: 'm-02',
      coverThumbUrl: mockMediaById.get('m-02')?.thumbUrl ?? null,
      mediaIds: ['m-02', 'm-08', 'm-15', 'm-25', 'm-38', 'm-41', 'm-49', 'm-51'],
      itemCount: 8,
      canShuffle: false,
      dateKey: MOCK_TODAY_KEY,
    },
  ]

  return {
    enabled: true,
    dateKey: MOCK_TODAY_KEY,
    lastSeenDate,
    hasUnseen: cards.length > 0 && lastSeenDate !== MOCK_TODAY_KEY,
    cards,
  }
}
