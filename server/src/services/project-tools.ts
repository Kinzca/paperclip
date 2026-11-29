import { projectDiscoverySchema, createProjectSchema, createIssueSchema, issueDocumentKeySchema, setIssueTitleSchema, upsertIssueDocumentSchema } from "@paperclipai/shared";
import { z } from "zod";
import { CAPABILITY_SEMANTIC_TOOL_CATALOG } from "../vendor/paperclip-runner/index.js";
import { badRequest } from "../errors.js";
import { antigravityImageAttachmentArguments } from "./native-runtime/antigravity-image-attachments.js";

export const PROJECT_TOOL_NAMES = ["create_project", "list_project_repositories", "list_projects"];

const emptyToolArguments = z.strictObject({});
const taskSummary = z.strictObject({
  summary: z.string().trim().min(1).max(16_000),
});
const antigravityTaskSchemas = {
  get_task_context: emptyToolArguments,
  get_task_history: z.strictObject({ limit: z.number().int().min(1).max(100).default(30) }),
  start_task: emptyToolArguments,
  report_progress: z.strictObject({ body: z.string().trim().min(1).max(16_000) }),
  write_document: upsertIssueDocumentSchema.pick({ title: true, body: true, changeSummary: true })
    .extend({ key: issueDocumentKeySchema, baseRevisionId: z.uuid().nullable() }).strict(),
  request_review: taskSummary,
  finish_task: taskSummary,
};
type AntigravityTaskTool = keyof typeof antigravityTaskSchemas;
export const ANTIGRAVITY_TASK_TOOL_NAMES = Object.keys(antigravityTaskSchemas) as AntigravityTaskTool[];

export function antigravityTaskToolDefinitions(workMode: string, attachImages = false) {
  const tools: Array<{ name: string; description: string | undefined; inputSchema: object }> = ANTIGRAVITY_TASK_TOOL_NAMES
    .filter(name => workMode === "standard" || name === "get_task_context" || name === "get_task_history")
    .map(name => ({ name, description: name === "start_task" ? "Check out the currently assigned task before working."
      : CAPABILITY_SEMANTIC_TOOL_CATALOG.find(tool => tool.operationId === name)?.description,
    inputSchema: z.toJSONSchema(antigravityTaskSchemas[name], { io: "input" }),
    }));
  if (attachImages && workMode === "standard") tools.push({
    name: "attach_image",
    description: "Attach a generated JPEG, PNG, or WebP from this Antigravity session by filename, or reuse an authorized Paperclip image by sourceAttachmentId. The destination is the current assigned task.",
    inputSchema: z.toJSONSchema(antigravityImageAttachmentArguments, { io: "input" }),
  });
  return tools;
}
export function projectToolDefinitions(workMode: string, includeTask = false, includeCompletion = false) {
  return CAPABILITY_SEMANTIC_TOOL_CATALOG.filter(tool =>
    (PROJECT_TOOL_NAMES.includes(tool.operationId) || includeTask && ["create_task", "set_task_title"].includes(tool.operationId)
      || includeCompletion && tool.operationId === "finish_task")
    && tool.allowedModes.includes(workMode as "standard"),
  ).map(tool => ({ name: tool.operationId, description: tool.description,
    inputSchema: tool.operationId === "create_project"
      ? z.toJSONSchema(createProjectSchema.extend({ idempotencyKey: z.string().min(1).max(255) }))
      : tool.inputSchema,
  }));
}

/** All transports use the normal authenticated API, including its validation and audit path. */
export async function callProjectTool(input: {
  name: string; arguments: Record<string, unknown>; apiUrl: string; token: string;
  companyId: string; issueId: string; agentId: string; conversation: boolean;
  completionTarget?: { updatedAt: string; status: string };
}) {
  const args = input.arguments;
  const page = input.name === "list_projects" ? projectDiscoverySchema.parse(args) : null;
  let path = `/companies/${input.companyId}/projects`;
  let body: unknown;
  if (input.name === "set_task_title") {
    path = `/issues/${input.issueId}/title`;
    body = setIssueTitleSchema.parse(args);
  } else if (input.name === "finish_task") {
    if (!input.completionTarget) throw badRequest("This task cannot be completed by this tool");
    path = `/issues/${input.issueId}`;
    const { summary } = z.object({
      idempotencyKey: z.string().min(1).max(150),
      summary: z.string().trim().min(1).max(16_000),
    }).strict().parse(args);
    if (input.completionTarget.status === "done") return { id: input.issueId, status: "done" };
    body = { status: "done", comment: summary, expectedUpdatedAt: input.completionTarget.updatedAt };
  } else if (input.name === "list_project_repositories") path = `/companies/${input.companyId}/project-repositories`;
  else if (page) {
    const query = new URLSearchParams({ view: "summary", limit: String(page.limit) });
    if (page.cursor) query.set("cursor", page.cursor);
    path += `?${query}`;
  }
  else if (input.name === "create_project") {
    body = createProjectSchema.extend({ idempotencyKey: z.string().min(1).max(255) }).parse(args);
  } else if (input.name === "create_task") {
    const key = z.string().min(1).max(150).parse(args.idempotencyKey);
    path = `/companies/${input.companyId}/issues`;
    body = createIssueSchema.parse({
      title: args.title, description: args.description, priority: args.priority,
      projectId: args.projectId, initialPlan: args.initialPlan,
      assigneeAgentId: args.assigneeActorId ?? input.agentId,
      parentId: input.conversation ? null : input.issueId,
      status: Array.isArray(args.blockedByTaskIds) && args.blockedByTaskIds.length ? "blocked" : "todo",
      blockedByIssueIds: args.blockedByTaskIds,
      idempotencyKey: `chat-handoff:${input.issueId}:${key}`,
    });
  } else throw badRequest("Unknown project tool");
  const response = await fetch(`${input.apiUrl.replace(/\/+$/, "").replace(/\/api$/, "")}/api${path}`, {
    method: input.name === "set_task_title" ? "PUT" : input.name === "finish_task" ? "PATCH" : body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${input.token}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `Project tool failed (${response.status})`);
  return result;
}

/** Only the authenticated run supplies task identity, and normal issue routes own all mutations. */
export async function callAntigravityTaskTool(input: {
  name: string;
  arguments: unknown;
  apiUrl: string;
  token: string;
  issueId: string;
  agentId: string;
  status: string;
  updatedAt: string;
}) {
  let path = `/issues/${input.issueId}`;
  let method = "GET";
  let body: unknown;
  switch (input.name) {
    case "get_task_context":
      emptyToolArguments.parse(input.arguments);
      break;
    case "get_task_history": {
      const { limit } = antigravityTaskSchemas.get_task_history.parse(input.arguments);
      path += `/comments?limit=${limit}`;
      break;
    }
    case "start_task":
      emptyToolArguments.parse(input.arguments);
      path += "/checkout";
      method = "POST";
      body = { agentId: input.agentId, expectedStatuses: ["todo", "in_progress"] };
      break;
    case "report_progress": {
      const progress = antigravityTaskSchemas.report_progress.parse(input.arguments);
      path += "/comments";
      method = "POST";
      body = progress;
      break;
    }
    case "write_document": {
      const { key, ...document } = antigravityTaskSchemas.write_document.parse(input.arguments);
      path += `/documents/${encodeURIComponent(key)}`;
      method = "PUT";
      body = { ...document, format: "markdown" };
      break;
    }
    case "request_review":
    case "finish_task": {
      const { summary } = taskSummary.parse(input.arguments);
      const status = input.name === "finish_task" ? "done" : "in_review";
      if (input.status === status) return { id: input.issueId, status };
      method = "PATCH";
      body = { status, comment: summary, expectedUpdatedAt: input.updatedAt };
      break;
    }
    default:
      throw badRequest("Unknown assigned task tool");
  }
  const response = await fetch(`${input.apiUrl.replace(/\/+$/, "").replace(/\/api$/, "")}/api${path}`, {
    method,
    headers: { Authorization: `Bearer ${input.token}`, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(60_000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `Task tool failed (${response.status})`);
  return result;
}
