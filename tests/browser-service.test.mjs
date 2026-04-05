import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { connect } from "node:net";

function startBrowserService(port, token) {
  const child = spawn("node", ["apps/browser-service/dist/index.js"], {
    env: {
      ...process.env,
      BROWSER_SERVICE_RUNTIME: "mock",
      BROWSER_SERVICE_PORT: String(port),
      BROWSER_SERVICE_ACCESS_TOKEN: token,
      BROWSER_MAX_SESSIONS: "2",
      BROWSER_SESSION_TTL_MS: "10000",
      BROWSER_CDP_MAX_MESSAGES: "2"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("browser service start timeout")), 3000);
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      if (text.includes("browser service started")) {
        clearTimeout(timeout);
        resolve(undefined);
      }
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      if (text.trim()) {
        clearTimeout(timeout);
        reject(new Error(text));
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`browser service exited: ${code}`));
    });
  });

  return { child, ready };
}

function doWebSocketUpgrade({ port, path, token }) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
          "Host: 127.0.0.1\r\n" +
          "Connection: Upgrade\r\n" +
          "Upgrade: websocket\r\n" +
          `Authorization: Bearer ${token}\r\n` +
          "Sec-WebSocket-Key: dGVzdA==\r\n" +
          "Sec-WebSocket-Version: 13\r\n" +
          "\r\n"
      );
    });

    socket.on("data", (chunk) => {
      resolve(String(chunk));
      socket.end();
    });
    socket.on("error", reject);
  });
}

test("browser-service exposes self-hosted session endpoints", async () => {
  const port = 8877;
  const token = "service-token";
  const { child, ready } = startBrowserService(port, token);

  try {
    await ready;

    const base = `http://127.0.0.1:${port}`;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const healthRes = await fetch(`${base}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), {
      ok: true,
      service: "browser-service",
      runtime: "mock"
    });

    const createdRes = await fetch(`${base}/sessions`, { method: "POST", headers });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.ok(created.id);

    const navRes = await fetch(`${base}/sessions/${created.id}/navigate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://example.com" })
    });
    assert.equal(navRes.status, 200);

    const extractRes = await fetch(`${base}/sessions/${created.id}/extract`, {
      method: "POST",
      headers,
      body: JSON.stringify({ instruction: "title" })
    });
    assert.equal(extractRes.status, 200);

    const snapshotRes = await fetch(`${base}/sessions/${created.id}/snapshot`, { headers });
    assert.equal(snapshotRes.status, 200);
    const snapshot = await snapshotRes.json();
    assert.equal(snapshot.url, "https://example.com");

    const screenshotRes = await fetch(`${base}/sessions/${created.id}/screenshot?fullPage=1`, { headers });
    assert.equal(screenshotRes.status, 200);
    const screenshot = Buffer.from(await screenshotRes.arrayBuffer());
    assert.ok(screenshot.length > 20);

    const clickRes = await fetch(`${base}/sessions/${created.id}/click`, {
      method: "POST",
      headers,
      body: JSON.stringify({ selector: "a" })
    });
    assert.equal(clickRes.status, 200);

    const typeNavRes = await fetch(`${base}/sessions/${created.id}/navigate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ url: "https://webdriver.local.test/interaction" })
    });
    assert.equal(typeNavRes.status, 200);

    const typeRes = await fetch(`${base}/sessions/${created.id}/type`, {
      method: "POST",
      headers,
      body: JSON.stringify({ selector: "#name", text: "hello" })
    });
    assert.equal(typeRes.status, 200);

    const readRes = await fetch(`${base}/sessions/${created.id}/read`, {
      method: "POST",
      headers,
      body: JSON.stringify({ selector: "#name", field: "value" })
    });
    assert.equal(readRes.status, 200);
    const read = await readRes.json();
    assert.equal(read.value, "hello");

    const pressRes = await fetch(`${base}/sessions/${created.id}/press`, {
      method: "POST",
      headers,
      body: JSON.stringify({ selector: "#name", key: "Enter" })
    });
    assert.equal(pressRes.status, 200);

    const missingClickRes = await fetch(`${base}/sessions/${created.id}/click`, {
      method: "POST",
      headers,
      body: JSON.stringify({ selector: "#does-not-exist" })
    });
    assert.equal(missingClickRes.status, 404);
    assert.deepEqual(await missingClickRes.json(), { message: "selector not found" });


    const invalidJsonRes = await fetch(`${base}/sessions/${created.id}/navigate`, {
      method: "POST",
      headers,
      body: "{"
    });
    assert.equal(invalidJsonRes.status, 400);

    const tooLargeRes = await fetch(`${base}/sessions/${created.id}/extract`, {
      method: "POST",
      headers,
      body: JSON.stringify({ instruction: "x".repeat(70 * 1024) })
    });
    assert.equal(tooLargeRes.status, 413);

    const connectRes = await fetch(`${base}/sessions/${created.id}/connect`, { method: "POST", headers });
    assert.equal(connectRes.status, 200);
    const cdp = await connectRes.json();
    assert.ok(cdp.wsUrl.includes(`/sessions/${created.id}/cdp`));
    assert.ok(cdp.browserWsUrl);

    const cdpProbeRes = await fetch(`${base}${cdp.wsUrl}`);
    assert.equal(cdpProbeRes.status, 401);

    const upgradeRaw = await doWebSocketUpgrade({ port, path: cdp.wsUrl, token });
    assert.ok(upgradeRaw.includes("101 Switching Protocols"));

    const channelsRes = await fetch(`${base}/sessions/${created.id}/cdp/channels`, { headers });
    assert.equal(channelsRes.status, 200);

    const msgRes = await fetch(`${base}/sessions/${created.id}/cdp/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ payload: "Runtime.enable" })
    });
    assert.equal(msgRes.status, 202);

    await fetch(`${base}/sessions/${created.id}/cdp/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ payload: "Page.enable" })
    });
    await fetch(`${base}/sessions/${created.id}/cdp/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ payload: "Network.enable" })
    });

    const msgListRes = await fetch(`${base}/sessions/${created.id}/cdp/messages`, { headers });
    assert.equal(msgListRes.status, 200);
    const messages = await msgListRes.json();
    assert.equal(messages.length, 2);

    const debugRes = await fetch(`${base}/sessions/${created.id}/debug`, { headers });
    assert.equal(debugRes.status, 200);
    const debugInfo = await debugRes.json();
    assert.equal(debugInfo.messageCount, 2);

    const traceRes = await fetch(`${base}/sessions/${created.id}/trace`, { headers });
    assert.equal(traceRes.status, 200);
    const traces = await traceRes.json();
    assert.ok(traces.length >= 4);

    const replayRes = await fetch(`${base}/sessions/${created.id}/replay`, { headers });
    assert.equal(replayRes.status, 200);
    const replay = await replayRes.json();
    assert.ok(replay.length >= traces.length);

    await fetch(`${base}/sessions/${created.id}`, { method: "DELETE", headers });
    const videoRes = await fetch(`${base}/sessions/${created.id}/video`, { headers });
    assert.equal(videoRes.status, 200);

    const unauthorizedRes = await fetch(`${base}/sessions`, { method: "POST" });
    assert.equal(unauthorizedRes.status, 401);
  } finally {
    child.kill("SIGTERM");
  }
});
