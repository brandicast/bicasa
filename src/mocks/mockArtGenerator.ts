import type { FaceBbox } from '@/types/bicasa'

export type SceneKind =
  | 'kyoto-twilight'
  | 'fuji-dawn'
  | 'okinawa-cove'
  | 'taipei-bluehour'
  | 'golden-forest'
  | 'maple-bridge'
  | 'ramen-alley'
  | 'coffee-macro'
  | 'snow-village'
  | 'harbor-sunset'
  | 'minimal-arch'
  | 'portrait-warm'
  | 'sakura-river'
  | 'taroko-gorge'
  | 'dinner-table'
  | 'home-video'

export interface FaceRenderSpec {
  bbox: FaceBbox
  skin: string
  hair: string
  shirt: string
  hairStyle: 'short' | 'long' | 'bun' | 'cap'
  glasses?: boolean
  smile?: boolean
}

function toDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

function rand(seed: number, step: number): number {
  const x = Math.sin(seed * 0.001 + step * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

function renderFaceFigure(spec: FaceRenderSpec, w: number, h: number): string {
  const cx = (spec.bbox.x + spec.bbox.w / 2) * w
  const cy = (spec.bbox.y + spec.bbox.h / 2) * h
  const fw = spec.bbox.w * w
  const fh = spec.bbox.h * h
  const rx = fw * 0.34
  const ry = fh * 0.42
  const shoulderY = cy + ry * 1.15
  const shoulderW = fw * 1.15

  const hairBack =
    spec.hairStyle === 'long'
      ? `<ellipse cx="${cx}" cy="${cy + ry * 0.35}" rx="${rx * 1.25}" ry="${ry * 1.38}" fill="${spec.hair}"/>`
      : spec.hairStyle === 'bun'
        ? `<circle cx="${cx}" cy="${cy - ry * 0.95}" r="${rx * 0.46}" fill="${spec.hair}"/><ellipse cx="${cx}" cy="${cy - ry * 0.1}" rx="${rx * 1.1}" ry="${ry * 1.05}" fill="${spec.hair}"/>`
        : ''

  const hairFront =
    spec.hairStyle === 'cap'
      ? `<path d="M ${cx - rx * 1.06} ${cy - ry * 0.42} Q ${cx} ${cy - ry * 1.56} ${cx + rx * 1.06} ${cy - ry * 0.42} Z" fill="${spec.shirt}"/><rect x="${cx - rx * 1.12}" y="${cy - ry * 0.5}" width="${rx * 2.24}" height="${ry * 0.16}" rx="4" fill="${spec.hair}"/>`
      : `<path d="M ${cx - rx * 1.05} ${cy - ry * 0.05} Q ${cx - rx * 0.6} ${cy - ry * 1.38} ${cx} ${cy - ry * 1.24} Q ${cx + rx * 0.72} ${cy - ry * 1.38} ${cx + rx * 1.06} ${cy - ry * 0.02} Q ${cx + rx * 0.45} ${cy - ry * 0.56} ${cx - rx * 0.1} ${cy - ry * 0.48} Q ${cx - rx * 0.65} ${cy - ry * 0.58} ${cx - rx * 1.05} ${cy - ry * 0.05} Z" fill="${spec.hair}"/>`

  const glasses = spec.glasses
    ? `<g fill="none" stroke="#18181b" stroke-width="${Math.max(1.5, fw * 0.028)}" opacity="0.82">
         <rect x="${cx - rx * 0.62}" y="${cy - ry * 0.12}" width="${rx * 0.5}" height="${ry * 0.28}" rx="${rx * 0.1}"/>
         <rect x="${cx + rx * 0.12}" y="${cy - ry * 0.12}" width="${rx * 0.5}" height="${ry * 0.28}" rx="${rx * 0.1}"/>
         <line x1="${cx - rx * 0.12}" y1="${cy}" x2="${cx + rx * 0.12}" y2="${cy}"/>
       </g>`
    : ''

  return `
    <g>
      <path d="M ${cx - shoulderW} ${h + 12} Q ${cx - shoulderW * 0.85} ${shoulderY} ${cx} ${shoulderY - ry * 0.05} Q ${cx + shoulderW * 0.85} ${shoulderY} ${cx + shoulderW} ${h + 12} Z" fill="${spec.shirt}" />
      <rect x="${cx - rx * 0.34}" y="${cy + ry * 0.72}" width="${rx * 0.68}" height="${ry * 0.55}" rx="${rx * 0.25}" fill="${spec.skin}" opacity="0.96"/>
      ${hairBack}
      <ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${spec.skin}"/>
      <ellipse cx="${cx - rx * 0.96}" cy="${cy + ry * 0.05}" rx="${rx * 0.15}" ry="${ry * 0.22}" fill="${spec.skin}"/>
      <ellipse cx="${cx + rx * 0.96}" cy="${cy + ry * 0.05}" rx="${rx * 0.15}" ry="${ry * 0.22}" fill="${spec.skin}"/>
      <ellipse cx="${cx - rx * 0.38}" cy="${cy + ry * 0.18}" rx="${rx * 0.18}" ry="${ry * 0.09}" fill="#e28c8c" opacity="0.24"/>
      <ellipse cx="${cx + rx * 0.38}" cy="${cy + ry * 0.18}" rx="${rx * 0.18}" ry="${ry * 0.09}" fill="#e28c8c" opacity="0.24"/>
      <circle cx="${cx - rx * 0.36}" cy="${cy - ry * 0.02}" r="${Math.max(2, rx * 0.095)}" fill="#1f1f23"/>
      <circle cx="${cx + rx * 0.36}" cy="${cy - ry * 0.02}" r="${Math.max(2, rx * 0.095)}" fill="#1f1f23"/>
      <circle cx="${cx - rx * 0.33}" cy="${cy - ry * 0.05}" r="${Math.max(1, rx * 0.032)}" fill="#fff" opacity="0.85"/>
      <circle cx="${cx + rx * 0.39}" cy="${cy - ry * 0.05}" r="${Math.max(1, rx * 0.032)}" fill="#fff" opacity="0.85"/>
      ${glasses}
      <path d="M ${cx - rx * 0.24} ${cy + ry * 0.36} Q ${cx} ${cy + ry * (spec.smile === false ? 0.42 : 0.56)} ${cx + rx * 0.24} ${cy + ry * 0.36}" fill="none" stroke="#8f5349" stroke-width="${Math.max(1.6, fw * 0.024)}" stroke-linecap="round" opacity="0.72"/>
      ${hairFront}
    </g>
  `
}

export function generateAvatarSvg(spec: Omit<FaceRenderSpec, 'bbox'>, bg: string): string {
  const w = 240
  const h = 240
  const fullSpec: FaceRenderSpec = {
    ...spec,
    bbox: { x: 0.16, y: 0.14, w: 0.68, h: 0.7 },
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
    <defs>
      <radialGradient id="ag" cx="35%" cy="28%" r="78%">
        <stop offset="0%" stop-color="${bg}" stop-opacity="1"/>
        <stop offset="100%" stop-color="#18181c" stop-opacity="1"/>
      </radialGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#ag)"/>
    ${renderFaceFigure(fullSpec, w, h)}
  </svg>`
  return toDataUri(svg)
}

export function generateSceneSvg(opts: {
  id: string
  scene: SceneKind
  width: number
  height: number
  faces?: FaceRenderSpec[]
}): { url: string; palette: { primary: string; secondary: string; accent: string } } {
  const w = 960
  const h = Math.max(480, Math.round((960 * opts.height) / opts.width))
  const seed = hashSeed(opts.id)
  const drift = (rand(seed, 1) - 0.5) * 60

  let defs = ''
  let layers = ''
  let palette = { primary: '#1e293b', secondary: '#0f172a', accent: '#f59e0b' }

  switch (opts.scene) {
    case 'kyoto-twilight':
      palette = { primary: '#2d2246', secondary: '#13162b', accent: '#f97316' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#151b38"/>
        <stop offset="52%" stop-color="#47305c"/>
        <stop offset="82%" stop-color="#c46a4d"/>
        <stop offset="100%" stop-color="#f3a668"/>
      </linearGradient>
      <radialGradient id="glow" cx="50%" cy="76%" r="48%">
        <stop offset="0%" stop-color="#ffba6b" stop-opacity="0.65"/>
        <stop offset="100%" stop-color="#ffba6b" stop-opacity="0"/>
      </radialGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <rect width="${w}" height="${h}" fill="url(#glow)"/>
        <path d="M 0 ${h * 0.72} Q ${w * 0.25} ${h * 0.58} ${w * 0.55} ${h * 0.68} T ${w} ${h * 0.63} L ${w} ${h} L 0 ${h} Z" fill="#181524"/>
        <g transform="translate(${w * 0.62 + drift * 0.5}, ${h * 0.22})" fill="#12101a">
          <rect x="-12" y="${h * 0.42}" width="24" height="${h * 0.14}"/>
          <polygon points="-58,${h * 0.42} 58,${h * 0.42} 34,${h * 0.36} -34,${h * 0.36}"/>
          <rect x="-24" y="${h * 0.3}" width="48" height="${h * 0.06}"/>
          <polygon points="-50,${h * 0.3} 50,${h * 0.3} 28,${h * 0.24} -28,${h * 0.24}"/>
          <rect x="-18" y="${h * 0.19}" width="36" height="${h * 0.05}"/>
          <polygon points="-42,${h * 0.19} 42,${h * 0.19} 22,${h * 0.13} -22,${h * 0.13}"/>
          <polygon points="-32,${h * 0.13} 32,${h * 0.13} 0,${h * 0.03}"/>
          <rect x="-2" y="-12" width="4" height="${h * 0.05}"/>
        </g>
        <path d="M 0 ${h * 0.8} L ${w} ${h * 0.75} L ${w} ${h} L 0 ${h} Z" fill="#0d0b14"/>
        <circle cx="${w * 0.16}" cy="${h * 0.74}" r="14" fill="#ffb35c" opacity="0.9"/>
        <circle cx="${w * 0.25}" cy="${h * 0.77}" r="10" fill="#ff9f43" opacity="0.82"/>
        <circle cx="${w * 0.36}" cy="${h * 0.79}" r="9" fill="#ffb35c" opacity="0.72"/>
        <circle cx="${w * 0.84}" cy="${h * 0.74}" r="13" fill="#ff9e4a" opacity="0.85"/>
        <circle cx="${w * 0.76}" cy="${h * 0.76}" r="10" fill="#ffc078" opacity="0.7"/>
      `
      break

    case 'fuji-dawn':
      palette = { primary: '#3b4f78', secondary: '#1b2438', accent: '#f5b79c' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#1e2f52"/>
        <stop offset="48%" stop-color="#6b7da8"/>
        <stop offset="80%" stop-color="#e8b8a8"/>
        <stop offset="100%" stop-color="#f7dac4"/>
      </linearGradient>
      <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#8b8ea8"/>
        <stop offset="100%" stop-color="#1d273c"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <circle cx="${w * 0.78 + drift * 0.4}" cy="${h * 0.48}" r="54" fill="#ffe7c7" opacity="0.82"/>
        <path d="M 0 ${h * 0.7} L ${w * 0.32} ${h * 0.56} L ${w * 0.46} ${h * 0.31} L ${w * 0.54} ${h * 0.31} L ${w * 0.68} ${h * 0.56} L ${w} ${h * 0.7} Z" fill="#2c3a59"/>
        <path d="M ${w * 0.46} ${h * 0.31} L ${w * 0.54} ${h * 0.31} L ${w * 0.59} ${h * 0.41} L ${w * 0.54} ${h * 0.39} L ${w * 0.5} ${h * 0.44} L ${w * 0.46} ${h * 0.39} L ${w * 0.41} ${h * 0.41} Z" fill="#eef2ff" opacity="0.92"/>
        <rect y="${h * 0.7}" width="${w}" height="${h * 0.3}" fill="url(#water)"/>
        <path d="M ${w * 0.36} ${h * 0.7} L ${w * 0.5} ${h * 0.94} L ${w * 0.64} ${h * 0.7} Z" fill="#3a4869" opacity="0.34"/>
        <line x1="${w * 0.12}" y1="${h * 0.78}" x2="${w * 0.88}" y2="${h * 0.78}" stroke="#ffffff" stroke-opacity="0.2" stroke-width="2"/>
        <line x1="${w * 0.25}" y1="${h * 0.84}" x2="${w * 0.75}" y2="${h * 0.84}" stroke="#ffd7ba" stroke-opacity="0.22" stroke-width="1.5"/>
      `
      break

    case 'okinawa-cove':
      palette = { primary: '#0e7490', secondary: '#064e5f', accent: '#67e8f9' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#38bdf8"/>
        <stop offset="48%" stop-color="#9be7ff"/>
        <stop offset="50%" stop-color="#0ea5b7"/>
        <stop offset="76%" stop-color="#0891b2"/>
        <stop offset="100%" stop-color="#155e75"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <ellipse cx="${w * 0.24}" cy="${h * 0.24}" rx="120" ry="26" fill="#fff" opacity="0.58"/>
        <ellipse cx="${w * 0.72 + drift}" cy="${h * 0.19}" rx="150" ry="30" fill="#fff" opacity="0.52"/>
        <path d="M 0 ${h * 0.58} Q ${w * 0.28} ${h * 0.42} ${w * 0.48} ${h * 0.58} Z" fill="#1e4b45"/>
        <path d="M 0 ${h * 0.82} Q ${w * 0.35} ${h * 0.72} ${w * 0.72} ${h * 0.86} L ${w} ${h * 0.9} L ${w} ${h} L 0 ${h} Z" fill="#e7d9be"/>
        <path d="M 0 ${h * 0.8} Q ${w * 0.35} ${h * 0.69} ${w * 0.74} ${h * 0.84} L ${w} ${h * 0.88}" fill="none" stroke="#ffffff" stroke-width="5" opacity="0.72"/>
        <circle cx="${w * 0.82}" cy="${h * 0.16}" r="36" fill="#fff7d6" opacity="0.88"/>
      `
      break

    case 'taipei-bluehour':
      palette = { primary: '#1d3257', secondary: '#0b1324', accent: '#38bdf8' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0b1530"/>
        <stop offset="58%" stop-color="#1e3c72"/>
        <stop offset="100%" stop-color="#3c6ea8"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <path d="M 0 ${h * 0.78} Q ${w * 0.3} ${h * 0.62} ${w * 0.6} ${h * 0.76} T ${w} ${h * 0.7} L ${w} ${h} L 0 ${h} Z" fill="#0d1526"/>
        <g transform="translate(${w * 0.5 + drift * 0.3}, ${h * 0.12})" fill="#192842">
          <rect x="-4" y="0" width="8" height="${h * 0.14}"/>
          <polygon points="-18,${h * 0.14} 18,${h * 0.14} 14,${h * 0.24} -14,${h * 0.24}"/>
          <polygon points="-24,${h * 0.24} 24,${h * 0.24} 18,${h * 0.35} -18,${h * 0.35}"/>
          <polygon points="-28,${h * 0.35} 28,${h * 0.35} 21,${h * 0.46} -21,${h * 0.46}"/>
          <polygon points="-32,${h * 0.46} 32,${h * 0.46} 24,${h * 0.57} -24,${h * 0.57}"/>
          <polygon points="-38,${h * 0.57} 38,${h * 0.57} 30,${h * 0.72} -30,${h * 0.72}"/>
          <rect x="-2" y="${h * 0.28}" width="4" height="${h * 0.32}" fill="#7dd3fc" opacity="0.65"/>
        </g>
        ${Array.from({ length: 18 }, (_, i) => {
          const bx = i * (w / 17)
          const bh = 60 + rand(seed, i + 4) * 140
          return `<rect x="${bx}" y="${h - bh}" width="${w / 22}" height="${bh}" fill="#0a101d"/>
            <rect x="${bx + 6}" y="${h - bh + 14}" width="6" height="4" fill="#fbbf24" opacity="0.72"/>
            <rect x="${bx + 18}" y="${h - bh + 28}" width="6" height="4" fill="#7dd3fc" opacity="0.65"/>`
        }).join('')}
      `
      break

    case 'golden-forest':
      palette = { primary: '#445834', secondary: '#1c2416', accent: '#eab308' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#1e2a17"/>
        <stop offset="50%" stop-color="#4e6333"/>
        <stop offset="100%" stop-color="#b88f46"/>
      </linearGradient>
      <radialGradient id="sun" cx="76%" cy="22%" r="60%">
        <stop offset="0%" stop-color="#ffe8a3" stop-opacity="0.75"/>
        <stop offset="100%" stop-color="#ffe8a3" stop-opacity="0"/>
      </radialGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <rect width="${w}" height="${h}" fill="url(#sun)"/>
        ${Array.from({ length: 10 }, (_, i) => {
          const x = i * (w / 9) + (rand(seed, i + 2) - 0.5) * 35
          const tw = 22 + rand(seed, i + 12) * 36
          return `<rect x="${x}" y="0" width="${tw}" height="${h}" fill="${i % 2 === 0 ? '#182113' : '#25311c'}" opacity="${0.55 + rand(seed, i + 20) * 0.4}"/>`
        }).join('')}
        <polygon points="${w * 0.72},0 ${w * 0.88},0 ${w * 0.3},${h} ${w * 0.08},${h}" fill="#fff1bf" opacity="0.11"/>
        <polygon points="${w * 0.62},0 ${w * 0.7},0 ${w * 0.54},${h} ${w * 0.38},${h}" fill="#ffe9a6" opacity="0.09"/>
      `
      break

    case 'maple-bridge':
      palette = { primary: '#7f2f24', secondary: '#2d1514', accent: '#f97316' }
      defs = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#3b1918"/>
        <stop offset="55%" stop-color="#7c2d23"/>
        <stop offset="100%" stop-color="#1e1b22"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#bg)"/>
        <circle cx="${w * 0.22}" cy="${h * 0.26}" r="160" fill="#c2410c" opacity="0.58"/>
        <circle cx="${w * 0.78}" cy="${h * 0.2}" r="190" fill="#dc2626" opacity="0.45"/>
        <circle cx="${w * 0.45}" cy="${h * 0.14}" r="140" fill="#f59e0b" opacity="0.4"/>
        <path d="M ${w * 0.08} ${h * 0.72} Q ${w * 0.5} ${h * 0.46} ${w * 0.92} ${h * 0.72} L ${w * 0.92} ${h * 0.79} Q ${w * 0.5} ${h * 0.55} ${w * 0.08} ${h * 0.79} Z" fill="#b91c1c"/>
        <rect y="${h * 0.78}" width="${w}" height="${h * 0.22}" fill="#141925" opacity="0.88"/>
        <line x1="${w * 0.2}" y1="${h * 0.86}" x2="${w * 0.8}" y2="${h * 0.86}" stroke="#fb923c" stroke-opacity="0.35" stroke-width="3"/>
      `
      break

    case 'ramen-alley':
      palette = { primary: '#2b2434', secondary: '#141219', accent: '#f43f5e' }
      defs = `<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#0f111c"/>
        <stop offset="65%" stop-color="#231b2b"/>
        <stop offset="100%" stop-color="#141217"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#bg)"/>
        <rect x="0" y="0" width="${w * 0.28}" height="${h}" fill="#16141d"/>
        <rect x="${w * 0.72}" y="0" width="${w * 0.28}" height="${h}" fill="#13121a"/>
        <rect x="${w * 0.24}" y="${h * 0.16}" width="54" height="128" rx="8" fill="#fb923c" opacity="0.9"/>
        <rect x="${w * 0.7}" y="${h * 0.24}" width="62" height="110" rx="8" fill="#f43f5e" opacity="0.85"/>
        <ellipse cx="${w * 0.34}" cy="${h * 0.45}" rx="22" ry="30" fill="#fde047" opacity="0.92"/>
        <ellipse cx="${w * 0.64}" cy="${h * 0.42}" rx="20" ry="28" fill="#fb7185" opacity="0.88"/>
        <ellipse cx="${w * 0.5}" cy="${h * 0.88}" rx="210" ry="52" fill="#f97316" opacity="0.18"/>
        <rect x="${w * 0.44}" y="${h * 0.82}" width="96" height="44" rx="14" fill="#fb923c" opacity="0.16"/>
      `
      break

    case 'coffee-macro':
      palette = { primary: '#4e3528', secondary: '#1c1310', accent: '#d6a273' }
      defs = `<radialGradient id="bg" cx="50%" cy="48%" r="65%">
        <stop offset="0%" stop-color="#6b4834"/>
        <stop offset="55%" stop-color="#2e1f18"/>
        <stop offset="100%" stop-color="#140e0b"/>
      </radialGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#bg)"/>
        <circle cx="${w * 0.5}" cy="${h * 0.5}" r="${Math.min(w, h) * 0.31}" fill="#d6ccc2" opacity="0.12"/>
        <circle cx="${w * 0.5}" cy="${h * 0.5}" r="${Math.min(w, h) * 0.25}" fill="#e6dfd8"/>
        <circle cx="${w * 0.5}" cy="${h * 0.5}" r="${Math.min(w, h) * 0.21}" fill="#5c3824"/>
        <path d="M ${w * 0.5} ${h * 0.5 - 32} C ${w * 0.5 - 48} ${h * 0.5 - 66} ${w * 0.5 - 60} ${h * 0.5 - 6} ${w * 0.5} ${h * 0.5 + 34} C ${w * 0.5 + 60} ${h * 0.5 - 6} ${w * 0.5 + 48} ${h * 0.5 - 66} ${w * 0.5} ${h * 0.5 - 32} Z" fill="#f3ebe1" opacity="0.9"/>
      `
      break

    case 'snow-village':
      palette = { primary: '#64748b', secondary: '#1e293b', accent: '#cbd5e1' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#334155"/>
        <stop offset="55%" stop-color="#94a3b8"/>
        <stop offset="100%" stop-color="#e2e8f0"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <path d="M 0 ${h * 0.62} L ${w * 0.26} ${h * 0.4} L ${w * 0.55} ${h * 0.62} L ${w * 0.8} ${h * 0.36} L ${w} ${h * 0.58} L ${w} ${h} L 0 ${h} Z" fill="#cbd5e1"/>
        <path d="M 0 ${h * 0.72} Q ${w * 0.5} ${h * 0.64} ${w} ${h * 0.75} L ${w} ${h} L 0 ${h} Z" fill="#f1f5f9"/>
        <polygon points="${w * 0.32},${h * 0.74} ${w * 0.48},${h * 0.56} ${w * 0.64},${h * 0.74}" fill="#475569"/>
        <rect x="${w * 0.38}" y="${h * 0.68}" width="26" height="22" fill="#fcd34d" opacity="0.88"/>
        <rect x="${w * 0.48}" y="${h * 0.68}" width="26" height="22" fill="#fbbf24" opacity="0.82"/>
      `
      break

    case 'harbor-sunset':
      palette = { primary: '#7c3f58', secondary: '#1f1d36', accent: '#fb923c' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#282b5c"/>
        <stop offset="42%" stop-color="#8b476e"/>
        <stop offset="70%" stop-color="#f28c5e"/>
        <stop offset="72%" stop-color="#1e243d"/>
        <stop offset="100%" stop-color="#121626"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <circle cx="${w * 0.52}" cy="${h * 0.64}" r="66" fill="#ffd6a5" opacity="0.92"/>
        <ellipse cx="${w * 0.52}" cy="${h * 0.78}" rx="120" ry="10" fill="#ffb37a" opacity="0.55"/>
        <ellipse cx="${w * 0.52}" cy="${h * 0.85}" rx="86" ry="7" fill="#ffb37a" opacity="0.35"/>
        <path d="M ${w * 0.14} ${h * 0.72} L ${w * 0.28} ${h * 0.72} L ${w * 0.25} ${h * 0.75} L ${w * 0.16} ${h * 0.75} Z" fill="#0f121e"/>
        <line x1="${w * 0.21}" y1="${h * 0.72}" x2="${w * 0.21}" y2="${h * 0.56}" stroke="#0f121e" stroke-width="3"/>
      `
      break

    case 'minimal-arch':
      palette = { primary: '#52525b', secondary: '#18181b', accent: '#e4e4e7' }
      defs = `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#27272a"/>
        <stop offset="55%" stop-color="#52525b"/>
        <stop offset="100%" stop-color="#18181b"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#bg)"/>
        <polygon points="0,0 ${w * 0.62},0 ${w * 0.36},${h} 0,${h}" fill="#d4d4d8" opacity="0.24"/>
        <polygon points="${w * 0.54},0 ${w},0 ${w},${h * 0.68}" fill="#f4f4f5" opacity="0.16"/>
        <line x1="${w * 0.36}" y1="${h}" x2="${w * 0.62}" y2="0" stroke="#fafafa" stroke-opacity="0.38" stroke-width="2"/>
        <circle cx="${w * 0.7}" cy="${h * 0.34}" r="${Math.min(w, h) * 0.16}" fill="none" stroke="#f4f4f5" stroke-opacity="0.26" stroke-width="18"/>
      `
      break

    case 'sakura-river':
      palette = { primary: '#9d7486', secondary: '#2c2233', accent: '#f9a8d4' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#93c5fd"/>
        <stop offset="55%" stop-color="#fbcfe8"/>
        <stop offset="100%" stop-color="#3b5b7d"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <circle cx="${w * 0.18}" cy="${h * 0.24}" r="180" fill="#fbcfe8" opacity="0.88"/>
        <circle cx="${w * 0.84}" cy="${h * 0.28}" r="170" fill="#f9a8d4" opacity="0.82"/>
        <circle cx="${w * 0.42}" cy="${h * 0.18}" r="120" fill="#fce7f3" opacity="0.72"/>
        <path d="M ${w * 0.2} ${h} L ${w * 0.42} ${h * 0.58} L ${w * 0.58} ${h * 0.58} L ${w * 0.8} ${h} Z" fill="#60a5fa" opacity="0.45"/>
        <circle cx="${w * 0.56}" cy="${h * 0.68}" r="6" fill="#fce7f3"/>
        <circle cx="${w * 0.46}" cy="${h * 0.78}" r="5" fill="#fbcfe8"/>
        <circle cx="${w * 0.62}" cy="${h * 0.84}" r="6" fill="#f9a8d4"/>
      `
      break

    case 'taroko-gorge':
      palette = { primary: '#3f5a5c', secondary: '#141d21', accent: '#5eead4' }
      defs = `<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#64748b"/>
        <stop offset="50%" stop-color="#334155"/>
        <stop offset="100%" stop-color="#0f766e"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#sky)"/>
        <polygon points="0,0 ${w * 0.42},0 ${w * 0.34},${h} 0,${h}" fill="#334155"/>
        <polygon points="0,0 ${w * 0.22},0 ${w * 0.18},${h} 0,${h}" fill="#1e293b"/>
        <polygon points="${w},0 ${w * 0.56},0 ${w * 0.62},${h} ${w},${h}" fill="#475569"/>
        <polygon points="${w},0 ${w * 0.76},0 ${w * 0.82},${h} ${w},${h}" fill="#1f2937"/>
        <path d="M ${w * 0.34} ${h} Q ${w * 0.48} ${h * 0.72} ${w * 0.52} ${h * 0.54} L ${w * 0.62} ${h} Z" fill="#14b8a6" opacity="0.72"/>
      `
      break

    case 'dinner-table':
      palette = { primary: '#5c3c28', secondary: '#1e1612', accent: '#fbbf24' }
      defs = `<radialGradient id="warm" cx="50%" cy="30%" r="72%">
        <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.52"/>
        <stop offset="60%" stop-color="#452b1d" stop-opacity="1"/>
        <stop offset="100%" stop-color="#17110e" stop-opacity="1"/>
      </radialGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#warm)"/>
        <circle cx="${w * 0.25}" cy="${h * 0.2}" r="42" fill="#fde68a" opacity="0.32"/>
        <circle cx="${w * 0.78}" cy="${h * 0.18}" r="50" fill="#fbbf24" opacity="0.26"/>
        <rect y="${h * 0.72}" width="${w}" height="${h * 0.28}" fill="#2b1b13" opacity="0.9"/>
      `
      break

    case 'home-video':
      palette = { primary: '#4a4337', secondary: '#1d1b18', accent: '#d6c29f' }
      defs = `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#5c5140"/>
        <stop offset="55%" stop-color="#37322a"/>
        <stop offset="100%" stop-color="#1b1916"/>
      </linearGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#bg)"/>
        <rect x="0" y="${h * 0.65}" width="${w}" height="${h * 0.35}" fill="#26221c"/>
        <circle cx="${w * 0.72}" cy="${h * 0.28}" r="110" fill="#f3d8a3" opacity="0.2"/>
        <path d="M 0 ${h * 0.12} L ${w} ${h * 0.12}" stroke="#ffffff" stroke-opacity="0.06" stroke-width="2"/>
        <path d="M 0 ${h * 0.88} L ${w} ${h * 0.88}" stroke="#ffffff" stroke-opacity="0.06" stroke-width="2"/>
      `
      break

    case 'portrait-warm':
    default:
      palette = { primary: '#4f3a36', secondary: '#1b1718', accent: '#e5a482' }
      defs = `<radialGradient id="bg" cx="42%" cy="30%" r="76%">
        <stop offset="0%" stop-color="#7a594d"/>
        <stop offset="55%" stop-color="#362b2c"/>
        <stop offset="100%" stop-color="#161417"/>
      </radialGradient>`
      layers = `
        <rect width="${w}" height="${h}" fill="url(#bg)"/>
        <circle cx="${w * 0.18}" cy="${h * 0.25}" r="90" fill="#fbbf24" opacity="0.1"/>
        <circle cx="${w * 0.84}" cy="${h * 0.6}" r="130" fill="#fb923c" opacity="0.08"/>
      `
      break
  }

  const faceSvg = (opts.faces ?? []).map((f) => renderFaceFigure(f, w, h)).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
    <defs>${defs}</defs>
    ${layers}
    ${faceSvg}
  </svg>`

  return { url: toDataUri(svg), palette }
}
