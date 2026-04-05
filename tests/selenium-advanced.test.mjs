import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { Builder, By } from "selenium-webdriver";
import { SigningKeyAgent, startBrowserService } from "./helpers/browser-service.mjs";

function startLocalApp(port) {
  const html = `<!doctype html><html><head><title>Advanced App</title></head><body><h1 id="title">Advanced App</h1><input id="focus-me" value=""><iframe id="child" srcdoc="<html><body><span id='inside'>Inside Frame</span></body></html>"></iframe></body></html>`;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });

  const ready = new Promise((resolve) => {
    server.listen(port, () => resolve(undefined));
  });

  return { server, ready };
}

test("selenium webdriver supports windows, active element, and frames", async () => {
  const apiKey = "bb-local-key";
  const browserPort = 8882;
  const appPort = 8883;
  const { ready, stop } = startBrowserService(browserPort, apiKey, { runtime: "local" });
  const { server, ready: appReady } = startLocalApp(appPort);

  let driver;
  try {
    await Promise.all([ready, appReady]);
    const base = `http://127.0.0.1:${browserPort}`;
    const appUrl = `http://127.0.0.1:${appPort}/`;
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

    await driver.get("https://example.com");
    const originalHandle = await driver.getWindowHandle();
    const originalTitle = await driver.getTitle();

    await driver.switchTo().newWindow("tab");
    const handlesAfterNew = await driver.getAllWindowHandles();
    assert.equal(handlesAfterNew.length, 2);
    const appHandle = handlesAfterNew.find((handle) => handle !== originalHandle);
    assert.ok(appHandle);

    await driver.switchTo().window(appHandle);

    await driver.get(appUrl);
    assert.equal(await driver.getTitle(), "Advanced App");

    const initialRect = await driver.manage().window().getRect();
    assert.ok(initialRect.width > 0);
    assert.ok(initialRect.height > 0);
    const customRect = await driver.manage().window().setRect({ width: 1024, height: 768, x: 0, y: 0 });
    assert.equal(customRect.width, 1024);
    assert.equal(customRect.height, 768);
    const maximized = await driver.manage().window().maximize();
    assert.ok(maximized.width >= 1024);
    const minimized = await driver.manage().window().minimize();
    assert.ok(minimized.width > 0);
    const fullscreen = await driver.manage().window().fullscreen();
    assert.ok(fullscreen.width >= maximized.width);

    await driver.switchTo().window(originalHandle);
    assert.equal(await driver.getTitle(), originalTitle);

    await driver.switchTo().window(appHandle);
    await driver.executeScript('document.getElementById("focus-me").focus();');
    const active = await driver.switchTo().activeElement();
    const activeId = await active.getAttribute("id");
    assert.equal(activeId, "focus-me");

    await driver.switchTo().frame(0);
    const inside = await driver.executeScript('return document.getElementById("inside") && document.getElementById("inside").textContent');
    assert.equal(inside, "Inside Frame");
    await driver.switchTo().parentFrame();
    assert.equal(await driver.executeScript('return document.getElementById("title").textContent'), "Advanced App");

    await driver.close();
    const handlesAfterClose = await driver.getAllWindowHandles();
    assert.equal(handlesAfterClose.length, 1);
  } finally {
    if (driver) {
      await driver.quit().catch(() => undefined);
    }
    server.close();
    await stop();
  }
});
