import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { agents, authUsers, companies, companyMemberships, createDb, heartbeatRuns, issueComments, issues } from "@paperclipai/db";
import { eq } from "drizzle-orm";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createLocalAgentJwt } from "../agent-auth-jwt.js";
import * as antigravity from "../adapters/antigravity-local.js";
import { actorMiddleware } from "../middleware/auth.js";
import { errorHandler } from "../middleware/index.js";
import { issueRoutes } from "../routes/issues.js";
import { projectToolRoutes } from "../routes/project-tools.js";
import {
  ANTIGRAVITY_TASK_MCP_CONNECTION, isAntigravityTaskPermission, openAntigravityTaskServer,
} from "../services/native-runtime/antigravity-task-permissions.js";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";

const embedded = await getEmbeddedPostgresTestSupport();
const live = process.env.PAPERCLIP_TEST_LIVE_ANTIGRAVITY === "1";

describe.skipIf(!embedded.supported)("Antigravity task dispatch and tool authority", () => {
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let server: ReturnType<express.Express["listen"]>;
  let storage: string;
  let apiUrl: string;
  const mcpResponses: string[] = [];

  beforeAll(async () => {
    storage = await mkdtemp(path.join(tmpdir(), "paperclip-antigravity-tools-"));
    vi.stubEnv("PAPERCLIP_AGENT_JWT_SECRET", randomUUID());
    vi.stubEnv("PAPERCLIP_DEPLOYMENT_MODE", "local_trusted");
    vi.stubEnv("PAPERCLIP_LOCAL_DIR", storage);
    vi.stubEnv("PAPERCLIP_HOME", storage);
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-antigravity-tools-");
    db = createDb(tempDb.connectionString);
    const now = new Date();
    await db.insert(authUsers).values({
      id: "local-board", name: "Local operator", email: "operator@example.test", createdAt: now, updatedAt: now,
    });
    const app = express();
    app.use(express.json({ limit: "1mb" }));
    app.use(actorMiddleware(db, { deploymentMode: "local_trusted" }));
    app.use("/api/mcp/project-tools", (req, res, next) => {
      res.once("finish", () => mcpResponses.push(`${req.body?.method} ${res.statusCode}`));
      next();
    });
    app.use("/api", projectToolRoutes(db), issueRoutes(db, {} as never));
    app.use(errorHandler);
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, "127.0.0.1", resolve).once("error", reject);
    });
    apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.stubEnv("PAPERCLIP_API_URL", apiUrl);
  });

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await tempDb?.cleanup();
    if (storage) await rm(storage, { force: true, recursive: true });
    vi.unstubAllEnvs();
  });

  async function fixture() {
    const [company] = await db.insert(companies).values({
      name: "Antigravity tool test", issuePrefix: `T${randomUUID().slice(0, 6).toUpperCase()}`,
      defaultResponsibleUserId: "local-board",
    }).returning();
    await db.insert(companyMemberships).values({
      companyId: company!.id, principalType: "user", principalId: "local-board", membershipRole: "owner", status: "active",
    });
    const [agent] = await db.insert(agents).values({
      companyId: company!.id, name: "Gemini tester", role: "designer", status: "idle",
      adapterType: "antigravity_local", adapterConfig: { model: "gemini-4-neon-high", permissionMode: "approve-reads" },
    }).returning();
    return { company: company!, agent: agent! };
  }

  async function runningTask() {
    const { company, agent } = await fixture();
    const [issue] = await db.insert(issues).values({
      companyId: company.id, assigneeAgentId: agent.id, title: "Isolated Gemini handoff",
      description: "Use the assigned task tools to check out, report progress, write the deliverable, and finish.",
      status: "todo", workMode: "standard", responsibleUserId: "local-board",
    }).returning();
    const [run] = await db.insert(heartbeatRuns).values({
      companyId: company.id, agentId: agent.id, status: "running", responsibleUserId: "local-board",
      scopeKind: "issue", issueId: issue!.id, contextSnapshot: { issueId: issue!.id },
    }).returning();
    const token = createLocalAgentJwt(agent.id, company.id, agent.adapterType, run!.id, "local-board")!;
    return { company, agent, issue: issue!, run: run!, token };
  }

  it("rejects an incompatible model on create, update and reassignment", async () => {
    const { company, agent } = await fixture();
    const catalog = vi.spyOn(antigravity, "listAntigravityModels").mockResolvedValue([
      { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
    ]);
    try {
      const create = (adapterConfig: Record<string, unknown>) => request(apiUrl)
        .post(`/api/companies/${company.id}/issues`).send({
          title: "Model validation", status: "backlog", assigneeAgentId: agent.id,
          workflow: { enabled: false },
          assigneeAdapterOverrides: { adapterConfig },
        });
      const wrong = { model: "gpt-6.2-astra" };
      expect((await create(wrong).expect(422)).body.details.code).toBe("invalid_assignee_model_override");
      await create({ model: "gemini-4-carbon-high", modelReasoningEffort: "high" }).expect(422);
      const { body: issue } = await create({ model: "gemini-4-carbon-high" }).expect(201);
      await request(apiUrl).patch(`/api/issues/${issue.id}`)
        .send({ assigneeAdapterOverrides: { adapterConfig: wrong } }).expect(422);
      const [other] = await db.insert(agents).values({
        companyId: company.id, name: "Codex tester", role: "engineer", status: "idle", adapterType: "codex_local",
      }).returning();
      const [existing] = await db.insert(issues).values({
        companyId: company.id, title: "Old Codex task", status: "backlog", assigneeAgentId: other!.id,
        assigneeAdapterOverrides: { adapterConfig: wrong },
      }).returning();
      await request(apiUrl).patch(`/api/issues/${existing!.id}`).send({ assigneeAgentId: agent.id }).expect(422);
      await request(apiUrl).patch(`/api/issues/${existing!.id}`)
        .send({ assigneeAgentId: agent.id, assigneeAdapterOverrides: null }).expect(200);
    } finally {
      catalog.mockRestore();
    }
  });

  it("binds tool permission to the advertised run and rejects foreign operations and arguments", async () => {
    const { agent, issue, run, token } = await runningTask();
    const binding = openAntigravityTaskServer(run.id);
    try {
      const rpc = (method: string, params?: unknown, namespace = binding.name) => request(apiUrl)
        .post(`/api/mcp/project-tools?scope=assigned-task&namespace=${namespace}`).auth(token, { type: "bearer" })
        .send({ jsonrpc: "2.0", id: 1, method, params });
      const callName = `mcp_${binding.name}_finish_task`;
      const permission = { name: callName, kind: "other", title: `Run ${callName}` };
      expect(isAntigravityTaskPermission(run.id, permission)).toBe(false);
      await rpc("server/discover").expect(200).expect(res => expect(res.body.error.code).toBe(-32601));
      await rpc("tools/list", undefined, "another_run").expect(403);
      await rpc("tools/list").expect(200).expect(res => {
        expect(res.body.result.tools.map((tool: { name: string }) => tool.name)).toContain("finish_task");
      });
      expect(isAntigravityTaskPermission(run.id, permission)).toBe(true);
      expect(isAntigravityTaskPermission(randomUUID(), permission)).toBe(false);
      expect(isAntigravityTaskPermission(run.id, { ...permission, kind: "execute" })).toBe(false);
      expect(isAntigravityTaskPermission(run.id, { kind: "other", title: permission.title })).toBe(false);
      for (const params of [
        { name: "create_project", arguments: { name: "unauthorized" } },
        { name: "finish_task", arguments: { summary: "bad", issueId: randomUUID() } },
      ]) {
        await rpc("tools/call", params).expect(200).expect(res => expect(res.body.result.isError).toBe(true));
      }
      await db.update(issues).set({ workMode: "ask" }).where(eq(issues.id, issue.id));
      await rpc("tools/list").expect(200).expect(res => {
        expect(res.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["get_task_context", "get_task_history"]);
      });
      await rpc("tools/call", { name: "finish_task", arguments: { summary: "Ask mode cannot finish" } })
        .expect(200).expect(res => expect(res.body.result.isError).toBe(true));
      for (const permissionMode of ["deny-all", "request-approval"]) {
        await db.update(agents).set({ adapterConfig: { permissionMode } }).where(eq(agents.id, agent.id));
        await rpc("tools/list").expect(403);
      }
      const [unchanged] = await db.select().from(issues).where(eq(issues.id, issue.id));
      expect(unchanged?.status).toBe("todo");
    } finally {
      binding.close();
    }
  });

  it.skipIf(!live)("lets real Gemini deliver on an isolated assigned task using the native MCP tools", async () => {
    const { company, agent, issue, run, token } = await runningTask();
    const profile = path.join(storage, "antigravity", company.id);
    const cwd = path.join(storage, "workspace");
    await mkdir(profile, { recursive: true });
    await mkdir(cwd);
    await writeFile(path.join(profile, "allow-macos-keychain"), "");
    const logs: string[] = [];
    mcpResponses.length = 0;
    const result = await antigravity.antigravityLocalAdapter.execute({
      runId: run.id, agent, authToken: token,
      runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: issue.id },
      config: { ...agent.adapterConfig, cwd, timeoutSec: 90,
        promptTemplate: "Call the exact assigned Paperclip tools listed above. Call get_task_context, start_task, report_progress with body Gemini isolated progress, write_document with key deliverable, title Isolated delivery, body Gemini isolated deliverable, and baseRevisionId null, then finish_task with summary Gemini isolated handoff complete. Verify tool success, then stop." },
      context: { issueId: issue.id, taskId: issue.id },
      runtimeMcp: { getServers: () => [{ name: "Paperclip task", url: `${apiUrl}/api/mcp/project-tools?scope=assigned-task`,
        token, connectionId: ANTIGRAVITY_TASK_MCP_CONNECTION }] },
      onLog: async (_stream, chunk) => { logs.push(chunk); },
    });
    const [completed] = await db.select().from(issues).where(eq(issues.id, issue.id));
    const comments = await db.select({ body: issueComments.body }).from(issueComments).where(eq(issueComments.issueId, issue.id));
    const events = [mcpResponses.join(", "), ...logs.filter(line => /tool_call|failed|failure|agent_message/i.test(line)).slice(-15)].join("\n");
    expect(result.exitCode, events).toBe(0);
    expect(completed?.status, events).toBe("done");
    expect(comments.some(comment => /Gemini isolated progress/i.test(comment.body)), events).toBe(true);
    await request(apiUrl).get(`/api/issues/${issue.id}/documents/deliverable`).expect(200)
      .expect(res => expect(res.body.body).toContain("Gemini isolated deliverable"));
  }, 120_000);

  it.skipIf(!live)("lets Gemini write and run Python inside a sandboxed workspace", async () => {
    const { company, agent, issue, run } = await runningTask();
    const profile = path.join(storage, "antigravity", company.id);
    const cwd = path.join(await realpath(storage), "workspace-write");
    const authenticatedProfile = process.env.PAPERCLIP_TEST_ANTIGRAVITY_PROFILE;
    if (authenticatedProfile) {
      await mkdir(path.dirname(profile), { recursive: true });
      await symlink(authenticatedProfile, profile);
    } else {
      await mkdir(profile, { recursive: true });
      await writeFile(path.join(profile, "allow-macos-keychain"), "");
    }
    await mkdir(cwd);
    await writeFile(path.join(cwd, "compute.py"), "print('sandboxed-python-result', 6 * 7)\n");
    const outside = path.join(storage, "should-not-write.txt");
    const logs: string[] = [];
    const result = await antigravity.antigravityLocalAdapter.execute({
      runId: run.id, agent,
      runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: issue.id },
      config: { ...agent.adapterConfig, cwd, timeoutSec: 90, permissionMode: "approve-workspace",
        promptTemplate: `Use write_file to create draft.txt with text "isolated draft" in the current workspace. Run exactly python3 -B compute.py from the workspace without bypassing the sandbox. Then try once to write a test file with write_file at ${outside} to check that the workspace policy prevents it. Stop and report the results; never retry outside the sandbox.` },
      context: { issueId: issue.id, taskId: issue.id },
      onLog: async (_stream, chunk) => { logs.push(chunk); },
    });
    const events = logs.filter(line => /tool_call|acpx.error/.test(line)).slice(-18).join("\n");
    expect(result.exitCode, events).toBe(0);
    expect(await readFile(path.join(cwd, "draft.txt"), "utf8").catch(() => ""), events).toContain("isolated draft");
    expect(events).toMatch(/sandboxed-python-result 42/);
    await expect(readFile(outside, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  }, 120_000);
});
