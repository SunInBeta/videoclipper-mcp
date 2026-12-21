export type ExportFormat = 'mp4' | 'webm' | 'mp3' | 'm4a' | 'ogg' | 'opus'
export type VideoQuality = 360 | 720 | 1080 | 1440 | 2160
export type AspectRatio = '16:9' | '9:16'
export type LayoutTemplateId = 'fit_bars' | 'fit_blur' | 'fill_crop' | 'podcast_split' | 'gaming_split'
export type FacecamCorner = 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right'
export type CaptionStyleId = 'hormozi' | 'ali_clean' | 'gaming_bold' | 'classic'
export type CaptionLanguage = 'auto' | 'en' | 'es' | 'pt' | 'zh' | 'ja' | 'ko' | 'fr' | 'de'

export const EXPORT_FORMATS: readonly ExportFormat[] = ['mp4', 'webm', 'mp3', 'm4a', 'ogg', 'opus']
export const VIDEO_QUALITIES: readonly VideoQuality[] = [360, 720, 1080, 1440, 2160]
export const LAYOUT_TEMPLATE_IDS: readonly LayoutTemplateId[] = [
  'fit_bars',
  'fit_blur',
  'fill_crop',
  'podcast_split',
  'gaming_split',
]
export const CAPTION_STYLE_IDS: readonly CaptionStyleId[] = [
  'hormozi',
  'ali_clean',
  'gaming_bold',
  'classic',
]
export const CAPTION_LANGUAGES: readonly { readonly id: CaptionLanguage; readonly label: string }[] = [
  { id: 'auto', label: 'Auto-detect' },
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Spanish' },
  { id: 'pt', label: 'Portuguese' },
  { id: 'zh', label: 'Chinese' },
  { id: 'ja', label: 'Japanese' },
  { id: 'ko', label: 'Korean' },
  { id: 'fr', label: 'French' },
  { id: 'de', label: 'German' },
]

export const FACECAM_CORNER_RECTS: Readonly<
  Record<FacecamCorner, { readonly x: number; readonly y: number; readonly w: number; readonly h: number }>
> = {
  top_left: { x: 0.02, y: 0.04, w: 0.24, h: 0.3 },
  top_right: { x: 0.74, y: 0.04, w: 0.24, h: 0.3 },
  bottom_left: { x: 0.02, y: 0.66, w: 0.24, h: 0.3 },
  bottom_right: { x: 0.74, y: 0.66, w: 0.24, h: 0.3 },
}

export interface ClipTemplateSpec {
  readonly version: 2
  readonly aspectRatio: AspectRatio
  readonly layout: {
    readonly id: LayoutTemplateId
    readonly panX?: number
    readonly reframeMode?: 'auto' | 'manual'
    readonly blurStrength?: 'soft' | 'strong'
    readonly swapSplit?: boolean
    readonly smartSplit?: boolean
    readonly gaming?: {
      readonly corner: FacecamCorner
      readonly camRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }
      readonly gameMode: 'center_fill' | 'full_fit'
      readonly gamePanX: number
      readonly camHeightRatio: 0.3 | 0.35 | 0.4
      readonly dividerPx: 0 | 2 | 4
      readonly autoDetectCam?: boolean
    }
  }
  readonly overlay?: {
    readonly headlineText?: string
    readonly headlineStyle: 'pill_yellow' | 'clean_box' | 'bold_outline'
    readonly headlinePosition: 'top' | 'upper_mid'
    readonly watermarkPosition: 'bottom_center' | 'top_left' | 'bottom_left' | 'bottom_right'
    readonly watermarkOpacity: 0.4 | 0.7 | 1
  }
  readonly captions?: {
    readonly enabled: boolean
    readonly style: CaptionStyleId
    readonly language: CaptionLanguage
    readonly position: 'lower_mid' | 'center' | 'upper'
    readonly speakerColors?: boolean
  }
}

export function buildTemplateSpec(input: {
  readonly aspectRatio: AspectRatio
  readonly layoutId?: LayoutTemplateId
  readonly gamingCorner?: FacecamCorner
  readonly headlineText?: string
  readonly captionsEnabled?: boolean
  readonly captionStyle?: CaptionStyleId
  readonly captionLanguage?: CaptionLanguage
}): ClipTemplateSpec | undefined {
  const headline = input.headlineText?.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 60)
  if (input.aspectRatio === '16:9' && !input.captionsEnabled && !headline) {
    return undefined
  }
  const resolvedLayout: LayoutTemplateId = input.aspectRatio === '16:9'
    ? 'fit_bars'
    : (input.layoutId ?? 'fit_blur')
  const corner: FacecamCorner = input.gamingCorner ?? 'top_left'
  return {
    version: 2,
    aspectRatio: input.aspectRatio,
    layout: {
      id: resolvedLayout,
      ...(resolvedLayout === 'fit_blur' ? { blurStrength: 'soft' as const } : {}),
      ...(resolvedLayout === 'fill_crop' ? { reframeMode: 'auto' as const, panX: 0 } : {}),
      ...(resolvedLayout === 'podcast_split' ? { swapSplit: false, smartSplit: true } : {}),
      ...(resolvedLayout === 'gaming_split' ? {
        gaming: {
          corner,
          camRect: { ...FACECAM_CORNER_RECTS[corner] },
          gameMode: 'center_fill' as const,
          gamePanX: 0,
          camHeightRatio: 0.3 as const,
          dividerPx: 2 as const,
          autoDetectCam: true,
        },
      } : {}),
    },
    ...(headline ? {
      overlay: {
        headlineText: headline,
        headlineStyle: 'pill_yellow' as const,
        headlinePosition: 'top' as const,
        watermarkPosition: input.aspectRatio === '16:9' ? 'bottom_right' as const : 'bottom_center' as const,
        watermarkOpacity: 0.7 as const,
      },
    } : {}),
    ...(input.captionsEnabled ? {
      captions: {
        enabled: true,
        style: input.captionStyle ?? (input.aspectRatio === '16:9' ? 'classic' : 'hormozi'),
        language: input.captionLanguage ?? 'auto',
        position: 'lower_mid' as const,
        ...(resolvedLayout === 'podcast_split' ? { speakerColors: true } : {}),
      },
    } : {}),
  }
}

// Mirrors VideoClipper's production billing formula (src/billing/export-quote.ts)
export const paidExportBaseCredits = 3
export const highFpsThreshold = 35
export const postProcessBaseCredits = 1
export const postProcessRenderCreditsPerMinute: Readonly<Record<VideoQuality, number>> = {
  360: 2,
  720: 3,
  1080: 4,
  1440: 12,
  2160: 24,
}
export const postProcessHighFpsBaseMultiplier = 1.8
export const proTemplateBaseCredits = 0
export const proTemplateCreditsPerMinute = 1
export const aiVisionTemplateCreditsPerMinute = 2
export const templateHighFpsMultiplier = 1.5
export const autoCaptionsCreditsPerMinute = 3
export const paidExportCreditsPerMinute: Readonly<{ readonly audio: number } & Record<VideoQuality, number>> = {
  audio: 1,
  360: 2,
  720: 3,
  1080: 4,
  1440: 8,
  2160: 12,
}

export interface CreditEstimateInput {
  readonly start_ms: number
  readonly end_ms: number
  readonly format: ExportFormat
  readonly quality: VideoQuality
  readonly aspect_ratio?: AspectRatio | null
  readonly template?: ClipTemplateSpec | null
  readonly cachedReuse?: boolean
  readonly sourceFps?: number | null
}

export interface CreditBreakdown {
  readonly baseCredits: number
  readonly templateCredits: number
  readonly captionsCredits: number
  readonly totalCredits: number
  readonly cachedReuse: boolean
  readonly highFps: boolean
  readonly aiVision: boolean
}

function usesProTemplatePack(spec?: ClipTemplateSpec | null): boolean {
  if (!spec) return false
  if (spec.aspectRatio === '9:16' && spec.layout.id !== 'fit_bars') return true
  return Boolean(spec.overlay?.headlineText?.trim())
}

function usesAiVisionTemplate(spec?: ClipTemplateSpec | null): boolean {
  if (!spec || spec.aspectRatio !== '9:16') return false
  if (spec.layout.id === 'fill_crop') return (spec.layout.reframeMode ?? 'auto') === 'auto'
  if (spec.layout.id === 'podcast_split') return (spec.layout.smartSplit ?? true) === true
  return false
}

export function estimateClipCredits(input: CreditEstimateInput): CreditBreakdown {
  const durationMs = Math.max(0, input.end_ms - input.start_ms)
  const video = input.format === 'mp4' || input.format === 'webm'
  const rate = paidExportCreditsPerMinute[video ? input.quality : 'audio']
  const cachedReuse = Boolean(input.cachedReuse && video)
  const highFps = video && typeof input.sourceFps === 'number' && Number.isFinite(input.sourceFps) && input.sourceFps > highFpsThreshold
  const proTemplate = video && usesProTemplatePack(input.template)
  const aiVision = video && usesAiVisionTemplate(input.template)
  const captionsEnabled = video && Boolean(input.template?.captions?.enabled)
  const hasPostProcess = cachedReuse || proTemplate || captionsEnabled
  const minutes = Math.max(1, Math.ceil(durationMs / 60_000))

  let baseCredits: number
  if (hasPostProcess && video) {
    const baseRate = postProcessRenderCreditsPerMinute[input.quality]
    const effectiveRate = highFps ? Math.ceil(baseRate * postProcessHighFpsBaseMultiplier) : baseRate
    const postProcessRenderCredits = postProcessBaseCredits + minutes * effectiveRate
    if (cachedReuse) {
      baseCredits = postProcessRenderCredits
    } else {
      const freshExtractionCredits = paidExportBaseCredits + Math.ceil((durationMs * rate) / 60_000)
      baseCredits = Math.max(freshExtractionCredits, postProcessRenderCredits + 1)
    }
  } else {
    baseCredits = paidExportBaseCredits + Math.ceil((durationMs * rate) / 60_000)
  }

  let templateCredits = 0
  if (proTemplate) {
    const baseTemplatePerMin = aiVision ? aiVisionTemplateCreditsPerMinute : proTemplateCreditsPerMinute
    const effectiveTemplatePerMin = highFps
      ? Math.ceil(baseTemplatePerMin * templateHighFpsMultiplier)
      : baseTemplatePerMin
    templateCredits = proTemplateBaseCredits + minutes * effectiveTemplatePerMin
  }

  const captionsCredits = captionsEnabled ? minutes * autoCaptionsCreditsPerMinute : 0

  return {
    baseCredits,
    templateCredits,
    captionsCredits,
    totalCredits: baseCredits + templateCredits + captionsCredits,
    cachedReuse,
    highFps,
    aiVision,
  }
}

export const DEFAULT_MAX_CREDITS_PER_CLIP = 30
export const DEFAULT_SESSION_MAX_CREDITS = 100

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback
  const value = Number(raw.trim())
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

/**
 * Code-level hard spending guardrail against prompt injection or runaway loops.
 */
export class SessionBudgetGuard {
  readonly maxPerClip: number
  readonly maxPerSession: number
  private spent = 0

  constructor(options?: { readonly maxPerClip?: number; readonly maxPerSession?: number }) {
    this.maxPerClip = options?.maxPerClip ?? parsePositiveIntEnv(process.env.VIDEOCLIPPER_MAX_CREDITS_PER_CLIP, DEFAULT_MAX_CREDITS_PER_CLIP)
    this.maxPerSession = options?.maxPerSession ?? parsePositiveIntEnv(process.env.VIDEOCLIPPER_SESSION_MAX_CREDITS, DEFAULT_SESSION_MAX_CREDITS)
  }

  get spentCredits(): number {
    return this.spent
  }

  assertWithinBudget(quotedCredits: number, toolMaxCredits?: number): void {
    if (!Number.isFinite(quotedCredits) || quotedCredits < 0) {
      throw new Error('Invalid quoted credit amount.')
    }
    const effectivePerClip = toolMaxCredits !== undefined
      ? Math.min(this.maxPerClip, toolMaxCredits)
      : this.maxPerClip
    if (quotedCredits > effectivePerClip) {
      throw new Error(
        `Budget guard blocked clip: quoted ${quotedCredits} credits exceeds per-clip limit (${effectivePerClip}). Raise VIDEOCLIPPER_MAX_CREDITS_PER_CLIP or pass a higher max_credits if intended.`,
      )
    }
    if (this.spent + quotedCredits > this.maxPerSession) {
      throw new Error(
        `Budget guard blocked clip: session total would reach ${this.spent + quotedCredits} credits, exceeding VIDEOCLIPPER_SESSION_MAX_CREDITS (${this.maxPerSession}).`,
      )
    }
  }

  /**
   * Synchronously reserves budget BEFORE an async API call to eliminate
   * concurrent tool-call overspend races. Call the returned one-shot callback
   * to release the reservation if the request fails or charges 0 credits.
   */
  reserve(quotedCredits: number, toolMaxCredits?: number): () => void {
    this.assertWithinBudget(quotedCredits, toolMaxCredits)
    const reserved = Number.isFinite(quotedCredits) && quotedCredits > 0 ? quotedCredits : 0
    this.spent += reserved
    let released = false
    return () => {
      if (released) return
      released = true
      this.spent = Math.max(0, this.spent - reserved)
    }
  }

  recordSpend(credits: number): void {
    if (Number.isFinite(credits) && credits > 0) {
      this.spent += credits
    }
  }
}
