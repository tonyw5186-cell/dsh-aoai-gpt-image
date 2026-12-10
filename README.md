# DSH AOAI GPT Image

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

A [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) bundle that adds two Agent tools for Azure OpenAI image models:

- `generate_image` — generate PNG images with a GPT-Image-2 or GPT-Image-2.5 deployment.
- `edit_image` — edit or inpaint an image attached to the latest user message, with an optional PNG mask.

Results are validated and stored by the DSH attachment service, then shown inline in the conversation as DSH image attachments. The plugin never writes images to arbitrary workspace paths.

## Features

- **Generation and editing** against a deployment-style Azure OpenAI Images endpoint (`/openai/deployments/.../images/...`).
- **GPT-Image-2 and GPT-Image-2.5 parameter families**, with family-specific quality and size validation.
- **Masked inpainting** using a second image attached to the same user message.
- **Key isolation**: the Azure API key is resolved from DSH Credentials for every request and is never stored in plugin configuration, logs, or tool output.
- **Bounded failure handling**: explicit HTTP 429 retries only, cancellation support, request deadlines, response-size caps, and credential redaction.
- **No build step and no UI code** — this is a small Host-only bundle.

## Requirements

| Requirement | Notes |
|---|---|
| DSH Desktop / Web | Tested with the DSH `0.2.2` release-candidate series. |
| Node.js | 22 or newer. |
| Azure OpenAI | A GPT-Image-2 or GPT-Image-2.5 deployment and its endpoint. |
| DSH Credentials | An Azure API key stored under the configured credential name. |

The adapter uses `Api-Key` authentication and the deployment-style Images API. It does **not** use the `/openai/v1` route family or Entra Bearer tokens.

## Install

This repository is a **local DSH bundle** (the package name starts with `@local/` and `private: true` only prevents npm publishing). It is installed from its directory, not from npm.

```bash
git clone https://github.com/tonyw5186-cell/dsh-aoai-gpt-image.git
cd dsh-aoai-gpt-image
```

Then, in DSH:

1. Open **Plugins** → **Add plugin** and select the cloned directory.
2. Make sure the bundle is enabled.
3. Configure the bundle (see below) before calling its tools.

For scripted or agent-assisted setups, the absolute package directory is the install target for DSH's `plugin_manager` `install_bundle` action.

### Install dependencies for a linked local checkout

DSH links a local bundle instead of copying it. The bundle's own runtime dependencies (`@deepseek-ai/dsh-credentials`, `@deepseek-ai/schemastery`) must resolve from the checkout:

```bash
pnpm install --ignore-scripts
```

## Configure

Open the bundle's configuration in DSH Plugins settings and set at least `endpoint` and `credentialName`.

| Key | Default | Description |
|---|---|---|
| `endpoint` | *(empty — required)* | Azure OpenAI endpoint, e.g. `https://<resource>.openai.azure.com`. HTTPS only; no credentials, query, or fragment. |
| `deployment` | `gpt-image-2` | Azure **deployment name**, not the model-family label. It becomes part of the request URL. |
| `apiVersion` | `2025-04-01-preview` | `api-version` for the deployment-style Images API. |
| `modelFamily` | `gpt-image-2` | `gpt-image-2` or a `gpt-image-2.5` label (`gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, date-suffixed labels). |
| `credentialName` | `AZURE_API_KEY` | DSH credential name holding the Azure OpenAI API key. Must be a valid environment/credential identifier. |
| `timeoutMs` | `300000` | Total request deadline in milliseconds, `1000`–`600000`. |
| `max429Retries` | `1` | Retries for an explicit HTTP `429` only, `0`–`2`. Transport failures and timeouts are not retried. |

### Store the API key

Add the key to DSH's credential store (or the environment file DSH Credentials reads) under the same name:

```dotenv
AZURE_API_KEY=your-azure-openai-key
```

Do not put the key in `cordis.patch.yml`, the plugin configuration, a README, or a commit. The key is resolved again for each request; rotating it does not require a restart.

`modelFamily` and `deployment` are independent. The deployment name is whatever you created in Azure; the family tells the plugin which quality and size values to accept.

## Tools

### `generate_image`

| Parameter | Type | Default | Constraints |
|---|---|---|---|
| `prompt` | string | — | Required; 1–32,000 characters. |
| `size` | string | `1024x1024` | GPT-Image-2: only `1024x1024` until other deployment-verified sizes are documented. GPT-Image-2.5: `auto` or `WIDTHxHEIGHT`. |
| `quality` | string | `high` | GPT-Image-2: `low`, `medium`, `high`. GPT-Image-2.5: also `xhigh`, `max`, `auto`. |
| `n` | integer | `1` | `1`–`4` (plugin safety cap). |

### `edit_image`

Accepts the same parameters, plus:

| Parameter | Type | Default | Constraints |
|---|---|---|---|
| `image_index` | integer | `0` when the latest user message has exactly one image | Zero-based index of the source image in the latest user message. Required when multiple images are present. |
| `mask_index` | integer | — | Optional zero-based index of a **different** PNG mask image in the same message. The mask must match the source dimensions. |

The source image must be PNG, JPEG, or WebP and smaller than 50,000,000 bytes. The mask must be PNG and smaller than 4,000,000 bytes. Only images attached to the **latest user message** are considered; images in earlier messages, assistant messages, or workspace paths are not read.

### Examples

Natural-language requests work well because the Agent chooses the tool parameters:

```text
Generate a clean 1024×1024 studio product shot of a matte black desk lamp on a warm gray background.
```

```text
Use the photo I just attached as the reference and turn it into a soft watercolor illustration.
Keep the composition and remove the background clutter.
```

When multiple images are attached, name the source explicitly, or the Agent will ask which one to edit:

```text
Edit the second image in my last message. Use the third image as the mask.
```

## Behavior and limits

| Area | Behavior |
|---|---|
| Output | PNG only, delivered as DSH image attachments and rendered inline. No arbitrary workspace file output. |
| Batch size | Up to 4 images per call. |
| Response size | Capped at 128 MiB of JSON. |
| Retry policy | Only an explicit `429` is retried; `Retry-After` is honored with a 10-second cap. Transport errors and timeouts are surfaced, never silently retried. |
| Cancellation | The tool call's abort signal cancels the request and any retry backoff. |
| Error reporting | Azure HTTP status, `error.code`, `error.param`, and request ID are preserved. The API key is redacted from messages. |
| Sessions | `generate_image` works without the DSH sessions service. `edit_image` requires it to read the latest user message. |

### GPT-Image-2.5 custom sizes

When `modelFamily` is `gpt-image-2.5*`, custom sizes must satisfy all of:

- width and height are multiples of 16;
- the longest edge is at most 3,840 px;
- aspect ratio is between 1:3 and 3:1;
- total pixels are between 655,360 and 8,294,400.

Use `size: "auto"` when the deployment is strict about custom dimensions.

## Security and privacy

- **Credentials stay in DSH Credentials.** The plugin stores only the credential *name*. Every request re-resolves the key through the DSH credentials service.
- **Data goes to Azure.** Prompts and source images are sent to your Azure OpenAI endpoint. Azure's data handling, moderation, content filtering, and billing terms apply.
- **Billing.** Image generation and editing consume Azure quota and may incur charges. The plugin adds retries only for `429`, and a retry can produce another billed request.
- **Attachments.** Generated images are stored in DSH's attachment store according to DSH's retention settings.
- **No secrets in the repository.** `.env`, keys, tokens, and personal endpoints are excluded by `.gitignore` and must not be committed.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `HTTP 401` / `HTTP 403` | Key missing, invalid, or lacks access to the deployment. | Check the value stored under `credentialName` and the deployment's access in Azure. |
| `HTTP 404` / `DeploymentNotFound` | Wrong endpoint or deployment name. | `endpoint` must be the resource endpoint; `deployment` is the deployment, not the model name. |
| `HTTP 429` | Rate limit or quota. | The plugin retries up to `max429Retries`; lower `n`, wait, or raise quota. |
| `HTTP 400` about `size` / `quality` | `modelFamily` does not match the deployment. | Set `modelFamily` to the model actually deployed. GPT-Image-2 accepts only `1024x1024`. |
| `set the Azure OpenAI endpoint` | `endpoint` is empty. | Configure the endpoint in DSH Plugins settings. |
| `sessions service is not active` | `edit_image` cannot read the conversation. | Use a normal agent session with the DSH sessions service enabled. Generation still works. |
| `latest user message has no image attachments` | The image is not attached to the newest user message. | Attach the source image to the current message; earlier or assistant images are not used. |
| `mask dimensions must match` | Mask and source have different pixel dimensions. | Export the mask at exactly the source size. |
| `request timed out` | The deployment is slow or the deadline is too short. | Raise `timeoutMs` (maximum 600,000 ms) or retry with fewer outputs. |

## Compatibility notes

- Supports Azure's **deployment-style** images routes only: `POST /openai/deployments/{deployment}/images/generations` and `/images/edits`.
- Generation sends JSON with `output_format: "png"`; editing sends `multipart/form-data`.
- Not implemented: streaming/partial images, transparent-background requests, SVG/JPEG output, output-count caps above 4, editing images from the filesystem, and model-specific options that are not documented for the selected family.
- Because image models and Azure API versions evolve, verify the selected deployment and API version in Azure before relying on family-specific parameters. Unit tests do not prove every deployment accepts every option.

## Development

```bash
pnpm install --ignore-scripts
npm run check
npm test
npm pack --dry-run   # inspect the published file list
```

Tests use Node's built-in test runner and fake HTTP — no Azure account, key, or network is required.

| Path | Purpose |
|---|---|
| `index.js` | DSH entry: `name`, `inject`, `Config`, `apply`. |
| `plugin.js` | Registers the two Agent tools and their output renderer. |
| `client.js` | Deployment URL, request validation, HTTP, PNG/Base64 handling, retries, redaction. |
| `session-images.js` | Selects images from the latest user message and reads them as attachments. |
| `cordis.patch.yml` | Loader patch that inserts the bundle row. |
| `locale/en.json`, `locale/zh.json` | Plugin Manager title and description. |
| `test/` | Isolated unit tests; no live calls. |

## Verification status

- All 18 `node:test` cases pass locally, covering model-family validation, size and quality limits, URL construction, JSON and multipart request shapes, `429`/`403`/transport/cancellation handling, credential redaction, image selection, attachment storage, tool registration, and bundle metadata.
- Live generation against an Azure GPT-Image-2 deployment has been exercised during development.
- Editing, masks, and GPT-Image-2.5-specific parameters are covered by unit tests only and have not been live-verified against every deployment.
- Rendered plugin metadata and the icon have not been visually reviewed in every DSH locale.

If your deployment behaves differently, open an issue with the HTTP status, Azure `error.code`/`param`, and request ID — but never include the API key or a full prompt containing sensitive data.

## License

[MIT](LICENSE)
