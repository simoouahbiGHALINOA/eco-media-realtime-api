import test from "node:test";
import assert from "node:assert/strict";
import { createMediaServer } from "../dist/server.js";

async function withServer(run) {
  const server = createMediaServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}

test("releases require domain fields and telemetry reports audience counts", async () => {
  await withServer(async (base) => {
    const invalid = await fetch(`${base}/releases`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "r1", status: "live" }) });
    assert.equal(invalid.status, 400);
    const created = await fetch(`${base}/releases`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "r1", title: "Premiere", status: "published", channel: "web" }) });
    assert.equal(created.status, 201);
    const telemetry = await fetch(`${base}/telemetry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ events: [
      { id: "e1", releaseId: "r1", kind: "play" }, { id: "e2", releaseId: "r1", kind: "completion" }
    ] }) });
    assert.equal(telemetry.status, 202);
    const audience = await fetch(`${base}/audience?releaseId=r1`);
    assert.deepEqual(await audience.json(), { audience: [{ releaseId: "r1", impressions: 0, plays: 1, completions: 1, reactions: 0 }] });
  });
});

test("telemetry batches and query limits are bounded", async () => {
  await withServer(async (base) => {
    const release = await fetch(`${base}/releases`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: "r1", title: "A", status: "draft", channel: "web" }) });
    assert.equal(release.status, 201);
    const tooMany = await fetch(`${base}/telemetry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ events: Array.from({ length: 101 }, (_, index) => ({ id: `e${index}`, releaseId: "r1", kind: "play" })) }) });
    assert.equal(tooMany.status, 400);
    const badLimit = await fetch(`${base}/telemetry?limit=101`);
    assert.equal(badLimit.status, 400);
    const unknownRelease = await fetch(`${base}/telemetry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ events: [{ id: "e1", releaseId: "missing", kind: "play" }] }) });
    assert.equal(unknownRelease.status, 400);
  });
});
