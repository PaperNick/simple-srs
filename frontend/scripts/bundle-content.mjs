/**
 * Bundle the decks and audio referenced by the dataset registry into the
 * frontend's web-mode public directory.
 *
 * Source: SRS_CONTENT_DIR, or data/ at the repo root.
 * Output: frontend/public-web/{content,static}, which Vite copies to dist in
 * web mode (`vite --mode web` / `vite build --mode web`).
 *
 * Only registered decks and the audio files they actually reference are copied.
 * This deliberately avoids the unused/duplicate audio under data/static
 * and excludes the SQLite database and CSV source files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadEnv } from 'vite'

const ROOT = path.resolve(import.meta.dirname, '..')
const SOURCE = path.resolve(process.env.SRS_CONTENT_DIR || path.join(ROOT, '..', 'data'))
const OUT = path.join(ROOT, 'public-web')
const CONTENT_OUT = path.join(OUT, 'content')
const STATIC_OUT = path.join(OUT, 'static')

/** Absolute URLs (http(s), protocol-relative, data:, blob:) are left as-is. */
const ABSOLUTE_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/** Read and parse a JSON file. */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** Resolve a path under a base directory, rejecting attempts to escape it. */
function safelyResolve(base, relative) {
  const resolved = path.resolve(base, relative)
  const prefix = base.endsWith(path.sep) ? base : base + path.sep
  if (resolved !== base && !resolved.startsWith(prefix)) {
    throw new Error(`Path escapes the content directory: ${relative}`)
  }
  return resolved
}

/** Recursively remove a directory and recreate it empty. */
function resetDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
}

/** Copy one file, creating parent directories as needed. */
function copyFile(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
}

function main() {
  const registryPath = path.join(SOURCE, 'datasets.json')
  if (!fs.existsSync(registryPath)) {
    console.error(`[bundle-content] no datasets.json under ${SOURCE}`)
    process.exit(1)
  }

  resetDir(CONTENT_OUT)
  resetDir(STATIC_OUT)

  const registry = readJson(registryPath)
  if (!Array.isArray(registry)) {
    throw new Error(`${registryPath} must contain a JSON array`)
  }

  const bundledRegistry = []
  const audioPaths = new Set()
  const missingAudio = new Set()
  let itemCount = 0
  let deckCount = 0

  for (const dataset of registry) {
    const deckPath = safelyResolve(SOURCE, dataset.file)
    if (!fs.existsSync(deckPath)) {
      console.warn(`[bundle-content] skipping '${dataset.id}': missing ${dataset.file}`)
      continue
    }

    const items = readJson(deckPath)
    if (!Array.isArray(items)) {
      throw new Error(`${dataset.file} must contain a JSON array`)
    }

    const bundledItems = items.map(item => {
      const audio = item.audio
      if (!audio || ABSOLUTE_URL.test(audio)) {
        return item
      }
      const src = safelyResolve(SOURCE, audio.replace(/^\/+/, ''))
      if (!fs.existsSync(src)) {
        missingAudio.add(audio)
        return { ...item, audio: null }
      }
      audioPaths.add(audio)
      return item
    })

    const dest = safelyResolve(CONTENT_OUT, dataset.file)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, `${JSON.stringify(bundledItems, null, 2)}\n`)
    bundledRegistry.push(dataset)
    deckCount += 1
    itemCount += bundledItems.length
  }

  fs.writeFileSync(
    path.join(CONTENT_OUT, 'datasets.json'),
    `${JSON.stringify(bundledRegistry, null, 2)}\n`
  )

  let audioCount = 0
  let audioBytes = 0

  for (const audioPath of audioPaths) {
    const src = safelyResolve(SOURCE, audioPath.replace(/^\/+/, ''))
    if (!fs.existsSync(src)) {
      missingAudio.add(audioPath)
      continue
    }
    const dest = safelyResolve(OUT, audioPath.replace(/^\/+/, ''))
    copyFile(src, dest)
    audioCount += 1
    audioBytes += fs.statSync(src).size
  }

  // GitHub Pages runs Jekyll by default; opt out so asset files are served as-is.
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '')

  const manifest = {
    generatedAt: new Date().toISOString(),
    source: path.relative(ROOT, SOURCE) || '.',
    decks: deckCount,
    items: itemCount,
    audioFiles: audioCount,
    audioBytes,
    missingAudio: [...missingAudio],
  }
  fs.writeFileSync(
    path.join(CONTENT_OUT, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`
  )

  const mb = (audioBytes / 1024 / 1024).toFixed(1)
  console.log(
    `[bundle-content] ${deckCount} decks, ${itemCount} items, ${audioCount} audio files (${mb} MB) -> ${path.relative(ROOT, OUT)}`
  )
  if (missingAudio.size > 0) {
    console.warn(`[bundle-content] ${missingAudio.size} referenced audio files were missing`)
  }
}

const mode = process.argv[2] === 'production' ? 'production' : 'development'
const env = loadEnv(mode, ROOT, 'APP_')
const force = process.argv.includes('--force')

if (!force && env.APP_MODE === 'server') {
  console.log('[bundle-content] skipped (server mode)')
} else {
  try {
    main()
  } catch (error) {
    console.error(`[bundle-content] ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }
}
