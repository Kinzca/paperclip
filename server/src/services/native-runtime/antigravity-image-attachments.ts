import { constants } from "node:fs";
import { open, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { MAX_ATTACHMENT_BYTES } from "../../attachment-types.js";

export const antigravityImageAttachmentArguments = z.strictObject({
  filename: z.string().regex(/^[A-Za-z0-9_-]{1,120}_[0-9]+\.(?:jpe?g|png|webp)$/).optional(),
  sourceAttachmentId: z.uuid().optional(),
}).refine(({ filename, sourceAttachmentId }) => Boolean(filename) !== Boolean(sourceAttachmentId), {
  message: "Provide exactly one image filename or source attachment ID",
});

const imageExtensions = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;
const pendingAttachments = new Map<string, Promise<unknown>>();

async function readGeneratedImage(directory: string, sessionId: string, filename: string) {
  const session = path.join(await realpath(directory), sessionId);
  const transcript = path.join(session, ".system_generated", "logs", "transcript.jsonl");
  if (await realpath(transcript) !== transcript) throw new Error("Image session paths must not contain symlinks");
  const source = path.join(session, filename);
  const mime = filename.endsWith(".png") ? "image/png" : filename.endsWith(".webp") ? "image/webp" : "image/jpeg";
  const uri = pathToFileURL(source).href;
  const log = await readFile(transcript, "utf8");
  const recorded = log.split("\n").some(line => {
    if (!line.includes(filename) || !line.includes("Generated image is saved at ")) return false;
    try {
      const item = JSON.parse(line);
      return item.type === "GENERIC" && item.status === "DONE" &&
        item.content?.includes(`Generated image is saved at ${source}.`) &&
        item.media?.some((media: { uri: string; mime_type: string }) =>
          media.uri === uri && media.mime_type === mime);
    } catch {
      // A transcript can end with a record that is still being appended.
      return false;
    }
  });
  if (!recorded) throw new Error("The current Antigravity session has no successful generation for this filename");
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_ATTACHMENT_BYTES) throw new Error("Invalid image file size");
    return new Blob([Uint8Array.from(await file.readFile())], { type: mime });
  } finally {
    await file.close();
  }
}

/** Use the current JWT for both source access and the normal audited attachment upload. */
export async function attachAntigravityImage(options: {
  source: z.infer<typeof antigravityImageAttachmentArguments>;
  session: { directory: string; sessionId: string };
  apiUrl: string;
  token: string;
  companyId: string;
  issueId: string;
}) {
  const { source, session, token, companyId, issueId } = options;
  const origin = options.apiUrl.replace(/\/+$/, "").replace(/\/api$/, "");
  const api = async (resource: string, body?: FormData) => {
    const response = await fetch(`${origin}/api${resource}`, {
      method: body ? "POST" : "GET",
      body,
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Paperclip attachment request returned HTTP ${response.status}`);
    }
    return response;
  };
  const register = async () => {
    let filename: string;
    let image: Blob;
    if (source.filename) {
      filename = source.filename;
      image = await readGeneratedImage(session.directory, session.sessionId, filename);
    } else {
      const response = await api(`/attachments/${source.sourceAttachmentId}/content`);
      const mime = response.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
      const extension = Object.hasOwn(imageExtensions, mime) ? imageExtensions[mime as keyof typeof imageExtensions] : null;
      const length = Number(response.headers.get("content-length"));
      if (!extension || !Number.isSafeInteger(length) || length <= 0 || length > MAX_ATTACHMENT_BYTES) {
        await response.body?.cancel();
        throw new Error("Only JPEG, PNG, and WebP attachments within the upload limit can be reused");
      }
      filename = `image-${source.sourceAttachmentId}.${extension}`;
      image = await response.blob();
    }
    const attachments = await (await api(`/issues/${issueId}/attachments`)).json() as Array<{ originalFilename?: string }>;
    const existing = attachments.find(attachment => attachment.originalFilename === filename);
    if (existing) return existing;
    const form = new FormData();
    form.set("file", image, filename);
    return (await api(`/companies/${companyId}/issues/${issueId}/attachments`, form)).json();
  };
  const key = `${companyId}:${issueId}:${source.filename ?? source.sourceAttachmentId}`;
  const existing = pendingAttachments.get(key);
  if (existing) return existing;
  const pending = register();
  pendingAttachments.set(key, pending);
  try {
    return await pending;
  } finally {
    pendingAttachments.delete(key);
  }
}
