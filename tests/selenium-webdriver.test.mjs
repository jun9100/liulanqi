import test from "node:test";
import assert from "node:assert/strict";
import { Builder, By } from "selenium-webdriver";
import { SigningKeyAgent, startBrowserService } from "./helpers/browser-service.mjs";

test("selenium-webdriver can use browserbase-like seleniumRemoteUrl", async () => {
  const port = 8879;
  const apiKey = "bb-local-key";
  const { ready, stop } = startBrowserService(port, apiKey, {
    runtime: "mock",
    headless: undefined,
    startTimeoutMs: 3000
  });

  let driver;
  try {
    await ready;
    const base = `http://127.0.0.1:${port}`;
    const headers = { "x-bb-api-key": apiKey, "content-type": "application/json" };

    const createRes = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ timeout: 120, region: "us-west-2" })
    });
    assert.equal(createRes.status, 201);
    const session = await createRes.json();
    assert.ok(session.seleniumRemoteUrl);
    assert.equal(session.seleniumRemoteUrl.includes("token="), false);

    driver = await new Builder()
      .forBrowser("chrome")
      .usingServer(session.seleniumRemoteUrl)
      .usingHttpAgent(new SigningKeyAgent(session.signingKey))
      .build();

    await driver.get("https://example.com");
    const currentUrl = await driver.getCurrentUrl();
    const title = await driver.getTitle();
    const source = await driver.getPageSource();
    const heading = await driver.findElement(By.css("h1"));
    const headingText = await heading.getText();
    const link = await driver.findElement(By.linkText("Learn more"));
    const linkHref = await link.getAttribute("href");
    const linkTag = await link.getTagName();
    const screenshot = await driver.takeScreenshot();
    const scriptTitle = await driver.executeScript("return document.title");
    const asyncValue = await driver.executeAsyncScript(`
      const done = arguments[arguments.length - 1];
      done("async-ok");
    `);

    await driver.get("https://webdriver.local.test/interaction");
    await driver.navigate().back();
    assert.equal(await driver.getCurrentUrl(), "https://example.com");
    await driver.navigate().forward();
    await driver.navigate().refresh();
    assert.equal(await driver.getCurrentUrl(), "https://webdriver.local.test/interaction");

    await driver.manage().addCookie({ name: "token", value: "abc123" });
    assert.equal((await driver.manage().getCookie("token"))?.value, "abc123");
    assert.equal((await driver.manage().getCookies()).length, 1);
    await driver.manage().deleteCookie("token");
    assert.equal(await driver.manage().getCookie("token"), null);
    await driver.manage().addCookie({ name: "token", value: "abc123" });
    await driver.manage().deleteAllCookies();
    assert.equal((await driver.manage().getCookies()).length, 0);

    const container = await driver.findElement(By.id("container"));
    const input = await container.findElement(By.name("name"));
    await input.sendKeys("hello");
    const typedValue = await input.getAttribute("value");
    const button = await container.findElement(By.css("button"));
    await button.click();
    const outputText = await driver.executeScript("return document.getElementById('output').textContent");
    await input.clear();
    const clearedValue = await input.getAttribute("value");

    assert.equal(currentUrl, "https://example.com");
    assert.equal(title, "Example Domain");
    assert.match(source, /Example Domain/);
    assert.equal(headingText, "Example Domain");
    assert.equal(linkHref, "https://iana.org/domains/example");
    assert.equal(linkTag, "a");
    assert.ok(screenshot.length > 20);
    assert.equal(scriptTitle, "Example Domain");
    assert.equal(asyncValue, "async-ok");
    assert.equal(typedValue, "hello");
    assert.equal(outputText, "hello");
    assert.equal(clearedValue, "");

    await driver.quit();
    driver = undefined;

    const fetched = await fetch(`${base}/v1/sessions/${session.id}`, { headers: { "x-bb-api-key": apiKey } });
    assert.equal(fetched.status, 200);
    const released = await fetched.json();
    assert.equal(released.status, "COMPLETED");
  } finally {
    if (driver) {
      await driver.quit().catch(() => undefined);
    }
    await stop();
  }
});
