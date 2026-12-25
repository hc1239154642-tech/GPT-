const ERROR_CODE_PATTERN = /(?:^|\b)(CLI_NOT_FOUND|ECONNREFUSED|ETIMEDOUT|EACCES|EPERM|ECONNRESET|CDP evaluation timed out)(?:\b|$)/i;

export function sanitizedErrorCode(error) {
  const message = error instanceof Error ? error.message : String(error || "unknown");
  const code = message.match(ERROR_CODE_PATTERN)?.[1];
  return code ? code.toUpperCase().replaceAll(" ", "_") : "OBSERVATION_FAILED";
}

export function safeErrorSummary(error) {
  const name = String(error?.name || "Error").replace(/[^a-z\d_-]/gi, "").slice(0, 40) || "Error";
  const message = String(error instanceof Error ? error.message : error || "unknown")
    .split(/[\r\n]/, 1)[0]
    .replace(/(?:https?|wss?|app):\/\/[^\s"'\x60]+/gi, "[endpoint]")
    .replace(/\b[A-Z]:\\[^\s"'\x60]+/gi, "[path]")
    .replace(/(?:^|\s)\\\\[^\\\s]+\\[^\s"'\x60]+/g, " [path]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "[id]")
    .replace(/\b[0-9a-f]{24,}\b/gi, "[id]")
    .replace(/["'\x60][^"'\x60]{96,}["'\x60]/g, "[text]")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 240);
  return `${name}: ${message || "No safe error detail"}`;
}

export function createCdpEvaluationError(details) {
  const exception = details?.exception && typeof details.exception === "object" ? details.exception : {};
  const description = typeof exception.description === "string" ? exception.description.split(/[\r\n]/, 1)[0] : "";
  const className = typeof exception.className === "string" ? exception.className : "";
  const text = typeof details?.text === "string" ? details.text : "";
  const normalizedDescription = className ? description.replace(new RegExp(`^${className.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\const detail = description || (className && text ? `${className}: ${text}` : className || text || "Renderer evaluation failed");")}:\\\\s*`), "") : description;
  const detail = normalizedDescription || (className && text ? `${className}: ${text}` : className || text || "Renderer evaluation failed");
  const line = Number.isInteger(details?.lineNumber) ? details.lineNumber + 1 : null;
  const column = Number.isInteger(details?.columnNumber) ? details.columnNumber + 1 : null;
  const location = line === null ? "" : ` (line ${line}${column === null ? "" : `, column ${column}`})`;
  const error = new Error(`${detail}${location}`);
  error.name = className && /^[A-Za-z_$][\w$]*Error$/.test(className) ? className : "RendererEvaluationError";
  error.code = "RENDERER_EVALUATION_EXCEPTION";
  error.cdpExceptionText = text || null;
  error.cdpLineNumber = line;
  error.cdpColumnNumber = column;
  return error;
}
