import type { BrowserRuntime } from "@liulanqi/browser-runtime";
import { randomUUID } from "node:crypto";
import type { BrowserPageSnapshot, BrowserSession } from "@liulanqi/shared";
import type { PlaywrightWorkerPool, WorkerCookie, WorkerDownloadInfo, WorkerLease, WorkerPageInfo, WorkerWebDriverElement } from "./playwright-worker.js";
import { SessionRecordingStore } from "./recording.js";

interface CdpChannel {
  id: string;
  token: string;
  expiresAt: Date;
  connectedAt?: Date;
  closedAt?: Date;
}

export interface ManagedSession {
  session: BrowserSession;
  workerId: string;
  debugEndpoint: string;
}

export interface CreateSessionOptions {
  seedUserDataDir?: string;
}

export interface CloseSessionOptions {
  persistUserDataDir?: string;
}

export class BrowserSessionManager {
  private readonly channels = new Map<string, CdpChannel[]>();
  private readonly cdpMessages = new Map<string, Array<{ at: Date; direction: "in" | "out"; payload: string }>>();
  private readonly workerLeases = new Map<string, WorkerLease>();

  constructor(
    private readonly runtime: BrowserRuntime,
    private readonly workers: PlaywrightWorkerPool,
    private readonly recordings: SessionRecordingStore,
    private readonly cdpTokenTtlMs: number,
    private readonly maxMessagesPerSession: number
  ) {}

  private getValidChannels(sessionId: string): CdpChannel[] {
    const current = this.channels.get(sessionId) ?? [];
    const valid = current.filter((item) => item.expiresAt.getTime() > Date.now());
    this.channels.set(sessionId, valid);
    return valid;
  }


  private appendCdpMessage(sessionId: string, direction: "in" | "out", payload: string): void {
    const current = this.cdpMessages.get(sessionId) ?? [];
    const next = [...current, { at: new Date(), direction, payload }];
    const trimmed = next.slice(-this.maxMessagesPerSession);
    this.cdpMessages.set(sessionId, trimmed);
  }

  async createSession(options?: CreateSessionOptions): Promise<ManagedSession> {
    const session = await this.runtime.createSession();
    let worker: WorkerLease;
    try {
      worker = await this.workers.acquire(session.id, {
        seedUserDataDir: options?.seedUserDataDir
      });
    } catch (error) {
      await this.runtime.closeSession(session.id);
      throw error;
    }
    this.workerLeases.set(session.id, worker);
    this.recordings.appendTrace(session.id, {
      type: "session_created",
      at: new Date(),
      detail: { workerId: worker.workerId }
    });
    return {
      session,
      workerId: worker.workerId,
      debugEndpoint: worker.debugEndpoint
    };
  }

  async closeSession(sessionId: string, options?: CloseSessionOptions): Promise<boolean> {
    const closed = await this.runtime.closeSession(sessionId);
    if (!closed) return false;

    await this.workers.release(sessionId, {
      persistUserDataDir: options?.persistUserDataDir
    });
    this.workerLeases.delete(sessionId);
    this.channels.delete(sessionId);
    this.cdpMessages.delete(sessionId);
    this.recordings.appendTrace(sessionId, { type: "session_closed", at: new Date() });
    this.recordings.appendVideoSegment(sessionId, {
      startedAt: new Date(Date.now() - 1000),
      endedAt: new Date(),
      note: "placeholder video segment"
    });
    return true;
  }

  async navigate(sessionId: string, url: string): Promise<BrowserSession | undefined> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return undefined;

    await this.workers.navigate?.(sessionId, url);
    const session = await this.runtime.navigateSession(sessionId, url);
    if (!session) return undefined;
    this.recordings.appendTrace(sessionId, { type: "navigate", at: new Date(), detail: { url } });
    return session;
  }

  async click(sessionId: string, selector: string): Promise<boolean> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return false;
    const ok = await this.workers.clickSelector?.(sessionId, selector) ?? false;
    if (!ok) return false;
    await this.runtime.heartbeatSession(sessionId);
    this.recordings.appendTrace(sessionId, { type: "click", at: new Date(), detail: { selector } });
    return true;
  }

  async type(sessionId: string, selector: string, text: string): Promise<boolean> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return false;
    const ok = await this.workers.typeIntoSelector?.(sessionId, selector, text) ?? false;
    if (!ok) return false;
    await this.runtime.heartbeatSession(sessionId);
    this.recordings.appendTrace(sessionId, { type: "type", at: new Date(), detail: { selector } });
    return true;
  }

  async press(sessionId: string, selector: string, key: string): Promise<boolean> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return false;
    const ok = await this.workers.pressSelector?.(sessionId, selector, key) ?? false;
    if (!ok) return false;
    await this.runtime.heartbeatSession(sessionId);
    this.recordings.appendTrace(sessionId, { type: "press", at: new Date(), detail: { selector, key } });
    return true;
  }

  async read(
    sessionId: string,
    selector: string,
    field: "text" | "value" | "href" | "html" | "attribute",
    attribute?: string
  ): Promise<string | undefined> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return undefined;
    const value = await this.workers.readSelector?.(sessionId, selector, field, attribute);
    if (value === undefined) return undefined;
    await this.runtime.heartbeatSession(sessionId);
    this.recordings.appendTrace(sessionId, { type: "read", at: new Date(), detail: { selector, field } });
    return value;
  }

  async readMany(
    sessionId: string,
    items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>
  ): Promise<Array<{ selector: string; value: string }> | undefined> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return undefined;
    const values = await this.workers.readManySelectors?.(sessionId, items);
    if (!values) return undefined;
    await this.runtime.heartbeatSession(sessionId);
    this.recordings.appendTrace(sessionId, { type: "read_many", at: new Date() });
    return values;
  }

  async snapshot(sessionId: string): Promise<BrowserPageSnapshot | undefined> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return undefined;
    const snapshot = await this.workers.snapshotSession?.(sessionId);
    if (!snapshot) return undefined;
    await this.runtime.navigateSession(sessionId, snapshot.url);
    this.recordings.appendTrace(sessionId, { type: "snapshot", at: new Date() });
    return snapshot;
  }

  async setViewport(sessionId: string, width: number, height: number): Promise<void> {
    await this.workers.setViewport?.(sessionId, width, height);
    this.recordings.appendTrace(sessionId, {
      type: "viewport",
      at: new Date(),
      detail: {
        width: String(width),
        height: String(height)
      }
    });
  }

  async goBack(sessionId: string): Promise<string | undefined> {
    return await this.workers.goBack?.(sessionId);
  }

  async goForward(sessionId: string): Promise<string | undefined> {
    return await this.workers.goForward?.(sessionId);
  }

  async refresh(sessionId: string): Promise<string | undefined> {
    return await this.workers.refresh?.(sessionId);
  }

  async getCurrentWindowHandle(sessionId: string): Promise<string | undefined> {
    return await this.workers.getCurrentWindowHandle?.(sessionId);
  }

  async getWindowHandles(sessionId: string): Promise<string[]> {
    return await this.workers.getWindowHandles?.(sessionId) ?? [];
  }

  async switchWindow(sessionId: string, handle: string): Promise<boolean> {
    return await this.workers.switchWindow?.(sessionId, handle) ?? false;
  }

  async createWindow(sessionId: string, type: string): Promise<string | undefined> {
    return await this.workers.createWindow?.(sessionId, type);
  }

  async closeCurrentWindow(sessionId: string): Promise<boolean> {
    return await this.workers.closeCurrentWindow?.(sessionId) ?? false;
  }

  async getWindowRect(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.workers.getWindowRect?.(sessionId);
  }

  async setWindowRect(sessionId: string, rect: { x?: number; y?: number; width?: number; height?: number }): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.workers.setWindowRect?.(sessionId, rect);
  }

  async maximizeWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.workers.maximizeWindow?.(sessionId);
  }

  async minimizeWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.workers.minimizeWindow?.(sessionId);
  }

  async fullscreenWindow(sessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    return await this.workers.fullscreenWindow?.(sessionId);
  }

  async getActiveWebDriverElement(sessionId: string): Promise<WorkerWebDriverElement | undefined> {
    return await this.workers.getActiveWebDriverElement?.(sessionId);
  }

  async switchFrame(sessionId: string, id: unknown): Promise<boolean> {
    return await this.workers.switchFrame?.(sessionId, id) ?? false;
  }

  async switchParentFrame(sessionId: string): Promise<boolean> {
    return await this.workers.switchParentFrame?.(sessionId) ?? false;
  }

  async extract(sessionId: string, instruction: string): Promise<string | undefined> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return undefined;

    const workerData = await this.workers.extract?.(sessionId, instruction);
    const data = await this.runtime.extractFromSession(sessionId, instruction);
    if (!data && !workerData) return undefined;
    this.recordings.appendTrace(sessionId, { type: "extract", at: new Date(), detail: { instruction } });
    return workerData ?? data;
  }

  async heartbeat(sessionId: string): Promise<BrowserSession | undefined> {
    const session = await this.runtime.heartbeatSession(sessionId);
    if (!session) return undefined;
    this.recordings.appendTrace(sessionId, { type: "heartbeat", at: new Date() });
    return session;
  }

  async openCdpChannel(sessionId: string): Promise<{ channelId: string; wsUrl: string; token: string; expiresAt: Date; browserWsUrl?: string } | undefined> {
    const session = await this.runtime.getSession(sessionId);
    if (!session || session.status !== "active") return undefined;

    const token = randomUUID();
    const channelId = randomUUID();
    const expiresAt = new Date(Date.now() + this.cdpTokenTtlMs);
    const next: CdpChannel = { id: channelId, token, expiresAt };
    const channels = this.getValidChannels(sessionId);
    this.channels.set(sessionId, [...channels, next]);
    this.recordings.appendTrace(sessionId, { type: "cdp_channel_opened", at: new Date(), detail: { channelId } });
    this.appendCdpMessage(sessionId, "out", `channel:${channelId}:token_issued`);

    return {
      channelId,
      wsUrl: `/sessions/${sessionId}/cdp?token=${token}`,
      browserWsUrl: this.workerLeases.get(sessionId)?.debugEndpoint ?? this.workers.getLease?.(sessionId)?.debugEndpoint,
      token,
      expiresAt
    };
  }

  consumeCdpToken(sessionId: string, token: string | undefined): CdpChannel | undefined {
    if (!token) return undefined;
    const channels = this.getValidChannels(sessionId);
    const target = channels.find((item) => item.token === token && !item.connectedAt);
    if (!target) return undefined;

    target.connectedAt = new Date();
    this.recordings.appendTrace(sessionId, {
      type: "cdp_channel_connected",
      at: new Date(),
      detail: { channelId: target.id }
    });
    this.appendCdpMessage(sessionId, "out", `channel:${target.id}:connected`);
    return target;
  }

  closeCdpChannel(sessionId: string, channelId: string): void {
    const channels = this.getValidChannels(sessionId);
    const target = channels.find((item) => item.id === channelId);
    if (!target) return;

    target.closedAt = new Date();
    this.recordings.appendTrace(sessionId, {
      type: "cdp_channel_closed",
      at: new Date(),
      detail: { channelId }
    });
    this.appendCdpMessage(sessionId, "out", `channel:${channelId}:closed`);
  }

  listCdpChannels(sessionId: string) {
    return this.getValidChannels(sessionId).map((item) => ({
      id: item.id,
      expiresAt: item.expiresAt,
      connectedAt: item.connectedAt,
      closedAt: item.closedAt
    }));
  }


  publishCdpMessage(sessionId: string, payload: string): boolean {
    const channels = this.getValidChannels(sessionId);
    const hasConnected = channels.some((item) => Boolean(item.connectedAt) && !item.closedAt);
    if (!hasConnected) return false;

    this.appendCdpMessage(sessionId, "in", payload);
    this.recordings.appendTrace(sessionId, { type: "cdp_message_in", at: new Date() });
    return true;
  }

  listCdpMessages(sessionId: string) {
    return this.cdpMessages.get(sessionId) ?? [];
  }


  sweepExpiredChannels(): number {
    let removed = 0;
    for (const [sessionId, channels] of this.channels.entries()) {
      const next = channels.filter((item) => item.expiresAt.getTime() > Date.now());
      removed += channels.length - next.length;
      this.channels.set(sessionId, next);
    }
    return removed;
  }

  getDebugSnapshot(sessionId: string) {
    return {
      debugEndpoint: this.workerLeases.get(sessionId)?.debugEndpoint ?? this.workers.getLease?.(sessionId)?.debugEndpoint,
      channelCount: this.getValidChannels(sessionId).length,
      messageCount: (this.cdpMessages.get(sessionId) ?? []).length
    };
  }


  async getReplayTimeline(sessionId: string): Promise<Array<{ at: Date; source: string; type: string; payload?: Record<string, string> }>> {
    const trace = this.recordings.listTrace(sessionId).map((item) => ({
      at: item.at,
      source: "trace",
      type: item.type,
      payload: item.detail
    }));

    const cdp = (this.cdpMessages.get(sessionId) ?? []).map((item) => ({
      at: item.at,
      source: "cdp",
      type: item.direction,
      payload: { message: item.payload }
    }));

    const events = (await this.runtime.listSessionEvents(sessionId)).map((item) => ({
      at: item.createdAt,
      source: "runtime_event",
      type: item.type,
      payload: item.payload
    }));

    return [...trace, ...cdp, ...events].sort((a, b) => a.at.getTime() - b.at.getTime());
  }

  listTrace(sessionId: string) {
    return this.recordings.listTrace(sessionId);
  }

  listVideoSegments(sessionId: string) {
    return this.recordings.listVideoSegments(sessionId);
  }

  listSessionEvents(sessionId: string) {
    return this.runtime.listSessionEvents(sessionId);
  }

  listSessions() {
    return this.runtime.listSessions();
  }

  getSession(sessionId: string) {
    return this.runtime.getSession(sessionId);
  }

  getStats() {
    return this.runtime.getStats();
  }

  getBrowserWsUrl(sessionId: string): string | undefined {
    return this.workerLeases.get(sessionId)?.debugEndpoint ?? this.workers.getLease?.(sessionId)?.debugEndpoint;
  }

  async listPages(sessionId: string): Promise<WorkerPageInfo[]> {
    return await this.workers.listPages?.(sessionId) ?? [];
  }

  async captureScreenshot(sessionId: string, pageId?: string, options?: { fullPage?: boolean }): Promise<Uint8Array | undefined> {
    const current = await this.runtime.getSession(sessionId);
    if (!current || current.status !== "active") return undefined;
    const image = await this.workers.captureScreenshot?.(sessionId, pageId, options);
    if (!image) return undefined;
    await this.runtime.heartbeatSession(sessionId);
    this.recordings.appendTrace(sessionId, {
      type: "screenshot",
      at: new Date(),
      detail: {
        pageId: pageId ?? "current",
        fullPage: String(Boolean(options?.fullPage))
      }
    });
    return image;
  }

  async getPageSource(sessionId: string): Promise<string | undefined> {
    return await this.workers.getPageSource?.(sessionId);
  }

  async listDownloads(sessionId: string): Promise<WorkerDownloadInfo[]> {
    return await this.workers.listDownloads?.(sessionId) ?? [];
  }

  getUploadPath(sessionId: string, filename: string): string | undefined {
    return this.workers.getUploadPath?.(sessionId, filename);
  }

  async writeUploadedFile(sessionId: string, filename: string, content: Uint8Array): Promise<string | undefined> {
    return await this.workers.writeUploadedFile?.(sessionId, filename, content);
  }

  async findWebDriverElements(sessionId: string, using: string, value: string): Promise<WorkerWebDriverElement[]> {
    return await this.workers.findWebDriverElements?.(sessionId, using, value) ?? [];
  }

  async findChildWebDriverElements(sessionId: string, parentElementId: string, using: string, value: string): Promise<WorkerWebDriverElement[]> {
    return await this.workers.findChildWebDriverElements?.(sessionId, parentElementId, using, value) ?? [];
  }

  async getWebDriverElementText(sessionId: string, elementId: string): Promise<string | undefined> {
    return await this.workers.getWebDriverElementText?.(sessionId, elementId);
  }

  async getWebDriverElementTagName(sessionId: string, elementId: string): Promise<string | undefined> {
    return await this.workers.getWebDriverElementTagName?.(sessionId, elementId);
  }

  async getWebDriverElementAttribute(sessionId: string, elementId: string, name: string): Promise<string | null | undefined> {
    return await this.workers.getWebDriverElementAttribute?.(sessionId, elementId, name);
  }

  async clickWebDriverElement(sessionId: string, elementId: string): Promise<boolean> {
    return await this.workers.clickWebDriverElement?.(sessionId, elementId) ?? false;
  }

  async clearWebDriverElement(sessionId: string, elementId: string): Promise<boolean> {
    return await this.workers.clearWebDriverElement?.(sessionId, elementId) ?? false;
  }

  async typeIntoWebDriverElement(sessionId: string, elementId: string, text: string): Promise<boolean> {
    return await this.workers.typeIntoWebDriverElement?.(sessionId, elementId, text) ?? false;
  }

  async executeWebDriverScript(sessionId: string, script: string, args: unknown[]): Promise<unknown> {
    return await this.workers.executeWebDriverScript?.(sessionId, script, args);
  }

  async executeWebDriverAsyncScript(sessionId: string, script: string, args: unknown[], timeoutMs: number): Promise<unknown> {
    return await this.workers.executeWebDriverAsyncScript?.(sessionId, script, args, timeoutMs);
  }

  async getCookies(sessionId: string): Promise<WorkerCookie[]> {
    return await this.workers.getCookies?.(sessionId) ?? [];
  }

  async addCookie(sessionId: string, cookie: WorkerCookie): Promise<void> {
    await this.workers.addCookie?.(sessionId, cookie);
  }

  async deleteCookie(sessionId: string, name: string): Promise<void> {
    await this.workers.deleteCookie?.(sessionId, name);
  }

  async deleteAllCookies(sessionId: string): Promise<void> {
    await this.workers.deleteAllCookies?.(sessionId);
  }
}
