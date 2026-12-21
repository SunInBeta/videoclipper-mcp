import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { EXPORT_FORMATS, type ExportFormat } from './pricing.js'

const SAFE_CLIP_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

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

function resolveRealAncestor(targetPath: string): { readonly realAncestor: string; readonly remainder: readonly string[] } {
  let current = path.resolve(targetPath)
  const remainder: string[] = []
  for (;;) {
    if (existsSync(current)) {
      return { realAncestor: realpathSync(current), remainder }
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return { realAncestor: current, remainder }
    }
    remainder.unshift(path.basename(current))
    current = parent
  }
}

/**
 * Resolves a local download destination strictly inside the sandbox directory,
 * blocking path traversal (`../../`), absolute escapes, symlink escapes,
 * mismatched file extensions, and unintended file overwrites.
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

  if (rawCandidate.includes('\0')) {
    throw new Error('Output path must not contain null bytes.')
  }

  const candidatePath = path.isAbsolute(rawCandidate)
    ? path.resolve(rawCandidate)
    : path.resolve(sandboxDir, rawCandidate)

  const actualExt = path.extname(candidatePath).toLowerCase()
  if (actualExt !== expectedExt) {
    throw new Error(`Output file extension must match clip format (${expectedExt}), received "${actualExt || 'none'}".`)
  }

  const { realAncestor, remainder } = resolveRealAncestor(candidatePath)
  const resolvedPath = remainder.length > 0 ? path.join(realAncestor, ...remainder) : realAncestor

  if (!isInsideDirectory(resolvedPath, sandboxDir)) {
    throw new Error('Output path escapes the allowed sandbox directory.')
  }

  if (options.overwrite !== true && existsSync(resolvedPath)) {
    throw new Error('Output file already exists. Pass overwrite: true or choose a new filename.')
  }

  return { sandboxDir, resolvedPath }
}
