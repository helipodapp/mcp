/**
 * server.ts — builds the Helipod MCP server: every tool, plus instructions the client shows the model.
 * Used by the stdio entry (npx helipod-mcp) and by the hosted HTTP endpoint (https://api.helipod.io/mcp).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HelipodClient, type HelipodConfig } from "./client.js";
import { register } from "./tool.js";
import { containerTools } from "./tools/containers.js";
import { vpsTools } from "./tools/vps.js";
import { domainTools } from "./tools/domains.js";
import { emailTools } from "./tools/email.js";
import { databaseTools } from "./tools/databases.js";
import { storageTools } from "./tools/storage.js";
import { accountTools } from "./tools/account.js";
import { aiTools } from "./tools/ai.js";
import { generalTools } from "./tools/general.js";

export const VERSION = "0.5.24";

export const INSTRUCTIONS = `Helipod is a cloud platform (Indonesia): containers, managed Postgres databases, S3-compatible object storage, VPS, domains, email and an AI gateway, billed from a prepaid wallet in Rupiah.
- Start with list_projects to find projects and environment ids. Account tools (get_wallet, invoices, statements, notifications, get_project_activity, support tickets) cover the account; AI tools (list_ai_models, get_ai_overview, get_ai_usage, AI keys, top-ups, generate_ai_image, generate_ai_video, generate_ai_speech, transcribe_audio) cover the AI gateway.
- Anything that costs money (create/deploy/scale services, resize volumes, upgrade a database plan, create/renew/upgrade VPS, VPS backups, register/renew/transfer domains, email plans and inbox add-ons, AI top-ups and auto top-up, generating images, videos and speech, transcribing audio): call it with dryRun=true first (or the price lookup when it has no dry run), tell the user the cost in IDR and the wallet balance after, and wait for an explicit yes before the real call. Never treat silence or an earlier general OK as a yes.
- What the user really pays: container services are paid from the account's bundle first (get_bundle: a monthly bundle with a CPU / RAM / storage quota) and from the wallet only beyond it. Container dry runs return walletDailyCost (what the wallet pays per day) and bundle.coversIt: when the bundle covers it, say it is included in their bundle and deploy after their OK; never ask for a top-up for something walletDailyCost says is 0, whatever the balance. Quote dailyCost only as the price without a bundle. The bundle covers containers only: VPS, domains, AI, paid database plans and paid email plans are paid from the wallet.
- Free first: the managed Postgres database (create_database) starts on the FREE plan and email (buy_email_plan with the FREE plan) costs nothing. For a database, use create_database rather than running Postgres as a container service, and do not offer upgrade_database or a paid email plan unless the user asks for more or hits a limit.
- Deploying an app, step by step: list_projects (pick the project and its production environmentId) -> get_bundle (is it covered?) -> if it needs Postgres: create_database, then get_database_connection and store DATABASE_URL with set_variables (secrets) after the service exists, or pass it in create_service variables -> create_service with dryRun=true (repo or image, port, variables) -> tell the user the cost (included in the bundle, or walletDailyCost per day) and wait for their OK -> create_service for real -> poll get_deployment until it settles, read get_deployment_logs if it failed -> give the user the *.helipod.app URL from get_service. Ask the user for secrets (API keys) only when the app needs them; never invent values.
- Destructive tools (delete, terminate, reinstall, rollback, restore a backup or an import, copy a backup onto another VPS, replace DNS, revoke a key, remove an SSH key or port forward, send a broadcast, execute_database_sql): confirm with the user and name what will be lost. Before execute_database_sql, run classify_database_sql.
- Email: when a project has no email yet (email_status shows activated false) or its plan ended, start it with buy_email_plan (dryRun first; the FREE plan costs nothing, still confirm). That also sets email up for the project; then add and verify a sending domain.
- Email keys: create_email_key gives an app or a customer its own key (also its SMTP password: smtp.helipod.io, username apikey); the full key is shown once, so hand it over and never print it again. A customer who only sends gets access "send": that key cannot touch plans or anything that costs money. Domain on Helipod: add_domain_email_records puts the sending domain's DNS records in place in one call.
- Domains for someone else (resellers): register_domain and transfer_domain take registrant (.id only; a transfer gets the owner when it completes), set_domain_owner changes it later. Use only details the user gave.
- Before replacing all DNS records (set_dns_records), read list_dns_records and keep every record the user still needs. Before sending or scheduling a broadcast, tell the user how many contacts it reaches. Before deleting or replacing code, files or variables, read the current value. After renaming a service, fix the variable references listed in warnings.
- Databases: get_database_connection returns a password; put it in a secret variable (DATABASE_URL) instead of code or chat.
- Migrate (free): create_vps_import returns a one-time command for the USER to run as root on their old server (never run it yourself); before the first restore_vps_import, show fetchedIp and ask the user to confirm it is their server.
- Images from generate_ai_image, videos from generate_ai_video, audio from generate_ai_speech and transcripts from transcribe_audio are deleted after 7 days: tell the user and have them download the ones they keep. A video takes 1 to 10 minutes: poll get_ai_video every 15-30 seconds. For transcribe_audio leave language out unless you are sure: it is detected, and a wrong one garbles the transcript.
- Deploying from Git: public repos need nothing. For a private repo check get_git_connections / list_git_repos first; when GitHub or GitLab is not connected (or a call returns 409 GITHUB_NOT_CONNECTED / GITLAB_NOT_CONNECTED / REPO_NOT_ACCESSIBLE), give the user details.connectUrl to open in their browser and try again after they confirm. Never ask for a GitHub token.
- Deploys and VPS actions run in the background: poll get_deployment / get_vps until they settle; on a failed deploy read get_deployment_logs.
- Never print secrets (passwords, secret variable values, secret files) unless the user asks for them. Domain owner details are personal data: use only what the user gave.
- Errors come back as { status, code, error, details? }: 401/403 means the key lacks access (keys choose products and projects in Settings → API keys; wallet, invoices, tickets and AI money need a whole-account key: with a sign-in, reconnect and choose Whole account), 402 means plan limit or low balance.
Docs: https://docs.helipod.io`;

export const ALL_TOOLS = [...containerTools, ...databaseTools, ...storageTools, ...vpsTools, ...domainTools, ...emailTools, ...accountTools, ...aiTools, ...generalTools];

export function createHelipodServer(config: HelipodConfig): McpServer {
    const server = new McpServer({ name: "helipod", version: VERSION, title: "Helipod" }, { instructions: INSTRUCTIONS });
    const api = new HelipodClient({ userAgent: `helipod-mcp/${VERSION}`, ...config });
    register(server, api, ALL_TOOLS);
    return server;
}
