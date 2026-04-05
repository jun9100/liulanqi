import { randomUUID } from "node:crypto";
import type { BrowserPageSnapshot, BrowserSession, BrowserSessionEvent } from "@liulanqi/shared";

export interface BrowserRuntimeStats {
  activeSessions: number;
  closedSessions: number;
  expiredSessions: number;
  totalSessions: number;
}

export interface BrowserScreenshotOptions {
  fullPage?: boolean;
}

export interface BrowserRuntime {
  createSession(): Promise<BrowserSession>;
  getSession(sessionId: string): Promise<BrowserSession | undefined>;
  listSessions(): Promise<BrowserSession[]>;
  navigateSession(sessionId: string, url: string): Promise<BrowserSession | undefined>;
  goBack(sessionId: string): Promise<boolean>;
  goForward(sessionId: string): Promise<boolean>;
  refreshSession(sessionId: string): Promise<boolean>;
  clickSession(sessionId: string, selector: string): Promise<boolean>;
  typeIntoSession(sessionId: string, selector: string, text: string): Promise<boolean>;
  pressSession(sessionId: string, selector: string, key: string): Promise<boolean>;
  readFromSession(
    sessionId: string,
    selector: string,
    field: "text" | "value" | "href" | "html" | "attribute",
    attribute?: string
  ): Promise<string | undefined>;
  readManyFromSession(
    sessionId: string,
    items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>
  ): Promise<Array<{ selector: string; value: string }>>;
  captureScreenshot(sessionId: string, options?: BrowserScreenshotOptions): Promise<Uint8Array | undefined>;
  snapshotSession(sessionId: string): Promise<BrowserPageSnapshot | undefined>;
  extractFromSession(sessionId: string, instruction: string): Promise<string | undefined>;
  heartbeatSession(sessionId: string): Promise<BrowserSession | undefined>;
  closeSession(sessionId: string): Promise<boolean>;
  listSessionEvents(sessionId: string): Promise<BrowserSessionEvent[]>;
  getStats(): Promise<BrowserRuntimeStats>;
}

class MockBrowserRuntime implements BrowserRuntime {
  private readonly sessionStore = new Map<string, BrowserSession>();
  private readonly eventStore = new Map<string, BrowserSessionEvent[]>();
  private readonly interactionState = new Map<string, { inputValue: string; outputText: string }>();
  private readonly mockScreenshot = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9P2ukAAAAASUVORK5CYII=",
    "base64"
  );

  constructor(
    private readonly sessionTtlMs: number,
    private readonly maxConcurrentSessions: number
  ) {}

  private appendEvent(sessionId: string, type: BrowserSessionEvent["type"], payload?: Record<string, string>): void {
    const next: BrowserSessionEvent = {
      sessionId,
      type,
      payload,
      createdAt: new Date()
    };

    const events = this.eventStore.get(sessionId) ?? [];
    this.eventStore.set(sessionId, [...events, next]);
  }

  private isExpired(session: BrowserSession): boolean {
    return session.expiresAt.getTime() <= Date.now();
  }

  private expireSession(sessionId: string, session: BrowserSession): BrowserSession {
    const expired: BrowserSession = {
      ...session,
      status: "expired"
    };
    this.sessionStore.set(sessionId, expired);
    this.appendEvent(sessionId, "expired");
    return expired;
  }

  private touchSession(session: BrowserSession): BrowserSession {
    const now = new Date();
    return {
      ...session,
      status: "active",
      lastActiveAt: now,
      expiresAt: new Date(now.getTime() + this.sessionTtlMs)
    };
  }

  private ensureUsableSession(sessionId: string): BrowserSession | undefined {
    const session = this.sessionStore.get(sessionId);
    if (!session) return undefined;
    if (session.status !== "active") return undefined;
    if (!this.isExpired(session)) return session;
    this.expireSession(sessionId, session);
    return undefined;
  }

  private countActiveSessions(): number {
    let active = 0;
    for (const session of this.sessionStore.values()) {
      if (session.status === "active") {
        if (this.isExpired(session)) continue;
        active += 1;
      }
    }
    return active;
  }

  private getSnapshot(sessionId: string, url: string | undefined): BrowserPageSnapshot {
    const currentUrl = url ?? "about:blank";
    if (currentUrl.startsWith("https://example.com")) {
      return {
        url: "https://example.com/",
        title: "Example Domain",
        text: "Example Domain This domain is for use in documentation examples without needing permission. Avoid use in operations. Learn more",
        elements: [
          { selector: "h1", tagName: "h1", text: "Example Domain" },
          { selector: "a", tagName: "a", text: "Learn more", href: "https://iana.org/domains/example" }
        ]
      };
    }

    if (currentUrl.startsWith("https://webdriver.local.test/interaction")) {
      const state = this.interactionState.get(sessionId) ?? { inputValue: "", outputText: "idle" };
      this.interactionState.set(sessionId, state);
      return {
        url: currentUrl,
        title: "Interaction Test",
        text: `Interaction Test ${state.inputValue} ${state.outputText}`.trim(),
        elements: [
          { selector: "#name", tagName: "input", value: state.inputValue, type: "text" },
          { selector: "#commit", tagName: "button", text: "Commit" },
          { selector: "#output", tagName: "span", text: state.outputText }
        ]
      };
    }

    return {
      url: currentUrl,
      title: currentUrl === "about:blank" ? "Blank Page" : currentUrl,
      text: "",
      elements: []
    };
  }

  async createSession(): Promise<BrowserSession> {
    if (this.countActiveSessions() >= this.maxConcurrentSessions) {
      throw new Error(`session capacity reached: ${this.maxConcurrentSessions}`);
    }

    const now = new Date();
    const session: BrowserSession = {
      id: randomUUID(),
      status: "active",
      createdAt: now,
      lastActiveAt: now,
      expiresAt: new Date(now.getTime() + this.sessionTtlMs)
    };
    this.sessionStore.set(session.id, session);
    this.appendEvent(session.id, "created", {
      ttlMs: String(this.sessionTtlMs),
      maxConcurrentSessions: String(this.maxConcurrentSessions)
    });
    return session;
  }

  async getSession(sessionId: string): Promise<BrowserSession | undefined> {
    const session = this.sessionStore.get(sessionId);
    if (!session) return undefined;
    if (session.status === "active" && this.isExpired(session)) {
      return this.expireSession(sessionId, session);
    }
    return session;
  }

  async listSessions(): Promise<BrowserSession[]> {
    const sessions = [...this.sessionStore.values()];
    return Promise.all(sessions.map(async (session) => (await this.getSession(session.id)) ?? session));
  }

  async navigateSession(sessionId: string, url: string): Promise<BrowserSession | undefined> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return undefined;

    const touched = this.touchSession(session);
    const next: BrowserSession = { ...touched, currentUrl: url };
    this.sessionStore.set(sessionId, next);
    if (url.startsWith("https://webdriver.local.test/interaction")) {
      this.interactionState.set(sessionId, { inputValue: "", outputText: "idle" });
    }
    this.appendEvent(sessionId, "navigated", { url });
    return next;
  }

  async clickSession(sessionId: string, selector: string): Promise<boolean> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return false;

    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    if (selector === "a" && next.currentUrl?.startsWith("https://example.com")) {
      next.currentUrl = "https://iana.org/domains/example";
      this.sessionStore.set(sessionId, next);
    }
    if (selector === "#commit") {
      const state = this.interactionState.get(sessionId);
      if (state) state.outputText = state.inputValue || "empty";
    }
    this.appendEvent(sessionId, "extracted", { selector, action: "click" });
    return true;
  }

  async pressSession(sessionId: string, selector: string, key: string): Promise<boolean> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return false;
    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    if (selector === "#name" && key === "Enter") {
      const state = this.interactionState.get(sessionId);
      if (state) state.outputText = state.inputValue || "empty";
    }
    this.appendEvent(sessionId, "extracted", { selector, action: "press", key });
    return true;
  }

  async readFromSession(
    sessionId: string,
    selector: string,
    field: "text" | "value" | "href" | "html" | "attribute",
    attribute?: string
  ): Promise<string | undefined> {
    const snapshot = await this.snapshotSession(sessionId);
    if (!snapshot) return undefined;
    const element = snapshot.elements.find((item) => item.selector === selector);
    if (!element) return undefined;
    switch (field) {
      case "text":
        return element.text ?? "";
      case "value":
        return element.value ?? "";
      case "href":
        return element.href ?? "";
      case "html":
        return `<${element.tagName}>${element.text ?? ""}</${element.tagName}>`;
      case "attribute":
        if (!attribute) return "";
        if (attribute === "href") return element.href ?? "";
        if (attribute === "value") return element.value ?? "";
        if (attribute === "ariaLabel") return element.ariaLabel ?? "";
        if (attribute === "placeholder") return element.placeholder ?? "";
        if (attribute === "type") return element.type ?? "";
        return "";
    }
  }

  async readManyFromSession(
    sessionId: string,
    items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>
  ): Promise<Array<{ selector: string; value: string }>> {
    const values = await Promise.all(
      items.map(async (item) => ({
        selector: item.selector,
        value: (await this.readFromSession(sessionId, item.selector, item.field, item.attribute)) ?? ""
      }))
    );
    return values;
  }

  async captureScreenshot(sessionId: string): Promise<Uint8Array | undefined> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return undefined;
    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    this.appendEvent(sessionId, "extracted", { action: "screenshot" });
    return this.mockScreenshot;
  }

  async goBack(sessionId: string): Promise<boolean> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return false;
    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    this.appendEvent(sessionId, "navigated", { action: "back" });
    return true;
  }

  async goForward(sessionId: string): Promise<boolean> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return false;
    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    this.appendEvent(sessionId, "navigated", { action: "forward" });
    return true;
  }

  async refreshSession(sessionId: string): Promise<boolean> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return false;
    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    this.appendEvent(sessionId, "navigated", { action: "refresh" });
    return true;
  }

  async typeIntoSession(sessionId: string, selector: string, text: string): Promise<boolean> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return false;

    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    if (selector === "#name") {
      const state = this.interactionState.get(sessionId) ?? { inputValue: "", outputText: "idle" };
      state.inputValue = text;
      this.interactionState.set(sessionId, state);
    }
    this.appendEvent(sessionId, "extracted", { selector, action: "type", text });
    return true;
  }

  async snapshotSession(sessionId: string): Promise<BrowserPageSnapshot | undefined> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return undefined;

    return this.getSnapshot(sessionId, session.currentUrl);
  }

  async extractFromSession(sessionId: string, instruction: string): Promise<string | undefined> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return undefined;

    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    this.appendEvent(sessionId, "extracted", { instruction });
    return `session:${sessionId} url:${next.currentUrl ?? "about:blank"} instruction:${instruction}`;
  }

  async heartbeatSession(sessionId: string): Promise<BrowserSession | undefined> {
    const session = this.ensureUsableSession(sessionId);
    if (!session) return undefined;

    const next = this.touchSession(session);
    this.sessionStore.set(sessionId, next);
    this.appendEvent(sessionId, "heartbeat", { ttlMs: String(this.sessionTtlMs) });
    return next;
  }

  async closeSession(sessionId: string): Promise<boolean> {
    const session = this.sessionStore.get(sessionId);
    if (!session || session.status !== "active") {
      return false;
    }

    const next: BrowserSession = {
      ...session,
      status: "closed"
    };
    this.sessionStore.set(sessionId, next);
    this.appendEvent(sessionId, "closed");
    return true;
  }

  async listSessionEvents(sessionId: string): Promise<BrowserSessionEvent[]> {
    return this.eventStore.get(sessionId) ?? [];
  }

  async getStats(): Promise<BrowserRuntimeStats> {
    let activeSessions = 0;
    let closedSessions = 0;
    let expiredSessions = 0;

    for (const session of await this.listSessions()) {
      if (session.status === "active") activeSessions += 1;
      if (session.status === "closed") closedSessions += 1;
      if (session.status === "expired") expiredSessions += 1;
    }

    return {
      activeSessions,
      closedSessions,
      expiredSessions,
      totalSessions: this.sessionStore.size
    };
  }
}

class RemoteBrowserRuntime implements BrowserRuntime {
  constructor(
    private readonly baseUrl: string,
    private readonly accessToken?: string
  ) {}

  private async request(path: string, method: string, body?: Record<string, unknown>): Promise<unknown> {
    const headers: Record<string, string> = {
      "content-type": "application/json"
    };

    if (this.accessToken) {
      headers.authorization = `Bearer ${this.accessToken}`;
    }

    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`remote browser runtime request failed: ${response.status} ${text}`);
    }

    return response.status === 204 ? null : (await response.json() as unknown);
  }

  private async requestBinary(path: string): Promise<Uint8Array> {
    const headers: Record<string, string> = {};
    if (this.accessToken) {
      headers.authorization = `Bearer ${this.accessToken}`;
    }

    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "GET",
      headers
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`remote browser runtime request failed: ${response.status} ${text}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  private normalizeSession(payload: BrowserSession): BrowserSession {
    return {
      ...payload,
      createdAt: new Date(payload.createdAt),
      lastActiveAt: new Date(payload.lastActiveAt),
      expiresAt: new Date(payload.expiresAt)
    };
  }

  async createSession(): Promise<BrowserSession> {
    const payload = await this.request("/sessions", "POST") as BrowserSession;
    return this.normalizeSession(payload);
  }

  async getSession(sessionId: string): Promise<BrowserSession | undefined> {
    const payload = await this.request(`/sessions/${sessionId}`, "GET") as BrowserSession | null;
    if (!payload) return undefined;
    return this.normalizeSession(payload);
  }

  async listSessions(): Promise<BrowserSession[]> {
    const payload = await this.request("/sessions", "GET") as BrowserSession[];
    return payload.map((session) => this.normalizeSession(session));
  }

  async navigateSession(sessionId: string, url: string): Promise<BrowserSession | undefined> {
    const payload = await this.request(`/sessions/${sessionId}/navigate`, "POST", { url }) as BrowserSession;
    return this.normalizeSession(payload);
  }

  async goBack(sessionId: string): Promise<boolean> {
    await this.request(`/sessions/${sessionId}/back`, "POST");
    return true;
  }

  async goForward(sessionId: string): Promise<boolean> {
    await this.request(`/sessions/${sessionId}/forward`, "POST");
    return true;
  }

  async refreshSession(sessionId: string): Promise<boolean> {
    await this.request(`/sessions/${sessionId}/refresh`, "POST");
    return true;
  }

  async clickSession(sessionId: string, selector: string): Promise<boolean> {
    await this.request(`/sessions/${sessionId}/click`, "POST", { selector });
    return true;
  }

  async pressSession(sessionId: string, selector: string, key: string): Promise<boolean> {
    await this.request(`/sessions/${sessionId}/press`, "POST", { selector, key });
    return true;
  }

  async readFromSession(
    sessionId: string,
    selector: string,
    field: "text" | "value" | "href" | "html" | "attribute",
    attribute?: string
  ): Promise<string | undefined> {
    const payload = await this.request(`/sessions/${sessionId}/read`, "POST", {
      selector,
      field,
      attribute: attribute ?? ""
    }) as { value?: string };
    return payload.value;
  }

  async readManyFromSession(
    sessionId: string,
    items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>
  ): Promise<Array<{ selector: string; value: string }>> {
    const payload = await this.request(`/sessions/${sessionId}/read-many`, "POST", {
      items
    }) as { values?: Array<{ selector: string; value: string }> };
    return payload.values ?? [];
  }

  async captureScreenshot(sessionId: string, options?: BrowserScreenshotOptions): Promise<Uint8Array | undefined> {
    const query = options?.fullPage ? "?fullPage=1" : "";
    return await this.requestBinary(`/sessions/${sessionId}/screenshot${query}`);
  }

  async typeIntoSession(sessionId: string, selector: string, text: string): Promise<boolean> {
    await this.request(`/sessions/${sessionId}/type`, "POST", { selector, text });
    return true;
  }

  async snapshotSession(sessionId: string): Promise<BrowserPageSnapshot | undefined> {
    return await this.request(`/sessions/${sessionId}/snapshot`, "GET") as BrowserPageSnapshot;
  }

  async extractFromSession(sessionId: string, instruction: string): Promise<string | undefined> {
    const payload = await this.request(`/sessions/${sessionId}/extract`, "POST", { instruction }) as { data?: string };
    return payload.data ?? "";
  }

  async heartbeatSession(sessionId: string): Promise<BrowserSession | undefined> {
    const payload = await this.request(`/sessions/${sessionId}/heartbeat`, "POST") as BrowserSession;
    return this.normalizeSession(payload);
  }

  async closeSession(sessionId: string): Promise<boolean> {
    await this.request(`/sessions/${sessionId}`, "DELETE");
    return true;
  }

  async listSessionEvents(sessionId: string): Promise<BrowserSessionEvent[]> {
    const payload = await this.request(`/sessions/${sessionId}/events`, "GET") as BrowserSessionEvent[];
    return payload.map((event) => ({ ...event, createdAt: new Date(event.createdAt) }));
  }

  async getStats(): Promise<BrowserRuntimeStats> {
    return await this.request("/sessions/stats", "GET") as BrowserRuntimeStats;
  }
}

export interface BrowserRuntimeFactoryOptions {
  provider: string;
  browserServiceUrl?: string;
  browserServiceAccessToken?: string;
  sessionTtlMs?: number;
  maxConcurrentSessions?: number;
}

export function createBrowserRuntime(options: BrowserRuntimeFactoryOptions): BrowserRuntime {
  if (options.provider === "remote") {
    if (!options.browserServiceUrl) {
      throw new Error("BROWSER_SERVICE_URL is required for remote browser provider");
    }

    return new RemoteBrowserRuntime(options.browserServiceUrl, options.browserServiceAccessToken);
  }

  return new MockBrowserRuntime(
    options.sessionTtlMs ?? 10 * 60 * 1000,
    options.maxConcurrentSessions ?? 5
  );
}
