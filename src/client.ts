import { constants, createWriteStream } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { AspectRatio, ClipTemplateSpec, ExportFormat, VideoQuality } from './pricing.js'
import { MAX_DOWNLOAD_BYTES } from './sandbox.js'

const DEFAULT_API_BASE_URL = 'https://videoclipper.co'
const DEFAULT_POLL_TIMEOUT_MS = 10 * 60 * 1000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const UNSAFE_UNICODE_PATTERN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|[\u{E0000}-\u{E007F}]/gu

export function redactSecrets(text: string): string {
  return text.replace(/vc_live_[A-Za-z0-9_-]+/g, 'vc_live_***REDACTED***')
}

export function sanitizeUntrustedText(raw: unknown, maxLen = 200): string {
  if (typeof raw !== 'string') return ''
  return redactSecrets(
    raw
      .replace(UNSAFE_UNICODE_PATTERN, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ).slice(0, maxLen)
}

export function resolveApiBaseUrl(raw?: string): string {
  const candidate = (raw ?? process.env.VIDEOCLIPPER_API_BASE_URL ?? DEFAULT_API_BASE_URL).trim()
  const parsed = new URL(candidate)
  const isLocalHttp = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error('VIDEOCLIPPER_API_BASE_URL must use https:// (or http://localhost for local testing).')
  }
  return parsed.origin
}

export interface VideoClipperSelection {
  readonly source_id: string
  readonly metadata_version: number
  readonly start_ms: number
  readonly end_ms: number
  readonly format: ExportFormat
  readonly quality?: VideoQuality
  readonly aspect_ratio?: AspectRatio
  readonly fit?: 'contain'
  readonly template?: ClipTemplateSpec
}

export interface ApiClientErrorPayload {
  readonly code?: string
  readonly message?: string
  readonly next_action?: string | null
  readonly details?: Record<string, unknown>
}

export class VideoClipperApiError extends Error {
  readonly status: number
  readonly code: string
  readonly nextAction: string | null
  readonly retryAfterSeconds: number | null

  constructor(status: number, payload: ApiClientErrorPayload, retryAfterSeconds: number | null = null) {
    const safeMessage = redactSecrets(payload.message ?? `VideoClipper API error (HTTP ${status})`)
    super(safeMessage)
    this.name = 'VideoClipperApiError'
    this.status = status
    this.code = payload.code ?? 'API_ERROR'
    this.nextAction = payload.next_action ?? null
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export interface VideoClipperClientOptions {
  readonly apiKey?: string
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
}

export class VideoClipperClient {
  private readonly baseUrl: string
  private readonly explicitApiKey?: string
  private readonly fetchImpl: typeof fetch

  constructor(options: VideoClipperClientOptions = {}) {
    this.baseUrl = resolveApiBaseUrl(options.baseUrl)
    this.explicitApiKey = options.apiKey
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  get origin(): string {
    return this.baseUrl
  }

  private requireApiKey(): string {
    const raw = (this.explicitApiKey ?? process.env.VIDEOCLIPPER_API_KEY ?? '').trim()
    if (!raw) {
      throw new Error(
        'VIDEOCLIPPER_API_KEY is not set. Purchase any credit pack at https://videoclipper.co/pricing, generate a key in Account -> API & MCP Access, and pass it via env.',
      )
    }
    return raw
  }

  private async requestJson<T>(
    apiPath: string,
    options: {
      readonly method?: 'GET' | 'POST' | 'DELETE'
      readonly body?: unknown
      readonly idempotencyKey?: string
      readonly timeoutMs?: number
    } = {},
  ): Promise<T> {
    const apiKey = this.requireApiKey()
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    if (options.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey
    }
    const response = await this.fetchImpl(new URL(apiPath, this.baseUrl), {
      method: options.method ?? 'GET',
      headers,
      redirect: 'error',
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
    })
    if (response.status === 204) {
      return undefined as T
    }
    const data = await response.json().catch(() => null) as Record<string, unknown> | null
    if (!response.ok) {
      const errorObj = (data?.error && typeof data.error === 'object' ? data.error : data ?? {}) as ApiClientErrorPayload
      const retryRaw = response.headers.get('Retry-After')
      const retryAfter = retryRaw && /^\d+$/.test(retryRaw.trim()) ? Number(retryRaw.trim()) : null
      throw new VideoClipperApiError(response.status, errorObj, retryAfter)
    }
    if (data === null) {
      throw new Error('VideoClipper API returned an empty or unreadable JSON response.')
    }
    return data as T
  }

  getBalance() {
    return this.requestJson<{
      readonly availableCredits: number
      readonly heldCredits: number
    }>('/api/v1/billing/account')
  }

  resolveVideo(url: string) {
    return this.requestJson<{
      readonly source_id: string
      readonly video_id: string
      readonly platform: string
      readonly title: string
      readonly duration_ms: number | null
      readonly metadata_version: number
      readonly available_qualities: readonly number[]
      readonly available_formats: readonly string[]
      readonly can_create: boolean
      readonly warnings: readonly { readonly code: string }[]
    }>('/api/v1/videos/resolve', {
      method: 'POST',
      body: { url },
    })
  }

  findAiHighlights(sourceId: string, topic?: string) {
    return this.requestJson<Record<string, unknown>>('/api/v1/ai/highlights', {
      method: 'POST',
      body: {
        source_id: sourceId,
        ...(topic?.trim() ? { topic: topic.trim().slice(0, 60) } : {}),
      },
      timeoutMs: 60_000,
    })
  }

  quoteTask(selection: VideoClipperSelection) {
    return this.requestJson<{
      readonly credits: number
      readonly availableCredits: number
    }>('/api/v1/tasks/quote', {
      method: 'POST',
      body: selection,
    })
  }

  createTask(selection: VideoClipperSelection, expectedCredits: number) {
    return this.requestJson<Record<string, unknown>>('/api/v1/tasks', {
      method: 'POST',
      body: { ...selection, expected_credits: expectedCredits },
      idempotencyKey: crypto.randomUUID(),
    })
  }

  getTaskStatus(taskId: string) {
    return this.requestJson<Record<string, unknown>>(`/api/v1/tasks/${encodeURIComponent(taskId)}`)
  }

  async pumpRenderStream(taskId: string): Promise<void> {
    const apiKey = this.requireApiKey()
    const response = await this.fetchImpl(new URL(`/api/v1/tasks/${encodeURIComponent(taskId)}/render`, this.baseUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      redirect: 'error',
      signal: AbortSignal.timeout(DEFAULT_POLL_TIMEOUT_MS),
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {})
      return
    }
    const reader = response.body.getReader()
    try {
      for (;;) {
        const { done } = await reader.read()
        if (done) break
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }

  async waitForTask(
    taskId: string,
    options?: { readonly foregroundPump?: boolean; readonly timeoutMs?: number },
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + (options?.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS)
    if (options?.foregroundPump) {
      await this.pumpRenderStream(taskId).catch(() => {})
    }
    for (;;) {
      const task = await this.getTaskStatus(taskId)
      const status = typeof task.status === 'string' ? task.status : ''
      if (status === 'ready' || status === 'failed' || status === 'cancelled' || status === 'timed_out') {
        return task
      }
      if (Date.now() >= deadline) {
        return task
      }
      const pollAfter = typeof task.poll_after_ms === 'number' && task.poll_after_ms > 0
        ? Math.min(5_000, Math.max(1_000, task.poll_after_ms))
        : 2_000
      await new Promise(resolve => setTimeout(resolve, pollAfter))
    }
  }

  getClip(clipId: string) {
    return this.requestJson<{
      readonly id: string
      readonly title: string
      readonly status: 'ready' | 'expired' | 'revoked'
      readonly expires_at: string
      readonly actual: {
        readonly bytes: number
        readonly format?: string
        readonly mime_type: string
        readonly duration_ms: number
      }
    }>(`/api/v1/clips/${encodeURIComponent(clipId)}`)
  }

  async downloadClipToFile(
    clipId: string,
    targetPath: string,
    expectedBytes: number,
    overwrite: boolean,
    maxDownloadBytes: number = MAX_DOWNLOAD_BYTES,
  ): Promise<{ readonly bytesWritten: number }> {
    const apiKey = this.requireApiKey()
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1) {
      throw new Error('Invalid expected clip byte size.')
    }
    if (expectedBytes > maxDownloadBytes) {
      throw new Error(`Clip size (${expectedBytes} bytes) exceeds maximum allowed download limit (${maxDownloadBytes} bytes).`)
    }
    await mkdir(path.dirname(targetPath), { recursive: true })
    const response = await this.fetchImpl(new URL(`/api/v1/clips/${encodeURIComponent(clipId)}/download`, this.baseUrl), {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5 * 60_000),
    })
    if (!response.ok || !response.body) {
      const errorData = await response.json().catch(() => null) as Record<string, unknown> | null
      const errorObj = (errorData?.error && typeof errorData.error === 'object' ? errorData.error : {}) as ApiClientErrorPayload
      throw new VideoClipperApiError(response.status, errorObj)
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase().trim()
    if (contentType && !/^(?:video|audio)\//.test(contentType) && !contentType.startsWith('application/octet-stream')) {
      await response.body.cancel().catch(() => {})
      throw new Error(`Unexpected download Content-Type: "${contentType}". Expected media stream.`)
    }

    try {
      const existing = await lstat(targetPath)
      if (existing.isSymbolicLink()) {
        await response.body.cancel().catch(() => {})
        throw new Error('Refusing to write to a symbolic link target.')
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT') {
        await response.body.cancel().catch(() => {})
        throw error
      }
    }

    const noFollowFlag = constants.O_NOFOLLOW ?? 0
    const openFlags = constants.O_WRONLY | constants.O_CREAT | (overwrite ? constants.O_TRUNC : constants.O_EXCL) | noFollowFlag
    const fileHandle = await open(targetPath, openFlags, 0o600)
    let bytesWritten = 0
    const writeStream = createWriteStream('', { fd: fileHandle.fd, autoClose: true })
    const nodeStream = Readable.fromWeb(response.body as unknown as NodeReadableStream)
    nodeStream.on('data', (chunk: Buffer) => {
      bytesWritten += chunk.byteLength
      if (bytesWritten > maxDownloadBytes) {
        nodeStream.destroy(new Error(`Download exceeded maximum allowed limit (${maxDownloadBytes} bytes).`))
      }
    })

    try {
      await pipeline(nodeStream, writeStream)
    } catch (error) {
      await unlink(targetPath).catch(() => {})
      throw error
    }

    if (expectedBytes > 0 && bytesWritten !== expectedBytes) {
      await unlink(targetPath).catch(() => {})
      throw new Error(`Downloaded byte count (${bytesWritten}) did not match expected clip size (${expectedBytes}). Partial file removed.`)
    }
    return { bytesWritten }
  }

  deleteClip(clipId: string) {
    return this.requestJson<void>(`/api/v1/clips/${encodeURIComponent(clipId)}`, {
      method: 'DELETE',
    })
  }
}
