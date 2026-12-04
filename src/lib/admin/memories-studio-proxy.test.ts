import assert from "node:assert/strict";
import { test } from "node:test";
import { proxyMemoriesStudio } from "./memories-studio-proxy";

const id = "00000000-0000-4000-8000-000000000001";
const url = "https://core.example/admin/memories";
const base = {
  authenticate: async () => id,
  allowedOperators: id,
  editionOrigin: "https://edition.example",
  coreOrigin: "https://core.example",
  serviceSecret: "synthetic-service-value",
  fetch: (async () => { throw Error("unexpected IO"); }) as typeof fetch,
  audit: () => {},
};

test("blocks missing sessions, unlisted operators and cross-event requests before upstream", async () => {
  assert.equal((await proxyMemoriesStudio(new Request(url), { ...base, authenticate: async () => null })).status, 401);
  assert.equal((await proxyMemoriesStudio(new Request(url), { ...base, allowedOperators: "" })).status, 403);
  assert.equal((await proxyMemoriesStudio(new Request(url + "?slug=another-event"), base)).status, 400);
});

test("sends only the service credential and requested range, preserving private streaming", async () => {
  const request = new Request(url + "?preview=" + id, { headers: { Cookie: "admin=synthetic", Range: "bytes=0-99" } });
  const response = await proxyMemoriesStudio(request, {
    ...base, fetch: async (target, init) => {
      assert.equal(new URL(String(target)).pathname, "/api/memories/admin/studio");
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), "Bearer " + base.serviceSecret);
      assert.equal(headers.get("cookie"), null);
      assert.equal(headers.get("range"), "bytes=0-99");
      return new Response("data", { status: 206, headers: { "Content-Range": "bytes 0-3/4", "Cache-Control": "public", "Set-Cookie": "unexpected=1" } });
    },
  });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(await response.text(), "data");
});

test("requires same-origin POST and audits only the internal decision identifier", async () => {
  const create = (origin: string, body: string) => new Request(url, { method: "POST", headers: {
    Origin: origin, "Content-Type": "application/x-www-form-urlencoded"
  }, body });
  assert.equal((await proxyMemoriesStudio(create("https://other.example", "x=1"), base)).status, 403);
  assert.equal((await proxyMemoriesStudio(create(base.coreOrigin, "a".repeat(4097)), base)).status, 413);
  let audit: unknown;
  const response = await proxyMemoriesStudio(create(base.coreOrigin, "action=approve"), {
    ...base, audit: (record) => { audit = record; },
    fetch: async () => new Response(null, { status: 303, headers: { Location: "?notice=approve", "X-HAXR-Moderation-Decision-Id": id } }),
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("x-haxr-moderation-decision-id"), null);
  assert.equal(response.headers.get("location"), "?notice=approve");
  assert.ok(JSON.stringify(audit).includes(id));
  assert.ok(!JSON.stringify(audit).includes(base.serviceSecret));
});

test("routes credential actions only for a configured recipient and audits without token values", async () => {
  const recipient = "00000000-0000-4000-8000-000000000099";
  const action = (operation: string, participantId: string, slug = "neidyejosewedding") =>
    new Request(url + "?slug=" + slug + "&credential=" + operation, {
      method: "POST",
      headers: { Origin: base.coreOrigin, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ participantId }),
    });

  assert.equal((await proxyMemoriesStudio(action("issue", recipient), base)).status, 403);
  assert.equal((await proxyMemoriesStudio(action("issue", recipient, "another"), base)).status, 400);
  const records: unknown[] = [];
  for (const [operation, method, status] of [["issue", "POST", 201], ["reissue", "POST", 201], ["revoke", "DELETE", 200]] as const) {
    const res = await proxyMemoriesStudio(action(operation, recipient), {
      ...base,
      credentialRecipients: recipient + ":guest",
      audit: record => records.push(record),
      fetch: async (target, init) => {
        assert.equal(String(target), "https://edition.example/api/memories/private/credentials");
        assert.equal(init?.method, method);
        assert.deepEqual(JSON.parse(String(init?.body)), { participantId: recipient, role: "guest", ...(operation === "reissue" ? { replace: true } : {}) });
        return Response.json({ success: true, token: "synthetic-token" }, { status });
      },
    });
    assert.equal(res.status, status);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  }
  assert.equal(records.length, 3);
  assert.equal(JSON.stringify(records).includes("synthetic-token"), false);
  assert.ok(JSON.stringify(records).includes(recipient));
});

test("forwards sanitized credential recipient directory only on non-preview GET requests", async () => {
  const recipient = "00000000-0000-4000-8000-000000000077";
  const hostRecipient = "00000000-0000-4000-8000-000000000088";
  const res = await proxyMemoriesStudio(new Request(url + "?slug=neidyejosewedding"), {
    ...base,
    credentialRecipients: `${recipient}:guest, invalid:guest, ${hostRecipient}:host, ${recipient}:operator`,
    fetch: async (_target, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("x-haxr-credential-recipients"), `${recipient}:guest,${hostRecipient}:host`);
      return new Response("<html></html>", { status: 200 });
    },
  });
  assert.equal(res.status, 200);
});

test("attaches Vercel protection bypass header only in Preview targeting *.vercel.app origins", async (t) => {
  const prevEnv = process.env.VERCEL_ENV;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevEnv;
  });

  process.env.VERCEL_ENV = "preview";
  let seenBypass: string | null = null;
  const previewRes = await proxyMemoriesStudio(new Request(url + "?slug=neidyejosewedding"), {
    ...base,
    editionOrigin: "https://projecto-haxrsignature-edition-git-feat.vercel.app",
    editionVercelBypassSecret: "synthetic-bypass",
    fetch: async (_target, init) => {
      seenBypass = new Headers(init?.headers).get("x-vercel-protection-bypass");
      return new Response("<html></html>", { status: 200 });
    },
  });
  assert.equal(previewRes.status, 200);
  assert.equal(seenBypass, "synthetic-bypass");

  process.env.VERCEL_ENV = "production";
  seenBypass = null;
  await proxyMemoriesStudio(new Request(url + "?slug=neidyejosewedding"), {
    ...base,
    editionOrigin: "https://edition.haxrsignature.com",
    editionVercelBypassSecret: "synthetic-bypass",
    fetch: async (_target, init) => {
      seenBypass = new Headers(init?.headers).get("x-vercel-protection-bypass");
      return new Response("<html></html>", { status: 200 });
    },
  });
  assert.equal(seenBypass, null);
});
