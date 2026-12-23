// Video generation tools against a FAKE API (fetch stub): dry run, start + polling, the MP4 as a link (never fetched),
// the Idempotency-Key, wait=0, queued status, list, id validation, the catalog marker. No network.
import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createHelipodServer } from "../src/index";

const ID = "req_11111111-2222-4333-8444-555555555555";
const PID = "11111111-2222-4333-8444-555555555555";
const mp4 = `https://ai.helipod.io/v1/videos/files/${ID}_0-mp4?e=1&s=x`;

function fakeApi(opts: { pollsBeforeDone?: number; firstStatus?: string } = {}) {
    const calls: { method: string; url: string; headers: Record<string, string>; body: any }[] = [];
    let polls = 0;
    const job = (status: string) => ({ id: ID, object: "video.generation", model: "v1", status, created: 1, prompt: "boat", duration: 5, resolution: "720p", aspect_ratio: "16:9", image: false,
        ...(status === "succeeded" ? { expires_at: 1_900_000_000, data: [{ url: mp4 }], usage: { videos: 1, seconds: 5 }, notice: "Videos are kept for 7 days" } : {}) });
    const f = (async (input: any, init: any = {}) => {
        const url = String(input instanceof URL ? input.href : input);
        calls.push({ method: init.method ?? "GET", url, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined });
        const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { headers: { "content-type": "application/json" } });
        if (url.startsWith("https://ai.helipod.io/v1/videos/files/")) throw new Error("the video must never be downloaded");
        const u = new URL(url);
        if (u.pathname === "/api/ai/videos" && init.method === "POST") {
            if (u.searchParams.get("dryRun") === "true") return ok({ dryRun: true, model: "v1", duration: 5, resolution: "720p", aspectRatio: "16:9", audio: false, price: 8900, currency: "IDR", notice: "kept 7 days" });
            return ok({ dryRun: false, id: ID, status: opts.firstStatus ?? "processing", estimatedPrice: 8900 });
        }
        if (u.pathname === `/api/ai/videos/${ID}`) return ok(job(++polls > (opts.pollsBeforeDone ?? 1) ? "succeeded" : (opts.firstStatus ?? "processing")));
        if (u.pathname === "/api/ai/videos") return ok({ object: "list", data: [job("succeeded")], has_more: false, last_id: ID });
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

describe("video generation tools", () => {
    test("listed: generate is a paid write, get and list are reads; list_ai_models mentions videoModels", async () => {
        const c = await connect(fakeApi().f);
        const tools = Object.fromEntries((await c.listTools()).tools.map(t => [t.name, t]));
        expect(tools.generate_ai_video.annotations?.readOnlyHint).toBe(false);
        expect(tools.generate_ai_video.description).toContain("COSTS MONEY");
        expect(tools.generate_ai_video.description).toContain("dryRun=true");
        expect(tools.generate_ai_video.description).toContain("7 days");
        expect(tools.get_ai_video.annotations?.readOnlyHint).toBe(true);
        expect(tools.list_ai_videos.annotations?.readOnlyHint).toBe(true);
        expect(tools.list_ai_models.description).toContain("videoModels");
    });

    test("dry run: the quote only, the parameters passed, no Idempotency-Key", async () => {
        const { f, calls } = fakeApi();
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_video", arguments: {
            model: "v1", prompt: "boat", duration: 10, resolution: "1080p", aspectRatio: "9:16", audio: true, image: "https://example.com/a.png", dryRun: true, projectId: PID } });
        expect(json(r).price).toBe(8900);
        expect(r.content.length).toBe(1);
        expect(calls.length).toBe(1);
        expect(calls[0].url).toContain("/api/ai/videos?dryRun=true");
        expect(calls[0].headers["idempotency-key"]).toBeUndefined();
        expect(calls[0].body).toEqual({ model: "v1", prompt: "boat", duration: 10, resolution: "1080p", aspectRatio: "9:16", audio: true, image: "https://example.com/a.png", projectId: PID });
    });

    test("an http:// image is refused before any request", async () => {
        const { f, calls } = fakeApi();
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_video", arguments: { model: "v1", prompt: "boat", image: "http://example.com/a.png", dryRun: true } });
        expect(r.isError).toBe(true);
        expect(calls.length).toBe(0);
    });

    test("real call: Idempotency-Key, polls until done, the MP4 as a link (not downloaded)", async () => {
        const { f, calls } = fakeApi({ pollsBeforeDone: 1 });
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_video", arguments: { model: "v1", prompt: "boat", wait: 15 } });
        expect(json(r).status).toBe("succeeded");
        expect(calls[0].headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
        expect(calls.filter(c => c.url.includes(`/api/ai/videos/${ID}`)).length).toBe(2);
        expect(r.content.filter((x: any) => x.type === "image").length).toBe(0);
        const link = r.content.find((x: any) => x.type === "resource_link");
        expect(link.uri).toBe(mp4);
        expect(link.mimeType).toBe("video/mp4");
        expect(link.description).toContain("2030-03-17");
    }, 20_000);

    test("a retry with the caller's Idempotency-Key sends that key", async () => {
        const { f, calls } = fakeApi({ pollsBeforeDone: 0 });
        await (await connect(f)).callTool({ name: "generate_ai_video", arguments: { model: "v1", prompt: "boat", idempotencyKey: "my-key-123456", wait: 10 } });
        expect(calls[0].headers["idempotency-key"]).toBe("my-key-123456");
    }, 15_000);

    test("wait=0: returns the id and how to continue, no polling", async () => {
        const { f, calls } = fakeApi({ pollsBeforeDone: 5 });
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_video", arguments: { model: "v1", prompt: "boat", wait: 0 } });
        expect(json(r).id).toBe(ID);
        expect(json(r).next).toContain("get_ai_video");
        expect(calls.length).toBe(1);
        expect(r.content.length).toBe(1);
    });

    test("queued counts as not done yet", async () => {
        const { f } = fakeApi({ pollsBeforeDone: 5, firstStatus: "queued" });
        const r: any = await (await connect(f)).callTool({ name: "generate_ai_video", arguments: { model: "v1", prompt: "boat", wait: 0 } });
        expect(json(r).status).toBe("queued");
        expect(json(r).next).toContain("get_ai_video");
    });

    test("get: the link; still processing: no link", async () => {
        const { f } = fakeApi({ pollsBeforeDone: 1 });
        const c = await connect(f);
        let r: any = await c.callTool({ name: "get_ai_video", arguments: { id: ID } });
        expect(json(r).status).toBe("processing");
        expect(r.content.length).toBe(1);
        r = await c.callTool({ name: "get_ai_video", arguments: { id: ID } });
        expect(r.content.find((x: any) => x.type === "resource_link").uri).toBe(mp4);
    });

    test("list: JSON only, paged", async () => {
        const { f, calls } = fakeApi();
        const r: any = await (await connect(f)).callTool({ name: "list_ai_videos", arguments: { limit: 5, before: ID, projectId: PID } });
        expect(json(r).data[0].id).toBe(ID);
        expect(r.content.length).toBe(1);
        expect(calls[0].url).toContain("limit=5");
        expect(calls[0].url).toContain(`before=${ID}`);
        expect(calls[0].url).toContain(`projectId=${PID}`);
    });

    test("a bad id is refused before any request", async () => {
        const { f, calls } = fakeApi();
        const r: any = await (await connect(f)).callTool({ name: "get_ai_video", arguments: { id: "../../account" } });
        expect(r.isError).toBe(true);
        expect(calls.length).toBe(0);
    });
});
