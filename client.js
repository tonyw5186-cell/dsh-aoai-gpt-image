import { Buffer } from 'node:buffer'

export const DEFAULT_API_VERSION = '2025-04-01-preview'
export const MAX_INPUT_IMAGE_BYTES = 50_000_000
export const MAX_MASK_BYTES = 4_000_000
export const MAX_OUTPUTS_PER_CALL = 4
export const MAX_RESPONSE_BYTES = 128 * 1024 * 1024
const MAX_ERROR_BODY_BYTES = 64 * 1024
const MAX_NODE_TIMEOUT_MS = 2_147_483_647
const MAX_429_RETRIES = 2
const MAX_RETRY_AFTER_MS = 10_000

export class AzureImageError extends Error {
  constructor(message, details = {}) {
    super(message)
    this.name = 'AzureImageError'
    this.code = details.code
    this.status = details.status
    this.param = details.param
    this.requestId = details.requestId
  }
}

function asText(value) {
  return typeof value === 'string' ? value : ''
}

function sanitizeText(value, secret, limit = 1_000) {
  let text = asText(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
  if (secret) text = text.split(secret).join('[redacted]')
  return text.trim().slice(0, limit)
}

export function modelQualityFamily(modelFamily) {
  const label = asText(modelFamily).trim().toLowerCase()
  if (/^gpt-image-2\.5(?:-|$)/.test(label)) return 'gpt-image-2.5'
  if (/^gpt-image-2(?:-|$)/.test(label)) return 'gpt-image-2'
  throw new AzureImageError('Configuration error: modelFamily must identify gpt-image-2 or gpt-image-2.5.')
}

export function validateImageOptions({ prompt, size = '1024x1024', quality = 'high', n = 1 }, modelFamily) {
  const family = modelQualityFamily(modelFamily)
  if (typeof prompt !== 'string' || prompt.trim().length === 0) {
    throw new AzureImageError('Input error: prompt must not be empty.')
  }
  if (prompt.length > 32_000) {
    throw new AzureImageError('Input error: prompt must be 32,000 characters or shorter.')
  }
  if (!Number.isInteger(n) || n < 1 || n > MAX_OUTPUTS_PER_CALL) {
    throw new AzureImageError(`Input error: n must be an integer from 1 to ${MAX_OUTPUTS_PER_CALL} (the plugin safety cap).`)
  }
  const acceptedQuality = family === 'gpt-image-2.5'
    ? ['low', 'medium', 'high', 'xhigh', 'max', 'auto']
    : ['low', 'medium', 'high']
  if (!acceptedQuality.includes(quality)) {
    throw new AzureImageError(`Input error: quality for ${family} must be one of ${acceptedQuality.join(', ')}.`)
  }
  if (family === 'gpt-image-2' && size !== '1024x1024') {
    throw new AzureImageError('Input error: until deployment-specific sizes are verified, gpt-image-2 is limited to the documented 1024x1024 size.')
  }
  if (family === 'gpt-image-2.5' && size !== 'auto') {
    const match = typeof size === 'string' && /^(\d{1,4})x(\d{1,4})$/.exec(size)
    if (!match) throw new AzureImageError('Input error: size must be "auto" or WIDTHxHEIGHT.')
    const width = Number(match[1])
    const height = Number(match[2])
    const pixels = width * height
    const ratio = Math.max(width, height) / Math.min(width, height)
    if (width % 16 !== 0 || height % 16 !== 0 || Math.max(width, height) > 3_840 || ratio > 3 || pixels < 655_360 || pixels > 8_294_400) {
      throw new AzureImageError('Input error: custom size must use 16-pixel multiples, max edge 3840, aspect ratio 1:3–3:1, and 655360–8294400 pixels.')
    }
  }
  return { prompt: prompt.trim(), size, quality, n, family }
}

export function buildDeploymentUrl({ endpoint, deployment, apiVersion = DEFAULT_API_VERSION }, operation) {
  if (typeof endpoint !== 'string' || !endpoint.trim()) {
    throw new AzureImageError('Configuration error: set the Azure OpenAI endpoint in the plugin configuration.')
  }
  if (typeof deployment !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(deployment)) {
    throw new AzureImageError('Configuration error: set a valid Azure deployment name (letters, numbers, dot, underscore, or hyphen).')
  }
  if (!['generations', 'edits'].includes(operation)) {
    throw new AzureImageError('Configuration error: unsupported image operation.')
  }
  if (typeof apiVersion !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(apiVersion)) {
    throw new AzureImageError('Configuration error: apiVersion must be a non-empty API version label.')
  }
  let base
  try {
    base = new URL(endpoint.trim())
  } catch {
    throw new AzureImageError('Configuration error: endpoint must be a valid HTTPS URL.')
  }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new AzureImageError('Configuration error: endpoint must be HTTPS and must not contain credentials, query, or fragment.')
  }
  const prefix = base.pathname.replace(/\/+$/, '')
  const url = new URL(`${prefix}/openai/deployments/${encodeURIComponent(deployment)}/images/${operation}`, base.origin)
  url.searchParams.set('api-version', apiVersion)
  return url
}

function boundedInteger(value, fallback, min, max, label) {
  const number = value === undefined ? fallback : value
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new AzureImageError(`Configuration error: ${label} must be an integer from ${min} to ${max}.`)
  }
  return number
}

function makeDeadline(parentSignal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  const onParentAbort = () => controller.abort(new Error('parent-aborted'))
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('request-timeout'))
  }, timeoutMs)
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort()
    else parentSignal.addEventListener('abort', onParentAbort, { once: true })
  }
  return {
    signal: controller.signal,
    get timedOut() { return timedOut },
    dispose() {
      clearTimeout(timer)
      parentSignal?.removeEventListener('abort', onParentAbort)
    },
  }
}

function abortError(signal, timedOut, timeoutMs) {
  if (timedOut) return new AzureImageError(`Azure image request timed out after ${timeoutMs} ms.`)
  if (signal?.aborted) return new AzureImageError('Azure image request was cancelled.')
  return undefined
}

function sleepWithSignal(ms, signal) {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AzureImageError('Azure image request was cancelled.'))
    const timer = setTimeout(done, ms)
    function cleanup() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    function done() {
      cleanup()
      resolve()
    }
    function onAbort() {
      cleanup()
      reject(new AzureImageError('Azure image request was cancelled.'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function retryDelay(response, attempt) {
  const value = response.headers.get('retry-after')
  if (value) {
    const seconds = Number(value)
    const milliseconds = Number.isFinite(seconds) && seconds >= 0
      ? seconds * 1_000
      : Math.max(0, Date.parse(value) - Date.now())
    if (Number.isFinite(milliseconds)) return Math.min(milliseconds, MAX_RETRY_AFTER_MS)
  }
  return Math.min(500 * (2 ** attempt), 5_000)
}

async function readBoundedBytes(response, maxBytes, signal) {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      if (signal?.aborted) throw new AzureImageError('Azure image request was cancelled.')
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new AzureImageError(`Azure response exceeded the ${maxBytes}-byte safety limit.`)
      }
      chunks.push(value)
    }
  } finally {
    try { reader.releaseLock() } catch {}
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

async function readJson(response, maxBytes, signal) {
  const bytes = await readBoundedBytes(response, maxBytes, signal)
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new AzureImageError(`Azure returned invalid JSON (HTTP ${response.status}).`)
  }
}

function readPngBase64(value, index) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new AzureImageError(`Azure response image ${index + 1} is not canonical Base64.`)
  }
  const bytes = Buffer.from(value, 'base64')
  if (bytes.toString('base64') !== value) throw new AzureImageError(`Azure response image ${index + 1} is not canonical Base64.`)
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (bytes.byteLength < signature.length || !signature.every((byte, offset) => bytes[offset] === byte)) {
    throw new AzureImageError(`Azure response image ${index + 1} is not PNG, despite the requested output_format.`)
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function responseImages(payload, requestedCount) {
  if (!payload || !Array.isArray(payload.data) || payload.data.length < 1 || payload.data.length > requestedCount) {
    throw new AzureImageError('Azure response did not contain a valid data[] image list.')
  }
  return payload.data.map((item, index) => readPngBase64(item?.b64_json, index))
}

async function azureHttpError(response, apiKey, signal) {
  let payload
  try { payload = await readJson(response, MAX_ERROR_BODY_BYTES, signal) } catch {}
  const info = payload && typeof payload === 'object' && payload.error && typeof payload.error === 'object'
    ? payload.error
    : {}
  const code = sanitizeText(info.code ?? info.type, apiKey, 120)
  const detail = sanitizeText(info.message, apiKey, 800)
  const param = sanitizeText(info.param, apiKey, 120)
  const requestId = sanitizeText(response.headers.get('apim-request-id') || response.headers.get('x-ms-request-id'), apiKey, 120)
  const hints = []
  if (response.status === 401 || response.status === 403) hints.push('check the configured Azure credential and deployment access')
  if (response.status === 404) hints.push('check the endpoint and deployment name')
  const suffix = [code && `code ${code}`, param && `param ${param}`, detail, hints.join('; '), requestId && `request id ${requestId}`].filter(Boolean).join(' — ')
  return new AzureImageError(`Azure image request failed (HTTP ${response.status})${suffix ? `: ${suffix}` : '.'}`, {
    code: code || undefined,
    status: response.status,
    param: param || undefined,
    requestId: requestId || undefined,
  })
}

function assertImageInput(image, kind) {
  if (!image || !(image.data instanceof Uint8Array)) throw new AzureImageError(`Input error: ${kind} image bytes are unavailable.`)
  const max = kind === 'mask' ? MAX_MASK_BYTES : MAX_INPUT_IMAGE_BYTES
  if (image.data.byteLength >= max) throw new AzureImageError(`Input error: ${kind} image must be smaller than ${max.toLocaleString('en-US')} bytes.`)
  if (kind === 'mask' && image.mediaType !== 'image/png') throw new AzureImageError('Input error: mask image must be PNG.')
  if (kind === 'image' && !['image/png', 'image/jpeg', 'image/webp'].includes(image.mediaType)) {
    throw new AzureImageError('Input error: edit image must be PNG, JPEG, or WebP.')
  }
  if ((image.width !== undefined && image.width <= 0) || (image.height !== undefined && image.height <= 0)) {
    throw new AzureImageError(`Input error: ${kind} image dimensions are invalid.`)
  }
}

function safeFilename(name, fallback, mediaType) {
  const extension = mediaType === 'image/jpeg' ? 'jpg' : mediaType === 'image/webp' ? 'webp' : 'png'
  const clean = typeof name === 'string'
    ? name.split(/[\\/]/).at(-1).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)
    : ''
  return clean && /\.(png|jpe?g|webp)$/i.test(clean) ? clean : (clean ? `${clean}.${extension}` : fallback)
}

function makeFormData({ prompt, size, quality, n, image, mask }) {
  const form = new FormData()
  form.set('prompt', prompt)
  form.set('n', String(n))
  form.set('size', size)
  form.set('quality', quality)
  form.set('image', new Blob([image.data], { type: image.mediaType }), safeFilename(image.name, 'reference.png', image.mediaType))
  if (mask) form.set('mask', new Blob([mask.data], { type: mask.mediaType }), safeFilename(mask.name, 'mask.png', mask.mediaType))
  return form
}

export function createAzureImageClient(config, { fetchImpl = globalThis.fetch, sleep = sleepWithSignal } = {}) {
  const timeoutMs = boundedInteger(config.timeoutMs, 300_000, 1_000, 600_000, 'timeoutMs')
  const max429Retries = boundedInteger(config.max429Retries, 1, 0, MAX_429_RETRIES, 'max429Retries')
  if (typeof fetchImpl !== 'function') throw new AzureImageError('Configuration error: Fetch API is unavailable in this runtime.')
  const modelFamily = modelQualityFamily(config.modelFamily)

  async function send(operation, bodyFactory, apiKey, requestedCount, parentSignal) {
    if (typeof apiKey !== 'string' || apiKey.trim().length === 0) throw new AzureImageError('Credential error: configure the Azure API key in DSH credentials.')
    const url = buildDeploymentUrl(config, operation)
    const deadline = makeDeadline(parentSignal, timeoutMs)
    try {
      for (let attempt = 0; attempt <= max429Retries; attempt += 1) {
        if (deadline.signal.aborted) throw abortError(parentSignal, deadline.timedOut, timeoutMs)
        let response
        try {
          const body = bodyFactory()
          const headers = { 'Api-Key': apiKey, Accept: 'application/json' }
          if (typeof body === 'string') headers['Content-Type'] = 'application/json'
          response = await fetchImpl(url, {
            method: 'POST',
            headers,
            body,
            signal: deadline.signal,
          })
        } catch (error) {
          const aborted = abortError(parentSignal, deadline.timedOut, timeoutMs)
          if (aborted) throw aborted
          throw new AzureImageError(`Azure network request failed: ${sanitizeText(error?.message, apiKey, 500) || 'transport error'}.`)
        }
        if (response.status === 429 && attempt < max429Retries) {
          const delay = retryDelay(response, attempt)
          await response.body?.cancel().catch(() => {})
          try { await sleep(delay, deadline.signal) } catch {
            const aborted = abortError(parentSignal, deadline.timedOut, timeoutMs)
            throw aborted ?? new AzureImageError('Azure image request was cancelled during retry backoff.')
          }
          continue
        }
        if (!response.ok) throw await azureHttpError(response, apiKey, deadline.signal)
        const payload = await readJson(response, MAX_RESPONSE_BYTES, deadline.signal)
        return responseImages(payload, requestedCount)
      }
      throw new AzureImageError('Azure image request exhausted its bounded 429 retry policy.')
    } finally {
      deadline.dispose()
    }
  }

  return Object.freeze({
    async generate(options, apiKey, { signal } = {}) {
      const validated = validateImageOptions(options, config.modelFamily)
      const body = JSON.stringify({
        prompt: validated.prompt,
        n: validated.n,
        size: validated.size,
        quality: validated.quality,
        output_format: 'png',
      })
      return send('generations', () => body, apiKey, validated.n, signal)
    },
    async edit(options, apiKey, { signal } = {}) {
      const validated = validateImageOptions(options, config.modelFamily)
      const image = options.image
      const mask = options.mask
      assertImageInput(image, 'image')
      if (mask) {
        assertImageInput(mask, 'mask')
        if (image.width !== mask.width || image.height !== mask.height) {
          throw new AzureImageError('Input error: mask dimensions must match the source image.')
        }
      }
      return send('edits', () => makeFormData({ ...validated, image, mask }), apiKey, validated.n, signal)
    },
  })
}
