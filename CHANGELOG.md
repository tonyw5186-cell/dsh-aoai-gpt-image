# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-10

### Added

- Initial public release as a local DeepSeek Harness bundle.
- `generate_image` tool for Azure OpenAI GPT-Image-2 and GPT-Image-2.5 deployments.
- `edit_image` tool with source-image selection and optional PNG masks from the
  latest user message.
- DSH credential resolution on every request, credential redaction, bounded
  HTTP 429 retries, request deadlines, and response-size limits.
- English and Chinese plugin metadata, original SVG icon, unit tests, and CI.

[0.1.0]: https://github.com/tonyw5186-cell/dsh-aoai-gpt-image/releases/tag/v0.1.0
