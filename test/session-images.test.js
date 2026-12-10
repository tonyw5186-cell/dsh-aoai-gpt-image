import test from 'node:test'
import assert from 'node:assert/strict'
import { latestUserImageBlocks, readEditImages } from '../session-images.js'

const image = (attachmentId, width = 64, height = 64) => ({
  type: 'image',
  attachment: { attachmentId, mediaType: 'image/png', bytes: 8, width, height, name: `${attachmentId}.png` },
})

function sessionWith(messages) {
  return { deriveMessages: () => messages }
}

test('selects only images from the latest user message via deriveMessages', () => {
  let snapshots = 0
  const session = { deriveMessages() {
    snapshots += 1
    return [
      { role: 'user', content: [image('old')] },
      { role: 'assistant', content: [image('assistant')] },
      { role: 'user', content: [{ type: 'text', text: 'latest' }, image('new')] },
    ]
  } }
  assert.deepEqual(latestUserImageBlocks(session).map((block) => block.attachment.attachmentId), ['new'])
  assert.equal(snapshots, 1)
})

test('defaults source only for a single image and reads optional mask', async () => {
  const blocks = [image('source'), image('mask')]
  const reads = []
  const attachments = {
    async readImage(ref) {
      reads.push(ref.attachmentId)
      return { ref, data: new Uint8Array([1, 2, 3]) }
    },
  }
  await assert.rejects(readEditImages({ session: sessionWith([{ role: 'user', content: blocks }]), attachments }), /Specify image_index/)
  const selected = await readEditImages({
    session: sessionWith([{ role: 'user', content: [image('only')] }]), attachments,
  })
  assert.equal(selected.image.name, 'only.png')
  const selectedWithMask = await readEditImages({
    session: sessionWith([{ role: 'user', content: blocks }]), attachments, imageIndex: 0, maskIndex: 1,
  })
  assert.deepEqual(reads, ['only', 'source', 'mask'])
  assert.equal(selectedWithMask.mask.width, 64)
})

test('rejects duplicate attachment identity, invalid indexes and missing image service', async () => {
  const duplicate = [image('same'), image('same')]
  const attachments = { readImage: async (ref) => ({ ref, data: new Uint8Array([1]) }) }
  await assert.rejects(readEditImages({
    session: sessionWith([{ role: 'user', content: duplicate }]), attachments, imageIndex: 0, maskIndex: 1,
  }), /different image attachment/)
  await assert.rejects(readEditImages({
    session: sessionWith([{ role: 'user', content: [image('one'), image('two')] }]), attachments,
  }), /Specify image_index/)
  await assert.rejects(readEditImages({ session: sessionWith([{ role: 'user', content: [] }]), attachments }), /no image attachments/)
  await assert.rejects(readEditImages({ session: sessionWith([{ role: 'user', content: [image('one')] }]) }), /attachments are not available/)
})
