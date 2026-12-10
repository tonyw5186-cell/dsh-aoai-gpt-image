# DSH AOAI GPT Image

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[English](README.md) · **简体中文**

一个 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）本地 bundle，为 Agent 注册两个 Azure OpenAI 图像工具：

- `generate_image`：使用 GPT-Image-2 或 GPT-Image-2.5 部署生成 PNG 图片。
- `edit_image`：编辑或局部重绘最新一条用户消息中的图片，可选 PNG 蒙版。

生成结果由 DSH 附件服务校验并持久保存，随后作为图片附件在对话中直接显示。插件不会把图片写入任意工作区路径。

## 功能

- 调用 Azure OpenAI 的 deployment 风格图像接口（`/openai/deployments/.../images/...`）。
- 兼容 **GPT-Image-2 与 GPT-Image-2.5** 两代参数族，分别校验质量与尺寸。
- 支持**蒙版局部重绘**：蒙版与源图都来自同一条用户消息。
- **密钥隔离**：每次请求都从 DSH Credentials 重新解析 Azure API Key，不写入插件配置、日志或工具输出。
- **有界失败处理**：仅对明确的 HTTP 429 做有限重试；支持取消、请求超时、响应体上限与凭据脱敏。
- 没有构建步骤，也没有前端代码，是一个很小的 Host-only bundle。

## 环境要求

| 要求 | 说明 |
|---|---|
| DSH Desktop / Web | 已在 DSH `0.2.2` release-candidate 系列上测试。 |
| Node.js | 22 或更高版本。 |
| Azure OpenAI | 一个 GPT-Image-2 或 GPT-Image-2.5 部署及其 endpoint。 |
| DSH Credentials | 以配置的凭据名保存的 Azure API Key。 |

适配器使用 `Api-Key` 认证和 deployment 风格 Images API，**不**使用 `/openai/v1` 路由，也不使用 Entra Bearer token。

## 安装

本仓库是一个**本地 DSH bundle**（包名以 `@local/` 开头；`private: true` 只是阻止误发布到 npm）。安装时选择目录，而不是从 npm 安装。

```bash
git clone https://github.com/tonyw5186-cell/dsh-aoai-gpt-image.git
cd dsh-aoai-gpt-image
```

然后在 DSH 中：

1. 打开 **Plugins** → **Add plugin**，选择克隆下来的目录。
2. 确认该 bundle 已启用。
3. 先完成下面的配置，再调用工具。

如果使用脚本或让 Agent 安装，DSH `plugin_manager` 的 `install_bundle` 目标就是该包的绝对目录。

### 为本地链接安装依赖

DSH 对本地 bundle 采用链接方式，不会复制。插件自身依赖（`@deepseek-ai/dsh-credentials`、`@deepseek-ai/schemastery`）需要能从该目录解析：

```bash
pnpm install --ignore-scripts
```

## 配置

在 DSH 插件设置中打开该 bundle 的配置，至少填写 `endpoint` 与 `credentialName`。

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `endpoint` | *（空，必填）* | Azure OpenAI endpoint，例如 `https://<resource>.openai.azure.com`。仅支持 HTTPS，不能带凭据、查询串或片段。 |
| `deployment` | `gpt-image-2` | Azure **部署名**，不是模型族标签。它会拼接进请求 URL。 |
| `apiVersion` | `2025-04-01-preview` | deployment 风格 Images API 的 `api-version`。 |
| `modelFamily` | `gpt-image-2` | `gpt-image-2` 或 `gpt-image-2.5` 标签（`gpt-image-2.5-flare`、`gpt-image-2.5-sunburst` 及带日期后缀的名称）。 |
| `credentialName` | `AZURE_API_KEY` | 保存 Azure OpenAI API Key 的 DSH 凭据名，必须是合法的环境变量/凭据标识符。 |
| `timeoutMs` | `300000` | 请求总超时（毫秒），范围 `1000`–`600000`。 |
| `max429Retries` | `1` | 仅针对明确 HTTP `429` 的重试次数，范围 `0`–`2`。传输错误与超时不重试。 |

### 保存 API Key

在 DSH 的凭据存储（或 DSH Credentials 读取的环境文件）中，用同一个名字保存密钥：

```dotenv
AZURE_API_KEY=your-azure-openai-key
```

不要把密钥写进 `cordis.patch.yml`、插件配置、README 或提交记录。密钥在每次请求时重新解析，轮换后无需重启。

`modelFamily` 与 `deployment` 相互独立：`deployment` 是你在 Azure 创建的名字，`modelFamily` 决定插件接受哪些质量和尺寸参数。

## 工具

### `generate_image`

| 参数 | 类型 | 默认值 | 约束 |
|---|---|---|---|
| `prompt` | string | — | 必填，1–32,000 字符。 |
| `size` | string | `1024x1024` | GPT-Image-2 目前仅允许 `1024x1024`，等待部署级验证后再放宽。GPT-Image-2.5 可用 `auto` 或 `宽x高`。 |
| `quality` | string | `high` | GPT-Image-2：`low`、`medium`、`high`。GPT-Image-2.5 另支持 `xhigh`、`max`、`auto`。 |
| `n` | integer | `1` | `1`–`4`（插件安全上限）。 |

### `edit_image`

接受与生成相同的参数，另加：

| 参数 | 类型 | 默认值 | 约束 |
|---|---|---|---|
| `image_index` | integer | 最新用户消息只有一张图时为 `0` | 源图在该消息中的零基索引。多图时必须指定。 |
| `mask_index` | integer | — | 可选，同一消息中**另一张** PNG 蒙版的零基索引；尺寸必须与源图一致。 |

源图必须是 PNG、JPEG 或 WebP，且小于 50,000,000 字节。蒙版必须是 PNG，且小于 4,000,000 字节。插件只读取**最新一条用户消息**中的图片；更早的消息、助手消息或工作区路径中的图片都不会被读取。

### 示例

自然语言请求即可，Agent 会自行选择参数：

```text
生成一张 1024×1024 的棚拍产品图：哑光黑色台灯，暖灰色背景，干净简洁。
```

```text
把我刚附上的照片改成柔和的水彩插画，保留构图，去掉背景杂物。
```

消息中有多张图时，请明确指定源图，否则 Agent 会追问：

```text
编辑我上一条消息里的第二张图，用第三张图作蒙版。
```

## 行为与限制

| 方面 | 行为 |
|---|---|
| 输出 | 仅 PNG，作为 DSH 图片附件返回并内联显示；不写入任意工作区文件。 |
| 批量 | 每次调用最多 4 张。 |
| 响应体 | JSON 上限 128 MiB。 |
| 重试 | 仅重试明确的 `429`；遵循 `Retry-After`，上限 10 秒。传输错误与超时直接报错，不静默重发。 |
| 取消 | 工具调用的 abort signal 会取消请求及重试等待。 |
| 错误 | 保留 Azure HTTP 状态、`error.code`、`error.param` 与 request ID；消息中的 API Key 会被脱敏。 |
| 会话服务 | `generate_image` 不依赖会话服务；`edit_image` 需要它来读取最新用户消息。 |

### GPT-Image-2.5 自定义尺寸

`modelFamily` 为 `gpt-image-2.5*` 时，自定义尺寸必须同时满足：

- 宽、高均为 16 的倍数；
- 最长边不超过 3,840 px；
- 宽高比在 1:3 到 3:1 之间；
- 总像素在 655,360 到 8,294,400 之间。

部署对自定义尺寸限制较严时，使用 `size: "auto"`。

## 安全与隐私

- **密钥只存在 DSH Credentials。** 插件配置里只有凭据名；每次请求都通过 DSH 凭据服务重新解析。
- **数据会发送到 Azure。** 提示词与源图会发送到你的 Azure OpenAI endpoint，适用 Azure 的数据处理、内容审核、内容过滤与计费条款。
- **计费。** 生成与编辑会消耗 Azure 配额并可能产生费用。插件只对 `429` 做有限重试，重试可能产生新的计费请求。
- **附件。** 生成图按 DSH 的附件存储与保留策略保存。
- **仓库不含密钥。** `.env`、密钥、token 与个人 endpoint 由 `.gitignore` 排除，不应提交。

## 常见问题

| 现象 | 可能原因 | 处理 |
|---|---|---|
| `HTTP 401` / `HTTP 403` | 密钥缺失、无效，或没有该部署权限。 | 检查 `credentialName` 对应的值，以及 Azure 中的部署访问权限。 |
| `HTTP 404` / `DeploymentNotFound` | endpoint 或部署名错误。 | `endpoint` 是资源 endpoint；`deployment` 是部署名，不是模型名。 |
| `HTTP 429` | 限流或配额不足。 | 插件会按 `max429Retries` 重试；也可降低 `n`、等待或提高配额。 |
| `HTTP 400` 且与 `size` / `quality` 相关 | `modelFamily` 与实际部署不匹配。 | 把 `modelFamily` 设为真实部署的模型族；GPT-Image-2 仅接受 `1024x1024`。 |
| `set the Azure OpenAI endpoint` | `endpoint` 为空。 | 在 DSH 插件设置中配置 endpoint。 |
| `sessions service is not active` | `edit_image` 无法读取会话。 | 使用启用了 DSH 会话服务的普通 Agent 会话；生成工具不受影响。 |
| `latest user message has no image attachments` | 图片不在最新用户消息中。 | 把源图附在当前消息上；更早消息或助手消息中的图片不会被使用。 |
| `mask dimensions must match` | 蒙版与源图像素尺寸不同。 | 按源图原始尺寸导出蒙版。 |
| `request timed out` | 部署较慢或截止时间太短。 | 提高 `timeoutMs`（上限 600,000 ms），或减少输出数量后重试。 |

## 兼容性说明

- 仅支持 Azure 的 **deployment 风格**图像路由：`POST /openai/deployments/{deployment}/images/generations` 与 `/images/edits`。
- 生成使用 JSON 并发送 `output_format: "png"`；编辑使用 `multipart/form-data`。
- 未实现：流式/部分图、透明背景请求、SVG/JPEG 输出、超过 4 张的批量、从文件系统读取待编辑图片，以及所选模型族未文档化的参数。
- 图像模型与 Azure API 版本仍在演进。依赖模型族参数前，请先在 Azure 中核对你选定的部署与 API 版本；单元测试不能证明每个部署都接受每个参数。

## 开发

```bash
pnpm install --ignore-scripts
npm run check
npm test
npm pack --dry-run   # 检查实际打包文件清单
```

测试使用 Node 内建测试运行器与模拟 HTTP，不需要 Azure 账号、密钥或网络。

| 路径 | 作用 |
|---|---|
| `index.js` | DSH 入口：`name`、`inject`、`Config`、`apply`。 |
| `plugin.js` | 注册两个 Agent 工具及其输出渲染器。 |
| `client.js` | 部署 URL、参数校验、HTTP、PNG/Base64 处理、重试与脱敏。 |
| `session-images.js` | 从最新用户消息选取图片并按附件读取。 |
| `cordis.patch.yml` | 插入 bundle 行的 Loader patch。 |
| `locale/en.json`、`locale/zh.json` | 插件管理器的标题与说明。 |
| `test/` | 隔离的单元测试，不发真实请求。 |

## 验证状态

- 本地 18 个 `node:test` 用例全部通过，覆盖模型族校验、尺寸与质量限制、URL 构造、JSON/Multipart 请求形状、`429`/`403`/传输错误/取消、密钥脱敏、图片选择、附件保存、工具注册与 bundle 元数据。
- 开发期间已对真实 Azure GPT-Image-2 部署完成过生成调用。
- 编辑、蒙版与 GPT-Image-2.5 专属参数仅由单元测试覆盖，尚未对每个部署做真实联调。
- 插件元数据与图标尚未在每个 DSH 语言环境下做视觉验收。

如果你的部署行为不同，请提交 issue，附上 HTTP 状态、Azure `error.code`/`param` 与 request ID；**不要**附上 API Key 或包含敏感信息的完整提示词。

## 许可证

[MIT](LICENSE)
