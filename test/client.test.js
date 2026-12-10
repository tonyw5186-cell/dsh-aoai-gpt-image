import test from 'node:test'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import {
  buildDeploymentUrl,
  createAzureImageClient,
  modelQualityFamily,
  validateImageOptions,
} from '../client.js'

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const pngB64 = png.toString('base64')
const config = {
  endpoint: 'https://example.openai.azure.com',
  deployment: 'gpt-image-prod',
  apiVersion: '2025-04-01-preview',
  modelFamily: 'gpt-image-2.5-sunburst',
  timeoutMs: 5_000,
  max429Retries: 1,
}
const success = (count = 1) => new Response(JSON.stringify({ data: Array.from({ length: count }, () => ({ b64_json: pngB64 })) }), { status: 200 })

 test('recognizes supported model families and enforces quality/size limits', () => {
  assert.equal(modelQualityFamily('gpt-image-2.5-sunburst-2026-09-08'), 'gpt-image-2.5')
  assert.equal(modelQualityFamily('gpt-image-2'), 'gpt-image-2')
  assert.equal(validateImageOptions({ prompt: '  hello  ', size: '1024x1024', quality: 'xhigh' }, config.modelFamily).prompt, 'hello')
  assert.throws(() => validateImageOptions({ prompt: 'hello', quality: 'xhigh' }, 'gpt-image-2'), /quality/)
  assert.equal(validateImageOptions({ prompt: 'hello', size: '1024x1024' }, 'gpt-image-2').size, '1024x1024')
  assert.throws(() => validateImageOptions({ prompt: 'hello', size: '1536x1024' }, 'gpt-image-2'), /documented 1024x1024/)
  assert.throws(() => validateImageOptions({ prompt: 'hello', size: '1024x256' }, config.modelFamily), /custom size/)
  assert.throws(() => validateImageOptions({ prompt: ' ' }, config.modelFamily), /prompt/)
  assert.throws(() => validateImageOptions({ prompt: 'hello', n: 5 }, config.modelFamily), /n must be/)
})

test('builds a deployment-style HTTPS URL and rejects credential-bearing endpoints', () => {
  const url = buildDeploymentUrl({ ...config, endpoint: 'https://example.azure.com/prefix/' }, 'edits')
  assert.equal(url.href, 'https://example.azure.com/prefix/openai/deployments/gpt-image-prod/images/edits?api-version=2025-04-01-preview')
  assert.throws(() => buildDeploymentUrl({ ...config, endpoint: '' }, 'generations'), /set the Azure OpenAI endpoint/)
  assert.throws(() => buildDeploymentUrl({ ...config, endpoint: 'http://example.azure.com' }, 'generations'), /HTTPS/)
  assert.throws(() => buildDeploymentUrl({ ...config, endpoint: 'https://user:pass@example.azure.com' }, 'generations'), /credentials/)
  assert.throws(() => buildDeploymentUrl({ ...config, endpoint: 'https://example.azure.com?x=1' }, 'generations'), /query/)
})

test('sends JSON generation with Api-Key and explicit JSON content type', async () => {
  let captured
  const client = createAzureImageClient(config, {
    fetchImpl: async (url, init) => {
      captured = { url: new URL(url), init }
      return success()
    },
  })
  const result = await client.generate({ prompt: 'a blue heron', size: '1024x1024', quality: 'high', n: 1 }, 'unit-test-secret')
  assert.equal(captured.url.pathname, '/openai/deployments/gpt-image-prod/images/generations')
  assert.equal(captured.url.searchParams.get('api-version'), '2025-04-01-preview')
  assert.equal(captured.init.method, 'POST')
  assert.equal(captured.init.headers['Api-Key'], 'unit-test-secret')
  assert.equal(captured.init.headers['Content-Type'], 'application/json')
  assert.equal(captured.init.headers.Authorization, undefined)
  assert.deepEqual(JSON.parse(captured.init.body), {
    prompt: 'a blue heron', n: 1, size: '1024x1024', quality: 'high', output_format: 'png',
  })
  assert.deepEqual(Buffer.from(result[0]), png)
})

test('sends edit fields as multipart without overriding the browser boundary', async () => {
  let captured
  const client = createAzureImageClient(config, {
    fetchImpl: async (url, init) => {
      captured = { url: new URL(url), init }
      return success()
    },
  })
  const image = { data: png, mediaType: 'image/png', width: 1, height: 1, name: 'source.png' }
  const mask = { data: png, mediaType: 'image/png', width: 1, height: 1, name: 'mask.png' }
  await client.edit({ prompt: 'add a sun', size: '1024x1024', quality: 'high', n: 1, image, mask }, 'unit-test-secret')
  assert.equal(captured.url.pathname, '/openai/deployments/gpt-image-prod/images/edits')
  assert.equal(captured.init.headers['Api-Key'], 'unit-test-secret')
  assert.equal(captured.init.headers['Content-Type'], undefined)
  assert.equal(captured.init.body.get('prompt'), 'add a sun')
  assert.equal(captured.init.body.get('n'), '1')
  assert.equal(captured.init.body.get('quality'), 'high')
  assert.equal(captured.init.body.get('image').name, 'source.png')
  assert.equal(captured.init.body.get('image').type, 'image/png')
  assert.equal(captured.init.body.get('mask').name, 'mask.png')
})

test('retries only explicit 429 and respects a bounded retry delay', async () => {
  let calls = 0
  const delays = []
  const client = createAzureImageClient(config, {
    fetchImpl: async () => {
      calls += 1
      return calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '0' } }) : success()
    },
    sleep: async (ms) => delays.push(ms),
  })
  await client.generate({ prompt: 'test', size: '1024x1024', quality: 'high', n: 1 }, 'secret')
  assert.equal(calls, 2)
  assert.deepEqual(delays, [0])
})

test('does not retry other HTTP failures and redacts the API key', async () => {
  let calls = 0
  const client = createAzureImageClient(config, {
    fetchImpl: async () => {
      calls += 1
      return new Response(JSON.stringify({ error: { code: 'Denied', message: 'bad secret-value' } }), { status: 403 })
    },
  })
  await assert.rejects(
    client.generate({ prompt: 'test', size: '1024x1024', quality: 'high', n: 1 }, 'secret-value'),
    (error) => error.status === 403 && /HTTP 403/.test(error.message) && !error.message.includes('secret-value'),
  )
  assert.equal(calls, 1)
})

test('does not retry transport errors and reports caller cancellation safely', async () => {
  let calls = 0
  const client = createAzureImageClient(config, {
    fetchImpl: async () => {
      calls += 1
      throw new Error('transport exposed-key')
    },
  })
  await assert.rejects(
    client.generate({ prompt: 'test', size: '1024x1024', quality: 'high', n: 1 }, 'exposed-key'),
    (error) => /network request failed/.test(error.message) && !error.message.includes('exposed-key'),
  )
  assert.equal(calls, 1)

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    client.generate({ prompt: 'test', size: '1024x1024', quality: 'high', n: 1 }, 'key', { signal: controller.signal }),
    /cancelled/,
  )
})

test('rejects mismatched edit mask dimensions', async () => {
  let calls = 0
  const client = createAzureImageClient(config, { fetchImpl: async () => { calls += 1; return success() } })
  const image = { data: png, mediaType: 'image/png', width: 10, height: 10 }
  const mask = { data: png, mediaType: 'image/png', width: 10, height: 9 }
  await assert.rejects(client.edit({ prompt: 'edit', image, mask }, 'key'), /mask dimensions must match/)
  assert.equal(calls, 0)
})
