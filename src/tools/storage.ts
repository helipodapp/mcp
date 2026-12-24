// Object Storage tools (S3-compatible, https://hs3.app): monthly plans per project and class, buckets, and S3
// access keys. The files themselves are read and written with any S3 client using an access key from
// create_storage_key; these tools manage the plan, the buckets and the keys.
import { z } from "zod";
import { defineTool, purchaseKey } from "../tool.js";

const projectId = z.string().uuid().describe("Project id (from list_projects)");
const bucketId = z.string().uuid().describe("Bucket id (from list_buckets)");
const storageClass = z.enum(["standard", "asia"]).describe("standard = global storage behind the Jakarta cache; asia = stored in Asia-Pacific");

export const storageTools = [
    defineTool({
        name: "list_storage_plans", title: "List storage plans", kind: "read",
        description: "Object storage plans: code, class (standard or asia), storage in GB, monthly uploads and downloads included, monthly price (IDR). Bandwidth is unlimited; limits are hard caps, never billed as overage.",
        input: {},
        run: (_a, api) => api.api("GET", "/storage/plans"),
    }),
    defineTool({
        name: "get_storage", title: "Get object storage", kind: "read",
        description: "A project's storage plans (status, renewal date, usage against limits, deletion date when unpaid) and buckets. Without projectId: every project of the key that uses storage.",
        input: { projectId: projectId.optional() },
        run: (a, api) => api.api("GET", "/storage", { query: { projectId: a.projectId } }),
    }),
    defineTool({
        name: "buy_storage_plan", title: "Buy or change a storage plan", kind: "write",
        description: "Buy a storage plan for a project, renew an ended one, upgrade (applies now, the difference for the rest of the month is charged) or downgrade (from the next renewal, nothing charged). One plan per class per project, renewed monthly from the wallet. COSTS MONEY. dryRun=true returns the action, the charge (IDR) and the wallet balance after it without changing anything. An unpaid plan stops uploads at its end date, goes offline 3 days later and its files are deleted 7 days after the end date.",
        input: {
            projectId, plan: z.string().max(40).describe("Plan code from list_storage_plans, e.g. standard-100"),
            dryRun: z.boolean().optional().describe("true = only the price and the wallet after it; nothing is charged"),
            idempotencyKey: z.string().max(128).optional(),
        },
        run: (a, api) => api.api("POST", "/storage/plan", {
            query: { projectId: a.projectId, dryRun: a.dryRun ? "true" : undefined }, body: { plan: a.plan },
            idempotencyKey: purchaseKey(a.dryRun, a.idempotencyKey),
        }),
    }),
    defineTool({
        name: "set_storage_auto_renew", title: "Set storage auto-renew", kind: "write", idempotent: true,
        description: "Turn monthly auto-renew of a project's storage plan on or off. Off: the plan ends at its period end and its files are deleted 7 days later unless renewed with buy_storage_plan.",
        input: { projectId, class: storageClass, enabled: z.boolean() },
        run: (a, api) => api.api("POST", "/storage/plan/auto-renew", { query: { projectId: a.projectId }, body: { class: a.class, enabled: a.enabled } }),
    }),
    defineTool({
        name: "list_buckets", title: "List buckets", kind: "read",
        description: "Buckets with class, public flag, size cap, usage, S3 endpoint and public URL. Optionally narrowed to a project and environment.",
        input: { projectId: projectId.optional(), environmentId: z.string().uuid().optional() },
        run: (a, api) => api.api("GET", "/storage/buckets", { query: { projectId: a.projectId, environmentId: a.environmentId } }),
    }),
    defineTool({
        name: "get_bucket", title: "Get bucket", kind: "read",
        description: "One bucket: class, public flag, size cap, CORS rules, usage, S3 endpoint and public URL.",
        input: { bucketId },
        run: (a, api) => api.api("GET", `/storage/buckets/${a.bucketId}`),
    }),
    defineTool({
        name: "create_bucket", title: "Create bucket", kind: "write",
        description: "Create a bucket in a project; the project needs an active plan of that class (buy_storage_plan). name is a label (3-56 lowercase letters, digits and hyphens, no \"--\"); the bucket gets the full name <label>--<6 random characters> (e.g. uploads--k7f3xq), returned as name: use that full name with S3 tools and public URLs. Private unless isPublic. No extra cost: it uses the plan's storage.",
        input: {
            projectId, name: z.string().min(3).max(56), class: storageClass.optional(),
            environmentId: z.string().uuid().optional().describe("Default: the production environment"),
            isPublic: z.boolean().optional().describe("true = files readable by anyone at https://<name>.hs3.app/<key>"),
            idempotencyKey: z.string().max(128).optional(),
        },
        run: (a, api) => api.api("POST", "/storage/buckets", {
            body: { projectId: a.projectId, name: a.name, class: a.class, environmentId: a.environmentId, isPublic: a.isPublic }, idempotencyKey: a.idempotencyKey,
        }),
    }),
    defineTool({
        name: "update_bucket", title: "Update bucket", kind: "write", idempotent: true,
        description: "Change a bucket: public or private, a size cap in bytes (null removes it), CORS rules for browser uploads, or its environment.",
        input: {
            bucketId, isPublic: z.boolean().optional(), maxBytes: z.number().int().min(0).nullable().optional(),
            cors: z.array(z.object({
                allowedOrigins: z.array(z.string()).min(1), allowedMethods: z.array(z.enum(["GET", "HEAD", "PUT", "POST", "DELETE"])).min(1),
                allowedHeaders: z.array(z.string()).optional(), exposeHeaders: z.array(z.string()).optional(), maxAgeSeconds: z.number().int().optional(),
            })).max(10).nullable().optional(),
            environmentId: z.string().uuid().optional(),
        },
        run: (a, api) => api.api("PATCH", `/storage/buckets/${a.bucketId}`, { body: { isPublic: a.isPublic, maxBytes: a.maxBytes, cors: a.cors, environmentId: a.environmentId } }),
    }),
    defineTool({
        name: "delete_bucket", title: "Delete bucket", kind: "destructive",
        description: "Delete a bucket and EVERY file in it. Irreversible. Only after the user confirms; confirm must be the bucket name.",
        input: { bucketId, confirm: z.string().describe("The bucket name, exactly") },
        run: (a, api) => api.api("DELETE", `/storage/buckets/${a.bucketId}`, { body: { confirm: a.confirm } }),
    }),
    defineTool({
        name: "list_storage_keys", title: "List storage access keys", kind: "read",
        description: "S3 access keys of a project: name, access key id, permission (read, write = upload without replacing or deleting, full), bucket restriction, last used. Secrets are never returned.",
        input: { projectId },
        run: (a, api) => api.api("GET", "/storage/keys", { query: { projectId: a.projectId } }),
    }),
    defineTool({
        name: "create_storage_key", title: "Create storage access key", kind: "write",
        description: "Create an S3 access key for a project's buckets. The answer holds secretAccessKey ONCE, with the endpoint (https://hs3.app, region auto): give it to the user to store; it cannot be shown again.",
        input: {
            projectId, name: z.string().min(1).max(100),
            permission: z.enum(["read", "write", "full"]).optional().describe("Default full. write = upload new files only"),
            bucketIds: z.array(z.string().uuid()).max(100).optional().describe("Only these buckets; omit for every bucket of the project"),
        },
        run: (a, api) => api.api("POST", "/storage/keys", { body: { projectId: a.projectId, name: a.name, permission: a.permission, bucketIds: a.bucketIds } }),
    }),
    defineTool({
        name: "revoke_storage_key", title: "Revoke storage access key", kind: "destructive",
        description: "Revoke an S3 access key: apps using it stop working within a minute.",
        input: { keyId: z.string().uuid() },
        run: (a, api) => api.api("DELETE", `/storage/keys/${a.keyId}`),
    }),
];
