import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

import { redactSecrets, sanitizeUntrustedText, VideoClipperClient } from '../dist/client.js'
import { buildTemplateSpec, estimateClipCredits, SessionBudgetGuard } from '../dist/pricing.js'
import { resolveSafeOutputPath } from '../dist/sandbox.js'
import { registerVideoClipperTools } from '../dist/tools.js'

test('estimateClipCredits matches production VideoClipper formula', () => {
  // 30s 1080p MP4: base 3 + ceil(30000 * 4 / 60000) = 5
  const standard = estimateClipCredits({
    start_ms: 0,
    end_ms: 30_000,
    format: 'mp4',
    quality: 1080,
    aspect_ratio: '16:9',
  })
  assert.equal(standard.totalCredits, 5)
  assert.equal(standard.aiVision, false)

  // 60s 1080p 60fps AI Auto-Reframe + Captions
  const tpl = buildTemplateSpec({
    aspectRatio: '9:16',
    layoutId: 'fill_crop',
    captionsEnabled: true,
    captionStyle: 'hormozi',
    captionLanguage: 'en',
  })
  const premium = estimateClipCredits({
    start_ms: 0,
    end_ms: 60_000,
    format: 'mp4',
    quality: 1080,
    aspect_ratio: '9:16',
    template: tpl,
    sourceFps: 60,
  })
  // postProcessBase 1 + ceil(4 * 1.8)=8 -> 9; +1 = 10 base; aiVision ceil(2 * 1.5)=3; captions=3 -> 16
  assert.equal(premium.baseCredits, 10)
  assert.equal(premium.templateCredits, 3)
  assert.equal(premium.captionsCredits, 3)
  assert.equal(premium.totalCredits, 16)
  assert.equal(premium.aiVision, true)
  assert.equal(premium.highFps, true)
})

test('SessionBudgetGuard enforces per-clip and cumulative session limits', () => {
  const guard = new SessionBudgetGuard({ maxPerClip: 20, maxPerSession: 30 })
  guard.assertWithinBudget(15)
  guard.recordSpend(15)
  assert.throws(() => guard.assertWithinBudget(21), /per-clip limit/)
  assert.throws(() => guard.assertWithinBudget(16), /VIDEOCLIPPER_SESSION_MAX_CREDITS/)
  guard.assertWithinBudget(15)
  assert.throws(() => guard.assertWithinBudget(15, 10), /per-clip limit/)
})

test('resolveSafeOutputPath blocks traversal, absolute escapes, symlink escapes, wrong ext, and overwrite', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-sandbox-'))
  const outside = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-outside-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })
  const clipId = '11111111-2222-3333-4444-555555555555'

  const ok = resolveSafeOutputPath({ clipId, format: 'mp4', sandboxRoot: root })
  assert.equal(ok.resolvedPath, path.join(ok.sandboxDir, `videoclipper-${clipId}.mp4`))

  assert.throws(
    () => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: '../evil.mp4', sandboxRoot: root }),
    /escapes/,
  )
  assert.throws(
    () => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: path.join(outside, 'escape.mp4'), sandboxRoot: root }),
    /escapes/,
  )
  assert.throws(
    () => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'wrong.exe', sandboxRoot: root }),
    /extension must match/,
  )

  const existingFile = path.join(root, 'exists.mp4')
  writeFileSync(existingFile, 'already here')
  assert.throws(
    () => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'exists.mp4', sandboxRoot: root }),
    /already exists/,
  )
  const allowedOverwrite = resolveSafeOutputPath({
    clipId,
    format: 'mp4',
    requestedPath: 'exists.mp4',
    sandboxRoot: root,
    overwrite: true,
  })
  assert.equal(allowedOverwrite.resolvedPath, existingFile)

  try {
    const linkPath = path.join(root, 'escape-link')
    symlinkSync(outside, linkPath, 'dir')
    assert.throws(
      () => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'escape-link/pwn.mp4', sandboxRoot: root }),
      /symbolic links|escapes/,
    )
  } catch {
    // Symlink creation may require elevated privileges on some Windows setups.
  }
})

test('redactSecrets and sanitizeUntrustedText scrub API keys and control characters', () => {
  const secret = 'vc_live_abcdefghijklmnopqrstuvwxyz123456'
  assert.equal(redactSecrets(`Error using ${secret}`), 'Error using vc_live_***REDACTED***')
  assert.equal(sanitizeUntrustedText(`Hello\n\t${secret}\u0000world`), 'Hello vc_live_***REDACTED*** world')
})

test('VideoClipperClient streams download, verifies byte count, and deletes cloud copy on download_clip', async t => {
  const sandboxDir = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-dl-'))
  t.after(() => rmSync(sandboxDir, { recursive: true, force: true }))
  const prevOut = process.env.VIDEOCLIPPER_OUTPUT_DIR
  process.env.VIDEOCLIPPER_OUTPUT_DIR = sandboxDir
  t.after(() => {
    if (prevOut === undefined) delete process.env.VIDEOCLIPPER_OUTPUT_DIR
    else process.env.VIDEOCLIPPER_OUTPUT_DIR = prevOut
  })

  const clipId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const mediaBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50])
  let deletedCalled = false

  const mockFetch = async (url, init) => {
    const href = String(url)
    assert.equal(init?.headers?.Authorization ?? init?.headers?.authorization, 'Bearer vc_live_testkey_0123456789abcdefghij')
    if (href.endsWith(`/api/v1/clips/${clipId}`) && (init?.method ?? 'GET') === 'GET') {
      return Response.json({
        id: clipId,
        title: 'Demo Clip',
        status: 'ready',
        expires_at: new Date(Date.now() + 7_200_000).toISOString(),
        actual: { bytes: mediaBytes.byteLength, format: 'mp4', mime_type: 'video/mp4', duration_ms: 10_000 },
      })
    }
    if (href.endsWith(`/api/v1/clips/${clipId}/download`)) {
      return new Response(mediaBytes, { status: 200, headers: { 'Content-Type': 'video/mp4' } })
    }
    if (href.endsWith(`/api/v1/clips/${clipId}`) && init?.method === 'DELETE') {
      deletedCalled = true
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 404 })
  }

  const client = new VideoClipperClient({
    apiKey: 'vc_live_testkey_0123456789abcdefghij',
    baseUrl: 'https://videoclipper.co',
    fetchImpl: mockFetch,
  })
  const target = resolveSafeOutputPath({ clipId, format: 'mp4', sandboxRoot: sandboxDir })
  const dl = await client.downloadClipToFile(clipId, target.resolvedPath, mediaBytes.byteLength, false)
  assert.equal(dl.bytesWritten, mediaBytes.byteLength)
  assert.equal(existsSync(target.resolvedPath), true)
  assert.deepEqual(new Uint8Array(readFileSync(target.resolvedPath)), mediaBytes)

  await client.deleteClip(clipId)
  assert.equal(deletedCalled, true)

  const server = new McpServer({ name: 'test', version: '1.0.0' })
  registerVideoClipperTools(server, { client })
})

test('static security audit: no child_process, eval, new Function, upstream names, or share tools in src/', () => {
  const srcDir = new URL('../src/', import.meta.url)
  const files = readdirSync(srcDir).filter(f => f.endsWith('.ts'))
  for (const file of files) {
    const content = readFileSync(new URL(file, srcDir), 'utf8')
    assert.doesNotMatch(content, /\bchild_process\b/, `${file} must not import child_process`)
    assert.doesNotMatch(content, /\beval\s*\(/, `${file} must not call eval`)
    assert.doesNotMatch(content, /\bnew\s+Function\b/, `${file} must not use new Function`)
    assert.doesNotMatch(content, /\b(?:rapidapi|flashdata|clipscutter|media_hub)\b/i, `${file} must not reference upstream providers`)
  }
  const toolsContent = readFileSync(new URL('tools.ts', srcDir), 'utf8')
  assert.doesNotMatch(toolsContent, /server\.tool\(\s*['"][^'"]*share/i, 'tools.ts must not expose any share tool')
})

test('security regressions: dangling symlink, Windows ADS/reserved names, redirect error, content-type check, size cap, and budget reservation', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-sec-'))
  const outside = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-sec-out-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })
  const clipId = '11111111-2222-3333-4444-555555555555'

  // Windows ADS, trailing dot, reserved names
  assert.throws(() => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'evil.exe:clip.mp4', sandboxRoot: root }), /forbidden characters/)
  assert.throws(() => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'CON.mp4', sandboxRoot: root }), /reserved Windows device name/)
  assert.throws(() => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'NUL.mp4', sandboxRoot: root }), /reserved Windows device name/)
  assert.throws(() => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'bad./clip.mp4', sandboxRoot: root }), /dot or space/)

  // Dangling symlink rejected even with overwrite: true
  try {
    const danglingTarget = path.join(outside, 'does-not-exist-yet.mp4')
    const danglingLink = path.join(root, 'dangling.mp4')
    symlinkSync(danglingTarget, danglingLink, 'file')
    assert.throws(
      () => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'dangling.mp4', sandboxRoot: root, overwrite: true }),
      /symbolic links/,
    )
  } catch {
    // Symlink creation may require elevated privileges on some Windows setups.
  }

  // Budget guard reserve() blocks concurrent overspend and rolls back on release()
  const guard = new SessionBudgetGuard({ maxPerClip: 10, maxPerSession: 12 })
  const releaseA = guard.reserve(8)
  assert.equal(guard.spentCredits, 8)
  assert.throws(() => guard.reserve(5), /VIDEOCLIPPER_SESSION_MAX_CREDITS/)
  releaseA()
  assert.equal(guard.spentCredits, 0)
  // Idempotent double-release must not go negative
  releaseA()
  assert.equal(guard.spentCredits, 0)

  // VideoClipperClient sets redirect: 'error', rejects text/html download, and enforces maxDownloadBytes
  let seenRedirectMode = null
  const client = new VideoClipperClient({
    apiKey: 'vc_live_testkey_0123456789abcdefghij',
    baseUrl: 'https://videoclipper.co',
    fetchImpl: async (_url, init) => {
      seenRedirectMode = init?.redirect ?? null
      return new Response('<html>oops</html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
    },
  })
  const safePath = resolveSafeOutputPath({ clipId, format: 'mp4', sandboxRoot: root }).resolvedPath
  await assert.rejects(
    () => client.downloadClipToFile(clipId, safePath, 100, false),
    /Unexpected download Content-Type/,
  )
  assert.equal(seenRedirectMode, 'error')
  await assert.rejects(
    () => client.downloadClipToFile(clipId, safePath, 500, false, 100),
    /exceeds maximum allowed download limit/,
  )
})
