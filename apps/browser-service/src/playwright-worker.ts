import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserPageElement, BrowserPageSnapshot } from "@liulanqi/shared";
import { chromium, type Browser, type BrowserContext, type Download, type Frame, type Locator, type Page } from "playwright";

export interface WorkerLease {
  workerId: string;
  debugEndpoint: string;
}

export interface WorkerPageInfo {
  id: string;
  url: string;
  title: string;
  faviconUrl: string;
}

export interface WorkerDownloadInfo {
  id: string;
  filename: string;
  path: string;
  createdAt: Date;
}

export interface WorkerWebDriverElement {
  id: string;
}

export interface WorkerCookie {
  name: string;
  value: string;
  path?: string;
  domain?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expiry?: number;
  sameSite?: string;
}

interface WorkerWebDriverElementRef {
  using: string;
  value: string;
  index: number;
  parentId?: string;
  selector?: string;
}

export interface WorkerAcquireOptions {
  seedUserDataDir?: string;
}

export interface WorkerReleaseOptions {
  persistUserDataDir?: string;
}

type SessionStorageState = Record<string, Record<string, string>>;

const SESSION_STORAGE_MARKER_KEY = "__liulanqi_session_storage_restored__";
const SESSION_STORAGE_STATE_FILE = ".liulanqi-session-storage.json";

export interface PlaywrightWorkerPool {
  acquire(sessionId: string, options?: WorkerAcquireOptions): Promise<WorkerLease>;
  release(sessionId: string, options?: WorkerReleaseOptions): Promise<void>;
  getCurrentWindowHandle?(sessionId: string): Promise<string | undefined>;
  getWindowHandles?(sessionId: string): Promise<string[]>;
  switchWindow?(sessionId: string, handle: string): Promise<boolean>;
  createWindow?(sessionId: string, type: string): Promise<string | undefined>;
  closeCurrentWindow?(sessionId: string): Promise<boolean>;
  getWindowRect?(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined>;
  setWindowRect?(sessionId: string, rect: { x?: number; y?: number; width?: number; height?: number }): Promise<{ x: number; y: number; width: number; height: number } | undefined>;
  maximizeWindow?(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined>;
  minimizeWindow?(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined>;
  fullscreenWindow?(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined>;
  getActiveWebDriverElement?(sessionId: string): Promise<WorkerWebDriverElement | undefined>;
  switchFrame?(sessionId: string, id: unknown): Promise<boolean>;
  switchParentFrame?(sessionId: string): Promise<boolean>;
  setViewport?(sessionId: string, width: number, height: number): Promise<void>;
  navigate?(sessionId: string, url: string): Promise<void>;
  goBack?(sessionId: string): Promise<string | undefined>;
  goForward?(sessionId: string): Promise<string | undefined>;
  refresh?(sessionId: string): Promise<string | undefined>;
  clickSelector?(sessionId: string, selector: string): Promise<boolean>;
  typeIntoSelector?(sessionId: string, selector: string, text: string): Promise<boolean>;
  pressSelector?(sessionId: string, selector: string, key: string): Promise<boolean>;
  readSelector?(
    sessionId: string,
    selector: string,
    field: "text" | "value" | "href" | "html" | "attribute",
    attribute?: string
  ): Promise<string | undefined>;
  readManySelectors?(
    sessionId: string,
    items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>
  ): Promise<Array<{ selector: string; value: string }>>;
  snapshotSession?(sessionId: string): Promise<import("@liulanqi/shared").BrowserPageSnapshot | undefined>;
  extract?(sessionId: string, instruction: string): Promise<string>;
  getPageSource?(sessionId: string): Promise<string | undefined>;
  listPages?(sessionId: string): Promise<WorkerPageInfo[]>;
  captureScreenshot?(sessionId: string, pageId?: string, options?: { fullPage?: boolean }): Promise<Uint8Array | undefined>;
  listDownloads?(sessionId: string): Promise<WorkerDownloadInfo[]>;
  findWebDriverElements?(sessionId: string, using: string, value: string): Promise<WorkerWebDriverElement[]>;
  findChildWebDriverElements?(sessionId: string, parentElementId: string, using: string, value: string): Promise<WorkerWebDriverElement[]>;
  getWebDriverElementText?(sessionId: string, elementId: string): Promise<string | undefined>;
  getWebDriverElementTagName?(sessionId: string, elementId: string): Promise<string | undefined>;
  getWebDriverElementAttribute?(sessionId: string, elementId: string, name: string): Promise<string | null | undefined>;
  clickWebDriverElement?(sessionId: string, elementId: string): Promise<boolean>;
  clearWebDriverElement?(sessionId: string, elementId: string): Promise<boolean>;
  typeIntoWebDriverElement?(sessionId: string, elementId: string, text: string): Promise<boolean>;
  executeWebDriverScript?(sessionId: string, script: string, args: unknown[]): Promise<unknown>;
  executeWebDriverAsyncScript?(sessionId: string, script: string, args: unknown[], timeoutMs: number): Promise<unknown>;
  getCookies?(sessionId: string): Promise<WorkerCookie[]>;
  addCookie?(sessionId: string, cookie: WorkerCookie): Promise<void>;
  deleteCookie?(sessionId: string, name: string): Promise<void>;
  deleteAllCookies?(sessionId: string): Promise<void>;
  getUploadPath?(sessionId: string, filename: string): string | undefined;
  writeUploadedFile?(sessionId: string, filename: string, content: Uint8Array): Promise<string | undefined>;
  getLease?(sessionId: string): WorkerLease | undefined;
}

/**
 * Browserbase-like worker pool skeleton.
 * 当前用内存 worker 模拟，后续可替换为真实 Playwright/Chromium 进程池。
 */
export class InMemoryPlaywrightWorkerPool implements PlaywrightWorkerPool {
  private readonly leases = new Map<string, WorkerLease>();
  private readonly currentUrls = new Map<string, string>();
  private readonly uploads = new Map<string, Map<string, Uint8Array>>();
  private readonly webdriverElements = new Map<string, Map<string, { tagName: string; text: string; attributes: Record<string, string> }>>();
  private readonly interactionStates = new Map<string, { inputValue: string; outputText: string }>();
  private readonly history = new Map<string, { entries: string[]; index: number }>();
  private readonly cookies = new Map<string, WorkerCookie[]>();
  private readonly windows = new Map<string, Map<string, string>>();
  private readonly currentWindow = new Map<string, string>();
  private readonly activeElement = new Map<string, string | undefined>();
  private readonly windowRects = new Map<string, { x: number; y: number; width: number; height: number }>();

  private getMockPageState(sessionId: string, url: string) {
    if (url.startsWith("https://example.com")) {
      const elements: Array<{ tagName: string; text: string; attributes: Record<string, string> }> = [
        {
          tagName: "html",
          text: "Example Domain This domain is for use in documentation examples without needing permission. Avoid use in operations. Learn more",
          attributes: {}
        },
        {
          tagName: "h1",
          text: "Example Domain",
          attributes: {}
        },
        {
          tagName: "p",
          text: "This domain is for use in documentation examples without needing permission. Avoid use in operations.",
          attributes: {}
        },
        {
          tagName: "a",
          text: "Learn more",
          attributes: {
            href: "https://iana.org/domains/example"
          }
        }
      ];
      const source = `<!doctype html>
<html lang="en">
  <head><title>Example Domain</title></head>
  <body>
    <div>
      <h1>Example Domain</h1>
      <p>This domain is for use in documentation examples without needing permission. Avoid use in operations.</p>
      <p><a href="https://iana.org/domains/example">Learn more</a></p>
    </div>
  </body>
</html>`;
      return {
        title: "Example Domain",
        source,
        elements
      };
    }

    if (url.startsWith("https://webdriver.local.test/interaction")) {
      const state = this.interactionStates.get(sessionId) ?? { inputValue: "", outputText: "idle" };
      this.interactionStates.set(sessionId, state);
      return {
        title: "Interaction Test",
        source: `<!doctype html>
<html lang="en">
  <head><title>Interaction Test</title></head>
  <body>
    <div id="container">
      <input id="name" name="name" value="${state.inputValue}">
      <button id="commit">Commit</button>
      <span id="output">${state.outputText}</span>
    </div>
  </body>
</html>`,
        elements: [
          { tagName: "div", text: `${state.inputValue} Commit ${state.outputText}`, attributes: { id: "container" } },
          { tagName: "input", text: "", attributes: { id: "name", name: "name", value: state.inputValue } },
          { tagName: "button", text: "Commit", attributes: { id: "commit" } },
          { tagName: "span", text: state.outputText, attributes: { id: "output" } }
        ]
      };
    }

    return {
      title: url === "about:blank" ? "Blank Page" : url,
      source: "<!doctype html><html><head><title>Blank Page</title></head><body></body></html>",
      elements: []
    };
  }

  private getCurrentWindowId(sessionId: string): string | undefined {
    return this.currentWindow.get(sessionId);
  }

  private getCurrentUrl(sessionId: string): string {
    const windowId = this.getCurrentWindowId(sessionId);
    const windows = this.windows.get(sessionId);
    if (windowId && windows?.has(windowId)) {
      return windows.get(windowId) ?? "about:blank";
    }
    return this.currentUrls.get(sessionId) ?? "about:blank";
  }

  private setCurrentUrl(sessionId: string, url: string): void {
    const windowId = this.getCurrentWindowId(sessionId);
    const windows = this.windows.get(sessionId);
    if (windowId && windows) {
      windows.set(windowId, url);
    }
    this.currentUrls.set(sessionId, url);
  }

  private matchMockElements(sessionId: string, url: string, using: string, value: string) {
    const page = this.getMockPageState(sessionId, url);
    switch (using) {
      case "css selector":
        return page.elements.filter((element) => {
          if (value === element.tagName) return true;
          if (value === "a" && element.tagName === "a") return true;
          if (value === "#container" && element.attributes.id === "container") return true;
          if (value === "#name" && element.attributes.id === "name") return true;
          if (value === "#commit" && element.attributes.id === "commit") return true;
          if (value === "#output" && element.attributes.id === "output") return true;
          if (value.includes('id="container"') && element.attributes.id === "container") return true;
          if (value.includes('id="name"') && element.attributes.id === "name") return true;
          if (value.includes('id="commit"') && element.attributes.id === "commit") return true;
          if (value.includes('id="output"') && element.attributes.id === "output") return true;
          if (value.includes('name="name"') && element.attributes.name === "name") return true;
          if (value === "input" && element.tagName === "input") return true;
          if (value === "button" && element.tagName === "button") return true;
          if (value === "span" && element.tagName === "span") return true;
          return false;
        });
      case "tag name":
        return page.elements.filter((element) => element.tagName === value);
      case "id":
        return page.elements.filter((element) => element.attributes.id === value);
      case "name":
        return page.elements.filter((element) => element.attributes.name === value);
      case "link text":
        return page.elements.filter((element) => element.tagName === "a" && element.text === value);
      case "partial link text":
        return page.elements.filter((element) => element.tagName === "a" && element.text.includes(value));
      case "xpath":
        if (value === "//h1") return page.elements.filter((element) => element.tagName === "h1");
        if (value === "//a") return page.elements.filter((element) => element.tagName === "a");
        if (value === "//button") return page.elements.filter((element) => element.tagName === "button");
        return [];
      default:
        return [];
    }
  }

  async acquire(sessionId: string): Promise<WorkerLease> {
    const existing = this.leases.get(sessionId);
    if (existing) return existing;

    const windowId = `win-${randomUUID()}`;
    const lease: WorkerLease = {
      workerId: `pw-${randomUUID()}`,
      debugEndpoint: `ws://127.0.0.1/devtools/${sessionId}`
    };
    this.leases.set(sessionId, lease);
    this.windows.set(sessionId, new Map([[windowId, "about:blank"]]));
    this.currentWindow.set(sessionId, windowId);
    this.currentUrls.set(sessionId, "about:blank");
    this.windowRects.set(sessionId, { x: 0, y: 0, width: 1280, height: 720 });
    return lease;
  }

  async release(sessionId: string): Promise<void> {
    this.leases.delete(sessionId);
    this.currentUrls.delete(sessionId);
    this.uploads.delete(sessionId);
    this.webdriverElements.delete(sessionId);
    this.interactionStates.delete(sessionId);
    this.history.delete(sessionId);
    this.cookies.delete(sessionId);
    this.windows.delete(sessionId);
    this.currentWindow.delete(sessionId);
    this.activeElement.delete(sessionId);
    this.windowRects.delete(sessionId);
  }

  async navigate(sessionId: string, url: string): Promise<void> {
    if (!this.leases.has(sessionId)) {
      throw new Error(`worker lease not found for session ${sessionId}`);
    }
    this.setCurrentUrl(sessionId, url);
    const current = this.history.get(sessionId) ?? { entries: [], index: -1 };
    const nextEntries = current.entries.slice(0, current.index + 1);
    nextEntries.push(url);
    this.history.set(sessionId, { entries: nextEntries, index: nextEntries.length - 1 });
    if (url.startsWith("https://webdriver.local.test/interaction")) {
      this.interactionStates.set(sessionId, { inputValue: "", outputText: "idle" });
    }
  }

  async goBack(sessionId: string): Promise<string | undefined> {
    const history = this.history.get(sessionId);
    if (!history || history.index <= 0) return this.getCurrentUrl(sessionId);
    history.index -= 1;
    const url = history.entries[history.index];
    this.setCurrentUrl(sessionId, url);
    return url;
  }

  async goForward(sessionId: string): Promise<string | undefined> {
    const history = this.history.get(sessionId);
    if (!history || history.index >= history.entries.length - 1) return this.getCurrentUrl(sessionId);
    history.index += 1;
    const url = history.entries[history.index];
    this.setCurrentUrl(sessionId, url);
    return url;
  }

  async refresh(sessionId: string): Promise<string | undefined> {
    return this.getCurrentUrl(sessionId);
  }

  async clickSelector(sessionId: string, selector: string): Promise<boolean> {
    const matches = await this.findWebDriverElements(sessionId, "css selector", selector);
    const [first] = matches;
    if (!first) return false;
    return await this.clickWebDriverElement(sessionId, first.id);
  }

  async typeIntoSelector(sessionId: string, selector: string, text: string): Promise<boolean> {
    const matches = await this.findWebDriverElements(sessionId, "css selector", selector);
    const [first] = matches;
    if (!first) return false;
    return await this.typeIntoWebDriverElement(sessionId, first.id, text);
  }

  async pressSelector(sessionId: string, selector: string, key: string): Promise<boolean> {
    const matches = await this.findWebDriverElements(sessionId, "css selector", selector);
    const [first] = matches;
    if (!first) return false;
    if (key === "Enter" && selector === "#name") {
      const state = this.interactionStates.get(sessionId);
      if (state) state.outputText = state.inputValue || "empty";
    }
    this.activeElement.set(sessionId, first.id);
    return true;
  }

  async readSelector(
    sessionId: string,
    selector: string,
    field: "text" | "value" | "href" | "html" | "attribute",
    attribute?: string
  ): Promise<string | undefined> {
    const matches = await this.findWebDriverElements(sessionId, "css selector", selector);
    const [first] = matches;
    if (!first) return undefined;
    const element = this.webdriverElements.get(sessionId)?.get(first.id);
    if (!element) return undefined;
    switch (field) {
      case "text":
        return element.text ?? "";
      case "value":
        return element.attributes.value ?? "";
      case "href":
        return element.attributes.href ?? "";
      case "html":
        return `<${element.tagName}>${element.text ?? ""}</${element.tagName}>`;
      case "attribute":
        return attribute ? element.attributes[attribute] ?? "" : "";
    }
  }

  async readManySelectors(
    sessionId: string,
    items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>
  ): Promise<Array<{ selector: string; value: string }>> {
    return await Promise.all(
      items.map(async (item) => ({
        selector: item.selector,
        value: (await this.readSelector(sessionId, item.selector, item.field, item.attribute)) ?? ""
      }))
    );
  }

  async snapshotSession(sessionId: string): Promise<BrowserPageSnapshot | undefined> {
    if (!this.leases.has(sessionId)) return undefined;
    const url = this.getCurrentUrl(sessionId);
    const page = this.getMockPageState(sessionId, url);
    const elements: BrowserPageElement[] = page.elements.slice(0, 25).map((element) => ({
      selector: element.attributes.id ? `#${element.attributes.id}` : element.tagName,
      tagName: element.tagName,
      text: element.text,
      type: element.attributes.type,
      placeholder: element.attributes.placeholder,
      href: element.attributes.href,
      value: element.attributes.value,
      ariaLabel: element.attributes["aria-label"]
    }));

    return {
      url,
      title: page.title,
      text: page.elements.map((element) => element.text).filter(Boolean).join(" ").slice(0, 4000),
      elements
    };
  }

  async getCurrentWindowHandle(sessionId: string): Promise<string | undefined> {
    return this.getCurrentWindowId(sessionId);
  }

  async getWindowHandles(sessionId: string): Promise<string[]> {
    return [...(this.windows.get(sessionId)?.keys() ?? [])];
  }

  async switchWindow(sessionId: string, handle: string): Promise<boolean> {
    const windows = this.windows.get(sessionId);
    if (!windows?.has(handle)) return false;
    this.currentWindow.set(sessionId, handle);
    this.currentUrls.set(sessionId, windows.get(handle) ?? "about:blank");
    return true;
  }

  async createWindow(sessionId: string, _type: string): Promise<string | undefined> {
    const windows = this.windows.get(sessionId);
    if (!windows) return undefined;
    const handle = `win-${randomUUID()}`;
    windows.set(handle, "about:blank");
    this.currentWindow.set(sessionId, handle);
    this.currentUrls.set(sessionId, "about:blank");
    return handle;
  }

  async closeCurrentWindow(sessionId: string): Promise<boolean> {
    const windows = this.windows.get(sessionId);
    const handle = this.getCurrentWindowId(sessionId);
    if (!windows || !handle || !windows.has(handle)) return false;
    windows.delete(handle);
    const [next] = windows.keys();
    if (next) {
      this.currentWindow.set(sessionId, next);
      this.currentUrls.set(sessionId, windows.get(next) ?? "about:blank");
    } else {
      this.currentWindow.delete(sessionId);
      this.currentUrls.delete(sessionId);
    }
    return true;
  }

  async getActiveWebDriverElement(sessionId: string): Promise<WorkerWebDriverElement | undefined> {
    const elementId = this.activeElement.get(sessionId);
    return elementId ? { id: elementId } : undefined;
  }

  async getWindowRect(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return this.windowRects.get(sessionId);
  }

  async setWindowRect(sessionId: string, rect: { x?: number; y?: number; width?: number; height?: number }): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const current = this.windowRects.get(sessionId);
    if (!current) return undefined;
    const next = {
      x: rect.x ?? current.x,
      y: rect.y ?? current.y,
      width: rect.width ?? current.width,
      height: rect.height ?? current.height
    };
    this.windowRects.set(sessionId, next);
    return next;
  }

  async maximizeWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.setWindowRect(sessionId, { x: 0, y: 0, width: 1440, height: 900 });
  }

  async minimizeWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.setWindowRect(sessionId, { x: 0, y: 0, width: 800, height: 600 });
  }

  async fullscreenWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.setWindowRect(sessionId, { x: 0, y: 0, width: 1920, height: 1080 });
  }

  async switchFrame(_sessionId: string, _id: unknown): Promise<boolean> {
    return true;
  }

  async switchParentFrame(_sessionId: string): Promise<boolean> {
    return true;
  }

  async setViewport(sessionId: string, width: number, height: number): Promise<void> {
    if (!this.leases.has(sessionId)) {
      throw new Error(`worker lease not found for session ${sessionId}`);
    }
    this.currentUrls.set(sessionId, `${this.currentUrls.get(sessionId) ?? "about:blank"}#viewport=${width}x${height}`);
  }

  async extract(sessionId: string, instruction: string): Promise<string> {
    if (!this.leases.has(sessionId)) {
      throw new Error(`worker lease not found for session ${sessionId}`);
    }
    return `session:${sessionId} url:${this.currentUrls.get(sessionId) ?? "about:blank"} instruction:${instruction}`;
  }

  async getPageSource(sessionId: string): Promise<string | undefined> {
    if (!this.leases.has(sessionId)) return undefined;
    const url = this.getCurrentUrl(sessionId);
    return this.getMockPageState(sessionId, url).source;
  }

  async listPages(sessionId: string): Promise<WorkerPageInfo[]> {
    if (!this.leases.has(sessionId)) return [];
    return [...(this.windows.get(sessionId)?.entries() ?? [])].map(([id, url]) => ({
      id,
      url,
      title: url === "about:blank" ? "Blank Page" : this.getMockPageState(sessionId, url).title,
      faviconUrl: ""
    }));
  }

  async captureScreenshot(sessionId: string): Promise<Uint8Array | undefined> {
    if (!this.leases.has(sessionId)) return undefined;
    return Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9P2ukAAAAASUVORK5CYII=",
      "base64"
    );
  }

  async listDownloads(): Promise<WorkerDownloadInfo[]> {
    return [];
  }

  async findWebDriverElements(sessionId: string, using: string, value: string): Promise<WorkerWebDriverElement[]> {
    if (!this.leases.has(sessionId)) return [];
    const url = this.getCurrentUrl(sessionId);
    const matches = this.matchMockElements(sessionId, url, using, value);
    const store = this.webdriverElements.get(sessionId) ?? new Map<string, { tagName: string; text: string; attributes: Record<string, string> }>();
    const refs = matches.map((element) => {
      const id = randomUUID();
      store.set(id, element);
      return { id };
    });
    this.webdriverElements.set(sessionId, store);
    if (refs[0]) {
      this.activeElement.set(sessionId, refs[0].id);
    }
    return refs;
  }

  async findChildWebDriverElements(sessionId: string, _parentElementId: string, using: string, value: string): Promise<WorkerWebDriverElement[]> {
    return await this.findWebDriverElements(sessionId, using, value);
  }

  async getWebDriverElementText(sessionId: string, elementId: string): Promise<string | undefined> {
    return this.webdriverElements.get(sessionId)?.get(elementId)?.text;
  }

  async getWebDriverElementTagName(sessionId: string, elementId: string): Promise<string | undefined> {
    return this.webdriverElements.get(sessionId)?.get(elementId)?.tagName;
  }

  async getWebDriverElementAttribute(sessionId: string, elementId: string, name: string): Promise<string | null | undefined> {
    const value = this.webdriverElements.get(sessionId)?.get(elementId)?.attributes[name];
    return value ?? null;
  }

  async clickWebDriverElement(sessionId: string, elementId: string): Promise<boolean> {
    const element = this.webdriverElements.get(sessionId)?.get(elementId);
    if (!element) return false;
    if (element.tagName === "a" && element.attributes.href) {
      this.setCurrentUrl(sessionId, element.attributes.href);
    }
    if (element.tagName === "button") {
      const state = this.interactionStates.get(sessionId);
      if (state) {
        state.outputText = state.inputValue || "empty";
      }
    }
    this.activeElement.set(sessionId, elementId);
    return true;
  }

  async clearWebDriverElement(sessionId: string, elementId: string): Promise<boolean> {
    const element = this.webdriverElements.get(sessionId)?.get(elementId);
    if (!element) return false;
    if (element.tagName === "input") {
      const state = this.interactionStates.get(sessionId);
      if (state) state.inputValue = "";
      element.attributes.value = "";
    }
    this.activeElement.set(sessionId, elementId);
    return true;
  }

  async typeIntoWebDriverElement(sessionId: string, elementId: string, text: string): Promise<boolean> {
    const element = this.webdriverElements.get(sessionId)?.get(elementId);
    if (!element) return false;
    if (element.tagName === "input") {
      const state = this.interactionStates.get(sessionId);
      if (state) state.inputValue += text;
      element.attributes.value = `${element.attributes.value ?? ""}${text}`;
    }
    this.activeElement.set(sessionId, elementId);
    return true;
  }

  async executeWebDriverScript(sessionId: string, script: string, args: unknown[]): Promise<unknown> {
    if (!this.leases.has(sessionId)) return null;
    const url = this.getCurrentUrl(sessionId);
    if (script.includes("return document.title")) return this.getMockPageState(sessionId, url).title;
    if (script.includes("return document.getElementById('output').textContent")) {
      return this.interactionStates.get(sessionId)?.outputText ?? "idle";
    }
    return null;
  }

  async executeWebDriverAsyncScript(sessionId: string, script: string, _args: unknown[], _timeoutMs: number): Promise<unknown> {
    if (!this.leases.has(sessionId)) return null;
    if (script.includes("done('async-ok')") || script.includes('done("async-ok")')) return "async-ok";
    return null;
  }

  async getCookies(sessionId: string): Promise<WorkerCookie[]> {
    return [...(this.cookies.get(sessionId) ?? [])];
  }

  async addCookie(sessionId: string, cookie: WorkerCookie): Promise<void> {
    const current = this.cookies.get(sessionId) ?? [];
    const next = current.filter((item) => item.name !== cookie.name);
    next.push(cookie);
    this.cookies.set(sessionId, next);
  }

  async deleteCookie(sessionId: string, name: string): Promise<void> {
    const current = this.cookies.get(sessionId) ?? [];
    this.cookies.set(sessionId, current.filter((item) => item.name !== name));
  }

  async deleteAllCookies(sessionId: string): Promise<void> {
    this.cookies.set(sessionId, []);
  }

  getUploadPath(sessionId: string, filename: string): string | undefined {
    if (!this.leases.has(sessionId)) return undefined;
    return `/tmp/${sessionId}-${filename}`;
  }

  async writeUploadedFile(sessionId: string, filename: string, content: Uint8Array): Promise<string | undefined> {
    if (!this.leases.has(sessionId)) return undefined;
    const current = this.uploads.get(sessionId) ?? new Map<string, Uint8Array>();
    current.set(filename, content);
    this.uploads.set(sessionId, current);
    return this.getUploadPath(sessionId, filename);
  }

  getLease(sessionId: string): WorkerLease | undefined {
    return this.leases.get(sessionId);
  }
}

interface LocalWorkerSession {
  lease: WorkerLease;
  process: ChildProcessWithoutNullStreams;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  currentPageId: string;
  currentFrame: Frame | undefined;
  userDataDir: string;
  pageIds: Map<string, Page>;
  pageLookup: WeakMap<Page, string>;
  webDriverElements: Map<string, WorkerWebDriverElementRef>;
  downloadDir: string;
  downloads: WorkerDownloadInfo[];
  sessionStorageState: SessionStorageState;
}

export interface LocalPlaywrightWorkerPoolOptions {
  executablePath?: string;
  headless: boolean;
  launchTimeoutMs: number;
  patchMouseScreenXY: boolean;
}

export class LocalPlaywrightWorkerPool implements PlaywrightWorkerPool {
  private readonly workers = new Map<string, LocalWorkerSession>();

  constructor(private readonly options: LocalPlaywrightWorkerPoolOptions) {}

  private async applyPageStealthHeaders(page: Page): Promise<void> {
    await page.setExtraHTTPHeaders({
      "accept-language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7"
    }).catch(() => undefined);

    const session = await page.context().newCDPSession(page).catch(() => undefined);
    if (!session) return;

    await session.send("Emulation.setUserAgentOverride", {
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
      acceptLanguage: "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
      platform: "MacIntel"
    }).catch(() => undefined);
  }

  private sessionStorageStatePath(userDataDir: string): string {
    return join(userDataDir, SESSION_STORAGE_STATE_FILE);
  }

  private async loadSessionStorageState(userDataDir: string): Promise<SessionStorageState> {
    try {
      const raw = JSON.parse(await readFile(this.sessionStorageStatePath(userDataDir), "utf8")) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return {};
      }

      const state: SessionStorageState = {};
      for (const [origin, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        const entries: Record<string, string> = {};
        for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
          if (key === SESSION_STORAGE_MARKER_KEY || typeof entryValue !== "string") continue;
          entries[key] = entryValue;
        }
        state[origin] = entries;
      }
      return state;
    } catch {
      return {};
    }
  }

  private async persistSessionStorageState(userDataDir: string, state: SessionStorageState): Promise<void> {
    await writeFile(this.sessionStorageStatePath(userDataDir), JSON.stringify(state, null, 2), "utf8");
  }

  private async installSessionStorageRestore(context: BrowserContext, state: SessionStorageState): Promise<void> {
    if (Object.keys(state).length === 0) return;
    await context.addInitScript(
      ({ sessionStorageState, markerKey }) => {
        try {
          const seed = sessionStorageState[window.location.origin];
          if (!seed) return;
          if (window.sessionStorage.getItem(markerKey) === "1") return;
          const entries = Object.entries(seed);
          for (const [key, value] of entries) {
            if (window.sessionStorage.getItem(key) === null) {
              window.sessionStorage.setItem(key, value);
            }
          }
          if (entries.length > 0) {
            window.sessionStorage.setItem(markerKey, "1");
          }
        } catch {
          return;
        }
      },
      {
        sessionStorageState: state,
        markerKey: SESSION_STORAGE_MARKER_KEY
      }
    );
  }

  private async installStealthPatches(context: BrowserContext): Promise<void> {
    await context.addInitScript(({ patchMouseScreenXY }) => {
      Object.defineProperty(navigator, "webdriver", {
        configurable: true,
        get: () => undefined
      });
      Object.defineProperty(navigator, "languages", {
        configurable: true,
        get: () => ["zh-CN", "zh", "en-US", "en"]
      });
      Object.defineProperty(navigator, "plugins", {
        configurable: true,
        get: () => [1, 2, 3, 4, 5]
      });
      Object.defineProperty(navigator, "hardwareConcurrency", {
        configurable: true,
        get: () => 8
      });
      Object.defineProperty(navigator, "deviceMemory", {
        configurable: true,
        get: () => 8
      });
      Object.defineProperty(navigator, "maxTouchPoints", {
        configurable: true,
        get: () => 0
      });
      const chromeWindow = window as Window & { chrome?: { runtime?: object } };
      chromeWindow.chrome ??= { runtime: {} };

      const permissionQuery = navigator.permissions?.query?.bind(navigator.permissions);
      if (permissionQuery) {
        navigator.permissions.query = async (parameters: PermissionDescriptor) => {
          if (parameters.name === "notifications") {
            return {
              name: parameters.name,
              state: Notification.permission,
              onchange: null,
              addEventListener() {},
              removeEventListener() {},
              dispatchEvent() {
                return false;
              }
            } as unknown as PermissionStatus;
          }
          return await permissionQuery(parameters);
        };
      }

      const patchWebGL = (Ctor: typeof WebGLRenderingContext | typeof WebGL2RenderingContext | undefined) => {
        if (!Ctor) return;
        const original = Ctor.prototype.getParameter;
        Object.defineProperty(Ctor.prototype, "getParameter", {
          configurable: true,
          value: function(parameter: number) {
            if (parameter === 37445) return "Intel Inc.";
            if (parameter === 37446) return "Intel(R) Iris(TM) Plus Graphics OpenGL Engine";
            return original.call(this, parameter);
          }
        });
      };

      patchWebGL(window.WebGLRenderingContext);
      patchWebGL(window.WebGL2RenderingContext);

      if (!patchMouseScreenXY || typeof MouseEvent === "undefined") {
        return;
      }

      const offsetX = 80 + Math.floor(Math.random() * 240);
      const offsetY = 60 + Math.floor(Math.random() * 180);

      const patchCoordinate = (prototype: MouseEvent, key: "screenX" | "screenY", fallbackOffset: number) => {
        const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
        try {
          Object.defineProperty(prototype, key, {
            configurable: true,
            enumerable: descriptor?.enumerable ?? true,
            get() {
              const nativeValue = descriptor?.get ? descriptor.get.call(this) : undefined;
              const clientKey = key === "screenX" ? "clientX" : "clientY";
              const windowKey = key === "screenX" ? "screenX" : "screenY";
              const scrollKey = key === "screenX" ? "scrollX" : "scrollY";
              const clientValue = typeof this[clientKey] === "number" ? this[clientKey] : 0;
              if (typeof nativeValue === "number" && Number.isFinite(nativeValue) && nativeValue !== clientValue) {
                return nativeValue;
              }
              const windowOffset = typeof window[windowKey] === "number" ? window[windowKey] : 0;
              const scrollOffset = typeof window[scrollKey] === "number" ? window[scrollKey] : 0;
              return Math.round(windowOffset + scrollOffset + clientValue + fallbackOffset);
            }
          });
        } catch {
          return;
        }
      };

      patchCoordinate(MouseEvent.prototype, "screenX", offsetX);
      patchCoordinate(MouseEvent.prototype, "screenY", offsetY);
      if (typeof PointerEvent !== "undefined" && PointerEvent.prototype !== MouseEvent.prototype) {
        patchCoordinate(PointerEvent.prototype as MouseEvent, "screenX", offsetX);
        patchCoordinate(PointerEvent.prototype as MouseEvent, "screenY", offsetY);
      }
    }, {
      patchMouseScreenXY: this.options.patchMouseScreenXY
    });
  }

  private async captureSessionStorageState(worker: LocalWorkerSession): Promise<SessionStorageState> {
    const nextState: SessionStorageState = { ...worker.sessionStorageState };
    for (const page of worker.context.pages()) {
      const snapshot = await page.evaluate((markerKey) => {
        try {
          const origin = window.location.origin;
          if (!origin || origin === "null") return null;
          const entries: Record<string, string> = {};
          for (let index = 0; index < window.sessionStorage.length; index += 1) {
            const key = window.sessionStorage.key(index);
            if (!key || key === markerKey) continue;
            const value = window.sessionStorage.getItem(key);
            if (value !== null) {
              entries[key] = value;
            }
          }
          return { origin, entries };
        } catch {
          return null;
        }
      }, SESSION_STORAGE_MARKER_KEY).catch(() => null);

      if (!snapshot?.origin) continue;
      nextState[snapshot.origin] = snapshot.entries ?? {};
    }
    return nextState;
  }

  private selectorValue(input: string): string {
    return input.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  private quoteXPath(input: string): string {
    if (!input.includes("'")) return `'${input}'`;
    if (!input.includes('"')) return `"${input}"`;
    return `concat(${input.split("'").map((part, index) => index === 0 ? `'${part}'` : `,"'",'${part}'`).join("")})`;
  }

  private selectorForStrategy(using: string, value: string): string {
    switch (using) {
      case "css selector":
        return value;
      case "id":
        return `[id="${this.selectorValue(value)}"]`;
      case "name":
        return `[name="${this.selectorValue(value)}"]`;
      case "class name":
        return `[class~="${this.selectorValue(value)}"]`;
      case "tag name":
        return value;
      case "link text":
        return `xpath=//a[contains(normalize-space(string(.)), ${this.quoteXPath(value)})]`;
      case "partial link text":
        return `xpath=//a[contains(normalize-space(string(.)), ${this.quoteXPath(value)})]`;
      case "xpath":
        return `xpath=${value}`;
      default:
        throw new Error(`unsupported webdriver locator strategy: ${using}`);
    }
  }

  private resolveWebDriverLocator(worker: LocalWorkerSession, ref: WorkerWebDriverElementRef): Locator | undefined {
    const selector = this.selectorForStrategy(ref.using, ref.value);
    if (ref.parentId) {
      const parent = worker.webDriverElements.get(ref.parentId);
      if (!parent) return undefined;
      const parentLocator = this.resolveWebDriverLocator(worker, parent);
      if (!parentLocator) return undefined;
      return parentLocator.locator(selector).nth(ref.index);
    }
    return worker.page.locator(selector).nth(ref.index);
  }

  private resolveWebDriverElement(worker: LocalWorkerSession, elementId: string): Locator | undefined {
    const ref = worker.webDriverElements.get(elementId);
    if (!ref) return undefined;
    return this.resolveWebDriverLocator(worker, ref);
  }

  private async resolveWebDriverElementHandle(worker: LocalWorkerSession, elementId: string) {
    const locator = this.resolveWebDriverElement(worker, elementId);
    if (!locator) return undefined;
    return await locator.elementHandle();
  }

  private getCurrentPage(worker: LocalWorkerSession): Page {
    return worker.pageIds.get(worker.currentPageId) ?? worker.page;
  }

  private getCurrentBrowsingContext(worker: LocalWorkerSession): Page | Frame {
    return worker.currentFrame ?? this.getCurrentPage(worker);
  }

  private async resolvePreferredLocator(worker: LocalWorkerSession, selector: string): Promise<Locator | undefined> {
    const locator = this.getCurrentBrowsingContext(worker).locator(selector);
    const count = await locator.count().catch(() => 0);
    if (count === 0) return undefined;
    for (let index = 0; index < Math.min(count, 5); index += 1) {
      const candidate = locator.nth(index);
      const visible = await candidate.isVisible().catch(() => false);
      if (visible) return candidate;
    }
    return locator.first();
  }

  private async robustClick(locator: Locator): Promise<boolean> {
    try {
      await locator.click({ timeout: 5000 });
      return true;
    } catch {}

    try {
      await locator.scrollIntoViewIfNeeded();
      await locator.click({ timeout: 3000, force: true });
      return true;
    } catch {}

    try {
      await locator.dispatchEvent("click");
      return true;
    } catch {}

    try {
      await locator.evaluate((element) => {
        if (element instanceof HTMLElement) {
          element.click();
          return;
        }
        element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
      });
      return true;
    } catch {
      return false;
    }
  }

  private resolveExecutablePath(): string {
    const configured = this.options.executablePath?.trim();
    if (configured) {
      return configured;
    }
    return chromium.executablePath();
  }

  private waitForDevToolsEndpoint(process: ChildProcessWithoutNullStreams): Promise<string> {
    return new Promise((resolve, reject) => {
      let stderr = "";

      const cleanup = () => {
        clearTimeout(timeout);
        process.stderr.removeListener("data", onData);
        process.removeListener("error", onError);
        process.removeListener("exit", onExit);
      };

      const onData = (chunk: Buffer | string) => {
        stderr += String(chunk);
        const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (!match) return;
        cleanup();
        resolve(match[1]);
      };

      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        reject(new Error(`chromium exited before CDP was ready (code=${code ?? "null"}, signal=${signal ?? "null"}): ${stderr.trim()}`));
      };

      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`timed out waiting for chromium DevTools endpoint after ${this.options.launchTimeoutMs}ms`));
      }, this.options.launchTimeoutMs);

      process.stderr.on("data", onData);
      process.on("error", onError);
      process.on("exit", onExit);
    });
  }

  private async pageTitle(page: Page): Promise<string> {
    try {
      return await page.title();
    } catch {
      return page.url();
    }
  }

  private async pageFavicon(page: Page): Promise<string> {
    try {
      return await page.evaluate(() => {
        const icon = document.querySelector<HTMLLinkElement>("link[rel*='icon']");
        return icon?.href ?? "";
      });
    } catch {
      return "";
    }
  }

  private attachDownloadHandler(worker: LocalWorkerSession, page: Page): void {
    page.on("download", async (download: Download) => {
      try {
        const path = await download.path();
        if (!path) return;
        worker.downloads.push({
          id: randomUUID(),
          filename: download.suggestedFilename(),
          path,
          createdAt: new Date()
        });
      } catch {
        return;
      }
    });
  }

  private registerPage(worker: LocalWorkerSession, page: Page): string {
    const existing = worker.pageLookup.get(page);
    if (existing) return existing;

    const pageId = `page-${randomUUID()}`;
    worker.pageIds.set(pageId, page);
    worker.pageLookup.set(page, pageId);
    this.attachDownloadHandler(worker, page);
    void this.applyPageStealthHeaders(page);
    page.on("close", () => {
      worker.pageIds.delete(pageId);
    });
    return pageId;
  }

  private async launchWorker(sessionId: string, options?: WorkerAcquireOptions): Promise<LocalWorkerSession> {
    const executablePath = this.resolveExecutablePath();
    const userDataDir = await mkdtemp(join(tmpdir(), "liulanqi-browser-"));
    const downloadDir = join(userDataDir, "downloads");
    if (options?.seedUserDataDir) {
      await cp(options.seedUserDataDir, userDataDir, { recursive: true, force: true }).catch(() => undefined);
    }
    const sessionStorageState = await this.loadSessionStorageState(userDataDir);
    const args = [
      `--user-data-dir=${userDataDir}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-blink-features=AutomationControlled",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-extensions",
      "--disable-default-apps",
      "about:blank"
    ];

    if (this.options.headless) {
      args.unshift("--headless=new");
    }

    const process = spawn(executablePath, args, {
      stdio: ["ignore", "ignore", "pipe"]
    });

    try {
      const debugEndpoint = await this.waitForDevToolsEndpoint(process);
      const browser = await chromium.connectOverCDP(debugEndpoint);
      const context = browser.contexts()[0];
      if (!context) {
        await browser.close().catch(() => undefined);
        throw new Error("chromium did not expose a default browser context over CDP");
      }
      await this.installSessionStorageRestore(context, sessionStorageState);
      await this.installStealthPatches(context);

      const page = context.pages()[0] ?? await context.newPage();
      const worker: LocalWorkerSession = {
        lease: {
          workerId: `pw-${randomUUID()}`,
          debugEndpoint
        },
        process,
        browser,
        context,
        page,
        currentPageId: "",
        currentFrame: undefined,
        userDataDir,
        pageIds: new Map<string, Page>(),
        pageLookup: new WeakMap<Page, string>(),
        webDriverElements: new Map<string, WorkerWebDriverElementRef>(),
        downloadDir,
        downloads: [],
        sessionStorageState
      };
      worker.currentPageId = this.registerPage(worker, page);
      for (const existingPage of context.pages()) {
        const pageId = this.registerPage(worker, existingPage);
        if (!worker.currentPageId) worker.currentPageId = pageId;
      }
      context.on("page", (nextPage: Page) => {
        const pageId = this.registerPage(worker, nextPage);
        worker.currentPageId = pageId;
        worker.page = nextPage;
        worker.currentFrame = undefined;
      });
      return worker;
    } catch (error) {
      process.kill("SIGKILL");
      await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  private getWorker(sessionId: string): LocalWorkerSession {
    const worker = this.workers.get(sessionId);
    if (!worker) {
      throw new Error(`worker lease not found for session ${sessionId}`);
    }
    return worker;
  }

  private async waitForProcessExit(process: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<boolean> {
    if (process.exitCode !== null || process.signalCode !== null) return true;

    return await new Promise((resolve) => {
      const timeout = setTimeout(() => {
        process.removeListener("exit", onExit);
        resolve(false);
      }, timeoutMs);

      const onExit = () => {
        clearTimeout(timeout);
        resolve(true);
      };

      process.on("exit", onExit);
    });
  }

  async acquire(sessionId: string, options?: WorkerAcquireOptions): Promise<WorkerLease> {
    const existing = this.workers.get(sessionId);
    if (existing) {
      return existing.lease;
    }

    const worker = await this.launchWorker(sessionId, options);
    this.workers.set(sessionId, worker);
    return worker.lease;
  }

  async release(sessionId: string, options?: WorkerReleaseOptions): Promise<void> {
    const worker = this.workers.get(sessionId);
    if (!worker) return;

    this.workers.delete(sessionId);
    worker.sessionStorageState = await this.captureSessionStorageState(worker);
    await this.persistSessionStorageState(worker.userDataDir, worker.sessionStorageState).catch(() => undefined);
    await worker.browser.close().catch(() => undefined);
    if (worker.process.exitCode === null && worker.process.signalCode === null) {
      worker.process.kill("SIGTERM");
      const exited = await this.waitForProcessExit(worker.process, 5000);
      if (!exited && worker.process.exitCode === null && worker.process.signalCode === null) {
        worker.process.kill("SIGKILL");
        await this.waitForProcessExit(worker.process, 1000);
      }
    }
    if (options?.persistUserDataDir) {
      await rm(options.persistUserDataDir, { recursive: true, force: true }).catch(() => undefined);
      await cp(worker.userDataDir, options.persistUserDataDir, { recursive: true, force: true }).catch(() => undefined);
    }
    await rm(worker.userDataDir, { recursive: true, force: true }).catch(() => undefined);
  }

  async navigate(sessionId: string, url: string): Promise<void> {
    const worker = this.getWorker(sessionId);
    const page = this.getCurrentPage(worker);
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 30000
    });
    worker.page = page;
    worker.currentFrame = undefined;
  }

  async goBack(sessionId: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    const page = this.getCurrentPage(worker);
    await page.goBack({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => undefined);
    worker.currentFrame = undefined;
    return page.url();
  }

  async getCurrentWindowHandle(sessionId: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    return worker.currentPageId;
  }

  async getWindowHandles(sessionId: string): Promise<string[]> {
    const worker = this.getWorker(sessionId);
    return [...worker.pageIds.keys()];
  }

  async switchWindow(sessionId: string, handle: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const page = worker.pageIds.get(handle);
    if (!page) return false;
    worker.currentPageId = handle;
    worker.page = page;
    worker.currentFrame = undefined;
    return true;
  }

  async createWindow(sessionId: string, _type: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    const page = await worker.context.newPage();
    const handle = this.registerPage(worker, page);
    worker.currentPageId = handle;
    worker.page = page;
    worker.currentFrame = undefined;
    return handle;
  }

  async closeCurrentWindow(sessionId: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const page = worker.pageIds.get(worker.currentPageId);
    if (!page) return false;
    const closingHandle = worker.currentPageId;
    await page.close();
    const [nextHandle] = worker.pageIds.keys();
    if (nextHandle && nextHandle !== closingHandle) {
      const nextPage = worker.pageIds.get(nextHandle);
      if (nextPage) {
        worker.currentPageId = nextHandle;
        worker.page = nextPage;
      }
    }
    worker.currentFrame = undefined;
    return true;
  }

  async getActiveWebDriverElement(sessionId: string): Promise<WorkerWebDriverElement | undefined> {
    const worker = this.getWorker(sessionId);
    const id = randomUUID();
    const context = this.getCurrentBrowsingContext(worker);
    const active = await context.locator(":focus").count().catch(() => 0);
    if (active === 0) return undefined;
    worker.webDriverElements.set(id, { selector: ":focus", using: "css selector", value: ":focus", index: 0 });
    return { id };
  }

  async getWindowRect(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const worker = this.getWorker(sessionId);
    const viewport = this.getCurrentPage(worker).viewportSize();
    return {
      x: 0,
      y: 0,
      width: viewport?.width ?? 1280,
      height: viewport?.height ?? 720
    };
  }

  async setWindowRect(sessionId: string, rect: { x?: number; y?: number; width?: number; height?: number }): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const worker = this.getWorker(sessionId);
    const current = await this.getWindowRect(sessionId);
    if (!current) return undefined;
    const next = {
      x: rect.x ?? current.x,
      y: rect.y ?? current.y,
      width: rect.width ?? current.width,
      height: rect.height ?? current.height
    };
    await this.getCurrentPage(worker).setViewportSize({ width: next.width, height: next.height });
    return next;
  }

  async maximizeWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.setWindowRect(sessionId, { x: 0, y: 0, width: 1440, height: 900 });
  }

  async minimizeWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.setWindowRect(sessionId, { x: 0, y: 0, width: 800, height: 600 });
  }

  async fullscreenWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.setWindowRect(sessionId, { x: 0, y: 0, width: 1920, height: 1080 });
  }

  async switchFrame(sessionId: string, id: unknown): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const page = this.getCurrentPage(worker);
    if (id === null) {
      worker.currentFrame = undefined;
      return true;
    }

    if (typeof id === "number") {
      const frames = page.mainFrame().childFrames();
      const frame = frames[id];
      if (!frame) return false;
      worker.currentFrame = frame;
      return true;
    }

    const elementId = typeof id === "object" && id !== null
      ? ((id as Record<string, unknown>)["element-6066-11e4-a52e-4f735466cecf"] ?? (id as Record<string, unknown>).ELEMENT)
      : undefined;
    if (typeof elementId === "string") {
      const handle = await this.resolveWebDriverElementHandle(worker, elementId);
      const frame = await handle?.contentFrame();
      if (!frame) return false;
      worker.currentFrame = frame;
      return true;
    }

    return false;
  }

  async switchParentFrame(sessionId: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    if (!worker.currentFrame) {
      return true;
    }
    const parent = worker.currentFrame.parentFrame();
    if (!parent || parent === this.getCurrentPage(worker).mainFrame()) {
      worker.currentFrame = undefined;
      return true;
    }
    worker.currentFrame = parent;
    return true;
  }

  async goForward(sessionId: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    const page = this.getCurrentPage(worker);
    await page.goForward({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => undefined);
    worker.currentFrame = undefined;
    return page.url();
  }

  async refresh(sessionId: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    const page = this.getCurrentPage(worker);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
    worker.currentFrame = undefined;
    return page.url();
  }

  async clickSelector(sessionId: string, selector: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const locator = await this.resolvePreferredLocator(worker, selector);
    if (!locator) return false;
    return await this.robustClick(locator);
  }

  async typeIntoSelector(sessionId: string, selector: string, text: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const locator = await this.resolvePreferredLocator(worker, selector);
    if (!locator) return false;
    try {
      await locator.fill(text, { timeout: 5000 });
      return true;
    } catch {
      try {
        await locator.click({ force: true, timeout: 3000 });
        await locator.fill(text, { timeout: 3000 });
        return true;
      } catch {
        return false;
      }
    }
  }

  async pressSelector(sessionId: string, selector: string, key: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const locator = await this.resolvePreferredLocator(worker, selector);
    if (!locator) return false;
    try {
      await locator.press(key, { timeout: 5000 });
      return true;
    } catch {
      try {
        await locator.focus();
        await locator.press(key, { timeout: 3000 });
        return true;
      } catch {
        return false;
      }
    }
  }

  async readSelector(
    sessionId: string,
    selector: string,
    field: "text" | "value" | "href" | "html" | "attribute",
    attribute?: string
  ): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    const locator = this.getCurrentBrowsingContext(worker).locator(selector).first();
    if (await locator.count() === 0) return undefined;
    switch (field) {
      case "text":
        return (await locator.textContent()) ?? "";
      case "value":
        return await locator.inputValue().catch(async () => await locator.getAttribute("value") ?? "");
      case "href":
        return await locator.getAttribute("href") ?? "";
      case "html":
        return await locator.evaluate((element) => element.outerHTML);
      case "attribute":
        return attribute ? await locator.getAttribute(attribute) ?? "" : "";
    }
  }

  async readManySelectors(
    sessionId: string,
    items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>
  ): Promise<Array<{ selector: string; value: string }>> {
    return await Promise.all(
      items.map(async (item) => ({
        selector: item.selector,
        value: (await this.readSelector(sessionId, item.selector, item.field, item.attribute)) ?? ""
      }))
    );
  }

  async snapshotSession(sessionId: string): Promise<BrowserPageSnapshot | undefined> {
    const worker = this.getWorker(sessionId);
    const snapshotScript = `(() => {
      const isVisible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      };

      const escapeXPathText = (value) => {
        if (!value.includes("'")) return "'" + value + "'";
        if (!value.includes('"')) return '"' + value + '"';
        return "concat(" + value.split("'").map((part, index) => {
          if (index === 0) return "'" + part + "'";
          return ",\\"'\\",'" + part + "'";
        }).join("") + ")";
      };

      const selectorFor = (element) => {
        if (element.id) return "#" + CSS.escape(element.id);
        if (element.getAttribute("data-testid")) return '[data-testid="' + CSS.escape(element.getAttribute("data-testid") || "") + '"]';
        if (element.getAttribute("name")) return element.tagName.toLowerCase() + '[name="' + CSS.escape(element.getAttribute("name") || "") + '"]';
        if (element.getAttribute("aria-label")) return element.tagName.toLowerCase() + '[aria-label="' + CSS.escape(element.getAttribute("aria-label") || "") + '"]';
        if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.placeholder) {
          return element.tagName.toLowerCase() + '[placeholder="' + CSS.escape(element.placeholder || "") + '"]';
        }
        const text = (element.textContent || "").replace(/\\s+/g, " ").trim();
        if (text && text.length <= 80) {
          if (element.tagName === "BUTTON") return "xpath=//button[normalize-space(.)=" + escapeXPathText(text) + "]";
          if (element.tagName === "A") return "xpath=//a[normalize-space(.)=" + escapeXPathText(text) + "]";
        }
        const parts = [];
        let current = element;
        while (current && parts.length < 4) {
          const tag = current.tagName.toLowerCase();
          const parent = current.parentElement;
          if (!parent) {
            parts.unshift(tag);
            break;
          }
          const siblings = [...parent.children].filter((candidate) => candidate.tagName === current.tagName);
          const index = siblings.indexOf(current) + 1;
          parts.unshift(tag + ':nth-of-type(' + index + ')');
          current = parent;
        }
        return parts.join(" > ");
      };

      const elements = [...document.querySelectorAll("a,button,input,textarea,select,[role='button'],[contenteditable='true']")]
        .filter(isVisible)
        .slice(0, 25)
        .map((element) => ({
          selector: selectorFor(element),
          tagName: element.tagName.toLowerCase(),
          text: (element.textContent || "").replace(/\\s+/g, " ").trim(),
          type: element instanceof HTMLInputElement ? element.type : undefined,
          placeholder: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? (element.placeholder || undefined) : undefined,
          href: element instanceof HTMLAnchorElement ? element.href : undefined,
          value: element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : undefined,
          ariaLabel: element.getAttribute("aria-label") || undefined
        }));

      return {
        url: window.location.href,
        title: document.title,
        text: (document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 5000),
        elements
      };
    })()`;

    const snapshot = await this.getCurrentBrowsingContext(worker).evaluate(snapshotScript) as BrowserPageSnapshot;

    return snapshot;
  }

  async extract(sessionId: string, instruction: string): Promise<string> {
    const worker = this.getWorker(sessionId);
    const snapshot = await worker.page.evaluate(() => ({
      title: document.title,
      url: window.location.href,
      bodyText: document.body?.innerText?.replace(/\s+/g, " ").trim().slice(0, 4000) ?? ""
    }));

    const normalizedInstruction = instruction.toLowerCase();
    if (normalizedInstruction.includes("title") || normalizedInstruction.includes("标题")) {
      return snapshot.title;
    }
    if (normalizedInstruction.includes("url") || normalizedInstruction.includes("链接")) {
      return snapshot.url;
    }
    if (normalizedInstruction.includes("text") || normalizedInstruction.includes("正文")) {
      return snapshot.bodyText;
    }

    return JSON.stringify({
      instruction,
      ...snapshot
    });
  }

  async setViewport(sessionId: string, width: number, height: number): Promise<void> {
    const worker = this.getWorker(sessionId);
    await this.getCurrentPage(worker).setViewportSize({ width, height });
  }

  async getPageSource(sessionId: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    return await this.getCurrentBrowsingContext(worker).content();
  }

  async listPages(sessionId: string): Promise<WorkerPageInfo[]> {
    const worker = this.getWorker(sessionId);
    const entries = [...worker.pageIds.entries()];
    const pages = await Promise.all(entries.map(async ([id, page]) => ({
      id,
      url: page.url(),
      title: await this.pageTitle(page),
      faviconUrl: await this.pageFavicon(page)
    })));
    return pages;
  }

  async captureScreenshot(sessionId: string, pageId?: string, options?: { fullPage?: boolean }): Promise<Uint8Array | undefined> {
    const worker = this.getWorker(sessionId);
    const page = pageId ? worker.pageIds.get(pageId) : this.getCurrentPage(worker);
    if (!page) return undefined;
    return await page.screenshot({
      type: "png",
      animations: "disabled",
      fullPage: options?.fullPage ?? false
    });
  }

  async listDownloads(sessionId: string): Promise<WorkerDownloadInfo[]> {
    const worker = this.getWorker(sessionId);
    return [...worker.downloads];
  }

  async findWebDriverElements(sessionId: string, using: string, value: string): Promise<WorkerWebDriverElement[]> {
    const worker = this.getWorker(sessionId);
    const selector = this.selectorForStrategy(using, value);
    const locator = this.getCurrentBrowsingContext(worker).locator(selector);
    const count = await locator.count();
    const refs: WorkerWebDriverElement[] = [];
    for (let index = 0; index < count; index += 1) {
      const id = randomUUID();
      worker.webDriverElements.set(id, { using, value, index });
      refs.push({ id });
    }
    return refs;
  }

  async findChildWebDriverElements(sessionId: string, parentElementId: string, using: string, value: string): Promise<WorkerWebDriverElement[]> {
    const worker = this.getWorker(sessionId);
    const parent = this.resolveWebDriverElement(worker, parentElementId);
    if (!parent) return [];
    const selector = this.selectorForStrategy(using, value);
    const locator = parent.locator(selector);
    const count = await locator.count();
    const refs: WorkerWebDriverElement[] = [];
    for (let index = 0; index < count; index += 1) {
      const id = randomUUID();
      worker.webDriverElements.set(id, { using, value, index, parentId: parentElementId });
      refs.push({ id });
    }
    return refs;
  }

  async getWebDriverElementText(sessionId: string, elementId: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    const locator = this.resolveWebDriverElement(worker, elementId);
    if (!locator) return undefined;
    return (await locator.textContent()) ?? "";
  }

  async getWebDriverElementTagName(sessionId: string, elementId: string): Promise<string | undefined> {
    const worker = this.getWorker(sessionId);
    const locator = this.resolveWebDriverElement(worker, elementId);
    if (!locator) return undefined;
    return await locator.evaluate((element) => element.tagName.toLowerCase());
  }

  async getWebDriverElementAttribute(sessionId: string, elementId: string, name: string): Promise<string | null | undefined> {
    const worker = this.getWorker(sessionId);
    const locator = this.resolveWebDriverElement(worker, elementId);
    if (!locator) return undefined;
    return await locator.getAttribute(name);
  }

  async clickWebDriverElement(sessionId: string, elementId: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const locator = this.resolveWebDriverElement(worker, elementId);
    if (!locator) return false;
    await locator.click();
    return true;
  }

  async clearWebDriverElement(sessionId: string, elementId: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const locator = this.resolveWebDriverElement(worker, elementId);
    if (!locator) return false;
    await locator.fill("");
    return true;
  }

  async typeIntoWebDriverElement(sessionId: string, elementId: string, text: string): Promise<boolean> {
    const worker = this.getWorker(sessionId);
    const locator = this.resolveWebDriverElement(worker, elementId);
    if (!locator) return false;
    await locator.fill(text);
    return true;
  }

  async executeWebDriverScript(sessionId: string, script: string, args: unknown[]): Promise<unknown> {
    const worker = this.getWorker(sessionId);
    const source = JSON.stringify(script);
    const values = JSON.stringify(args);
    return await this.getCurrentBrowsingContext(worker).evaluate(`(() => {
      const __args = ${values};
      const __source = ${source};
      const __fn = new Function("return function(){ " + __source + " }")();
      return __fn.apply(null, __args);
    })()`);
  }

  async executeWebDriverAsyncScript(sessionId: string, script: string, args: unknown[], timeoutMs: number): Promise<unknown> {
    const worker = this.getWorker(sessionId);
    const source = JSON.stringify(script);
    const values = JSON.stringify(args);
    return await this.getCurrentBrowsingContext(worker).evaluate(`(() => {
      return new Promise((resolve, reject) => {
        const __args = ${values};
        const __source = ${source};
        const __timer = setTimeout(() => reject(new Error("script timeout after ${timeoutMs}ms")), ${timeoutMs});
        const __done = (value) => {
          clearTimeout(__timer);
          resolve(value);
        };
        try {
          const __fn = new Function("return function(){ " + __source + " }")();
          __fn.apply(null, __args.concat([__done]));
        } catch (error) {
          clearTimeout(__timer);
          reject(error);
        }
      });
    })()`);
  }

  async getCookies(sessionId: string): Promise<WorkerCookie[]> {
    const worker = this.getWorker(sessionId);
    const currentUrl = this.getCurrentPage(worker).url();
    const cookies = currentUrl.startsWith("http")
      ? await worker.context.cookies([currentUrl])
      : await worker.context.cookies();
    return cookies.map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      path: cookie.path,
      domain: cookie.domain,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      expiry: cookie.expires,
      sameSite: cookie.sameSite
    }));
  }

  async addCookie(sessionId: string, cookie: WorkerCookie): Promise<void> {
    const worker = this.getWorker(sessionId);
    const currentUrl = this.getCurrentPage(worker).url();
    const sameSite: "Strict" | "Lax" | "None" | undefined =
      cookie.sameSite === "Strict" || cookie.sameSite === "Lax" || cookie.sameSite === "None"
      ? cookie.sameSite
      : undefined;
    const normalized = {
      ...cookie,
      sameSite,
      url: cookie.domain || cookie.path ? undefined : currentUrl.startsWith("http") ? currentUrl : "https://example.com"
    };
    await worker.context.addCookies([normalized]);
  }

  async deleteCookie(sessionId: string, name: string): Promise<void> {
    const current = await this.getCookies(sessionId);
    await this.deleteAllCookies(sessionId);
    const rest = current.filter((cookie) => cookie.name !== name);
    for (const cookie of rest) {
      await this.addCookie(sessionId, cookie);
    }
  }

  async deleteAllCookies(sessionId: string): Promise<void> {
    const worker = this.getWorker(sessionId);
    await worker.context.clearCookies();
  }

  getUploadPath(sessionId: string, filename: string): string | undefined {
    const worker = this.workers.get(sessionId);
    if (!worker) return undefined;
    return join(worker.userDataDir, "uploads", filename);
  }

  async writeUploadedFile(sessionId: string, filename: string, content: Uint8Array): Promise<string | undefined> {
    const destination = this.getUploadPath(sessionId, filename);
    if (!destination) return undefined;
    await mkdir(join(this.getWorker(sessionId).userDataDir, "uploads"), { recursive: true });
    await writeFile(destination, Buffer.from(content).toString("base64"), "base64");
    return destination;
  }

  getLease(sessionId: string): WorkerLease | undefined {
    return this.workers.get(sessionId)?.lease;
  }
}
