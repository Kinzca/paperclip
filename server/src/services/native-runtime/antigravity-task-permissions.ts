import { randomBytes } from "node:crypto";

export const ANTIGRAVITY_TASK_MCP_CONNECTION = "paperclip-antigravity-task";

export function allowsAntigravityTaskTools(permissionMode: unknown): boolean {
  return permissionMode === "approve-all" || permissionMode === undefined || permissionMode === "approve-reads" ||
    permissionMode === "approve-paperclip" || permissionMode === "approve-workspace";
}

type ImageSession = { directory: string; sessionId?: string };
const activeTaskServers = new Map<string, {
  name: string;
  advertised: ReadonlySet<string>;
  images?: ImageSession;
}>();

export function openAntigravityTaskServer(runId: string, imageDirectory?: string) {
  const images: ImageSession | undefined = imageDirectory ? { directory: imageDirectory } : undefined;
  const server = { name: `paperclip_task_${randomBytes(9).toString("hex")}`, advertised: new Set<string>(), images };
  activeTaskServers.set(runId, server);
  return {
    name: server.name,
    observeSession(chunk: string) {
      if (!images || images.sessionId || !chunk.startsWith('{"type":"acpx.session",')) return;
      const event = JSON.parse(chunk);
      if (event.agent === "antigravity" && typeof event.acpSessionId === "string" &&
          /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(event.acpSessionId)) {
        images.sessionId = event.acpSessionId;
      }
    },
    close() {
      if (activeTaskServers.get(runId) === server) activeTaskServers.delete(runId);
    },
  };
}

export function antigravityImageSession(runId: string) {
  return activeTaskServers.get(runId)?.images;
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
