import { credentialRef } from '@deepseek-ai/dsh-credentials'
import z from '@deepseek-ai/schemastery'
import { DEFAULT_API_VERSION } from './client.js'
import { registerPlugin } from './plugin.js'

export const name = 'dsh-aoai-gpt-image'
export const inject = ['tools', 'attachments', 'credentials']

/**
 * Plugin configuration. The endpoint and deployment are deliberately instance
 * specific: there is no public default, so a fresh install must be configured
 * before its tools can reach Azure.
 */
export const Config = z.object({
  endpoint: z.string().default('').description(
    'Azure OpenAI endpoint, for example https://<resource>.openai.azure.com. Required.',
  ),
  deployment: z.string().default('gpt-image-2').description(
    'Azure deployment name (not the model-family label). It is embedded in the request URL.',
  ),
  apiVersion: z.string().default(DEFAULT_API_VERSION).description(
    'api-version for the deployment-style Azure OpenAI Images API.',
  ),
  modelFamily: z.string().default('gpt-image-2').description(
    'Parameter family: gpt-image-2 or gpt-image-2.5 (flare/sunburst labels are accepted).',
  ),
  credentialName: z.string().default('AZURE_API_KEY').description(
    'DSH credential name that stores the Azure OpenAI API key. Resolved for every request.',
  ),
  timeoutMs: z.natural().min(1_000).max(600_000).default(300_000).description(
    'Total request deadline in milliseconds (1,000–600,000).',
  ),
  max429Retries: z.natural().min(0).max(2).default(1).description(
    'Retries for explicit HTTP 429 responses only (0–2). Transport errors and timeouts are never retried.',
  ),
})

export function apply(ctx, config) {
  return registerPlugin(ctx, config, credentialRef)
}
