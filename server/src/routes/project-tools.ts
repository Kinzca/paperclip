import { Router } from "express";
import { agents, type Db } from "@paperclipai/db";
import { and, eq } from "drizzle-orm";
import { projectToolContext } from "../services/project-tool-context.js";
import { antigravityTaskToolDefinitions, callAntigravityTaskTool, callProjectTool, projectToolDefinitions } from "../services/project-tools.js";
import { assertCompanyAccess } from "./authz.js";
import { forbidden } from "../errors.js";
import { allowsAntigravityTaskTools, antigravityImageSession, bindAntigravityTaskTools } from "../services/native-runtime/antigravity-task-permissions.js";
import { antigravityImageAttachmentArguments, attachAntigravityImage } from "../services/native-runtime/antigravity-image-attachments.js";

/** Mounted after actor middleware; connection-scoped tokens cannot authenticate here. */
export function projectToolRoutes(db: Db) {
  const router = Router();
  router.post("/mcp/project-tools", async (req, res) => {
    const context = await projectToolContext(db, req.actor);
    assertCompanyAccess(req, context.run.companyId);
    const { id = null, method, params } = req.body;
    const send = (result: unknown) => res.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return send({ protocolVersion: params?.protocolVersion === "2025-11-25" ? "2025-11-25" : "2025-03-26", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "paperclip-project-tools", version: "1" } });
    if (typeof method === "string" && method.startsWith("notifications/") && id === null) return res.status(202).end();
    if (method !== "tools/list" && method !== "tools/call") {
      return res.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    }
    const [agent] = await db.select({ adapterConfig: agents.adapterConfig }).from(agents).where(and(
      eq(agents.id, context.run.agentId),
      eq(agents.companyId, context.run.companyId),
      eq(agents.adapterType, "antigravity_local"),
    ));
    const includeCompletion = agent?.adapterConfig?.permissionMode === "request-approval"
      && !context.issue.conversationAgentId;
    if (req.query.scope === "assigned-task") {
      if (!agent || !allowsAntigravityTaskTools(agent.adapterConfig?.permissionMode) || context.issue.conversationAgentId ||
          context.issue.assigneeAgentId !== context.run.agentId) {
        throw forbidden("Assigned-task tools require the current Antigravity assignee");
      }
      const images = agent.adapterConfig?.antigravityImageAttachments === true ? antigravityImageSession(context.run.id) : undefined;
      const tools = antigravityTaskToolDefinitions(context.issue.workMode, Boolean(images));
      if (!bindAntigravityTaskTools(context.run.id, req.query.namespace,
        method === "tools/list" ? tools.map(tool => tool.name) : undefined)) {
        throw forbidden("The assigned-task tool server is not bound to this run");
      }
      if (method === "tools/list") return send({ tools });
      try {
        const tool = tools.find(entry => entry.name === params?.name);
        if (!tool) throw forbidden("Tool is unavailable for the assigned task");
        const apiUrl = process.env.PAPERCLIP_API_URL;
        if (!apiUrl) throw new Error("Paperclip API origin is unavailable");
        const token = req.header("authorization")!.replace(/^Bearer\s+/i, "");
        if (tool.name === "attach_image") {
          if (!images?.sessionId || context.issue.status !== "in_progress") {
            throw forbidden("Image attachments require an active Antigravity session on an in-progress assigned task");
          }
          const result = await attachAntigravityImage({
            source: antigravityImageAttachmentArguments.parse(params.arguments),
            session: { directory: images.directory, sessionId: images.sessionId },
            apiUrl, token, companyId: context.run.companyId, issueId: context.issue.id,
          });
          return send({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
        }
        const result = await callAntigravityTaskTool({
          name: tool.name, arguments: params.arguments ?? {}, apiUrl, token,
          issueId: context.issue.id, agentId: context.run.agentId,
          status: context.issue.status, updatedAt: context.issue.updatedAt.toISOString(),
        });
        return send({ content: [{ type: "text", text: JSON.stringify(result) }] });
      } catch (error) {
        return send({ isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : "Task tool failed" }] });
      }
    }
    const definitions = projectToolDefinitions(context.issue.workMode, true, includeCompletion);
    if (method === "tools/list") return send({ tools: definitions });
    try {
      if (!definitions.some(tool => tool.name === params?.name)) throw forbidden("Tool is unavailable in this mode");
      const apiUrl = process.env.PAPERCLIP_API_URL;
      if (!apiUrl) throw new Error("Paperclip API origin is unavailable");
      const result = await callProjectTool({
        name: params.name, arguments: params.arguments ?? {}, apiUrl,
        token: req.header("authorization")!.replace(/^Bearer\s+/i, ""),
        companyId: context.run.companyId, issueId: context.issue.id, agentId: context.run.agentId,
        conversation: Boolean(context.issue.conversationAgentId),
        ...(includeCompletion ? {
          completionTarget: { updatedAt: context.issue.updatedAt.toISOString(), status: context.issue.status },
        } : {}),
      });
      return send({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
    } catch (error) {
      return send({ isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : "Project tool failed" }] });
    }
  });
  return router;
}
