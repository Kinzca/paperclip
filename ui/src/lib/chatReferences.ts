import { isUuidLike } from "@paperclipai/shared";
import { uiText } from "@/i18n/ui";
import { applyCompanyPrefix } from "./company-routes";

export const CHAT_REFERENCE_TYPE = "application/x-paperclip-chat-ref";

export interface ChatReference {
  threadId: string;
  title: string;
  identifier: string | null;
  agentRef: string;
  href: string;
}

export function chatReferenceHref(agentRef: string, threadId: string, companyPrefix?: string) {
  return applyCompanyPrefix(`/chats/${encodeURIComponent(agentRef)}/${threadId}`, companyPrefix);
}

export function readChatReference(data: string, companyPrefix?: string): ChatReference | null {
  try {
    const ref: Partial<ChatReference> | null = JSON.parse(data);
    if (!ref || typeof ref.threadId !== "string" || !isUuidLike(ref.threadId)
      || typeof ref.title !== "string" || !ref.title.trim() || ref.title.length > 500
      || typeof ref.agentRef !== "string" || !ref.agentRef || ref.agentRef.length > 500
      || ref.agentRef === "." || ref.agentRef === ".."
      || (ref.identifier !== null && (typeof ref.identifier !== "string" || ref.identifier.length > 100))) return null;
    const href = chatReferenceHref(ref.agentRef, ref.threadId, companyPrefix);
    if (ref.href !== href) return null;
    return { threadId: ref.threadId, title: ref.title, identifier: ref.identifier, agentRef: ref.agentRef, href };
  } catch {
    return null;
  }
}

function markdownText(text: string) {
  return text.replace(/\s+/g, " ").trim().replace(/[\\`*_{}\[\]<>|&!~]/g, "\\$&");
}

export function formatChatReference(ref: ChatReference, snippet?: string) {
  const summary = snippet?.replace(/\s+/g, " ").trim().slice(0, 160);
  return [
    `> **${uiText("Referenced chat")}** · [${markdownText(ref.title)}](<${ref.href}>)`,
    `> ${ref.identifier ? `${markdownText(ref.identifier)} · ` : ""}\`${ref.threadId}\``,
    ...(summary ? [`> ${uiText("Chat excerpt")} · ${markdownText(summary)}`] : []),
  ].join("\n");
}
