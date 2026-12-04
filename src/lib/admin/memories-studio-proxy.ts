const event = "neidyejosewedding";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const queryKeys = new Set(["slug", "status", "page", "preview", "review", "identity", "notice", "credential"]);
const responseHeaders = [
  "content-type", "content-range", "accept-ranges",
  "content-disposition", "content-security-policy", "x-frame-options",
  "x-content-type-options", "referrer-policy", "cross-origin-resource-policy",
];

type Options = {
  authenticate: () => Promise<string | null>;
  allowedOperators: string;
  credentialRecipients?: string;
  editionOrigin: string;
  coreOrigin: string;
  serviceSecret: string;
  editionVercelBypassSecret?: string;
  fetch: typeof fetch;
  audit: (record: Record<string, string | number>) => void;
};

function failure(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });
}

function origin(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.pathname === "/" && !url.username &&
      !url.password && !url.search && !url.hash ? url.origin : null;
  } catch {
    return null;
  }
}

async function readForm(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const result = new Uint8Array(4096);
  let length = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) return result.slice(0, length);
      if (length + item.value.length > result.length) {
        await reader.cancel();
        return null;
      }
      result.set(item.value, length);
      length += item.value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

export async function proxyMemoriesStudio(request: Request, options: Options): Promise<Response> {
  try {
    const operator = await options.authenticate();
    if (!operator) return failure(401);
    const allowed = options.allowedOperators.split(",").map((id) => id.trim());
    if (!uuid.test(operator) || !allowed.includes(operator)) return failure(403);

    const incoming = new URL(request.url);
    const keys = [...incoming.searchParams.keys()];
    if (incoming.search.length > 1024 || keys.some((key) => !queryKeys.has(key)) ||
        new Set(keys).size !== keys.length ||
        (incoming.searchParams.has("slug") && incoming.searchParams.get("slug") !== event)) return failure(400);

    const edition = origin(options.editionOrigin);
    const core = origin(options.coreOrigin);
    if (!edition || !core || !options.serviceSecret) return failure(503);
    const headers = new Headers({ Authorization: "Bearer " + options.serviceSecret, "Accept-Encoding": "identity" });
    const bypassSecret = options.editionVercelBypassSecret?.trim();
    const editionHostname = new URL(edition).hostname;
    const isVercelAppTarget =
      editionHostname.endsWith(".vercel.app") && !editionHostname.includes("haxrsignature.com");
    if (process.env.VERCEL_ENV?.trim().toLowerCase() === "preview" && bypassSecret && isVercelAppTarget) {
      headers.set("x-vercel-protection-bypass", bypassSecret);
    }
    const credential = incoming.searchParams.get("credential");
    if (credential !== null && (request.method !== "POST" || keys.length !== 2 || incoming.searchParams.get("slug") !== event
        || (!["issue", "reissue", "revoke"].includes(credential)))) return failure(400);
    let body: Uint8Array<ArrayBuffer> | string | undefined;
    let method = request.method;
    let credentialRecipient: string | undefined;
    if (request.method === "POST") {
      if (request.headers.get("origin") !== core) return failure(403);
      if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return failure(415);
      const form = await readForm(request);
      if (!form) return failure(413);
      body = form;
      headers.set("Content-Type", "application/x-www-form-urlencoded");
      if (credential) {
        const formData = new URLSearchParams(new TextDecoder().decode(form));
        const participantId = formData.get("participantId") ?? "";
        if (!uuid.test(participantId) || [...formData].length !== 1) return failure(400);
        const recipients = (options.credentialRecipients ?? "").split(",").map(entry => entry.trim().split(":"));
        const matches = recipients.filter(([id]) => id === participantId);
        const role = matches.length === 1 ? matches[0][1] : null;
        if (role !== "guest" && role !== "host") return failure(403);
        credentialRecipient = participantId;
        body = JSON.stringify({ participantId, role, ...(credential === "reissue" ? { replace: true } : {}) });
        method = credential === "revoke" ? "DELETE" : "POST";
        headers.set("Content-Type", "application/json");
      }
    } else if (request.method === "GET") {
      const range = request.headers.get("range");
      if (range) {
        if (!/^bytes=(\d{1,10}-\d{0,10}|-\d{1,10})$/.test(range)) return failure(416);
        headers.set("Range", range);
      }
    } else {
      return failure(405);
    }

    const target = new URL(credential ? "/api/memories/private/credentials" : "/api/memories/admin/studio", edition);
    if (!credential) {
      target.search = incoming.search;
      if (request.method === "GET" && !incoming.searchParams.has("preview") && options.credentialRecipients) {
        const sanitized = options.credentialRecipients
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => {
            const [id, role] = entry.split(":");
            return uuid.test(id ?? "") && (role === "guest" || role === "host");
          });
        if (sanitized.length > 0) headers.set("X-Haxr-Credential-Recipients", sanitized.join(","));
      }
    }
    const upstream = await options.fetch(target, {
      method, headers, body, redirect: "manual", cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
    });
    const out = new Headers({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff" });
    for (const name of responseHeaders) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }

    if (request.method === "POST") {
      if (credential && credentialRecipient) {
        options.audit({ scope: "core/memories/credential", operator, event, recipient: credentialRecipient,
          action: credential, status: upstream.status, at: new Date().toISOString() });
      } else {
        const decision = upstream.headers.get("x-haxr-moderation-decision-id");
        options.audit({ scope: "core/memories/moderation", operator, event,
          decision: decision && uuid.test(decision) ? decision : "", status: upstream.status,
          at: new Date().toISOString() });
      }
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get("location");
      await upstream.body?.cancel();
      if (credential || request.method !== "POST" || upstream.status !== 303 || !location ||
          !/^\?[a-z0-9_=&%-]+$/i.test(location)) return failure(502);
      return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "private, no-store" } });
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch {
    return failure(503);
  }
}
