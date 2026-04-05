import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Builder } from "selenium-webdriver";
import { SigningKeyAgent, startBrowserService } from "./helpers/browser-service.mjs";

function startLocalApp(port) {
  const html = `<!doctype html><html><head><title>Local App</title></head><body><h1 id="title">Local App</h1><button id="commit" onclick="document.getElementById('out').textContent=localStorage.getItem('token')||''">Show Token</button><div id="out"></div></body></html>`;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });

  const ready = new Promise((resolve) => {
    server.listen(port, () => resolve(undefined));
  });

  return { server, ready };
}

test("context restore persists browser state across sessions", async () => {
  const apiKey = "bb-local-key";
  const browserPort = 8880;
  const appPort = 8881;
  const { ready, stop } = startBrowserService(browserPort, apiKey, { runtime: "local" });
  const { server, ready: appReady } = startLocalApp(appPort);

  let driver;
  try {
    await Promise.all([ready, appReady]);
    const base = `http://127.0.0.1:${browserPort}`;
    const appUrl = `http://127.0.0.1:${appPort}/`;
    const headers = { "x-bb-api-key": apiKey, "content-type": "application/json" };

    const context = await fetch(`${base}/v1/contexts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ projectId: "proj-restore" })
    }).then((res) => res.json());

    const createSession = async () =>
      await fetch(`${base}/v1/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          projectId: "proj-restore",
          timeout: 120,
          region: "us-west-2",
          browserSettings: {
            context: {
              id: context.id,
              persist: true
            }
          }
        })
      }).then((res) => res.json());

    const first = await createSession();
    driver = await new Builder()
      .forBrowser("chrome")
      .usingServer(first.seleniumRemoteUrl)
      .usingHttpAgent(new SigningKeyAgent(first.signingKey))
      .build();

    await driver.get(appUrl);
    await driver.manage().addCookie({ name: "token", value: "cookie-123" });
    await driver.executeScript('localStorage.setItem("token","storage-123");');
    await driver.executeScript('sessionStorage.setItem("token","session-123");');
    await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      const request = indexedDB.open('liulanqi-db', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('kv');
      };
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put('indexed-123', 'token');
        tx.objectStore('kv').put({ nested: true, count: 3 }, 'meta');
        tx.oncomplete = () => done('ok');
        tx.onerror = () => done('tx-error');
      };
      request.onerror = () => done('open-error');
    `);
    await driver.quit();
    driver = undefined;

    const second = await createSession();
    driver = await new Builder()
      .forBrowser("chrome")
      .usingServer(second.seleniumRemoteUrl)
      .usingHttpAgent(new SigningKeyAgent(second.signingKey))
      .build();

    await driver.get(appUrl);
    const cookie = await driver.manage().getCookie("token");
    const storage = await driver.executeScript('return localStorage.getItem("token")');
    const sessionStorageValue = await driver.executeScript('return sessionStorage.getItem("token")');
    const indexed = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      const request = indexedDB.open('liulanqi-db', 1);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('kv', 'readonly');
        const getReq = tx.objectStore('kv').get('token');
        getReq.onsuccess = () => done(getReq.result ?? null);
        getReq.onerror = () => done('get-error');
      };
      request.onerror = () => done('open-error');
    `);
    const indexedMeta = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      const request = indexedDB.open('liulanqi-db', 1);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('kv', 'readonly');
        const getReq = tx.objectStore('kv').get('meta');
        getReq.onsuccess = () => done(JSON.stringify(getReq.result ?? null));
        getReq.onerror = () => done('get-error');
      };
      request.onerror = () => done('open-error');
    `);

    assert.equal(cookie?.value, "cookie-123");
    assert.equal(storage, "storage-123");
    assert.equal(sessionStorageValue, "session-123");
    assert.equal(indexed, "indexed-123");
    assert.equal(indexedMeta, JSON.stringify({ nested: true, count: 3 }));
  } finally {
    if (driver) {
      await driver.quit().catch(() => undefined);
    }
    server.close();
    await stop();
  }
});
