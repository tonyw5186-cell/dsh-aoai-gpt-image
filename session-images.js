export class ImageSelectionError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ImageSelectionError'
  }
}

/** Select the latest user message's attached images from the public message projection. */
export function latestUserImageBlocks(session) {
  if (!session || typeof session.deriveMessages !== 'function') {
    throw new ImageSelectionError('Image editing is unavailable because this agent session cannot be read.')
  }
  const messages = session.deriveMessages()
  if (!Array.isArray(messages)) {
    throw new ImageSelectionError('Image editing is unavailable because the session returned no message history.')
  }
  let latestUserMessage
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'user') {
      latestUserMessage = messages[index]
      break
    }
  }
  if (!latestUserMessage) throw new ImageSelectionError('No user message is available in this agent session.')
  return Array.isArray(latestUserMessage.content)
    ? latestUserMessage.content.filter((block) => block?.type === 'image' && block.attachment)
    : []
}

function selectIndex(blocks, requestedIndex, label, defaultIfSingle) {
  if (blocks.length === 0) throw new ImageSelectionError('The latest user message has no image attachments to edit.')
  const index = requestedIndex === undefined && defaultIfSingle && blocks.length === 1 ? 0 : requestedIndex
  if (!Number.isInteger(index) || index < 0 || index >= blocks.length) {
    const extra = requestedIndex === undefined && blocks.length > 1
      ? ' Specify image_index to choose one.'
      : ''
    throw new ImageSelectionError(`Invalid ${label} image index.${extra}`)
  }
  return blocks[index]
}

async function readBlock(attachments, block, label, signal) {
  let stored
  try {
    stored = await attachments.readImage(block.attachment, signal)
  } catch {
    throw new ImageSelectionError(`Could not read the selected ${label} image attachment.`)
  }
  if (!(stored?.data instanceof Uint8Array) || !stored.ref) {
    throw new ImageSelectionError(`The selected ${label} image attachment returned invalid data.`)
  }
  return {
    data: stored.data,
    mediaType: stored.ref.mediaType,
    width: stored.ref.width,
    height: stored.ref.height,
    name: stored.ref.name,
  }
}

/** Read a source image and optional mask from the latest user message. */
export async function readEditImages({ session, attachments, imageIndex, maskIndex, signal }) {
  if (!attachments || typeof attachments.readImage !== 'function') {
    throw new ImageSelectionError('Image editing is unavailable because DSH attachments are not available.')
  }
  const blocks = latestUserImageBlocks(session)
  const sourceBlock = selectIndex(blocks, imageIndex, 'source', true)
  const maskBlock = maskIndex === undefined ? undefined : selectIndex(blocks, maskIndex, 'mask', false)
  if (maskBlock && (maskBlock === sourceBlock || maskBlock.attachment?.attachmentId === sourceBlock.attachment?.attachmentId)) {
    throw new ImageSelectionError('mask_index must select a different image attachment than image_index.')
  }
  const image = await readBlock(attachments, sourceBlock, 'source', signal)
  const mask = maskBlock ? await readBlock(attachments, maskBlock, 'mask', signal) : undefined
  return { image, mask, availableImages: blocks.length }
}
