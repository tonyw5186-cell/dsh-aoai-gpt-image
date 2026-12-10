import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = dirname(fileURLToPath(new URL('../package.json', import.meta.url)))
const read = (relative) => readFile(join(root, relative), 'utf8')

const RUNTIME_FILES = [
  'index.js',
  'plugin.js',
  'client.js',
  'session-images.js',
  'cordis.patch.yml',
  'locale/en.json',
  'locale/zh.json',
]

test('package manifest exports every runtime resource exactly once', async () => {
  const manifest = JSON.parse(await read('package.json'))
  assert.equal(manifest.type, 'module')
  assert.deepEqual(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.name, '@local/dsh-aoai-gpt-image')
  assert.deepEqual(manifest.dependencies, {
    '@deepseek-ai/dsh-credentials': '0.2.2-rc.3',
    '@deepseek-ai/schemastery': '3.19.0',
  })
  assert.equal(manifest.license, 'MIT')
  assert.match(manifest.repository.url, /github\.com\/tonyw5186-cell\/dsh-aoai-gpt-image/)
  assert.equal(new Set(manifest.files).size, manifest.files.length)
  for (const file of [
    'index.js', 'plugin.js', 'client.js', 'session-images.js', 'cordis.patch.yml',
    'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'LICENSE', 'icon.svg',
    'locale/en.json', 'locale/zh.json',
  ]) {
    assert.ok(manifest.files.includes(file) || (file.startsWith('locale/') && manifest.files.includes('locale/*.json')), `manifest files missing ${file}`)
    await read(file)
  }
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./icon'], './icon.svg')
})

test('patch, locales and original icon meet bundle metadata constraints', async () => {
  const patch = await read('cordis.patch.yml')
  assert.match(patch, /^- insert:\n\s+- id: dsh-aoai-gpt-image\n\s+name: '@local\/dsh-aoai-gpt-image'\n\s+config: \{\}\s*$/m)
  for (const path of ['locale/en.json', 'locale/zh.json']) {
    const locale = JSON.parse(await read(path))
    assert.equal(typeof locale.meta.title, 'string')
    assert.equal(typeof locale.meta.description, 'string')
    assert.ok(locale.meta.title.length > 0)
    assert.ok(locale.meta.description.length > 40)
  }
  const icon = await read('icon.svg')
  assert.match(icon, /^<svg\s/)
  assert.match(icon, /width="36"\s+height="36"\s+viewBox="0 0 36 36"/)
  assert.match(icon, /<\/svg>\s*$/)
  assert.doesNotMatch(icon, /<(?:script|style|image|text|foreignObject)\b/i)
})

test('runtime sources contain no personal Azure resource or credential literal', async () => {
  for (const file of RUNTIME_FILES) {
    const source = await read(file)
    assert.doesNotMatch(source, /https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.openai\.azure\.com/i, `${file} hardcodes an Azure OpenAI resource endpoint`)
  }
  const index = await read('index.js')
  assert.match(index, /endpoint: z\.string\(\)\.default\(''\)/, 'endpoint must not have an instance default')
  assert.match(index, /credentialName: z\.string\(\)\.default\('AZURE_API_KEY'\)/)
})
