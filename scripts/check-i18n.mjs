import fs from 'node:fs'
import path from 'node:path'

const LOCALES_DIR = path.resolve(process.cwd(), 'src/i18n/locales')
const CODE_RE = /^[A-Za-z0-9_-]{2,16}$/
const PLACEHOLDER_RE = /\{([A-Za-z0-9_]+)\}/g

function extractPlaceholders(str) {
  const set = new Set()
  PLACEHOLDER_RE.lastIndex = 0
  let m
  while ((m = PLACEHOLDER_RE.exec(str)) !== null) {
    set.add(m[1])
  }
  return Array.from(set).sort()
}

function sameArray(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function loadLocaleFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  return JSON.parse(raw)
}

function validateMeta(data, fileName, errors) {
  const stem = fileName.replace(/\.json$/i, '')
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    errors.push(`[${fileName}] Root must be a JSON object.`)
    return false
  }
  const meta = data._meta
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    errors.push(`[${fileName}] Missing or invalid "_meta" object.`)
    return false
  }
  for (const field of ['code', 'name', 'nativeName']) {
    if (typeof meta[field] !== 'string' || meta[field].trim().length === 0) {
      errors.push(`[${fileName}] Missing or empty required field "_meta.${field}".`)
    }
  }
  if (typeof meta.code === 'string') {
    if (!CODE_RE.test(meta.code)) {
      errors.push(`[${fileName}] Invalid "_meta.code" (${meta.code}); must match ${CODE_RE}.`)
    }
    if (meta.code !== stem) {
      errors.push(`[${fileName}] "_meta.code" (${meta.code}) must match filename stem (${stem}).`)
    }
  }
  if (!data.strings || typeof data.strings !== 'object' || Array.isArray(data.strings)) {
    errors.push(`[${fileName}] Missing or invalid "strings" flat object.`)
    return false
  }
  for (const [k, v] of Object.entries(data.strings)) {
    if (typeof v !== 'string') {
      errors.push(`[${fileName}] "strings.${k}" must be a string (no nested objects/arrays).`)
    } else if (v.trim().length === 0) {
      errors.push(`[${fileName}] "strings.${k}" must not be empty.`)
    }
  }
  return true
}

function main() {
  if (!fs.existsSync(LOCALES_DIR)) {
    console.error(`Locales directory not found: ${LOCALES_DIR}`)
    process.exit(1)
  }

  const files = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => f.toLowerCase().endsWith('.json'))
    .sort()

  const errors = []
  const parsed = new Map()

  for (const file of files) {
    const fullPath = path.join(LOCALES_DIR, file)
    let data
    try {
      data = loadLocaleFile(fullPath)
    } catch (err) {
      errors.push(`[${file}] Invalid JSON: ${err.message}`)
      continue
    }
    if (validateMeta(data, file, errors)) {
      parsed.set(file, data)
    }
  }

  const zh = parsed.get('zh-TW.json')
  const en = parsed.get('en.json')

  if (!zh) errors.push('Required built-in locale "zh-TW.json" is missing or invalid.')
  if (!en) errors.push('Required built-in locale "en.json" is missing or invalid.')

  if (zh && en) {
    const zhKeys = new Set(Object.keys(zh.strings))
    const enKeys = new Set(Object.keys(en.strings))

    for (const k of zhKeys) {
      if (!enKeys.has(k)) {
        errors.push(`[en.json] Missing key: "${k}"`)
      }
    }
    for (const k of enKeys) {
      if (!zhKeys.has(k)) {
        errors.push(`[en.json] Extra key not in zh-TW.json: "${k}"`)
      }
    }
    for (const k of zhKeys) {
      if (!enKeys.has(k)) continue
      const zhPh = extractPlaceholders(zh.strings[k])
      const enPh = extractPlaceholders(en.strings[k])
      if (!sameArray(zhPh, enPh)) {
        errors.push(
          `[placeholder] Key "${k}" mismatch: zh-TW={${zhPh.join(', ')}} vs en={${enPh.join(', ')}}`,
        )
      }
    }

    // Validate any additional community PR locale files against en.json / zh-TW.json
    const totalKeys = zhKeys.size
    for (const [file, data] of parsed.entries()) {
      if (file === 'zh-TW.json' || file === 'en.json') continue
      let matched = 0
      for (const [k, v] of Object.entries(data.strings)) {
        if (!zhKeys.has(k)) {
          errors.push(`[${file}] Unknown key not in base schema: "${k}"`)
          continue
        }
        if (typeof v === 'string' && v.trim().length > 0) {
          matched += 1
          const basePh = extractPlaceholders(en.strings[k])
          const curPh = extractPlaceholders(v)
          if (!sameArray(basePh, curPh)) {
            errors.push(
              `[${file}] Placeholder mismatch on "${k}": expected {${basePh.join(', ')}}, got {${curPh.join(', ')}}`,
            )
          }
        }
      }
      const pct = totalKeys > 0 ? (matched === totalKeys ? 100 : Math.min(99, Math.round((matched / totalKeys) * 100))) : 0
      console.log(`  Community locale ${file}: ${matched}/${totalKeys} keys (${pct}%)`)
    }
  }

  if (errors.length > 0) {
    console.error(`i18n check failed with ${errors.length} error(s):`)
    for (const e of errors) {
      console.error(`  - ${e}`)
    }
    process.exit(1)
  }

  const keyCount = zh ? Object.keys(zh.strings).length : 0
  console.log(`i18n check passed: ${files.length} locale file(s), ${keyCount} keys verified (0 missing, 0 empty, 0 placeholder mismatches).`)
}

main()
