import type { BrowserRuntime } from "@liulanqi/browser-runtime";
import { randomUUID } from "node:crypto";
import type { BrowserSession } from "@liulanqi/shared";
import type { PlaywrightWorkerPool } from "./playwright-worker.js";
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

export class BrowserSessionManager {
  private readonly channels = new Map<string, CdpChannel[]>();
  private readonly cdpMessages = new Map<string, Array<{ at: Date; direction: "in" | "out"; payload: string }>>();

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

  async createSession(): Promise<ManagedSession> {
    const session = await this.runtime.createSession();
    const worker = await this.workers.acquire(session.id);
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

  async closeSession(sessionId: string): Promise<boolean> {
    const closed = await this.runtime.closeSession(sessionId);
    if (!closed) return false;

    await this.workers.release(sessionId);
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
    const session = await this.runtime.navigateSession(sessionId, url);
    if (!session) return undefined;
    this.recordings.appendTrace(sessionId, { type: "navigate", at: new Date(), detail: { url } });
    return session;
  }

  async extract(sessionId: string, instruction: string): Promise<string | undefined> {
    const data = await this.runtime.extractFromSession(sessionId, instruction);
    if (!data) return undefined;
    this.recordings.appendTrace(sessionId, { type: "extract", at: new Date(), detail: { instruction } });
    return data;
  }

  async heartbeat(sessionId: string): Promise<BrowserSession | undefined> {
    const session = await this.runtime.heartbeatSession(sessionId);
    if (!session) return undefined;
    this.recordings.appendTrace(sessionId, { type: "heartbeat", at: new Date() });
    return session;
  }

  async openCdpChannel(sessionId: string): Promise<{ channelId: string; wsUrl: string; token: string; expiresAt: Date } | undefined> {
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
}
