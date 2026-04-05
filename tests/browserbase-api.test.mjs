import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { startBrowserService } from "./helpers/browser-service.mjs";

test("browserbase-compatible session and context endpoints are exposed", async () => {
  const port = 8878;
  const apiKey = "bb-local-key";
  const { ready, dataDir, stop } = startBrowserService(port, apiKey, {
    runtime: "mock",
    headless: undefined,
    startTimeoutMs: 3000
  });

  try {
    await ready;

    const base = `http://127.0.0.1:${port}`;
    const headers = { "x-bb-api-key": apiKey, "content-type": "application/json" };

    const unauthorizedRes = await fetch(`${base}/v1/sessions`, { method: "GET" });
    assert.equal(unauthorizedRes.status, 401);

    const createdContextRes = await fetch(`${base}/v1/contexts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: "proj-123" })
    });
    assert.equal(createdContextRes.status, 201);
    const createdContext = await createdContextRes.json();
    assert.ok(createdContext.id);
    assert.ok(createdContext.uploadUrl.includes(`/v1/contexts/${createdContext.id}/upload`));
    assert.ok(createdContext.uploadUrl.includes("token="));

    const zip = new JSZip();
    zip.file("Default/Preferences", '{"liulanqi":"context"}');
    const zipPayload = await zip.generateAsync({ type: "uint8array" });
    const uploadRes = await fetch(createdContext.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "application/zip" },
      body: zipPayload
    });
    assert.equal(uploadRes.status, 204);
    const extracted = await readFile(join(dataDir, "contexts", createdContext.id, "profile", "Default", "Preferences"), "utf8");
    assert.match(extracted, /liulanqi/);

    const updatedContextRes = await fetch(`${base}/v1/contexts/${createdContext.id}`, {
      method: "POST",
      headers
    });
    assert.equal(updatedContextRes.status, 200);
    const updatedContext = await updatedContextRes.json();
    assert.ok(updatedContext.uploadUrl.includes("token="));

    const getContextRes = await fetch(`${base}/v1/contexts/${createdContext.id}`, { headers });
    assert.equal(getContextRes.status, 200);
    const context = await getContextRes.json();
    assert.equal(context.projectId, "proj-123");

    const listContextsRes = await fetch(`${base}/v1/contexts`, { headers });
    assert.equal(listContextsRes.status, 200);
    const contexts = await listContextsRes.json();
    assert.equal(contexts.length, 1);

    const createdSessionRes = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        projectId: "proj-123",
        keepAlive: true,
        region: "us-west-2",
        userMetadata: { env: "test", feature: { name: "browserbase-like" } },
        browserSettings: {
          timeout: 90,
          context: {
            id: createdContext.id,
            persist: true
          }
        }
      })
    });
    assert.equal(createdSessionRes.status, 201);
    const session = await createdSessionRes.json();
    assert.equal(session.projectId, "proj-123");
    assert.equal(session.status, "RUNNING");
    assert.equal(session.contextId, createdContext.id);
    assert.ok(session.connectUrl.startsWith(`ws://127.0.0.1:${port}/v1/sessions/`));
    assert.equal(session.seleniumRemoteUrl, `${base}/v1/sessions/${session.id}/webdriver`);
    assert.ok(session.signingKey);

    const connectProbeRes = await fetch(`${base}/v1/sessions/${session.id}/connect`, { headers });
    assert.equal(connectProbeRes.status, 426);

    const getSessionRes = await fetch(`${base}/v1/sessions/${session.id}`, { headers });
    assert.equal(getSessionRes.status, 200);
    const fetchedSession = await getSessionRes.json();
    assert.equal(fetchedSession.id, session.id);

    const debugRes = await fetch(`${base}/v1/sessions/${session.id}/debug`, { headers });
    assert.equal(debugRes.status, 200);
    const debug = await debugRes.json();
    assert.ok(debug.wsUrl);
    assert.ok(debug.pages.length >= 1);

    const liveUrlsRes = await fetch(`${base}/v1/sessions/${session.id}/live_urls`, { headers });
    assert.equal(liveUrlsRes.status, 200);

    const livePageRes = await fetch(debug.pages[0].debuggerUrl, { headers: { "x-bb-api-key": apiKey } });
    assert.equal(livePageRes.status, 200);
    assert.match(await livePageRes.text(), /<img id="shot"/);

    const screenshotRes = await fetch(`${base}/v1/sessions/${session.id}/debug/pages/${debug.pages[0].id}/screenshot`, { headers });
    assert.equal(screenshotRes.status, 200);
    const screenshot = Buffer.from(await screenshotRes.arrayBuffer());
    assert.ok(screenshot.length > 20);

    const logsRes = await fetch(`${base}/v1/sessions/${session.id}/logs`, { headers });
    assert.equal(logsRes.status, 200);
    const logs = await logsRes.json();
    assert.ok(Array.isArray(logs));
    if (logs.length > 0) {
      assert.equal(logs[0]?.sessionId, session.id);
      assert.equal(typeof logs[0]?.timestamp, "number");
    }

    const recordingRes = await fetch(`${base}/v1/sessions/${session.id}/recording`, { headers });
    assert.equal(recordingRes.status, 200);
    const recording = await recordingRes.json();
    assert.ok(recording.length >= 1);
    assert.equal(recording[0]?.sessionId, session.id);

    const uploadForm = new FormData();
    uploadForm.set("file", new Blob(["hello browserbase"]), "note.txt");
    const sessionUploadRes = await fetch(`${base}/v1/sessions/${session.id}/uploads`, {
      method: "POST",
      headers: { "x-bb-api-key": apiKey },
      body: uploadForm
    });
    assert.equal(sessionUploadRes.status, 201);
    const uploaded = await sessionUploadRes.json();
    assert.match(uploaded.message, /uploaded note\.txt/);

    const downloadsRes = await fetch(`${base}/v1/sessions/${session.id}/downloads`, { headers });
    assert.equal(downloadsRes.status, 200);
    const downloadsZip = Buffer.from(await downloadsRes.arrayBuffer());
    assert.ok(downloadsZip.length > 20);

    const query = encodeURIComponent("user_metadata['feature']['name']:'browserbase-like'");
    const listSessionsRes = await fetch(`${base}/v1/sessions?status=RUNNING&projectId=proj-123&q=${query}`, { headers });
    assert.equal(listSessionsRes.status, 200);
    const sessions = await listSessionsRes.json();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, session.id);
    assert.equal("connectUrl" in sessions[0], false);
    assert.equal("signingKey" in sessions[0], false);

    const releaseRes = await fetch(`${base}/v1/sessions/${session.id}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ status: "REQUEST_RELEASE" })
    });
    assert.equal(releaseRes.status, 200);
    const releasedSession = await releaseRes.json();
    assert.equal(releasedSession.status, "COMPLETED");
    assert.equal("connectUrl" in releasedSession, false);
    assert.equal("signingKey" in releasedSession, false);

    const invalidTimeoutRes = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ timeout: 30 })
    });
    assert.equal(invalidTimeoutRes.status, 400);

    const invalidRegionRes = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ region: "moon-1" })
    });
    assert.equal(invalidRegionRes.status, 400);

    const disabledSessionRes = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        projectId: "proj-123",
        browserSettings: {
          timeout: 90,
          logSession: false,
          recordSession: false,
          viewport: {
            width: 1024,
            height: 768
          }
        }
      })
    });
    assert.equal(disabledSessionRes.status, 201);
    const disabledSession = await disabledSessionRes.json();
    const disabledLogsRes = await fetch(`${base}/v1/sessions/${disabledSession.id}/logs`, { headers });
    assert.equal(disabledLogsRes.status, 200);
    assert.deepEqual(await disabledLogsRes.json(), []);
    const disabledRecordingRes = await fetch(`${base}/v1/sessions/${disabledSession.id}/recording`, { headers });
    assert.equal(disabledRecordingRes.status, 200);
    assert.deepEqual(await disabledRecordingRes.json(), []);
    await fetch(`${base}/v1/sessions/${disabledSession.id}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ status: "REQUEST_RELEASE" })
    });

    const deleteContextRes = await fetch(`${base}/v1/contexts/${createdContext.id}`, {
      method: "DELETE",
      headers
    });
    assert.equal(deleteContextRes.status, 204);
  } finally {
    await stop();
  }
});
