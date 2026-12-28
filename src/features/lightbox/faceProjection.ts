import { hasCropChanges } from '@/lib/utils'
import type { CropRecipe, FaceBbox } from '@/types/bicasa'

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val))
}

/**
 * Matches `src-tauri/src/plugins/crop.rs::straighten_zoom_factor`.
 * Guarantees no dark background corners after arbitrary-angle rotation.
 */
export function straightenZoomFactor(w: number, h: number, straightenDeg: number): number {
  const absDeg = Math.abs(straightenDeg)
  if (absDeg <= 0.05 || w <= 1 || h <= 1) {
    return 1
  }
  const theta = (absDeg * Math.PI) / 180
  const wf = w - 1
  const hf = h - 1
  const ar = Math.max(wf / hf, hf / wf)
  return (Math.cos(theta) + ar * Math.sin(theta)) * 1.002
}

/**
 * Projects a normalized original-image face bounding box through a CropRecipe
 * using the exact backend pipeline order: rotate90 -> straightenDeg (with zoom) -> crop.
 *
 * Returns `null` when the face is mostly cropped out (< 25% of projected AABB visible
 * or visible width/height <= 0.01).
 */
export function projectFaceBbox(
  bbox: FaceBbox,
  recipe: CropRecipe | undefined,
  origWidth: number,
  origHeight: number,
): FaceBbox | null {
  if (!recipe || !hasCropChanges(recipe)) {
    return bbox
  }

  const w0 = origWidth > 0 ? origWidth : 1
  const h0 = origHeight > 0 ? origHeight : 1
  const rot = (((recipe.rotate90 ?? 0) % 360) + 360) % 360

  const w1 = rot === 90 || rot === 270 ? h0 : w0
  const h1 = rot === 90 || rot === 270 ? w0 : h0

  const absStraighten = Math.abs(recipe.straightenDeg ?? 0)
  const hasStraighten = absStraighten > 0.05
  const zoom = hasStraighten ? straightenZoomFactor(w1, h1, recipe.straightenDeg) : 1
  const rad = hasStraighten ? (recipe.straightenDeg * Math.PI) / 180 : 0
  const cos = hasStraighten ? Math.cos(rad) : 1
  const sin = hasStraighten ? Math.sin(rad) : 0

  const cx = clamp(recipe.x, 0, 0.999)
  const cy = clamp(recipe.y, 0, 0.999)
  const cw = clamp(recipe.w, 0.01, 1 - cx)
  const ch = clamp(recipe.h, 0.01, 1 - cy)
  const isIdentityCrop =
    cx < 0.001 && cy < 0.001 && Math.abs(cw - 1) < 0.001 && Math.abs(ch - 1) < 0.001

  const projectPoint = (u: number, v: number): [number, number] => {
    // Step 1: rotate90 CW
    let u1 = u
    let v1 = v
    if (rot === 90) {
      u1 = 1 - v
      v1 = u
    } else if (rot === 180) {
      u1 = 1 - u
      v1 = 1 - v
    } else if (rot === 270) {
      u1 = v
      v1 = 1 - u
    }

    // Step 2: straightenDeg CW around image center with borderless zoom
    let u2 = u1
    let v2 = v1
    if (hasStraighten) {
      const dx = (u1 - 0.5) * w1
      const dy = (v1 - 0.5) * h1
      u2 = ((dx * cos - dy * sin) * zoom) / w1 + 0.5
      v2 = ((dx * sin + dy * cos) * zoom) / h1 + 0.5
    }

    // Step 3: normalized crop
    if (isIdentityCrop) {
      return [u2, v2]
    }
    return [(u2 - cx) / cw, (v2 - cy) / ch]
  }

  const corners: Array<[number, number]> = [
    projectPoint(bbox.x, bbox.y),
    projectPoint(bbox.x + bbox.w, bbox.y),
    projectPoint(bbox.x, bbox.y + bbox.h),
    projectPoint(bbox.x + bbox.w, bbox.y + bbox.h),
  ]

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const [px, py] of corners) {
    if (px < minX) minX = px
    if (px > maxX) maxX = px
    if (py < minY) minY = py
    if (py > maxY) maxY = py
  }

  const projArea = Math.max(0, maxX - minX) * Math.max(0, maxY - minY)
  if (projArea <= 0) return null

  const nx1 = clamp(minX, 0, 1)
  const nx2 = clamp(maxX, 0, 1)
  const ny1 = clamp(minY, 0, 1)
  const ny2 = clamp(maxY, 0, 1)
  const nw = nx2 - nx1
  const nh = ny2 - ny1
  const visArea = Math.max(0, nw) * Math.max(0, nh)

  if (visArea / projArea < 0.25 || nw <= 0.01 || nh <= 0.01) {
    return null
  }

  return { x: nx1, y: ny1, w: nw, h: nh }
}
