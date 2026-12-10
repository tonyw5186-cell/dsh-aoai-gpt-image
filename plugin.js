import { AzureImageError, createAzureImageClient, modelQualityFamily } from './client.js'
import { ImageSelectionError, readEditImages } from './session-images.js'

const IMAGE_REF_SCHEMA = {
  type: 'object',
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      properties: { width: { type: 'integer' }, height: { type: 'integer' } },
      required: ['width', 'height'],
      additionalProperties: false,
    },
  },
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
  additionalProperties: false,
}

const IMAGE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    images: {
      type: 'array',
      items: {
        type: 'object',
        properties: { attachment: IMAGE_REF_SCHEMA },
        required: ['attachment'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'images'],
  additionalProperties: false,
}

function outputDefinition() {
  return {
    schema: IMAGE_OUTPUT_SCHEMA,
    render(_args, value) {
      const images = Array.isArray(value?.images) ? value.images : []
      const content = [{ type: 'text', text: typeof value?.summary === 'string' ? value.summary : 'Azure image request completed.' }]
      for (const item of images) {
        if (item?.attachment && typeof item.attachment === 'object') {
          content.push({ type: 'image', attachment: item.attachment })
        }
      }
      return content
    },
  }
}

function sharedImageProperties(family) {
  const qualities = family === 'gpt-image-2.5'
    ? ['low', 'medium', 'high', 'xhigh', 'max', 'auto']
    : ['low', 'medium', 'high']
  const size = {
    type: 'string', default: '1024x1024',
    description: family === 'gpt-image-2'
      ? 'Until deployment-specific sizes are verified, use the documented 1024x1024 size.'
      : 'Output size: auto or WIDTHxHEIGHT, within GPT-Image-2.5 documented limits.',
  }
  if (family === 'gpt-image-2') size.enum = ['1024x1024']
  return {
    prompt: {
      type: 'string', minLength: 1, maxLength: 32_000,
      description: 'Image prompt. Maximum 32,000 characters.',
    },
    size,
    quality: {
      type: 'string', default: 'high', enum: qualities,
      description: `Image quality for ${family}: ${qualities.join(', ')}.`,
    },
    n: {
      type: 'integer', default: 1, minimum: 1, maximum: 4,
      description: 'Number of images (plugin safety cap: 4 per call).',
    },
  }
}

function generationParameters(family) {
  return { type: 'object', properties: sharedImageProperties(family), required: ['prompt'], additionalProperties: false }
}

function editParameters(family) {
  return {
    type: 'object',
    properties: {
      ...sharedImageProperties(family),
      image_index: {
        type: 'integer', minimum: 0,
        description: 'Zero-based index of a source image in the latest user message. Omit only when that message has exactly one image.',
      },
      mask_index: {
        type: 'integer', minimum: 0,
        description: 'Optional zero-based PNG mask image index in the latest user message; must be a different image with matching dimensions.',
      },
    },
    required: ['prompt'],
    additionalProperties: false,
  }
}

function makeCredentialReference(name, credentialRefFactory) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new AzureImageError('Configuration error: credentialName must be a valid credential/environment reference name.')
  }
  try {
    return credentialRefFactory(name)
  } catch {
    throw new AzureImageError('Configuration error: could not create the configured DSH credential reference.')
  }
}

async function getApiKey(credentials, reference) {
  if (!credentials || typeof credentials.resolve !== 'function') {
    throw new AzureImageError('Credential error: DSH credentials service is unavailable.')
  }
  let resolved
  try {
    resolved = await credentials.resolve(reference)
  } catch {
    throw new AzureImageError('Credential error: DSH could not resolve the configured Azure API key.')
  }
  if (!resolved || typeof resolved.value !== 'string' || resolved.value.trim().length === 0) {
    throw new AzureImageError('Credential error: set the Azure API key in DSH Credentials using the configured credential name.')
  }
  return resolved.value
}

async function persistImages(attachments, data, operation) {
  if (!attachments || typeof attachments.saveImages !== 'function') {
    throw new AzureImageError('Output error: DSH image attachment storage is unavailable.')
  }
  const inputs = data.map((bytes, index) => ({
    data: bytes,
    mediaType: 'image/png',
    name: `azure-gpt-image-${operation}-${Date.now()}-${index + 1}.png`,
  }))
  const refs = await attachments.saveImages(inputs)
  if (!Array.isArray(refs) || refs.length !== data.length) {
    throw new AzureImageError('Output error: DSH did not persist every returned image attachment.')
  }
  return refs.map((attachment) => ({ attachment }))
}

function safeFailure(error) {
  if (error instanceof AzureImageError || error instanceof ImageSelectionError) return error
  const errorName = typeof error?.name === 'string' ? error.name : 'Error'
  return new AzureImageError(`${errorName}: image operation failed. Check plugin configuration and DSH logs without sharing credentials.`)
}

function createOperation({ operation, ctx, client, keyRef }) {
  return async (args, exec) => {
    try {
      const apiKey = await getApiKey(ctx.credentials, keyRef)
      const common = {
        prompt: args.prompt,
        size: args.size ?? '1024x1024',
        quality: args.quality ?? 'high',
        n: args.n ?? 1,
      }
      let images
      if (operation === 'generate') {
        images = await client.generate(common, apiKey, { signal: exec.signal })
      } else {
        if (!exec.agent?.id) throw new ImageSelectionError('Image editing requires an active DSH agent session.')
        const sessions = ctx.get('sessions')
        if (!sessions || typeof sessions.get !== 'function') {
          throw new ImageSelectionError('Image editing is unavailable because the DSH sessions service is not active.')
        }
        const session = sessions.get(exec.agent.id)
        const selected = await readEditImages({
          session,
          attachments: ctx.attachments,
          imageIndex: args.image_index,
          maskIndex: args.mask_index,
          signal: exec.signal,
        })
        images = await client.edit({ ...common, image: selected.image, mask: selected.mask }, apiKey, { signal: exec.signal })
      }
      const output = await persistImages(ctx.attachments, images, operation)
      return {
        summary: `${operation === 'generate' ? 'Generated' : 'Edited'} ${output.length} PNG image${output.length === 1 ? '' : 's'} and saved them as DSH attachments.`,
        images: output,
      }
    } catch (error) {
      throw safeFailure(error)
    }
  }
}

/** Register the Agent tools. The Host entry supplies its DSH credentialRef helper. */
export function registerPlugin(ctx, config, credentialRefFactory, client = createAzureImageClient(config)) {
  if (typeof credentialRefFactory !== 'function') {
    throw new AzureImageError('Configuration error: DSH credential reference helper is unavailable.')
  }
  const family = modelQualityFamily(config.modelFamily)
  const keyRef = makeCredentialReference(config.credentialName, credentialRefFactory)
  const timeoutMs = config.timeoutMs ?? 300_000
  ctx.effect(() => {
    const disposers = []
    try {
      disposers.push(ctx.tools.register({
        name: 'generate_image',
        description: 'Generate one or more images with the configured Azure GPT-Image-2 or GPT-Image-2.5 deployment. Results are saved and returned as visible DSH image attachments.',
        parameters: generationParameters(family),
        output: outputDefinition(),
        timeoutMs,
        execute: createOperation({ operation: 'generate', ctx, client, keyRef }),
      }))
      disposers.push(ctx.tools.register({
        name: 'edit_image',
        description: 'Edit or inpaint an image from the latest user message using the configured Azure GPT-Image-2 or GPT-Image-2.5 deployment. Specify image_index when multiple images are present; an optional mask_index must select a same-size PNG mask.',
        parameters: editParameters(family),
        output: outputDefinition(),
        timeoutMs,
        execute: createOperation({ operation: 'edit', ctx, client, keyRef }),
      }))
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose()
      throw error
    }
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }, 'dsh-aoai-gpt-image.tools')
}
