import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Builder, By } from "selenium-webdriver";
import { SigningKeyAgent, startBrowserService } from "./helpers/browser-service.mjs";

function startProbeApp(port) {
  const html = `<!doctype html><html><head><title>Mouse Probe</title></head><body><button id="probe" style="margin:80px;width:160px;height:48px">Probe</button><pre id="out"></pre><script>
    window.lastClick = null;
    document.getElementById('probe').addEventListener('click', (event) => {
      window.lastClick = {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY
      };
      document.getElementById('out').textContent = JSON.stringify(window.lastClick);
    });
  </script></body></html>`;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });

  const ready = new Promise((resolve) => {
    server.listen(port, () => resolve(undefined));
  });

  return { server, ready };
}

test("local runtime patches MouseEvent screen coordinates for automation clicks", async () => {
  const apiKey = "bb-local-key";
  const browserPort = 8884;
  const appPort = 8885;
  const { ready, stop } = startBrowserService(browserPort, apiKey, { runtime: "local" });
  const { server, ready: appReady } = startProbeApp(appPort);

  let driver;
  try {
    await Promise.all([ready, appReady]);

    const base = `http://127.0.0.1:${browserPort}`;
    const headers = { "x-bb-api-key": apiKey, "content-type": "application/json" };
    const session = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ timeout: 120, region: "us-west-2" })
    }).then((res) => res.json());

    driver = await new Builder()
      .forBrowser("chrome")
      .usingServer(session.seleniumRemoteUrl)
      .usingHttpAgent(new SigningKeyAgent(session.signingKey))
      .build();

    await driver.get(`http://127.0.0.1:${appPort}/`);
    await driver.findElement(By.id("probe")).click();

    const clickData = await driver.executeScript("return window.lastClick");
    assert.ok(clickData);
    assert.equal(typeof clickData.clientX, "number");
    assert.equal(typeof clickData.screenX, "number");
    assert.equal(typeof clickData.screenY, "number");
    assert.notEqual(clickData.screenX, clickData.clientX);
    assert.notEqual(clickData.screenY, clickData.clientY);
    assert.ok(clickData.screenX > clickData.clientX);
    assert.ok(clickData.screenY > clickData.clientY);
  } finally {
    if (driver) {
      await driver.quit().catch(() => undefined);
    }
    server.close();
    await stop();
  }
});
