// AI API tools: the AI Gateway account of the key owner: model prices, balance, usage, metrics, AI keys
// (list / revoke; creating or revealing a key stays in the dashboard), top-up from the wallet and auto top-up,
// image and video generation, text to speech and speech to text (billed to the AI balance; images, videos, audio
// files and transcripts are kept 7 days).
import { z } from "zod";
import type { HelipodClient } from "../client.js";
import { defineTool, purchaseKey, type Extra } from "../tool.js";

const projectId = z.string().uuid().optional().describe("Limit to one project (a project key is always limited to its own)");
const keyId = z.string().uuid().optional().describe("Limit to one AI key (id from list_ai_keys)");
const model = z.string().max(100).optional().describe("Limit to one model id");
const dryRun = z.boolean().optional().describe("true = only check and show the result; nothing is charged or changed");
const ACCOUNT_KEY = "Needs a whole-account key (a key limited to one project gets 403 ACCOUNT_KEY_REQUIRED).";
const imageProject = z.string().uuid().optional().describe("Project the images belong to (required with a whole-account key; a project key uses its own)");
const videoProject = z.string().uuid().optional().describe("Project the videos belong to (required with a whole-account key; a project key uses its own)");
const audioProject = z.string().uuid().optional().describe("Project the request belongs to (required with a whole-account key; a project key uses its own)");
const requestId = z.string().regex(/^req_[0-9a-f-]{36}$/);
const idempotencyKey = z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/).optional().describe("Idempotency-Key for the real request. Generated when omitted; pass the same value when retrying so it is never charged twice");
const SPEECH_MIME: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", opus: "audio/ogg", pcm: "audio/L16" };

/** Shown inline so the model (and the user, in clients that render it) can see the result; bigger ones are links. */
const INLINE_MAX_BYTES = 1_500_000, INLINE_TOTAL_BYTES = 4_000_000, INLINE_MAX_IMAGES = 4;
const POLL_MS = 3_000, VIDEO_POLL_MS = 5_000;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** The finished images of one request: inline when small enough (budgeted), otherwise a link. */
async function showImages(job: any, api: HelipodClient): Promise<Extra[]> {
    if (job?.status !== "succeeded" || !Array.isArray(job.data)) return [];
    const out: Extra[] = [];
    let total = 0;
    for (const [i, img] of job.data.entries()) {
        const name = `${job.id}-${i + 1}`;
        const inline = out.filter(x => x.type === "image").length < INLINE_MAX_IMAGES ? await api.image(img.url, Math.min(INLINE_MAX_BYTES, INLINE_TOTAL_BYTES - total)) : null;
        if (inline) { total += Math.ceil(inline.data.length * 3 / 4); out.push({ type: "image", ...inline }); }
        out.push({ type: "resource_link", uri: img.url, name, description: `Generated image ${i + 1} (link valid until the image is deleted, ${job.expires_at ? new Date(job.expires_at * 1000).toISOString().slice(0, 10) : "in 7 days"})` });
    }
    return out;
}

/** The finished video of one request, as a link (videos are too big to show inline). */
function showVideos(job: any): Promise<Extra[]> {
    if (job?.status !== "succeeded" || !Array.isArray(job.data)) return Promise.resolve([]);
    const until = job.expires_at ? new Date(job.expires_at * 1000).toISOString().slice(0, 10) : "in 7 days";
    return Promise.resolve(job.data.map((v: any, i: number) => ({
        type: "resource_link" as const, uri: v.url, name: `${job.id}-${i + 1}.mp4`, mimeType: "video/mp4",
        description: `Generated video ${i + 1} (MP4; link valid until the video is deleted, ${until})`,
    })));
}

/** The audio file of a speech request, as a link (never downloaded). POST answers carry `url`; GET answers `data[]`. */
function showSpeech(job: any): Promise<Extra[]> {
    if (job?.status !== "succeeded") return Promise.resolve([]);
    const files: { url: string; format?: string }[] = Array.isArray(job.data) ? job.data : job.url ? [{ url: job.url, format: job.format }] : [];
    const exp = job.expires_at ? new Date(job.expires_at * 1000) : job.expiresAt ? new Date(job.expiresAt) : null;
    const until = exp && !isNaN(exp.getTime()) ? exp.toISOString().slice(0, 10) : "in 7 days";
    return Promise.resolve(files.filter(f => typeof f?.url === "string").map((f, i) => {
        const format = f.format ?? job.format ?? "mp3";
        return {
            type: "resource_link" as const, uri: f.url, name: `${job.id}-${i + 1}.${format}`, mimeType: SPEECH_MIME[format] ?? "application/octet-stream",
            description: `Generated speech ${i + 1} (${format}; link valid until the file is deleted, ${until})`,
        };
    }));
}

export const aiTools = [
    defineTool({
        name: "list_ai_models", title: "List AI models and prices", kind: "read",
        description: "Models available through the Helipod AI Gateway with the price this account pays (IDR per 1M input / cached / output tokens) and any promos running. imageModels lists the image models (generate_ai_image) with their sizes and price per image; videoModels lists the video models (generate_ai_video) with text/image to video, durations, resolutions, aspect ratios, audio and the price per video for each resolution and duration; speechModels lists the text-to-speech models (generate_ai_speech) with their voices, default voice, formats, maximum characters and price per 1,000 characters; transcriptionModels lists the speech-to-text models (transcribe_audio) with languages, automatic language detection, maximum minutes and file size and the price per minute.",
        input: {},
        run: (_a, api) => api.api("GET", "/ai/models"),
    }),
    defineTool({
        name: "get_ai_overview", title: "AI balance overview", kind: "read",
        description: `AI balance (available, held, free credit, model-limited credit), wallet balance, top-up packs (id, amount, bonus), minimum top-up, tax and auto top-up settings. Use it before topup_ai_balance. ${ACCOUNT_KEY}`,
        input: {},
        run: (_a, api) => api.api("GET", "/ai/overview"),
    }),
    defineTool({
        name: "get_ai_usage", title: "AI usage", kind: "read",
        description: "This month's AI spend by model, and request history (model, tokens, charge in IDR, latency, status), newest first; page with page/limit.",
        input: { projectId, keyId, model, limit: z.number().int().min(1).max(100).optional(), page: z.number().int().min(1).max(100).optional() },
        run: (a, api) => api.api("GET", "/ai/usage", { query: { projectId: a.projectId, keyId: a.keyId, model: a.model, limit: a.limit, page: a.page } }),
    }),
    defineTool({
        name: "get_ai_metrics", title: "AI metrics", kind: "read",
        description: "AI requests and spend over time (24h, 7d or 30d) with totals, the previous period and a per-model split.",
        input: { projectId, keyId, model, range: z.enum(["24h", "7d", "30d"]).optional() },
        run: (a, api) => api.api("GET", "/ai/metrics", { query: { projectId: a.projectId, keyId: a.keyId, model: a.model, range: a.range } }),
    }),
    defineTool({
        name: "list_ai_keys", title: "List AI keys", kind: "read",
        description: "Active AI Gateway keys (name, prefix, project, allowed models, monthly spend limit, last used). Secrets are never returned; new keys are created in the dashboard.",
        input: { projectId },
        run: (a, api) => api.api("GET", "/ai/keys", { query: { projectId: a.projectId } }),
    }),
    defineTool({
        name: "revoke_ai_key", title: "Revoke AI key", kind: "destructive",
        description: "Revoke an AI key permanently: every app using it stops working at once and it cannot be restored (a new key must be made in the dashboard and deployed).",
        input: { keyId: z.string().uuid().describe("AI key id from list_ai_keys") },
        run: (a, api) => api.api("DELETE", `/ai/keys/${a.keyId}`),
    }),
    defineTool({
        name: "generate_ai_image", title: "Generate images", kind: "write",
        description: "Generate images with a Helipod AI Gateway image model (list_ai_models shows them under imageModels, with sizes and the price per image). COSTS MONEY from the AI balance: call with dryRun=true first to get the price, tell the user, and wait for a yes. The real call waits up to `wait` seconds (default 50) and returns the images (shown inline when small, plus links); if it is still running it returns the id: call get_ai_image. Images are kept 7 days, then deleted: tell the user to download the ones they keep. Failed images are not charged.",
        input: {
            model: z.string().min(1).max(100).describe("Image model code from list_ai_models imageModels"),
            prompt: z.string().min(1).max(4000),
            size: z.string().max(20).optional().describe("One of the model's sizes, e.g. 1024x1024 (default: the model's default size)"),
            n: z.number().int().min(1).max(10).optional().describe("Images in this request (up to the model's maxN; default 1)"),
            images: z.array(z.string().url().startsWith("https://")).max(10).optional().describe("Reference images as https:// links (only models with refImages > 0)"),
            projectId: imageProject,
            dryRun,
            wait: z.number().int().min(0).max(55).optional().describe("Seconds to wait for the result (default 50; 0 = return the id at once)"),
            idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/).optional().describe("Idempotency-Key for the real request. Generated when omitted; pass the same value when retrying so it is never charged twice"),
        },
        run: async (a, api) => {
            const body = { model: a.model, prompt: a.prompt, size: a.size, n: a.n, images: a.images, projectId: a.projectId };
            if (a.dryRun) return api.api("POST", "/ai/images", { body, query: { dryRun: "true" } });
            const started: any = await api.api("POST", "/ai/images", { body, idempotencyKey: purchaseKey(false, a.idempotencyKey) });
            const deadline = Date.now() + (a.wait ?? 50) * 1000;
            let job: any = { ...started };
            while (job.status === "processing" && Date.now() + POLL_MS < deadline) {
                await sleep(POLL_MS);
                job = await api.api("GET", `/ai/images/${started.id}`);
            }
            if (job.status === "processing") return { ...started, next: `Still generating: call get_ai_image with id ${started.id} in a few seconds.` };
            return job;
        },
        present: (data, api, a) => (a.dryRun ? Promise.resolve([]) : showImages(data, api)),
    }),
    defineTool({
        name: "get_ai_image", title: "Get an image request", kind: "read",
        description: "One image request by id (from generate_ai_image): status (processing / succeeded / failed), the images (shown inline when small, plus fresh links), the date they are deleted, or the error.",
        input: { id: z.string().regex(/^req_[0-9a-f-]{36}$/).describe("Request id, req_…") },
        run: (a, api) => api.api("GET", `/ai/images/${a.id}`),
        present: (data, api) => showImages(data, api),
    }),
    defineTool({
        name: "list_ai_images", title: "List generated images", kind: "read",
        description: "Image requests of a project from the last 7 days (older ones are deleted), newest first: id, model, prompt, size, status, fresh links. Page with `before` (the last id of the previous page).",
        input: {
            projectId: imageProject,
            limit: z.number().int().min(1).max(50).optional(),
            before: z.string().regex(/^req_[0-9a-f-]{36}$/).optional().describe("last_id of the previous page"),
        },
        run: (a, api) => api.api("GET", "/ai/images", { query: { projectId: a.projectId, limit: a.limit, before: a.before } }),
    }),
    defineTool({
        name: "generate_ai_video", title: "Generate a video", kind: "write",
        description: "Generate a video with a Helipod AI Gateway video model (list_ai_models shows them under videoModels, with durations, resolutions, aspect ratios, audio and the price per video). COSTS MONEY from the AI balance: call with dryRun=true first to get the price (by duration and resolution, with or without audio), tell the user, and wait for a yes. A video takes 1 to 10 minutes: the real call waits up to `wait` seconds (default 50) and then returns the id: call get_ai_video every 15-30 seconds until it is done. Videos are kept 7 days, then deleted: tell the user to download the ones they keep. Failed videos are not charged.",
        input: {
            model: z.string().min(1).max(100).describe("Video model code from list_ai_models videoModels"),
            prompt: z.string().min(1).max(5000),
            duration: z.number().int().min(1).max(120).optional().describe("Seconds, one of the model's durations (default: the model's defaultDuration)"),
            resolution: z.string().max(20).optional().describe("One of the model's resolutions, e.g. 720p (default: the model's defaultResolution)"),
            aspectRatio: z.string().max(20).optional().describe("One of the model's aspect ratios, e.g. 16:9 (default: the model's defaultAspectRatio)"),
            audio: z.boolean().optional().describe("Generate sound (only models with audio: true; default: the model's audioDefault). Changes the price"),
            image: z.string().url().startsWith("https://").optional().describe("First frame / image to animate, as an https:// link to the image file (required for models with textToVideo false; only models with imageToVideo true)"),
            projectId: videoProject,
            dryRun,
            wait: z.number().int().min(0).max(55).optional().describe("Seconds to wait for the result (default 50; 0 = return the id at once)"),
            idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/).optional().describe("Idempotency-Key for the real request. Generated when omitted; pass the same value when retrying so it is never charged twice"),
        },
        run: async (a, api) => {
            const body = { model: a.model, prompt: a.prompt, duration: a.duration, resolution: a.resolution, aspectRatio: a.aspectRatio, audio: a.audio, image: a.image, projectId: a.projectId };
            if (a.dryRun) return api.api("POST", "/ai/videos", { body, query: { dryRun: "true" } });
            const started: any = await api.api("POST", "/ai/videos", { body, idempotencyKey: purchaseKey(false, a.idempotencyKey) });
            const deadline = Date.now() + (a.wait ?? 50) * 1000;
            let job: any = { ...started };
            while ((job.status === "processing" || job.status === "queued") && Date.now() + VIDEO_POLL_MS < deadline) {
                await sleep(VIDEO_POLL_MS);
                job = await api.api("GET", `/ai/videos/${started.id}`);
            }
            if (job.status === "processing" || job.status === "queued") {
                return { ...started, status: job.status, next: `Still generating (videos take 1 to 10 minutes): call get_ai_video with id ${started.id} every 15-30 seconds.` };
            }
            return job;
        },
        present: (data, _api, a) => (a.dryRun ? Promise.resolve([]) : showVideos(data)),
    }),
    defineTool({
        name: "get_ai_video", title: "Get a video request", kind: "read",
        description: "One video request by id (from generate_ai_video): status (queued / processing / succeeded / failed), the video link (MP4, no key needed), the date it is deleted, or the error.",
        input: { id: requestId.describe("Request id, req_…") },
        run: (a, api) => api.api("GET", `/ai/videos/${a.id}`),
        present: data => showVideos(data),
    }),
    defineTool({
        name: "list_ai_videos", title: "List generated videos", kind: "read",
        description: "Video requests of a project from the last 7 days (older ones are deleted), newest first: id, model, prompt, duration, resolution, aspect ratio, status, fresh links. Page with `before` (the last id of the previous page).",
        input: {
            projectId: videoProject,
            limit: z.number().int().min(1).max(50).optional(),
            before: requestId.optional().describe("last_id of the previous page"),
        },
        run: (a, api) => api.api("GET", "/ai/videos", { query: { projectId: a.projectId, limit: a.limit, before: a.before } }),
    }),
    defineTool({
        name: "generate_ai_speech", title: "Text to speech", kind: "write",
        description: "Turn text into spoken audio with a Helipod AI Gateway text-to-speech model (list_ai_models shows them under speechModels, with voices, formats and the price per 1,000 characters). COSTS MONEY from the AI balance: call with dryRun=true first to get the price (characters x price per 1,000 characters), tell the user, and wait for a yes. The real call returns a link to the audio file (it is not downloaded). Audio files are kept 7 days, then deleted: tell the user to download the ones they keep. Failed requests are not charged.",
        input: {
            model: z.string().min(1).max(100).describe("Text-to-speech model code from list_ai_models speechModels"),
            input: z.string().min(1).max(10000).describe("The text to speak (at most the model's maxChars, 10,000; split longer text into several requests)"),
            voice: z.string().max(100).optional().describe("Voice id from the model's voices (default: the model's defaultVoice)"),
            format: z.enum(["mp3", "wav", "flac", "opus", "pcm"]).optional().describe("Audio format, one of the model's formats (default mp3)"),
            speed: z.number().min(0.5).max(2).optional().describe("Speaking speed, 0.5 to 2 (default 1)"),
            language: z.string().regex(/^[a-z]{2}$/).optional().describe("Two-letter language of the text to lean towards, e.g. id or en (default: detected)"),
            projectId: audioProject,
            dryRun,
            idempotencyKey,
        },
        run: async (a, api) => {
            const body = { model: a.model, input: a.input, voice: a.voice, format: a.format, speed: a.speed, language: a.language, projectId: a.projectId };
            if (a.dryRun) return api.api("POST", "/ai/speech", { body, query: { dryRun: "true" } });
            const r: any = await api.api("POST", "/ai/speech", { body, idempotencyKey: purchaseKey(false, a.idempotencyKey) });
            if (r?.status === "processing" || r?.status === "queued") return { ...r, next: `Still being made: call get_ai_speech with id ${r.id} in a few seconds.` };
            return r;
        },
        present: (data, _api, a) => (a.dryRun ? Promise.resolve([]) : showSpeech(data)),
    }),
    defineTool({
        name: "get_ai_speech", title: "Get a speech request", kind: "read",
        description: "One text-to-speech request by id (from generate_ai_speech): status, the audio file link (no key needed), length in seconds, characters, the text and voice, the date it is deleted, or the error.",
        input: { id: requestId.describe("Request id, req_…") },
        run: (a, api) => api.api("GET", `/ai/speech/${a.id}`),
        present: data => showSpeech(data),
    }),
    defineTool({
        name: "list_ai_speech", title: "List generated speech", kind: "read",
        description: "Text-to-speech requests of a project from the last 7 days (older ones are deleted), newest first: id, model, text, voice, format, status, fresh links. Page with `before` (the last id of the previous page).",
        input: {
            projectId: audioProject,
            limit: z.number().int().min(1).max(50).optional(),
            before: requestId.optional().describe("last_id of the previous page"),
        },
        run: (a, api) => api.api("GET", "/ai/speech", { query: { projectId: a.projectId, limit: a.limit, before: a.before } }),
    }),
    defineTool({
        name: "transcribe_audio", title: "Speech to text", kind: "write",
        description: "Transcribe an audio or video file from a public https link (a direct link to the file, not a share page; up to the model's maxUrlMb and maxMinutes, 100 MB and 30 minutes) with a Helipod AI Gateway speech-to-text model (list_ai_models shows them under transcriptionModels, with the price per minute). COSTS MONEY from the AI balance: call with dryRun=true first to get the price per minute (the length is known only once the file is read), tell the user, and wait for a yes. Leave language out unless you are sure of it: it is detected automatically, and a wrong language garbles the transcript. The real call waits up to `wait` seconds (default 50) and returns the text, language, duration and timed segments, or the id: then call get_ai_transcription every 10-20 seconds. Transcripts are kept 7 days. Failed requests are not charged.",
        input: {
            model: z.string().min(1).max(100).describe("Speech-to-text model code from list_ai_models transcriptionModels"),
            url: z.string().url().startsWith("https://").max(2000).describe("Public https:// link to the audio or video file itself"),
            language: z.string().regex(/^[a-z]{2}$/).optional().describe("Two-letter language spoken, e.g. id or en. Best left out (detected automatically); a wrong value garbles the result"),
            projectId: audioProject,
            dryRun,
            wait: z.number().int().min(0).max(55).optional().describe("Seconds to wait for the transcript (default 50; 0 = return the id at once)"),
            idempotencyKey,
        },
        run: async (a, api) => {
            const body = { model: a.model, url: a.url, language: a.language, projectId: a.projectId };
            if (a.dryRun) return api.api("POST", "/ai/transcriptions", { body, query: { dryRun: "true" } });
            const started: any = await api.api("POST", "/ai/transcriptions", { body, idempotencyKey: purchaseKey(false, a.idempotencyKey) });
            const deadline = Date.now() + (a.wait ?? 50) * 1000;
            let job: any = { ...started };
            while ((job.status === "processing" || job.status === "queued") && Date.now() + POLL_MS < deadline) {
                await sleep(POLL_MS);
                job = await api.api("GET", `/ai/transcriptions/${started.id}`);
            }
            if (job.status === "processing" || job.status === "queued") {
                return { ...started, status: job.status, next: `Still transcribing: call get_ai_transcription with id ${started.id} every 10-20 seconds.` };
            }
            return job;
        },
    }),
    defineTool({
        name: "get_ai_transcription", title: "Get a transcription", kind: "read",
        description: "One transcription by id (from transcribe_audio): status (queued / processing / succeeded / failed), the text, the language heard, duration and timed segments, the date it is deleted, or the error.",
        input: { id: requestId.describe("Request id, req_…") },
        run: (a, api) => api.api("GET", `/ai/transcriptions/${a.id}`),
    }),
    defineTool({
        name: "list_ai_transcriptions", title: "List transcriptions", kind: "read",
        description: "Transcriptions of a project from the last 7 days (older ones are deleted), newest first: id, model, status, language, file name, text. Page with `before` (the last id of the previous page).",
        input: {
            projectId: audioProject,
            limit: z.number().int().min(1).max(50).optional(),
            before: requestId.optional().describe("last_id of the previous page"),
        },
        run: (a, api) => api.api("GET", "/ai/transcriptions", { query: { projectId: a.projectId, limit: a.limit, before: a.before } }),
    }),
    defineTool({
        name: "topup_ai_balance", title: "Top up AI balance", kind: "write",
        description: `Move money from the wallet to the AI balance, by pack (packId from get_ai_overview, may include a bonus) or by amount (IDR, at least minTopup). COSTS MONEY from the wallet. dryRun=true returns the amount, bonus and balances after without charging. ${ACCOUNT_KEY}`,
        input: {
            packId: z.string().min(1).max(64).optional(), amount: z.number().min(1).max(1_000_000_000).optional().describe("IDR"),
            dryRun,
            idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/).optional().describe("Idempotency-Key for the real top-up. Generated when omitted; pass the same value when retrying so it is never charged twice"),
        },
        run: (a, api) => {
            if (!!a.packId === (a.amount !== undefined)) throw new Error("Give packId or amount, not both.");
            return api.api("POST", "/ai/topup", {
                body: { packId: a.packId, amount: a.amount },
                query: { dryRun: a.dryRun ? "true" : undefined }, idempotencyKey: purchaseKey(a.dryRun, a.idempotencyKey),
            });
        },
    }),
    defineTool({
        name: "set_ai_auto_topup", title: "Set AI auto top-up", kind: "write", idempotent: true,
        description: `Automatic top-up: when the AI balance falls below threshold (IDR), amount (IDR) is moved from the wallet. Enabling it COSTS MONEY later: top-ups then run automatically. dryRun=true returns the current and new settings without changing them. enabled=false turns it off. ${ACCOUNT_KEY}`,
        input: {
            enabled: z.boolean(),
            threshold: z.number().min(1).optional().describe("Top up when the AI balance is below this (IDR)"),
            amount: z.number().min(1).optional().describe("How much to top up each time (IDR)"),
            dryRun,
        },
        run: (a, api) => api.api("PUT", "/ai/auto-topup", {
            body: { enabled: a.enabled, threshold: a.threshold, amount: a.amount },
            query: { dryRun: a.dryRun ? "true" : undefined },
        }),
    }),
];
