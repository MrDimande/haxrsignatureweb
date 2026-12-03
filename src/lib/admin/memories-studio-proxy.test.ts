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
