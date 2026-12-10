export const prefix = "/api/v1/mobile";
export const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const statuses = {answered:"有资料依据", no_answer:"资料不足", out_of_scope:"超出导览范围"};

export class ApiError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export function questionPayload(text, pointId) {
  const message = text.trim();
  if (!message || message.length > 500) throw new ApiError("问题需要 1–500 字。");
  if (pointId && !idPattern.test(pointId)) throw new ApiError("点位编号无效。");
  return pointId ? {message, point_id: pointId} : {message};
}

export function parseReply(data) {
  if (!data || !Object.hasOwn(statuses, data.status) || typeof data.reply !== "string" ||
      !data.reply.trim() || !Array.isArray(data.sources)) throw new ApiError("回答格式不符合接口契约。");
  if (data.status === "answered" && (!data.sources.length || data.sources.some(
    s => !s || !idPattern.test(s.document_id ?? "") || typeof s.title !== "string" ||
      !s.title.trim() || typeof s.excerpt !== "string" || !s.excerpt.trim()
  ))) throw new ApiError("后端未附有效的来源，不能展示为有依据的答复。");
  if (data.status !== "answered" && data.sources.length) throw new ApiError("拒答响应不应附引用。");
  return data;
}

export function sourceLink(raw) {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = new URL(raw);
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password
      ? parsed.href : null;
  } catch { return null; }
}

export async function request(path, {body, audio = false, signal} = {}) {
  const deadline = AbortSignal.timeout(21000);
  let response;
  try {
    response = await fetch(path, {
      method: body === undefined ? "GET" : "POST",
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
      headers: body === undefined || body instanceof FormData ? {} : {"Content-Type":"application/json"},
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      credentials: "omit",
    });
    const mime = response.headers.get("content-type")?.split(";")[0];
    if (!response.ok) {
      const err = mime === "application/json" ? await response.json().catch(() => null) : null;
      throw new ApiError(err?.message || `服务请求失败（HTTP ${response.status}）。`, err?.code);
    }
    if (audio) {
      if (!["audio/wav", "audio/x-wav"].includes(mime)) throw new ApiError("后端没有返回 WAV 音频。");
      const blob = await response.blob();
      const header = new TextDecoder().decode(await blob.slice(0, 12).arrayBuffer());
      if (header.slice(0, 4) !== "RIFF" || header.slice(8) !== "WAVE" || blob.size <= 44)
        throw new ApiError("后端返回的 WAV 无效。");
      return blob;
    }
    if (mime !== "application/json") throw new ApiError("后端没有返回预期的 JSON。");
    return await response.json();
  } catch (e) {
    if (signal?.aborted || e instanceof ApiError) throw e;
    throw new ApiError(deadline.aborted ? "等待服务超时，请重试。" : "请求失败，检查本地服务或重试。");
  }
}
