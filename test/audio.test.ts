// Speech and transcription tools against a FAKE API (fetch stub): dry runs, the Idempotency-Key, the audio file as a
// link (never fetched), transcription polling, wait=0, list, id and url validation, the catalog marker. No network.
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createHelipodServer } from "../src/index";

const ID = "req_11111111-2222-4333-8444-555555555555";
const PID = "11111111-2222-4333-8444-555555555555";
const audio = `https://ai.helipod.io/v1/audio/files/${ID}_0.mp3?e=1&s=x`;

function fakeApi(opts: { pollsBeforeDone?: number; firstStatus?: string; speechStatus?: string } = {}) {
    const calls: { method: string; url: string; headers: Record<string, string>; body: any }[] = [];
    let polls = 0;
    const transcript = (status: string) => ({ id: ID, object: "audio.transcription", model: "asr-v1", status, created: 1, language: null, file_name: "a.mp3",
        ...(status === "succeeded" ? { expires_at: 1_900_000_000, text: "halo semua", language: "id", duration: 3.2, segments: [{ id: 0, start: 0, end: 3.2, text: "halo semua" }], usage: { seconds: 3.2 } } : {}) });
    const speech = { id: ID, object: "audio.speech", model: "speech-v2.8-turbo", status: "succeeded", created: 1, expires_at: 1_900_000_000,
        data: [{ url: audio, format: "mp3", seconds: 2.1, bytes: 30000 }], usage: { characters: 10, seconds: 2.1 }, input: "halo semua", voice: "Indonesian_CalmWoman", format: "mp3", speed: 1 };
    const f = (async (input: any, init: any = {}) => {
        const url = String(input instanceof URL ? input.href : input);
        calls.push({ method: init.method ?? "GET", url, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined });
        const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { headers: { "content-type": "application/json" } });
        if (url.startsWith("https://ai.helipod.io/v1/audio/files/")) throw new Error("the audio must never be downloaded");
        const u = new URL(url);
        if (u.pathname === "/api/ai/speech" && init.method === "POST") {
            if (u.searchParams.get("dryRun") === "true") return ok({ dryRun: true, currency: "IDR", model: "speech-v2.8-turbo", voice: "Indonesian_CalmWoman", format: "mp3", characters: 10, pricePer1kChars: 1335, price: 14, notice: "kept 7 days" });
            return ok({ dryRun: false, id: ID, status: opts.speechStatus ?? "succeeded", model: "speech-v2.8-turbo", voice: "Indonesian_CalmWoman", format: "mp3",
                url: opts.speechStatus ? null : audio, seconds: 2.1, characters: 10, estimatedPrice: 14, currency: "IDR", expiresAt: "2030-03-17T17:46:40.000Z", notice: "kept 7 days" });
        }
        if (u.pathname === `/api/ai/speech/${ID}`) return ok(speech);
        if (u.pathname === "/api/ai/speech") return ok({ object: "list", data: [speech], has_more: false, last_id: ID });
        if (u.pathname === "/api/ai/transcriptions" && init.method === "POST") {
            if (u.searchParams.get("dryRun") === "true") return ok({ dryRun: true, currency: "IDR", model: "asr-v1", pricePerMinute: 119.62, maxMinutes: 30, maxUrlMb: 100, notice: "kept 7 days" });
            return ok({ dryRun: false, id: ID, status: opts.firstStatus ?? "processing", model: "asr-v1", pricePerMinute: 119.62, currency: "IDR" });
        }
        if (u.pathname === `/api/ai/transcriptions/${ID}`) return ok(transcript(++polls > (opts.pollsBeforeDone ?? 1) ? "succeeded" : (opts.firstStatus ?? "processing")));
        if (u.pathname === "/api/ai/transcriptions") return ok({ object: "list", data: [transcript("succeeded")], has_more: false, last_id: ID });
        return new Response(JSON.stringify({ success: false, error: "no route", code: "NOT_FOUND" }), { status: 404 });
    }) as typeof fetch;
    return { f, calls };
}
const connect = async (f: typeof fetch) => {
    const server = createHelipodServer({ apiKey: "hel_test", fetch: f });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
};
const json = (r: any) => JSON.parse(r.content[0].text);

describe("speech and transcription tools", () => {
    test("listed: generate and transcribe are paid writes, the rest reads; list_ai_models mentions both model lists", async () => {
        const c = await connect(fakeApi().f);
        const tools = Object.fromEntries((await c.listTools()).tools.map(t => [t.name, t]));
        for (const n of ["generate_ai_speech", "transcribe_audio"]) {
            expect(tools[n].annotations?.readOnlyHint).toBe(false);
            expect(tools[n].description).toContain("COSTS MONEY");
            expect(tools[n].description).toContain("dryRun=true");
            expect(tools[n].description).toContain("7 days");
        }
        expect(tools.transcribe_audio.description).toContain("Leave language out");
        for (const n of ["get_ai_speech", "list_ai_speech", "get_ai_transcription", "list_ai_transcriptions"]) expect(tools[n].annotations?.readOnlyHint).toBe(true);
        expect(tools.list_ai_models.description).toContain("speechModels");
        expect(tools.list_ai_models.description).toContain("transcriptionModels");
    });

    test("speech dry run: the quote only, the parameters passed, no Idempotency-Key", async () => {
        const { f, calls } = fakeApi();
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_speech", arguments: {
            model: "speech-v2.8-turbo", input: "halo semua", voice: "Indonesian_CalmWoman", format: "wav", speed: 1.5, language: "id", projectId: PID, dryRun: true } });
        expect(json(r).price).toBe(14);
        expect(r.content.length).toBe(1);
        expect(calls.length).toBe(1);
        expect(calls[0].url).toContain("/api/ai/speech?dryRun=true");
        expect(calls[0].headers["idempotency-key"]).toBeUndefined();
        expect(calls[0].body).toEqual({ model: "speech-v2.8-turbo", input: "halo semua", voice: "Indonesian_CalmWoman", format: "wav", speed: 1.5, language: "id", projectId: PID });
    });

    test("speech: bad format, speed or language refused before any request", async () => {
        const { f, calls } = fakeApi();
        const c = await connect(f);
        for (const extra of [{ format: "ogg" }, { speed: 3 }, { language: "Indonesian" }, { input: "" }]) {
            const r: any = await c.callTool({ name: "generate_ai_speech", arguments: { model: "m", input: "hi", dryRun: true, ...extra } });
            expect(r.isError).toBe(true);
        }
        expect(calls.length).toBe(0);
    });

    test("speech real call: Idempotency-Key, the audio as a link (not downloaded)", async () => {
        const { f, calls } = fakeApi();
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_speech", arguments: { model: "speech-v2.8-turbo", input: "halo semua" } });
        expect(json(r).status).toBe("succeeded");
        expect(calls.length).toBe(1);
        expect(calls[0].headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
        const link = r.content.find((x: any) => x.type === "resource_link");
        expect(link.uri).toBe(audio);
        expect(link.mimeType).toBe("audio/mpeg");
        expect(link.name).toBe(`${ID}-1.mp3`);
        expect(link.description).toContain("2030-03-17");
    });

    test("speech: the caller's Idempotency-Key is sent; still processing gives the next step and no link", async () => {
        const { f, calls } = fakeApi({ speechStatus: "processing" });
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_speech", arguments: { model: "m", input: "hi", idempotencyKey: "my-key-123456" } });
        expect(calls[0].headers["idempotency-key"]).toBe("my-key-123456");
        expect(json(r).next).toContain("get_ai_speech");
        expect(r.content.length).toBe(1);
    });

    test("get_ai_speech: the link from data[]; list_ai_speech: JSON only, paged", async () => {
        const { f, calls } = fakeApi();
        const c = await connect(f);
        let r: any = await c.callTool({ name: "get_ai_speech", arguments: { id: ID } });
        expect(r.content.find((x: any) => x.type === "resource_link").uri).toBe(audio);
        r = await c.callTool({ name: "list_ai_speech", arguments: { limit: 5, before: ID, projectId: PID } });
        expect(json(r).data[0].id).toBe(ID);
        expect(r.content.length).toBe(1);
        expect(calls[1].url).toContain("limit=5");
        expect(calls[1].url).toContain(`before=${ID}`);
        expect(calls[1].url).toContain(`projectId=${PID}`);
    });

    test("transcription dry run: the price per minute, no Idempotency-Key", async () => {
        const { f, calls } = fakeApi();
        const r: any = await (await connect(f)).callTool({ name: "transcribe_audio", arguments: { model: "asr-v1", url: "https://example.com/a.mp3", projectId: PID, dryRun: true } });
        expect(json(r).pricePerMinute).toBe(119.62);
        expect(calls.length).toBe(1);
        expect(calls[0].url).toContain("/api/ai/transcriptions?dryRun=true");
        expect(calls[0].headers["idempotency-key"]).toBeUndefined();
        expect(calls[0].body).toEqual({ model: "asr-v1", url: "https://example.com/a.mp3", projectId: PID });
    });

    test("transcription: an http:// link or a bad language is refused before any request", async () => {
        const { f, calls } = fakeApi();
        const c = await connect(f);
        let r: any = await c.callTool({ name: "transcribe_audio", arguments: { model: "asr-v1", url: "http://example.com/a.mp3", dryRun: true } });
        expect(r.isError).toBe(true);
        r = await c.callTool({ name: "transcribe_audio", arguments: { model: "asr-v1", url: "https://example.com/a.mp3", language: "ID", dryRun: true } });
        expect(r.isError).toBe(true);
        expect(calls.length).toBe(0);
    });

    test("transcription real call: Idempotency-Key, polls until the text is there", async () => {
        const { f, calls } = fakeApi({ pollsBeforeDone: 1 });
        const r: any = await (await connect(f)).callTool({ name: "transcribe_audio", arguments: { model: "asr-v1", url: "https://example.com/a.mp3", wait: 15 } });
        expect(json(r).status).toBe("succeeded");
        expect(json(r).text).toBe("halo semua");
        expect(json(r).language).toBe("id");
        expect(calls[0].headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
        expect(calls.filter(c => c.url.includes(`/api/ai/transcriptions/${ID}`)).length).toBe(2);
    }, 20_000);

    test("transcription wait=0: the id and how to continue, no polling; queued counts as not done", async () => {
        const { f, calls } = fakeApi({ pollsBeforeDone: 5, firstStatus: "queued" });
        const r: any = await (await connect(f)).callTool({ name: "transcribe_audio", arguments: { model: "asr-v1", url: "https://example.com/a.mp3", wait: 0, idempotencyKey: "my-key-123456" } });
        expect(json(r).id).toBe(ID);
        expect(json(r).status).toBe("queued");
        expect(json(r).next).toContain("get_ai_transcription");
        expect(calls.length).toBe(1);
        expect(calls[0].headers["idempotency-key"]).toBe("my-key-123456");
    });

    test("get_ai_transcription and list_ai_transcriptions", async () => {
        const { f, calls } = fakeApi({ pollsBeforeDone: 0 });
        const c = await connect(f);
        let r: any = await c.callTool({ name: "get_ai_transcription", arguments: { id: ID } });
        expect(json(r).text).toBe("halo semua");
        r = await c.callTool({ name: "list_ai_transcriptions", arguments: { limit: 3 } });
        expect(json(r).data.length).toBe(1);
        expect(calls[1].url).toContain("limit=3");
    });

    test("a bad id is refused before any request", async () => {
        const { f, calls } = fakeApi();
        const c = await connect(f);
        for (const name of ["get_ai_speech", "get_ai_transcription"]) {
            const r: any = await c.callTool({ name, arguments: { id: "../../account" } });
            expect(r.isError).toBe(true);
        }
        expect(calls.length).toBe(0);
    });
});
