import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { EXPORT_FORMATS, type ExportFormat } from './pricing.js'

const SAFE_CLIP_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const INVISIBLE_OR_BIDI_CHARS = /[\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|[\u{E0000}-\u{E007F}]/u
const WINDOWS_DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/

export const MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024 * 1024 // 2 GB

export interface SafeOutputPathOptions {
  readonly requestedPath?: string
  readonly clipId: string
  readonly format: string
  readonly sandboxRoot?: string
  readonly overwrite?: boolean
}

export interface SafeOutputPathResult {
  readonly sandboxDir: string
  readonly resolvedPath: string
}

function isExportFormat(value: string): value is ExportFormat {
  return (EXPORT_FORMATS as readonly string[]).includes(value)
}

function isInsideDirectory(candidatePath: string, directoryPath: string): boolean {
  const rel = path.relative(directoryPath, candidatePath)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function validateRelativeSegments(relPath: string): void {
  const segments = relPath.split(/[\\/]+/).filter(Boolean)
  if (segments.length === 0) {
    throw new Error('Output path must include a filename.')
  }
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw new Error('Output path escapes the allowed sandbox directory.')
    }
    if (CONTROL_CHARS.test(segment) || INVISIBLE_OR_BIDI_CHARS.test(segment) || segment.includes(':')) {
      throw new Error('Output path contains forbidden characters (control/BiDi/invisible chars or colon/ADS).')
    }
    if (/[. ]$/.test(segment)) {
      throw new Error('Output path segment must not end with a dot or space.')
    }
    if (WINDOWS_RESERVED_NAME.test(segment)) {
      throw new Error(`Output path uses a reserved Windows device name: ${segment}`)
    }
  }
}

function assertNoSymlinkComponents(sandboxDir: string, candidatePath: string): void {
  const rel = path.relative(sandboxDir, candidatePath)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Output path escapes the allowed sandbox directory.')
  }
  const parts = rel.split(path.sep).filter(Boolean)
  let current = sandboxDir
  for (const part of parts) {
    current = path.join(current, part)
    let stat
    try {
      stat = lstatSync(current)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'ENOENT') {
        // Non-existent suffix is safe because no parent component was a symlink.
        return
      }
      throw error
    }
    if (stat.isSymbolicLink()) {
      throw new Error('Output path must not traverse or target symbolic links.')
    }
  }
}

/**
 * Resolves a local download destination strictly inside the sandbox directory,
 * blocking path traversal (`../../`), absolute escapes, symlink & dangling-symlink
 * escapes, Windows NTFS ADS/reserved device names, mismatched file extensions,
 * and unintended file overwrites.
 */
export function resolveSafeOutputPath(options: SafeOutputPathOptions): SafeOutputPathResult {
  const normalizedFormat = options.format.trim().toLowerCase()
  if (!isExportFormat(normalizedFormat)) {
    throw new Error(`Unsupported media format: ${options.format}`)
  }
  if (!SAFE_CLIP_ID.test(options.clipId)) {
    throw new Error('Invalid clip_id format.')
  }

  const rawRoot = options.sandboxRoot ?? process.env.VIDEOCLIPPER_OUTPUT_DIR ?? process.cwd()
  if (!rawRoot.trim()) {
    throw new Error('Output sandbox directory must not be empty.')
  }
  const absoluteRoot = path.resolve(rawRoot)
  if (!existsSync(absoluteRoot)) {
    mkdirSync(absoluteRoot, { recursive: true })
  }
  const sandboxDir = realpathSync(absoluteRoot)

  const expectedExt = `.${normalizedFormat}`
  const defaultFilename = `videoclipper-${options.clipId.toLowerCase()}${expectedExt}`
  const requested = options.requestedPath?.trim()
  const rawCandidate = requested ? requested : defaultFilename

  if (CONTROL_CHARS.test(rawCandidate) || INVISIBLE_OR_BIDI_CHARS.test(rawCandidate)) {
    throw new Error('Output path must not contain control, invisible, or BiDi override characters.')
  }
  if (WINDOWS_DRIVE_RELATIVE.test(rawCandidate)) {
    throw new Error('Output path must not use Windows drive-relative syntax.')
  }

  const candidatePath = path.isAbsolute(rawCandidate)
    ? path.resolve(rawCandidate)
    : path.resolve(sandboxDir, rawCandidate)

  if (!isInsideDirectory(candidatePath, sandboxDir)) {
    throw new Error('Output path escapes the allowed sandbox directory.')
  }

  const relativeToSandbox = path.relative(sandboxDir, candidatePath)
  validateRelativeSegments(relativeToSandbox)

  const actualExt = path.extname(candidatePath).toLowerCase()
  if (actualExt !== expectedExt) {
    throw new Error(`Output file extension must match clip format (${expectedExt}), received "${actualExt || 'none'}".`)
  }

  // Check every existing component with lstat (catches dangling symlinks too!).
  assertNoSymlinkComponents(sandboxDir, candidatePath)

  // Check overwrite using lstat-safe semantics.
  if (options.overwrite !== true) {
    try {
      lstatSync(candidatePath)
      throw new Error('Output file already exists. Pass overwrite: true or choose a new filename.')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT') throw error
    }
  }

  return { sandboxDir, resolvedPath: candidatePath }
}
