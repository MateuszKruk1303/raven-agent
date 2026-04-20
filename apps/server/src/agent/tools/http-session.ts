import type { BuiltinTool } from "./types";

/**
 * Per-agent cookie storage: Map<"agentSessionId:httpSessionId", Map<cookieName, cookieValue>>
 * Lives in process memory — cleared on server restart, which is fine for task-scoped sessions.
 */
const cookieStore = new Map<string, Map<string, string>>();

function storeKey(agentSessionId: string, httpSessionId: string): string {
  return `${agentSessionId}:${httpSessionId}`;
}

function getJar(
  agentSessionId: string,
  httpSessionId: string,
): Map<string, string> {
  const key = storeKey(agentSessionId, httpSessionId);
  let jar = cookieStore.get(key);
  if (!jar) {
    jar = new Map();
    cookieStore.set(key, jar);
  }
  return jar;
}

function parseSetCookie(
  header: string,
): { name: string; value: string } | null {
  const nameValue = header.split(";")[0] ?? "";
  const eqIdx = nameValue.indexOf("=");
  if (eqIdx === -1) return null;
  return {
    name: nameValue.slice(0, eqIdx).trim(),
    value: nameValue.slice(eqIdx + 1).trim(),
  };
}

function serializeCookies(jar: Map<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function collectSetCookies(headers: Headers): string[] {
  if (
    typeof (headers as { getSetCookie?: () => string[] }).getSetCookie ===
    "function"
  ) {
    return (headers as { getSetCookie: () => string[] }).getSetCookie();
  }
  const raw = headers.get("set-cookie");
  return raw ? [raw] : [];
}

/**
 * Strip noise from HTML before sending to the agent:
 * - removes <style>...</style> blocks (CSS is never useful)
 * - removes <script>...</script> blocks
 * - removes HTML comments
 * - collapses excessive blank lines
 * Preserves all tags including href/src attributes so IDs remain findable.
 */
function stripHtmlNoise(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const httpSessionTool: BuiltinTool = {
  id: "http_session",
  displayName: "HTTP Session",
  description:
    "Stateful HTTP requests with automatic cookie management. " +
    "Use a named session_id to persist cookies (login state) across multiple requests.",
  category: "network",
  definition: {
    type: "function",
    function: {
      name: "http_session",
      description:
        "Make an HTTP request that automatically stores and sends cookies, maintaining login state across calls. " +
        "All requests sharing the same session_id reuse the same cookie jar. " +
        "Typical flow: POST login form → cookies saved automatically → GET authenticated pages using same session_id.",
      parameters: {
        type: "object",
        properties: {
          session_id: {
            type: "string",
            description:
              'Identifier for this HTTP session, e.g. "oko", "panel". ' +
              "Cookies are shared across all calls with the same session_id.",
          },
          url: { type: "string", description: "The URL to request" },
          method: {
            type: "string",
            enum: ["GET", "POST", "PUT", "DELETE", "PATCH"],
            description: "HTTP method (default: GET)",
          },
          headers: {
            type: "object",
            description: "Additional HTTP headers as key-value pairs",
          },
          body: {
            type: "string",
            description:
              "Request body for POST/PUT/PATCH. " +
              "For form submissions use URL-encoded format: 'field1=value1&field2=value2'. " +
              "For JSON set Content-Type: application/json in headers.",
          },
          clear_cookies: {
            type: "boolean",
            description:
              "Clear all stored cookies for this session_id before making the request (default: false)",
          },
        },
        required: ["session_id", "url"],
      },
    },
  },
  handler: async (args, context) => {
    const sessionId = args.session_id as string;
    const url = args.url as string;
    const method = (args.method as string | undefined) ?? "GET";
    const extraHeaders =
      (args.headers as Record<string, string> | undefined) ?? {};
    const body = args.body as string | undefined;
    const clearCookies = (args.clear_cookies as boolean | undefined) ?? false;

    const jar = getJar(context.sessionId, sessionId);
    if (clearCookies) jar.clear();

    // Manual redirect following so Set-Cookie headers on intermediate responses (e.g. 302 after login) are captured.
    let currentUrl = url;
    let currentMethod = method;
    let currentBody: string | undefined = body;
    let finalResponse: Response | null = null;
    const MAX_REDIRECTS = 10;

    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const cookieHeader = jar.size > 0 ? serializeCookies(jar) : undefined;
      const requestHeaders: Record<string, string> = {
        "User-Agent": "raven-agent/1.0",
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        ...extraHeaders,
      };

      const resp = await fetch(currentUrl, {
        method: currentMethod,
        headers: requestHeaders,
        body: currentBody ?? undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
      });

      // Capture cookies from every response, including intermediate redirects
      for (const header of collectSetCookies(resp.headers)) {
        const parsed = parseSetCookie(header);
        if (parsed) jar.set(parsed.name, parsed.value);
      }

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get("location");
        if (!location || i === MAX_REDIRECTS) {
          finalResponse = resp;
          break;
        }
        currentUrl = new URL(location, currentUrl).toString();
        // POST-redirect-GET: switch to GET for 301/302/303
        if (resp.status === 301 || resp.status === 302 || resp.status === 303) {
          currentMethod = "GET";
          currentBody = undefined;
          // Don't forward Content-Type on GET redirect
          delete extraHeaders["Content-Type"];
          delete extraHeaders["content-type"];
        }
        continue;
      }

      finalResponse = resp;
      break;
    }

    if (!finalResponse) throw new Error("Too many redirects");

    const raw = await finalResponse.text();
    const contentType = finalResponse.headers.get("content-type") ?? "";
    const isHtml =
      contentType.includes("text/html") ||
      raw.trimStart().startsWith("<!") ||
      raw.trimStart().startsWith("<html");

    const text = isHtml ? stripHtmlNoise(raw) : raw;
    const preview =
      text.length > 18000 ? text.slice(0, 18000) + "\n...[truncated]" : text;

    const cookieSummary =
      jar.size > 0
        ? `Cookies stored (${jar.size}): ${[...jar.keys()].join(", ")}`
        : "No cookies stored";

    return [
      `Status: ${finalResponse.status} ${finalResponse.statusText}`,
      `Session: ${sessionId} | ${cookieSummary}`,
      `Final URL: ${currentUrl}`,
      "",
      preview,
    ].join("\n");
  },
};

export default httpSessionTool;

