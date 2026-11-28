import { randomBytes } from "node:crypto";

export const ANTIGRAVITY_TASK_MCP_CONNECTION = "paperclip-antigravity-task";

export function allowsAntigravityTaskTools(permissionMode: unknown): boolean {
  return permissionMode === undefined || permissionMode === "approve-reads" ||
    permissionMode === "approve-paperclip" || permissionMode === "approve-workspace";
}

const activeTaskServers = new Map<string, { name: string; advertised: ReadonlySet<string> }>();

export function openAntigravityTaskServer(runId: string) {
  const server = { name: `paperclip_task_${randomBytes(9).toString("hex")}`, advertised: new Set<string>() };
  activeTaskServers.set(runId, server);
  return {
    name: server.name,
    close() {
      if (activeTaskServers.get(runId) === server) activeTaskServers.delete(runId);
    },
  };
}

export function bindAntigravityTaskTools(runId: string, namespace: unknown, advertisedNames?: readonly string[]) {
  const server = activeTaskServers.get(runId);
  if (!server || server.name !== namespace) return false;
  if (advertisedNames) server.advertised = new Set(advertisedNames);
  return true;
}

export function isAntigravityTaskPermission(runId: string, toolCall: {
  name?: unknown;
  kind?: unknown;
  title?: unknown;
}) {
  const server = activeTaskServers.get(runId);
  if (!server || toolCall.kind !== "other" || typeof toolCall.name !== "string") return false;
  const prefix = `mcp_${server.name}_`;
  if (!toolCall.name.startsWith(prefix) || toolCall.title !== `Run ${toolCall.name}`) return false;
  return server.advertised.has(toolCall.name.slice(prefix.length));
}
