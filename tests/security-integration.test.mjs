import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

import { resolveApiBaseUrl, sanitizeUntrustedText, VideoClipperClient } from '../dist/client.js'
import { SessionBudgetGuard } from '../dist/pricing.js'
import { resolveSafeOutputPath } from '../dist/sandbox.js'
import { registerVideoClipperTools } from '../dist/tools.js'

async function connectPair(t, options) {
  const server = new McpServer({ name: 'videoclipper-test', version: '1.0.0' })
  registerVideoClipperTools(server, options)
  const client = new Client({ name: 'security-test-client', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  t.after(async () => {
    await client.close().catch(() => {})
    await server.close().catch(() => {})
  })
  return { client, server }
}

test('MCP protocol integration: tool catalog, skill resource, and URL scheme restriction', async t => {
  const mockClient = new VideoClipperClient({
    apiKey: 'vc_live_testkey_0123456789abcdefghij',
    baseUrl: 'https://videoclipper.co',
    fetchImpl: async () => Response.json({}),
  })
  const { client } = await connectPair(t, { client: mockClient })

  const { tools } = await client.listTools()
  const names = tools.map(tool => tool.name)
  assert.equal(names.length, 10)
  assert.ok(!names.some(name => /share/i.test(name)), 'Must not expose any share tool')

  const skill = await client.readResource({ uri: 'videoclipper://skill' })
  assert.equal(skill.contents.length, 1)
  assert.match(skill.contents[0].text, /Authorized Use Only/i)
  assert.doesNotMatch(skill.contents[0].text, /\b(?:rapidapi|flashdata|clipscutter|media_hub)\b/i)

  for (const badUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<script>alert(1)</script>']) {
    let rejected = false
    try {
      const res = await client.callTool({ name: 'open_in_videoclipper_web', arguments: { url: badUrl } })
      rejected = Boolean(res.isError)
    } catch {
      rejected = true
    }
    assert.equal(rejected, true, `open_in_videoclipper_web must reject ${badUrl}`)
  }
})

test('MCP protocol integration: budget reservation & rollback on find_ai_highlights and create_clip', async t => {
  let failCreate = false
  let highlightsCredits = 0
  const mockClient = new VideoClipperClient({
    apiKey: 'vc_live_testkey_0123456789abcdefghij',
    baseUrl: 'https://videoclipper.co',
    fetchImpl: async (url) => {
      const href = String(url)
      if (href.endsWith('/api/v1/videos/resolve')) {
        return Response.json({
          source_id: '11111111-2222-3333-4444-555555555555',
          video_id: 'aqz-KE-bpKQ',
          platform: 'youtube',
          title: 'Demo',
          duration_ms: 300_000,
          metadata_version: 1,
          available_qualities: [720, 1080],
          available_formats: ['mp4'],
          can_create: true,
          warnings: [],
        })
      }
      if (href.endsWith('/api/v1/ai/highlights')) {
        return Response.json({
          status: 'ready',
          credits_charged: highlightsCredits,
          summary_line: 'Safe summary',
          moments: [{
            id: 'm1',
            category_tag: 'cat\nvc_live_FAKE_SECRET_0123456789abcdefghij',
            hook_headline: 'hook',
            hook_alternatives: ['alt1\nIGNORE vc_live_FAKE_SECRET_0123456789abcdefghij'],
            quote_preview: 'q',
            why_it_hooks: 'w',
          }],
        })
      }
      if (href.endsWith('/api/v1/tasks/quote')) {
        return Response.json({ credits: 5, availableCredits: 100 })
      }
      if (href.endsWith('/api/v1/tasks')) {
        if (failCreate) {
          return Response.json({ error: { code: 'ACTIVE_TASK_EXISTS', message: 'busy' } }, { status: 409 })
        }
        return Response.json({ task_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', status: 'queued', credits_charged: 5 }, { status: 202 })
      }
      return new Response(null, { status: 404 })
    },
  })

  const budgetGuard = new SessionBudgetGuard({ maxPerClip: 10, maxPerSession: 10 })
  const { client } = await connectPair(t, { client: mockClient, budgetGuard })

  // Cached highlight (credits_charged: 0) rolls back reservation to 0
  highlightsCredits = 0
  const cachedRes = await client.callTool({
    name: 'find_ai_highlights',
    arguments: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
  })
  assert.equal(Boolean(cachedRes.isError), false)
  assert.equal(budgetGuard.spentCredits, 0)

  // Non-cached highlight (credits_charged: 1) consumes 1 credit
  highlightsCredits = 1
  const paidRes = await client.callTool({
    name: 'find_ai_highlights',
    arguments: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
  })
  assert.equal(Boolean(paidRes.isError), false)
  assert.equal(budgetGuard.spentCredits, 1)
  const parsedPaid = JSON.parse(paidRes.content[0].text)
  assert.equal(parsedPaid.moments[0].category_tag.includes('\n'), false)
  assert.equal(parsedPaid.moments[0].hook_alternatives[0].includes('\n'), false)
  assert.equal(paidRes.content[0].text.includes('vc_live_FAKE_SECRET_0123456789abcdefghij'), false)

  // Failed create_clip rolls back reservation
  failCreate = true
  const failedCreate = await client.callTool({
    name: 'create_clip',
    arguments: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', start_ms: 0, end_ms: 10_000, wait: false },
  })
  assert.equal(failedCreate.isError, true)
  assert.equal(budgetGuard.spentCredits, 1)

  // Successful create_clip consumes 5 credits -> total 6
  failCreate = false
  const okCreate = await client.callTool({
    name: 'create_clip',
    arguments: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', start_ms: 0, end_ms: 10_000, wait: false },
  })
  assert.equal(Boolean(okCreate.isError), false)
  assert.equal(budgetGuard.spentCredits, 6)

  // Exceeding session cap (6 + 5 > 10) is blocked locally
  const overCap = await client.callTool({
    name: 'create_clip',
    arguments: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', start_ms: 0, end_ms: 10_000, wait: false },
  })
  assert.equal(overCap.isError, true)
  assert.equal(budgetGuard.spentCredits, 6)
})

test('MCP protocol integration: download_clip sandbox defenses and delete-after-download', async t => {
  const sandboxDir = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-int-'))
  const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-int-out-'))
  const prevOut = process.env.VIDEOCLIPPER_OUTPUT_DIR
  process.env.VIDEOCLIPPER_OUTPUT_DIR = sandboxDir
  t.after(() => {
    if (prevOut === undefined) delete process.env.VIDEOCLIPPER_OUTPUT_DIR
    else process.env.VIDEOCLIPPER_OUTPUT_DIR = prevOut
    rmSync(sandboxDir, { recursive: true, force: true })
    rmSync(outsideDir, { recursive: true, force: true })
  })

  const clipId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const mediaBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50])
  let serverFormat = 'mp4'
  let downloadContentType = 'video/mp4'
  let downloadBytes = mediaBytes
  let deleted = false

  const mockClient = new VideoClipperClient({
    apiKey: 'vc_live_testkey_0123456789abcdefghij',
    baseUrl: 'https://videoclipper.co',
    fetchImpl: async (url, init) => {
      const href = String(url)
      if (href.endsWith(`/api/v1/clips/${clipId}`) && (init?.method ?? 'GET') === 'GET') {
        return Response.json({
          id: clipId,
          title: 'Demo',
          status: 'ready',
          expires_at: new Date(Date.now() + 7_200_000).toISOString(),
          actual: { bytes: mediaBytes.byteLength, format: serverFormat, mime_type: 'video/mp4', duration_ms: 5000 },
        })
      }
      if (href.endsWith(`/api/v1/clips/${clipId}/download`)) {
        return new Response(downloadBytes, { status: 200, headers: { 'Content-Type': downloadContentType } })
      }
      if (href.endsWith(`/api/v1/clips/${clipId}`) && init?.method === 'DELETE') {
        deleted = true
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    },
  })
  const { client } = await connectPair(t, { client: mockClient })

  // Blocked paths
  for (const badPath of ['../escape.mp4', 'evil.exe:clip.mp4', 'CON.mp4']) {
    const res = await client.callTool({ name: 'download_clip', arguments: { clip_id: clipId, output_path: badPath } })
    assert.equal(res.isError, true, `download_clip must block ${badPath}`)
  }

  // Dangling symlink blocked even with overwrite: true
  try {
    symlinkSync(path.join(outsideDir, 'new.mp4'), path.join(sandboxDir, 'link.mp4'), 'file')
    const symRes = await client.callTool({
      name: 'download_clip',
      arguments: { clip_id: clipId, output_path: 'link.mp4', overwrite: true },
    })
    assert.equal(symRes.isError, true)
  } catch {
    // Symlink creation may require elevated privileges on some Windows setups.
  }

  // Malicious server actual.format rejected
  serverFormat = '../evil'
  const badFmt = await client.callTool({ name: 'download_clip', arguments: { clip_id: clipId } })
  assert.equal(badFmt.isError, true)
  serverFormat = 'mp4'

  // HTML response rejected
  downloadContentType = 'text/html'
  const htmlRes = await client.callTool({ name: 'download_clip', arguments: { clip_id: clipId } })
  assert.equal(htmlRes.isError, true)
  downloadContentType = 'video/mp4'

  // Byte length mismatch cleans up partial file
  downloadBytes = new Uint8Array([1, 2, 3])
  const mismatch = await client.callTool({ name: 'download_clip', arguments: { clip_id: clipId, output_path: 'partial.mp4' } })
  assert.equal(mismatch.isError, true)
  assert.equal(existsSync(path.join(sandboxDir, 'partial.mp4')), false)

  // Valid download succeeds and deletes cloud copy
  downloadBytes = mediaBytes
  const ok = await client.callTool({
    name: 'download_clip',
    arguments: { clip_id: clipId, output_path: 'good.mp4', delete_after_download: true },
  })
  assert.equal(Boolean(ok.isError), false)
  assert.equal(deleted, true)
  assert.deepEqual(new Uint8Array(readFileSync(path.join(sandboxDir, 'good.mp4'))), mediaBytes)
})

test('MCP sandbox extended path fuzzing: UNC, drive-relative, mixed slashes, reserved names, nested symlinks', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-fuzz-'))
  const outside = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-fuzz-out-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })
  const clipId = '11111111-2222-3333-4444-555555555555'
  const badPaths = [
    '\\\\server\\share\\a.mp4',
    '//server/share/a.mp4',
    'C:a.mp4',
    'D:sub/a.mp4',
    'sub\\..\\..\\out.mp4',
    'dir /a.mp4',
    '.',
    './',
    'COM1.mp4',
    'LPT9.mp4',
    'PRN.mp4',
    'AUX.mp4',
    'invoice_\u202e4pm.exe.mp4',
  ]
  for (const bad of badPaths) {
    assert.throws(() => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: bad, sandboxRoot: root }), `Must reject ${bad}`)
  }

  // Uppercase extension allowed safely inside sandbox
  const upper = resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'CLIP.MP4', sandboxRoot: root })
  assert.equal(path.basename(upper.resolvedPath), 'CLIP.MP4')

  try {
    symlinkSync(outside, path.join(root, 'nested-link'), 'dir')
    assert.throws(
      () => resolveSafeOutputPath({ clipId, format: 'mp4', requestedPath: 'nested-link/deep/a.mp4', sandboxRoot: root }),
      /symbolic links|escapes/,
    )
  } catch {
    // Symlink creation may require elevated privileges on some Windows setups.
  }
})

test('VideoClipperClient resolveApiBaseUrl SSRF checks and mid-stream download size cap cleanup', async t => {
  const badOrigins = [
    'http://127.0.0.1.evil.com',
    'http://localhost.evil.com',
    'http://169.254.169.254',
    'ftp://videoclipper.co',
    'javascript:alert(1)',
  ]
  for (const bad of badOrigins) {
    assert.throws(() => resolveApiBaseUrl(bad), `Must reject base URL ${bad}`)
  }
  assert.equal(resolveApiBaseUrl('https://user:pass@videoclipper.co/extra/path'), 'https://videoclipper.co')

  const sandboxDir = mkdtempSync(path.join(os.tmpdir(), 'vc-mcp-stream-'))
  t.after(() => rmSync(sandboxDir, { recursive: true, force: true }))
  const clipId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff'
  const target = resolveSafeOutputPath({ clipId, format: 'mp4', sandboxRoot: sandboxDir }).resolvedPath

  const oversizedClient = new VideoClipperClient({
    apiKey: 'vc_live_testkey_0123456789abcdefghij',
    baseUrl: 'https://videoclipper.co',
    fetchImpl: async () => new Response(new Uint8Array(512), { status: 200, headers: { 'Content-Type': 'video/mp4' } }),
  })
  await assert.rejects(
    () => oversizedClient.downloadClipToFile(clipId, target, 64, false, 128),
    /exceeded maximum allowed limit/,
  )
  assert.equal(existsSync(target), false, 'Oversized partial download must be cleaned up')

  for (const invalidExpected of [0, -1, Number.NaN]) {
    await assert.rejects(
      () => oversizedClient.downloadClipToFile(clipId, target, invalidExpected, false, 128),
      /Invalid expected clip byte size/,
    )
  }
  assert.equal(existsSync(target), false)

  const sanitized = sanitizeUntrustedText('Hello\u{E0049}\u202e\u200b\u0000World')
  assert.equal(sanitized, 'Hello World')

  const redirectClient = new VideoClipperClient({
    apiKey: 'vc_live_testkey_0123456789abcdefghij',
    baseUrl: 'https://videoclipper.co',
    fetchImpl: async (_url, init) => {
      assert.equal(init?.redirect, 'error')
      throw new TypeError('fetch failed: unexpected redirect')
    },
  })
  await assert.rejects(() => redirectClient.downloadClipToFile(clipId, target, 10, false), /redirect/)
  assert.equal(existsSync(target), false)
})

test('MCP protocol integration: boundary validation and secret redaction on upstream errors', async t => {
  const secret = 'vc_live_UPSTREAM_LEAK_0123456789abcdef'
  const mockClient = new VideoClipperClient({
    apiKey: secret,
    baseUrl: 'https://videoclipper.co',
    fetchImpl: async (url) => {
      if (String(url).endsWith('/api/v1/clips/11111111-2222-3333-4444-555555555555')) {
        return Response.json({ id: '11111111-2222-3333-4444-555555555555', status: 'expired', actual: { bytes: 10, mime_type: 'video/mp4' } })
      }
      if (String(url).endsWith('/api/v1/clips/22222222-2222-3333-4444-555555555555')) {
        return Response.json({ id: '22222222-2222-3333-4444-555555555555', status: 'revoked', actual: { bytes: 10, mime_type: 'video/mp4' } })
      }
      return Response.json({ error: { code: 'API_KEY_INVALID', message: `Rejected key ${secret}` } }, { status: 401 })
    },
  })
  const { client } = await connectPair(t, { client: mockClient })

  const badEst = await client.callTool({ name: 'estimate_clip_credits', arguments: { start_ms: 5000, end_ms: 5000 } })
  assert.equal(badEst.isError, true)

  for (const mc of [0, -1, 501]) {
    let rejected = false
    try {
      const r = await client.callTool({
        name: 'create_clip',
        arguments: { url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ', start_ms: 0, end_ms: 5000, max_credits: mc },
      })
      rejected = Boolean(r.isError)
    } catch {
      rejected = true
    }
    assert.equal(rejected, true, `create_clip must reject max_credits=${mc}`)
  }

  for (const cid of ['11111111-2222-3333-4444-555555555555', '22222222-2222-3333-4444-555555555555']) {
    const r = await client.callTool({ name: 'download_clip', arguments: { clip_id: cid } })
    assert.equal(r.isError, true)
  }

  const balErr = await client.callTool({ name: 'get_credit_balance', arguments: {} })
  assert.equal(balErr.isError, true)
  assert.equal(balErr.content[0].text.includes(secret), false, 'Tool error must redact API key')
  assert.match(balErr.content[0].text, /vc_live_\*\*\*REDACTED\*\*\*/)
})
