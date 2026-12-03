const event = "neidyejosewedding";
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const queryKeys = new Set(["slug", "status", "page", "preview", "review", "identity", "notice"]);
const responseHeaders = [
  "content-type", "content-range", "accept-ranges",
  "content-disposition", "content-security-policy", "x-frame-options",
  "x-content-type-options", "referrer-policy", "cross-origin-resource-policy",
];

type Options = {
  authenticate: () => Promise<string | null>;
  allowedOperators: string;
  editionOrigin: string;
  coreOrigin: string;
  serviceSecret: string;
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
    let body: Uint8Array<ArrayBuffer> | undefined;
    if (request.method === "POST") {
      if (request.headers.get("origin") !== core) return failure(403);
      if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return failure(415);
      const form = await readForm(request);
      if (!form) return failure(413);
      body = form;
      headers.set("Content-Type", "application/x-www-form-urlencoded");
    } else if (request.method === "GET") {
      const range = request.headers.get("range");
      if (range) {
        if (!/^bytes=(\d{1,10}-\d{0,10}|-\d{1,10})$/.test(range)) return failure(416);
        headers.set("Range", range);
      }
    } else {
      return failure(405);
    }

    const target = new URL("/api/memories/admin/studio", edition);
    target.search = incoming.search;
    const upstream = await options.fetch(target, {
      method: request.method, headers, body, redirect: "manual", cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
    });
    const out = new Headers({ "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "X-Content-Type-Options": "nosniff" });
    for (const name of responseHeaders) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }

    if (request.method === "POST") {
      const decision = upstream.headers.get("x-haxr-moderation-decision-id");
      options.audit({ scope: "core/memories/moderation", operator, event,
        decision: decision && uuid.test(decision) ? decision : "", status: upstream.status,
        at: new Date().toISOString() });
    }
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get("location");
      await upstream.body?.cancel();
      if (request.method !== "POST" || upstream.status !== 303 || !location ||
          !/^\?[a-z0-9_=&%-]+$/i.test(location)) return failure(502);
      return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "private, no-store" } });
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch {
    return failure(503);
  }
}
