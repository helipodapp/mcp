---
name: helipod-ai-gateway
description: Add AI features to an application using the Helipod AI Gateway (ai.helipod.io) - OpenAI and Anthropic compatible endpoints plus image, video and speech generation and transcription, one key for many models, billed per token in Rupiah. Use when the user wants to call LLMs from their code through Helipod or switch an OpenAI/Anthropic integration to Helipod.
---

# Helipod AI Gateway

One `hel_ai_...` key (dashboard → AI Gateway → API keys) for many models. It speaks both formats:

- OpenAI-compatible: base URL `https://ai.helipod.io/v1` (`/chat/completions`, `/models`)
- Anthropic-compatible: `https://ai.helipod.io/v1/messages` (header `x-api-key` or Bearer)

Usage is charged per token from the account's AI balance (IDR). A request needs enough balance for its estimate (`402` otherwise).

## Use it in code

Keep the existing SDK and change two settings:

```ts
import OpenAI from "openai";
const ai = new OpenAI({ baseURL: "https://ai.helipod.io/v1", apiKey: process.env.HELIPOD_AI_KEY });
const r = await ai.chat.completions.create({ model: "glm-5.3-flash", messages: [{ role: "user", content: "Halo" }] });
```

```ts
import Anthropic from "@anthropic-ai/sdk";
const ai = new Anthropic({ baseURL: "https://ai.helipod.io", apiKey: process.env.HELIPOD_AI_KEY });
```

```python
from openai import OpenAI
ai = OpenAI(base_url="https://ai.helipod.io/v1", api_key=os.environ["HELIPOD_AI_KEY"])
```

## Choosing a model

- Read the live list: `GET https://ai.helipod.io/v1/models` (with the key). Model ids change; don't hard-code more than needed, make the model configurable (an env var).
- Prices per 1M tokens (input / output / cached) are on https://helipod.io/ai-gateway. Some models cost more at peak hours (Mon to Fri 08:00 to 11:00 and 13:00 to 17:00 WIB).
- Small/fast for classification and chat; larger models for reasoning and code.

## Images

`POST https://ai.helipod.io/v1/images/generations` (OpenAI images format, same key): `{ model, prompt, size?, n?, images?: [https urls], response_format?: "url"|"b64_json", async?: true }`.

```ts
const img = await ai.images.generate({ model: "seedream-image-v5.0-flash", prompt: "A wooden boat at sunrise, watercolor" });
```

- Image models are NOT in `/v1/models`; they are listed with sizes and prices at https://docs.helipod.io/docs/ai-gateway/images (cheapest: `seedream-image-v5.0-flash`, about Rp 320 per image).
- **Images are kept for 7 days, then deleted with their links** (`expires_at` in every answer). When an app needs images longer, download them right away and store them in the app's own storage; never save only the returned URL. Tell the user this when you build it.
- The request waits up to ~80 s; otherwise it answers `202` with an `id`: poll `GET /v1/images/generations/{id}` until `status` is `succeeded` or `failed`. Failed images are not charged.
- To make an image for the user right now (not in their code), use the MCP tools instead: `generate_ai_image` (dryRun=true first for the price, then the real call; it returns the images and their links), `get_ai_image`, `list_ai_images`. They bill the AI balance the same way.

## Videos

`POST https://ai.helipod.io/v1/videos/generations` (same key): `{ model, prompt, duration?, resolution?, aspect_ratio?, audio?, image?: "https://…", async?: true }`. Not in the OpenAI SDK: call it with fetch.

- Video models and their durations, resolutions, aspect ratios and prices per video are at https://docs.helipod.io/docs/ai-gateway/videos (and in `list_ai_models` → `videoModels`). Some models only animate an image (`image` required).
- A video takes 1 to 10 minutes. The request waits up to ~60 s, then answers `202` with an `id`: send `"async": true` and poll `GET /v1/videos/generations/{id}` every 10-30 s until `status` is `succeeded` (`data[0].url`, an MP4) or `failed`. Failed videos are not charged.
- **Videos are kept for 7 days, then deleted with their links** (`expires_at`). Download the MP4 right away and store it in the app's own storage.
- For a video for the user right now, use the MCP tools: `generate_ai_video` (dryRun=true first for the price, then the real call), `get_ai_video`, `list_ai_videos`.

## Speech (text to speech and speech to text)

Same key, OpenAI audio API shape, so `ai.audio.speech.create` and `ai.audio.transcriptions.create` work.

- Text to speech: `POST https://ai.helipod.io/v1/audio/speech` `{ model, input, voice?, response_format?: "mp3"|"wav"|"flac"|"opus"|"pcm", speed?: 0.5-2, language?, output?: "url" }`. It answers with the audio itself, or with `"output": "url"` a JSON result with a link. Up to 10,000 characters per request; split longer text. Priced per 1,000 characters.
- Speech to text: `POST https://ai.helipod.io/v1/audio/transcriptions` with a multipart `file` (up to 25 MB) or JSON `{ model, url }` (a direct https link to the file, up to 100 MB; at most 30 minutes of audio). Priced per minute of audio. **Leave `language` out unless you are sure of it**: it is detected automatically, and a wrong language garbles the transcript. A long file answers `202` with an `id`: poll `GET /v1/audio/transcriptions/{id}`.
- Models, voices, formats and prices are at https://docs.helipod.io/docs/ai-gateway/audio (and in `list_ai_models` → `speechModels` / `transcriptionModels`). Failed requests are not charged.
- **Audio files and transcripts are kept for 7 days, then deleted** (`expires_at`). Store what the app needs in its own storage.
- For speech or a transcript for the user right now, use the MCP tools: `generate_ai_speech` / `transcribe_audio` with dryRun=true first, tell the user the price and wait for their OK before the real call; then `get_ai_speech`, `list_ai_speech`, `get_ai_transcription`, `list_ai_transcriptions`. Tell the user the audio link works for 7 days.

## Practical rules

- Stream (`stream: true`) for long answers and reasoning models. One request may take at most 10 minutes; set the client timeout to at least 10 minutes. Failed requests are not charged.
- Store the key as a secret, server side only.
- `429` / `503`: back off and retry after `Retry-After`. `402`: top up the AI balance in the dashboard.
- The model actually used is in the `x-helipod-model` response header.

Docs: https://docs.helipod.io/docs/ai-gateway
