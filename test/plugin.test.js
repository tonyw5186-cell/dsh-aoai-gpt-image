import test from 'node:test'
import assert from 'node:assert/strict'
import { registerPlugin } from '../plugin.js'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ref = (id) => ({ attachmentId: id, mediaType: 'image/png', bytes: png.byteLength, width: 32, height: 32, name: `${id}.png` })

function fixture({ sessionsAvailable = true } = {}) {
  const registered = new Map()
  const saved = []
  const resolved = []
  const fakeSession = {
    deriveMessages: () => [{ role: 'user', content: [{ type: 'image', attachment: ref('input') }] }],
  }
  const ctx = {
    tools: {
      register(definition) {
        if (registered.has(definition.name)) throw new Error(`duplicate tool ${definition.name}`)
        registered.set(definition.name, definition)
        return () => registered.delete(definition.name)
      },
    },
    attachments: {
      async readImage(attachment) { return { ref: attachment, data: png } },
      async saveImages(inputs) {
        saved.push(...inputs)
        return inputs.map((_, index) => ref(`output-${saved.length - inputs.length + index + 1}`))
      },
    },
    credentials: {
      async resolve(reference) {
        resolved.push(reference)
        return { value: 'unit-test-key', source: 'test' }
      },
    },
    get(service) {
      if (service === 'sessions' && sessionsAvailable) return { get: (id) => id === 'session-1' ? fakeSession : undefined }
      return undefined
    },
    effect(callback) { this.dispose = callback() },
  }
  return { ctx, registered, saved, resolved }
}

const fakeClient = {
  generateCalls: [],
  editCalls: [],
  async generate(options, key) {
    this.generateCalls.push({ options, key })
    return [png]
  },
  async edit(options, key) {
    this.editCalls.push({ options, key })
    return [png]
  },
}

const config = { credentialName: 'AZURE_API_KEY', timeoutMs: 30_000, modelFamily: 'gpt-image-2.5-sunburst' }
const credentialRefFactory = (name) => `credential:${name}`
const exec = { callId: 'call-1', agent: { id: 'session-1' }, signal: new AbortController().signal }

test('registers two bounded Agent tools and tears them down with the effect', () => {
  const { ctx, registered } = fixture()
  registerPlugin(ctx, config, credentialRefFactory, fakeClient)
  assert.deepEqual([...registered.keys()], ['generate_image', 'edit_image'])
  const definition = registered.get('generate_image')
  assert.equal(definition.parameters.properties.prompt.maxLength, 32_000)
  assert.equal(definition.parameters.properties.n.maximum, 4)
  assert.equal(definition.output.schema.type, 'object')
  assert.deepEqual(definition.parameters.properties.quality.enum, ['low', 'medium', 'high', 'xhigh', 'max', 'auto'])
  ctx.dispose()
  assert.equal(registered.size, 0)

  const gpt2 = fixture()
  registerPlugin(gpt2.ctx, { ...config, modelFamily: 'gpt-image-2' }, credentialRefFactory, fakeClient)
  assert.deepEqual(gpt2.registered.get('generate_image').parameters.properties.quality.enum, ['low', 'medium', 'high'])
})

test('generates, saves and renders an image attachment; resolves credentials each call', async () => {
  const { ctx, registered, saved, resolved } = fixture()
  const client = { ...fakeClient, generateCalls: [], editCalls: [] }
  registerPlugin(ctx, config, credentialRefFactory, client)
  const tool = registered.get('generate_image')
  const value = await tool.execute({ prompt: 'a mountain lake' }, exec)
  assert.equal(client.generateCalls[0].key, 'unit-test-key')
  assert.deepEqual(client.generateCalls[0].options, { prompt: 'a mountain lake', size: '1024x1024', quality: 'high', n: 1 })
  assert.equal(saved.length, 1)
  assert.equal(saved[0].mediaType, 'image/png')
  assert.equal(value.images[0].attachment.attachmentId, 'output-1')
  const rendered = tool.output.render({ prompt: 'a mountain lake' }, value)
  assert.equal(rendered[0].type, 'text')
  assert.equal(rendered[1].type, 'image')
  assert.equal(rendered[1].attachment.attachmentId, 'output-1')
  assert.deepEqual(resolved, ['credential:AZURE_API_KEY'])
})

test('edits the latest user image using optional session service', async () => {
  const { ctx, registered } = fixture()
  const client = { ...fakeClient, generateCalls: [], editCalls: [] }
  registerPlugin(ctx, config, credentialRefFactory, client)
  await registered.get('edit_image').execute({ prompt: 'turn into watercolor' }, exec)
  assert.equal(client.editCalls.length, 1)
  assert.equal(client.editCalls[0].options.image.name, 'input.png')
  assert.equal(client.editCalls[0].options.mask, undefined)
  assert.equal(client.editCalls[0].key, 'unit-test-key')
})

test('fails clearly when the optional session service or credential is unavailable', async () => {
  const noSessions = fixture({ sessionsAvailable: false })
  const client = { ...fakeClient, generateCalls: [], editCalls: [] }
  registerPlugin(noSessions.ctx, config, credentialRefFactory, client)
  await assert.rejects(noSessions.registered.get('edit_image').execute({ prompt: 'edit' }, exec), /sessions service is not active/)
  assert.equal(client.editCalls.length, 0)

  const missingCredential = fixture()
  missingCredential.ctx.credentials.resolve = async () => undefined
  registerPlugin(missingCredential.ctx, config, credentialRefFactory, client)
  await assert.rejects(missingCredential.registered.get('generate_image').execute({ prompt: 'generate' }, exec), /set the Azure API key/)
})
