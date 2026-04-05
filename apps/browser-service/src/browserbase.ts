import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import JSZip from "jszip";
import type { BrowserSessionStatus } from "@liulanqi/shared";
import { BrowserSessionManager } from "./session-manager.js";
import type { WorkerCookie } from "./playwright-worker.js";

type JsonObject = Record<string, unknown>;
type BrowserbaseSessionStatus = "RUNNING" | "COMPLETED" | "TIMED_OUT";
const SUPPORTED_REGIONS = new Set(["us-west-2", "us-east-1", "eu-central-1", "ap-southeast-1", "local"]);
export const WEBDRIVER_ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";
const LEGACY_WEBDRIVER_ELEMENT_KEY = "ELEMENT";

interface BrowserbaseContextRecord {
  id: string;
  projectId: string;
  createdAt: Date;
  updatedAt: Date;
}

interface StoredBrowserbaseContextRecord {
  id: string;
  projectId: string;
  createdAt: string;
  updatedAt: string;
}

interface ContextUploadGrant {
  token: string;
  expiresAt: Date;
}

interface BrowserbaseSessionRecord {
  id: string;
  projectId: string;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date;
  endedAt?: Date;
  expiresAt: Date;
  keepAlive: boolean;
  region: string;
  userMetadata: JsonObject;
  contextId?: string;
  persistContext: boolean;
  signingKey: string;
  status: BrowserbaseSessionStatus;
  activeProxyConnections: number;
  proxyBytes: number;
  avgCpuUsage: number;
  memoryUsage: number;
  logSession: boolean;
  recordSession: boolean;
}

interface BrowserbaseWebDriverSessionRecord {
  id: string;
  createdAt: Date;
  timeouts: {
    script: number;
    pageLoad: number;
    implicit: number;
  };
}

export interface BrowserbaseCreateContextInput {
  projectId?: string;
}

export interface BrowserbaseContextResponse {
  id: string;
  projectId: string;
  createdAt: string;
  updatedAt: string;
}

export interface BrowserbaseCreateContextResponse {
  id: string;
  uploadUrl: string;
  publicKey: string;
  cipherAlgorithm: string;
  initializationVectorSize: number;
}

interface BrowserbaseContextSelector {
  id: string;
  persist?: boolean;
}

export interface BrowserbaseCreateSessionInput {
  projectId?: string;
  keepAlive?: boolean;
  region?: string;
  timeout?: number;
  userMetadata?: JsonObject;
  browserSettings?: {
    timeout?: number;
    logSession?: boolean;
    recordSession?: boolean;
    viewport?: {
      width: number;
      height: number;
    };
    context?: BrowserbaseContextSelector;
  };
}

export interface BrowserbaseUpdateSessionInput {
  status?: string;
}

export interface BrowserbaseSessionResponse {
  id: string;
  projectId: string;
  status: BrowserbaseSessionStatus;
  createdAt: string;
  updatedAt: string;
  startedAt: string;
  endedAt?: string;
  expiresAt: string;
  keepAlive: boolean;
  region: string;
  connectUrl: string;
  seleniumRemoteUrl: string;
  signingKey: string;
  userMetadata: JsonObject;
  contextId?: string;
  proxyBytes: number;
  avgCpuUsage: number;
  memoryUsage: number;
}

export interface BrowserbaseSessionSummaryResponse {
  id: string;
  projectId: string;
  status: BrowserbaseSessionStatus;
  createdAt: string;
  updatedAt: string;
  startedAt: string;
  endedAt?: string;
  expiresAt: string;
  keepAlive: boolean;
  region: string;
  userMetadata: JsonObject;
  contextId?: string;
  proxyBytes: number;
  avgCpuUsage: number;
  memoryUsage: number;
}

export interface BrowserbaseProxyTarget {
  targetUrl: string;
}

export interface BrowserbaseWebDriverStatusResponse {
  ready: boolean;
  message: string;
}

export interface BrowserbaseWebDriverSessionResponse {
  sessionId: string;
  capabilities: JsonObject;
}

export interface BrowserbaseWebDriverElementResponse {
  [WEBDRIVER_ELEMENT_KEY]: string;
}

export interface BrowserbaseDebugPageResponse {
  id: string;
  url: string;
  title: string;
  faviconUrl: string;
  debuggerUrl: string;
  debuggerFullscreenUrl: string;
}

export interface BrowserbaseDebugResponse {
  wsUrl: string;
  debuggerUrl: string;
  debuggerFullscreenUrl: string;
  pages: BrowserbaseDebugPageResponse[];
}

export interface BrowserbaseSessionLogResponse {
  sessionId: string;
  method: string;
  pageId: number;
  timestamp: number;
  request?: {
    timestamp: number;
    params?: JsonObject;
    rawBody: string;
  };
  response?: {
    timestamp: number;
    result?: JsonObject;
    rawBody: string;
  };
  frameId?: string;
  loaderId?: string;
}

export interface BrowserbaseUploadResponse {
  message: string;
}

function toIso(value: Date | undefined): string | undefined {
  return value?.toISOString();
}

function parseDate(value: string): Date {
  return new Date(value);
}

function toStoredContext(record: BrowserbaseContextRecord): StoredBrowserbaseContextRecord {
  return {
    id: record.id,
    projectId: record.projectId,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString()
  };
}

function fromStoredContext(record: StoredBrowserbaseContextRecord): BrowserbaseContextRecord {
  return {
    id: record.id,
    projectId: record.projectId,
    createdAt: parseDate(record.createdAt),
    updatedAt: parseDate(record.updatedAt)
  };
}

function getHttpBaseUrl(req: IncomingMessage): string {
  const forwardedProto = req.headers?.["x-forwarded-proto"];
  const proto = forwardedProto === "https" ? "https" : "http";
  const host = req.headers?.host ?? "127.0.0.1";
  return `${proto}://${host}`;
}

function getWsBaseUrl(req: IncomingMessage): string {
  const forwardedProto = req.headers?.["x-forwarded-proto"];
  const proto = forwardedProto === "https" ? "wss" : "ws";
  const host = req.headers?.host ?? "127.0.0.1";
  return `${proto}://${host}`;
}

function isJsonObject(value: unknown): value is JsonObject {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function matchesMetadata(record: unknown, query: unknown): boolean {
  if (!isJsonObject(query)) return false;
  if (!isJsonObject(record)) return false;

  return Object.entries(query).every(([key, expected]) => {
    const actual = record[key];
    if (isJsonObject(expected)) {
      return matchesMetadata(actual, expected);
    }
    return actual === expected;
  });
}

function parseMetadataQuery(query: string | undefined): unknown {
  if (!query?.trim()) return undefined;

  const officialMatch = query.match(/^user_metadata((?:\['[^']+'\])+):'([^']+)'$/);
  if (officialMatch) {
    const keys = [...officialMatch[1].matchAll(/\['([^']+)'\]/g)].map((match) => match[1]);
    let cursor: unknown = officialMatch[2];
    for (const key of keys.reverse()) {
      cursor = { [key]: cursor };
    }
    return cursor;
  }

  try {
    return JSON.parse(query) as unknown;
  } catch {
    throw new Error(`unsupported metadata query: ${query}`);
  }
}

function mapRuntimeStatus(status: BrowserSessionStatus): BrowserbaseSessionStatus {
  if (status === "expired") return "TIMED_OUT";
  return "COMPLETED";
}

function parseJsonObject(raw: string): JsonObject | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parseWebDriverElementId(value: unknown): string | undefined {
  if (!isJsonObject(value)) return undefined;
  const modern = value[WEBDRIVER_ELEMENT_KEY];
  if (typeof modern === "string") return modern;
  const legacy = value[LEGACY_WEBDRIVER_ELEMENT_KEY];
  if (typeof legacy === "string") return legacy;
  return undefined;
}

function validateTimeoutSeconds(timeout: number): number {
  if (!Number.isFinite(timeout) || timeout < 60 || timeout > 21600) {
    throw new Error(`timeout must be between 60 and 21600 seconds`);
  }
  return Math.floor(timeout);
}

function validateRegion(region: string): string {
  if (!SUPPORTED_REGIONS.has(region)) {
    throw new Error(`unsupported region: ${region}`);
  }
  return region;
}

export class BrowserbaseContextStore {
  constructor(private readonly dataDir: string) {}

  private contextsRoot(): string {
    return resolve(this.dataDir, "contexts");
  }

  private metadataPath(contextId: string): string {
    return join(this.contextsRoot(), contextId, "context.json");
  }

  profileDir(contextId: string): string {
    return join(this.contextsRoot(), contextId, "profile");
  }

  async init(): Promise<void> {
    await mkdir(this.contextsRoot(), { recursive: true });
  }

  async create(projectId: string): Promise<BrowserbaseContextRecord> {
    await this.init();
    const id = randomUUID();
    const now = new Date();
    const record: BrowserbaseContextRecord = {
      id,
      projectId,
      createdAt: now,
      updatedAt: now
    };
    await mkdir(this.profileDir(id), { recursive: true });
    await writeFile(this.metadataPath(id), JSON.stringify(toStoredContext(record), null, 2), "utf8");
    return record;
  }

  async get(contextId: string): Promise<BrowserbaseContextRecord | undefined> {
    await this.init();
    try {
      const raw = await readFile(this.metadataPath(contextId), "utf8");
      return fromStoredContext(JSON.parse(raw) as StoredBrowserbaseContextRecord);
    } catch {
      return undefined;
    }
  }

  async list(): Promise<BrowserbaseContextRecord[]> {
    await this.init();
    const entries: string[] = await readdir(this.contextsRoot()).catch(() => []);
    const contexts = await Promise.all(entries.map(async (entry: string) => this.get(entry)));
    return contexts.filter((item: BrowserbaseContextRecord | undefined): item is BrowserbaseContextRecord => Boolean(item));
  }

  async touch(contextId: string): Promise<void> {
    const current = await this.get(contextId);
    if (!current) return;
    const next: BrowserbaseContextRecord = {
      ...current,
      updatedAt: new Date()
    };
    await writeFile(this.metadataPath(contextId), JSON.stringify(toStoredContext(next), null, 2), "utf8");
  }

  async delete(contextId: string): Promise<boolean> {
    const current = await this.get(contextId);
    if (!current) return false;
    await rm(join(this.contextsRoot(), contextId), { recursive: true, force: true });
    return true;
  }
}

export class BrowserbaseCompatService {
  private readonly sessions = new Map<string, BrowserbaseSessionRecord>();
  private readonly sessionLogs = new Map<string, BrowserbaseSessionLogResponse[]>();
  private readonly pendingLogRequests = new Map<string, Map<string, number>>();
  private readonly webdriverSessions = new Map<string, BrowserbaseWebDriverSessionRecord>();
  private readonly contextUploadGrants = new Map<string, ContextUploadGrant>();

  constructor(
    private readonly manager: BrowserSessionManager,
    private readonly contexts: BrowserbaseContextStore,
    private readonly defaultProjectId: string,
    private readonly defaultTimeoutMs: number,
    private readonly dataDir: string
  ) {}

  private serializeContext(record: BrowserbaseContextRecord): BrowserbaseContextResponse {
    return {
      id: record.id,
      projectId: record.projectId,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString()
    };
  }

  private sessionArtifactsRoot(sessionId: string): string {
    return resolve(this.dataDir, "sessions", sessionId);
  }

  private uploadsRoot(sessionId: string): string {
    return join(this.sessionArtifactsRoot(sessionId), "uploads");
  }

  private async ensureSessionArtifacts(sessionId: string): Promise<void> {
    await mkdir(this.uploadsRoot(sessionId), { recursive: true });
  }

  private liveViewUrl(sessionId: string, pageId: string, req: IncomingMessage, fullscreen = false): string {
    const base = getHttpBaseUrl(req);
    const suffix = fullscreen ? "?mode=fullscreen" : "";
    return `${base}/v1/sessions/${sessionId}/debug/pages/${pageId}${suffix}`;
  }

  private async serializeDebug(sessionId: string, req: IncomingMessage): Promise<BrowserbaseDebugResponse | undefined> {
    const wsUrl = this.manager.getBrowserWsUrl(sessionId);
    if (!wsUrl) return undefined;
    const pages = await this.manager.listPages(sessionId);
    const normalizedPages = pages.map((page) => ({
      id: page.id,
      url: page.url,
      title: page.title,
      faviconUrl: page.faviconUrl,
      debuggerUrl: this.liveViewUrl(sessionId, page.id, req),
      debuggerFullscreenUrl: this.liveViewUrl(sessionId, page.id, req, true)
    }));
    const [first] = normalizedPages;
    return {
      wsUrl,
      debuggerUrl: first?.debuggerUrl ?? `${getHttpBaseUrl(req)}/v1/sessions/${sessionId}/debug`,
      debuggerFullscreenUrl: first?.debuggerFullscreenUrl ?? `${getHttpBaseUrl(req)}/v1/sessions/${sessionId}/debug?mode=fullscreen`,
      pages: normalizedPages
    };
  }

  private appendSessionLog(sessionId: string, entry: BrowserbaseSessionLogResponse): void {
    const current = this.sessionLogs.get(sessionId) ?? [];
    this.sessionLogs.set(sessionId, [...current.slice(-499), entry]);
  }

  private issueContextUploadGrant(contextId: string, req: IncomingMessage): BrowserbaseCreateContextResponse {
    const grant: ContextUploadGrant = {
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000)
    };
    this.contextUploadGrants.set(contextId, grant);
    const base = getHttpBaseUrl(req);
    return {
      id: contextId,
      uploadUrl: `${base}/v1/contexts/${contextId}/upload?token=${grant.token}`,
      publicKey: randomUUID().replace(/-/g, ""),
      cipherAlgorithm: "AES-256-CBC",
      initializationVectorSize: 16
    };
  }

  private async clearDirectory(path: string): Promise<void> {
    await rm(path, { recursive: true, force: true });
    await mkdir(path, { recursive: true });
  }

  private async extractZipToDirectory(content: Uint8Array, directory: string): Promise<void> {
    const zip = await JSZip.loadAsync(Buffer.from(content));
    await this.clearDirectory(directory);
    const entries = Object.values(zip.files);
    for (const entry of entries) {
      const outputPath = join(directory, entry.name);
      if (entry.dir) {
        await mkdir(outputPath, { recursive: true });
        continue;
      }
      await mkdir(dirname(outputPath), { recursive: true });
      const raw = await entry.async("uint8array");
      await writeFile(outputPath, Buffer.from(raw).toString("base64"), "base64");
    }
  }

  private isLoggingEnabled(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.logSession ?? true;
  }

  private isRecordingEnabled(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.recordSession ?? true;
  }

  async createContext(input: BrowserbaseCreateContextInput, req: IncomingMessage): Promise<BrowserbaseCreateContextResponse> {
    const projectId = input.projectId?.trim() || this.defaultProjectId;
    const record = await this.contexts.create(projectId);
    return this.issueContextUploadGrant(record.id, req);
  }

  async updateContext(contextId: string, req: IncomingMessage): Promise<BrowserbaseCreateContextResponse | undefined> {
    const record = await this.contexts.get(contextId);
    if (!record) return undefined;
    await this.contexts.touch(contextId);
    return this.issueContextUploadGrant(contextId, req);
  }

  async listContexts(): Promise<BrowserbaseContextResponse[]> {
    return (await this.contexts.list()).map((record) => this.serializeContext(record));
  }

  async getContext(contextId: string): Promise<BrowserbaseContextResponse | undefined> {
    const record = await this.contexts.get(contextId);
    if (!record) return undefined;
    return this.serializeContext(record);
  }

  async deleteContext(contextId: string): Promise<boolean> {
    return await this.contexts.delete(contextId);
  }

  async authorizeContextUpload(contextId: string, token: string | undefined): Promise<boolean> {
    const grant = this.contextUploadGrants.get(contextId);
    if (!grant) return false;
    if (!token || token !== grant.token) return false;
    if (grant.expiresAt.getTime() <= Date.now()) {
      this.contextUploadGrants.delete(contextId);
      return false;
    }
    return true;
  }

  async ingestContextUpload(contextId: string, content: Uint8Array): Promise<boolean> {
    const record = await this.contexts.get(contextId);
    if (!record) return false;
    await this.extractZipToDirectory(content, this.contexts.profileDir(contextId));
    await this.contexts.touch(contextId);
    this.contextUploadGrants.delete(contextId);
    return true;
  }

  private sessionTimeoutSeconds(input: BrowserbaseCreateSessionInput): number {
    const raw = input.timeout ?? input.browserSettings?.timeout ?? Math.floor(this.defaultTimeoutMs / 1000);
    return validateTimeoutSeconds(raw);
  }

  private serializeSession(record: BrowserbaseSessionRecord, req: IncomingMessage): BrowserbaseSessionResponse {
    const wsBase = getWsBaseUrl(req);
    const httpBase = getHttpBaseUrl(req);
    const token = encodeURIComponent(record.signingKey);
    return {
      id: record.id,
      projectId: record.projectId,
      status: record.status,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
      startedAt: record.startedAt.toISOString(),
      endedAt: toIso(record.endedAt),
      expiresAt: record.expiresAt.toISOString(),
      keepAlive: record.keepAlive,
      region: record.region,
      connectUrl: `${wsBase}/v1/sessions/${record.id}/connect?token=${token}`,
      seleniumRemoteUrl: `${httpBase}/v1/sessions/${record.id}/webdriver`,
      signingKey: record.signingKey,
      userMetadata: record.userMetadata,
      contextId: record.contextId,
      proxyBytes: record.proxyBytes,
      avgCpuUsage: record.avgCpuUsage,
      memoryUsage: record.memoryUsage
    };
  }

  private serializeSessionSummary(record: BrowserbaseSessionRecord): BrowserbaseSessionSummaryResponse {
    return {
      id: record.id,
      projectId: record.projectId,
      status: record.status,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
      startedAt: record.startedAt.toISOString(),
      endedAt: toIso(record.endedAt),
      expiresAt: record.expiresAt.toISOString(),
      keepAlive: record.keepAlive,
      region: record.region,
      userMetadata: record.userMetadata,
      contextId: record.contextId,
      proxyBytes: record.proxyBytes,
      avgCpuUsage: record.avgCpuUsage,
      memoryUsage: record.memoryUsage
    };
  }

  private async syncSessionRecord(sessionId: string): Promise<BrowserbaseSessionRecord | undefined> {
    const record = this.sessions.get(sessionId);
    if (!record) return undefined;

    const runtime = await this.manager.getSession(sessionId);
    if (!runtime) {
      return record;
    }
    if (runtime.status === "active") {
      record.updatedAt = new Date();
      return record;
    }

    record.status = mapRuntimeStatus(runtime.status);
    record.endedAt ??= new Date();
    record.updatedAt = new Date();
    return record;
  }

  async createSession(input: BrowserbaseCreateSessionInput, req: IncomingMessage): Promise<BrowserbaseSessionResponse> {
    const projectId = input.projectId?.trim() || this.defaultProjectId;
    const contextId = input.browserSettings?.context?.id;
    const persistContext = input.browserSettings?.context?.persist ?? true;
    const region = validateRegion(input.region?.trim() || "us-west-2");
    if (contextId) {
      const context = await this.contexts.get(contextId);
      if (!context) {
        throw new Error(`context not found: ${contextId}`);
      }
    }

    const managed = await this.manager.createSession({
      seedUserDataDir: contextId ? this.contexts.profileDir(contextId) : undefined
    });

    const now = new Date();
    const timeoutSeconds = this.sessionTimeoutSeconds(input);
    const viewport = input.browserSettings?.viewport;
    if (viewport?.width && viewport?.height) {
      await this.manager.setViewport(managed.session.id, viewport.width, viewport.height);
    }
    const record: BrowserbaseSessionRecord = {
      id: managed.session.id,
      projectId,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      expiresAt: new Date(now.getTime() + timeoutSeconds * 1000),
      keepAlive: Boolean(input.keepAlive),
      region,
      userMetadata: isJsonObject(input.userMetadata) ? input.userMetadata : {},
      contextId,
      persistContext,
      signingKey: randomUUID(),
      status: "RUNNING",
      activeProxyConnections: 0,
      proxyBytes: 0,
      avgCpuUsage: 0,
      memoryUsage: 0,
      logSession: input.browserSettings?.logSession ?? true,
      recordSession: input.browserSettings?.recordSession ?? true
    };
    this.sessions.set(record.id, record);
    return this.serializeSession(record, req);
  }

  async getSession(sessionId: string, req: IncomingMessage): Promise<BrowserbaseSessionResponse | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record) return undefined;
    return this.serializeSession(record, req);
  }

  async listSessions(_req: IncomingMessage, status?: string, projectId?: string, metadataQuery?: string): Promise<BrowserbaseSessionSummaryResponse[]> {
    const query = parseMetadataQuery(metadataQuery);
    const sessions = await Promise.all([...this.sessions.keys()].map(async (sessionId) => this.syncSessionRecord(sessionId)));
    return sessions
      .filter((record): record is BrowserbaseSessionRecord => Boolean(record))
      .filter((record) => !status || record.status === status)
      .filter((record) => !projectId || record.projectId === projectId)
      .filter((record) => !query || matchesMetadata(record.userMetadata, query))
      .map((record) => this.serializeSessionSummary(record));
  }

  private async releaseSession(sessionId: string, reason: "request_release" | "disconnect"): Promise<BrowserbaseSessionRecord | undefined> {
    const record = this.sessions.get(sessionId);
    if (!record) return undefined;
    this.webdriverSessions.delete(sessionId);

    const persistUserDataDir = record.contextId && record.persistContext
      ? this.contexts.profileDir(record.contextId)
      : undefined;
    await this.manager.closeSession(sessionId, { persistUserDataDir });
    if (record.contextId && record.persistContext) {
      await this.contexts.touch(record.contextId);
    }

    record.status = "COMPLETED";
    record.activeProxyConnections = 0;
    record.endedAt = new Date();
    record.updatedAt = new Date();
    if (reason === "disconnect" && record.keepAlive) {
      record.status = "RUNNING";
      record.endedAt = undefined;
    }
    return record;
  }

  async updateSession(sessionId: string, input: BrowserbaseUpdateSessionInput, _req: IncomingMessage): Promise<BrowserbaseSessionSummaryResponse | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record) return undefined;
    if (input.status === "REQUEST_RELEASE") {
      const released = await this.releaseSession(sessionId, "request_release");
      if (!released) return undefined;
      return this.serializeSessionSummary(released);
    }
    return this.serializeSessionSummary(record);
  }

  async authorizeWebDriverSession(sessionId: string, signingKey: string | undefined): Promise<boolean> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record || record.status !== "RUNNING") return false;
    return Boolean(signingKey && signingKey === record.signingKey);
  }

  async getWebDriverStatus(sessionId: string): Promise<BrowserbaseWebDriverStatusResponse | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record) return undefined;
    return {
      ready: record.status === "RUNNING",
      message: record.status === "RUNNING" ? "browserbase-like webdriver ready" : "session is not running"
    };
  }

  async createWebDriverSession(sessionId: string): Promise<BrowserbaseWebDriverSessionResponse | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record || record.status !== "RUNNING") return undefined;

    const existing = this.webdriverSessions.get(sessionId);
    const webdriver = existing ?? {
      id: randomUUID(),
      createdAt: new Date(),
      timeouts: {
        script: 30000,
        pageLoad: 300000,
        implicit: 0
      }
    };
    this.webdriverSessions.set(sessionId, webdriver);

    return {
      sessionId: webdriver.id,
      capabilities: {
        browserName: "chrome",
        browserVersion: "local",
        platformName: "local",
        acceptInsecureCerts: true,
        pageLoadStrategy: "normal",
        setWindowRect: true,
        webSocketUrl: this.manager.getBrowserWsUrl(sessionId)
      }
    };
  }

  private getWebDriverSession(sessionId: string, webdriverSessionId: string): BrowserbaseWebDriverSessionRecord | undefined {
    const webdriver = this.webdriverSessions.get(sessionId);
    if (!webdriver || webdriver.id !== webdriverSessionId) return undefined;
    return webdriver;
  }

  async deleteWebDriverSession(sessionId: string, webdriverSessionId: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    this.webdriverSessions.delete(sessionId);
    await this.releaseSession(sessionId, "request_release");
    return true;
  }

  async webDriverNavigate(sessionId: string, webdriverSessionId: string, url: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    const session = await this.manager.navigate(sessionId, url);
    return Boolean(session);
  }

  async webDriverGoBack(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.goBack(sessionId);
  }

  async webDriverGoForward(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.goForward(sessionId);
  }

  async webDriverRefresh(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.refresh(sessionId);
  }

  async getWebDriverCurrentWindowHandle(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getCurrentWindowHandle(sessionId);
  }

  async getWebDriverWindowHandles(sessionId: string, webdriverSessionId: string): Promise<string[] | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getWindowHandles(sessionId);
  }

  async switchWebDriverWindow(sessionId: string, webdriverSessionId: string, handle: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    return await this.manager.switchWindow(sessionId, handle);
  }

  async createWebDriverWindow(sessionId: string, webdriverSessionId: string, type: string): Promise<{ handle: string; type: string } | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const handle = await this.manager.createWindow(sessionId, type);
    if (!handle) return undefined;
    return { handle, type: type === "window" ? "window" : "tab" };
  }

  async closeWebDriverWindow(sessionId: string, webdriverSessionId: string): Promise<string[] | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const closed = await this.manager.closeCurrentWindow(sessionId);
    if (!closed) return undefined;
    return await this.manager.getWindowHandles(sessionId);
  }

  async getWebDriverWindowRect(sessionId: string, webdriverSessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getWindowRect(sessionId);
  }

  async setWebDriverWindowRect(
    sessionId: string,
    webdriverSessionId: string,
    rect: { x?: number; y?: number; width?: number; height?: number }
  ): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.setWindowRect(sessionId, rect);
  }

  async maximizeWebDriverWindow(sessionId: string, webdriverSessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.maximizeWindow(sessionId);
  }

  async minimizeWebDriverWindow(sessionId: string, webdriverSessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.minimizeWindow(sessionId);
  }

  async fullscreenWebDriverWindow(sessionId: string, webdriverSessionId: string): Promise<{ x: number; y: number; width: number; height: number } | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.fullscreenWindow(sessionId);
  }

  async getWebDriverActiveElement(sessionId: string, webdriverSessionId: string): Promise<BrowserbaseWebDriverElementResponse | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const element = await this.manager.getActiveWebDriverElement(sessionId);
    if (!element) return undefined;
    return { [WEBDRIVER_ELEMENT_KEY]: element.id };
  }

  async switchWebDriverFrame(sessionId: string, webdriverSessionId: string, id: unknown): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    return await this.manager.switchFrame(sessionId, id);
  }

  async switchWebDriverParentFrame(sessionId: string, webdriverSessionId: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    return await this.manager.switchParentFrame(sessionId);
  }

  async getWebDriverCookies(sessionId: string, webdriverSessionId: string): Promise<WorkerCookie[] | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getCookies(sessionId);
  }

  async addWebDriverCookie(sessionId: string, webdriverSessionId: string, cookie: WorkerCookie): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    await this.manager.addCookie(sessionId, cookie);
    return true;
  }

  async deleteWebDriverCookie(sessionId: string, webdriverSessionId: string, name: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    await this.manager.deleteCookie(sessionId, name);
    return true;
  }

  async deleteAllWebDriverCookies(sessionId: string, webdriverSessionId: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    await this.manager.deleteAllCookies(sessionId);
    return true;
  }

  async getWebDriverTitle(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const currentHandle = await this.manager.getCurrentWindowHandle(sessionId);
    const pages = await this.manager.listPages(sessionId);
    return pages.find((page) => page.id === currentHandle)?.title ?? pages[0]?.title;
  }

  async getWebDriverCurrentUrl(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const currentHandle = await this.manager.getCurrentWindowHandle(sessionId);
    const pages = await this.manager.listPages(sessionId);
    return pages.find((page) => page.id === currentHandle)?.url ?? pages[0]?.url;
  }

  async getWebDriverTimeouts(sessionId: string, webdriverSessionId: string): Promise<{ script: number; pageLoad: number; implicit: number } | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return webdriver.timeouts;
  }

  async setWebDriverTimeouts(
    sessionId: string,
    webdriverSessionId: string,
    next: Partial<{ script: number; pageLoad: number; implicit: number }>
  ): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    webdriver.timeouts = {
      script: next.script ?? webdriver.timeouts.script,
      pageLoad: next.pageLoad ?? webdriver.timeouts.pageLoad,
      implicit: next.implicit ?? webdriver.timeouts.implicit
    };
    return true;
  }

  async getWebDriverPageSource(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getPageSource(sessionId);
  }

  async getWebDriverScreenshot(sessionId: string, webdriverSessionId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const image = await this.manager.captureScreenshot(sessionId);
    if (!image) return undefined;
    return Buffer.from(image).toString("base64");
  }

  async findWebDriverElements(
    sessionId: string,
    webdriverSessionId: string,
    using: string,
    value: string
  ): Promise<BrowserbaseWebDriverElementResponse[] | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const refs = await this.manager.findWebDriverElements(sessionId, using, value);
    return refs.map((ref) => ({
      [WEBDRIVER_ELEMENT_KEY]: ref.id
    }));
  }

  async getWebDriverElementText(sessionId: string, webdriverSessionId: string, elementId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getWebDriverElementText(sessionId, elementId);
  }

  async getWebDriverElementTagName(sessionId: string, webdriverSessionId: string, elementId: string): Promise<string | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getWebDriverElementTagName(sessionId, elementId);
  }

  async getWebDriverElementAttribute(
    sessionId: string,
    webdriverSessionId: string,
    elementId: string,
    name: string
  ): Promise<string | null | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    return await this.manager.getWebDriverElementAttribute(sessionId, elementId, name);
  }

  async clickWebDriverElement(sessionId: string, webdriverSessionId: string, elementId: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    return await this.manager.clickWebDriverElement(sessionId, elementId);
  }

  async clearWebDriverElement(sessionId: string, webdriverSessionId: string, elementId: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    return await this.manager.clearWebDriverElement(sessionId, elementId);
  }

  async typeIntoWebDriverElement(sessionId: string, webdriverSessionId: string, elementId: string, text: string): Promise<boolean> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return false;
    return await this.manager.typeIntoWebDriverElement(sessionId, elementId, text);
  }

  async findChildWebDriverElements(
    sessionId: string,
    webdriverSessionId: string,
    parentElementId: string,
    using: string,
    value: string
  ): Promise<BrowserbaseWebDriverElementResponse[] | undefined> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return undefined;
    const refs = await this.manager.findChildWebDriverElements(sessionId, parentElementId, using, value);
    return refs.map((ref) => ({
      [WEBDRIVER_ELEMENT_KEY]: ref.id
    }));
  }

  async executeWebDriverScript(
    sessionId: string,
    webdriverSessionId: string,
    script: string,
    args: unknown[]
  ): Promise<{ ok: true; value: unknown } | { ok: false }> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return { ok: false };

    const atomMatch = script.match(/\/\*\s*([a-zA-Z]+)\s*\*\//);
    const atom = atomMatch?.[1];
    if (!atom) {
      return { ok: true, value: await this.manager.executeWebDriverScript(sessionId, script, args) };
    }

    if (atom === "getAttribute") {
      const elementId = parseWebDriverElementId(args[0]);
      const name = typeof args[1] === "string" ? args[1] : undefined;
      if (!elementId || !name) return { ok: false };
      if (name === "tagName") {
        return { ok: true, value: await this.manager.getWebDriverElementTagName(sessionId, elementId) ?? null };
      }
      return { ok: true, value: await this.manager.getWebDriverElementAttribute(sessionId, elementId, name) ?? null };
    }

    if (atom === "isDisplayed") {
      const elementId = parseWebDriverElementId(args[0]);
      if (!elementId) return { ok: false };
      const tagName = await this.manager.getWebDriverElementTagName(sessionId, elementId);
      return { ok: true, value: Boolean(tagName) };
    }

    return { ok: false };
  }

  async executeWebDriverAsyncScript(
    sessionId: string,
    webdriverSessionId: string,
    script: string,
    args: unknown[]
  ): Promise<{ ok: true; value: unknown } | { ok: false }> {
    const webdriver = this.getWebDriverSession(sessionId, webdriverSessionId);
    if (!webdriver) return { ok: false };
    return {
      ok: true,
      value: await this.manager.executeWebDriverAsyncScript(sessionId, script, args, webdriver.timeouts.script)
    };
  }

  async resolveProxyTarget(sessionId: string, token: string | undefined): Promise<BrowserbaseProxyTarget | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record || record.status !== "RUNNING") return undefined;
    if (!token || token !== record.signingKey) return undefined;
    const targetUrl = this.manager.getBrowserWsUrl(sessionId);
    if (!targetUrl) return undefined;
    return { targetUrl };
  }

  noteProxyOpen(sessionId: string): void {
    const record = this.sessions.get(sessionId);
    if (!record) return;
    record.activeProxyConnections += 1;
    record.updatedAt = new Date();
  }

  noteProxyTraffic(sessionId: string, bytes: number): void {
    const record = this.sessions.get(sessionId);
    if (!record) return;
    record.proxyBytes += bytes;
    record.updatedAt = new Date();
  }

  async noteProxyClose(sessionId: string): Promise<void> {
    const record = this.sessions.get(sessionId);
    if (!record) return;
    record.activeProxyConnections = Math.max(0, record.activeProxyConnections - 1);
    record.updatedAt = new Date();
    if (!record.keepAlive && record.activeProxyConnections === 0 && record.status === "RUNNING") {
      await this.releaseSession(sessionId, "disconnect");
    }
  }

  recordProxyClientMessage(sessionId: string, raw: Uint8Array | string): void {
    if (!this.isLoggingEnabled(sessionId)) return;
    const text = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
    const payload = parseJsonObject(text);
    if (!payload) return;

    const method = typeof payload.method === "string" ? payload.method : "unknown";
    const requestId = typeof payload.id === "number" || typeof payload.id === "string" ? String(payload.id) : undefined;
    const timestamp = Date.now();
    const entry: BrowserbaseSessionLogResponse = {
      sessionId,
      method,
      pageId: 0,
      timestamp,
      request: {
        timestamp,
        params: isJsonObject(payload.params) ? payload.params : undefined,
        rawBody: text
      },
      frameId: typeof payload.frameId === "string" ? payload.frameId : undefined,
      loaderId: typeof payload.loaderId === "string" ? payload.loaderId : undefined
    };
    this.appendSessionLog(sessionId, entry);
    if (!requestId) return;

    const current = this.pendingLogRequests.get(sessionId) ?? new Map<string, number>();
    current.set(requestId, (this.sessionLogs.get(sessionId) ?? []).length - 1);
    this.pendingLogRequests.set(sessionId, current);
  }

  recordProxyServerMessage(sessionId: string, raw: Uint8Array | string): void {
    if (!this.isLoggingEnabled(sessionId)) return;
    const text = typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
    const payload = parseJsonObject(text);
    if (!payload) return;

    const requestId = typeof payload.id === "number" || typeof payload.id === "string" ? String(payload.id) : undefined;
    if (requestId) {
      const pending = this.pendingLogRequests.get(sessionId);
      const index = pending?.get(requestId);
      const current = this.sessionLogs.get(sessionId) ?? [];
      if (typeof index === "number" && current[index]) {
        current[index] = {
          ...current[index],
          response: {
            timestamp: Date.now(),
            result: isJsonObject(payload.result) ? payload.result : undefined,
            rawBody: text
          }
        };
        this.sessionLogs.set(sessionId, [...current]);
        pending?.delete(requestId);
        return;
      }
    }

    const method = typeof payload.method === "string" ? payload.method : "event";
    this.appendSessionLog(sessionId, {
      sessionId,
      method,
      pageId: 0,
      timestamp: Date.now(),
      response: {
        timestamp: Date.now(),
        result: isJsonObject(payload.params) ? payload.params : isJsonObject(payload.result) ? payload.result : undefined,
        rawBody: text
      },
      frameId: typeof payload.frameId === "string" ? payload.frameId : undefined,
      loaderId: typeof payload.loaderId === "string" ? payload.loaderId : undefined
    });
  }

  async getDebugUrls(sessionId: string, req: IncomingMessage): Promise<BrowserbaseDebugResponse | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record) return undefined;
    return await this.serializeDebug(sessionId, req);
  }

  async renderLivePage(sessionId: string, pageId: string): Promise<string | undefined> {
    const pages = await this.manager.listPages(sessionId);
    const page = pages.find((item) => item.id === pageId);
    if (!page) return undefined;

    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${page.title}</title>
    <style>
      :root { color-scheme: dark; font-family: ui-sans-serif, system-ui, sans-serif; }
      body { margin: 0; background: #101418; color: #f5f7fa; }
      header { padding: 16px 20px; border-bottom: 1px solid #20262d; }
      h1 { margin: 0 0 6px; font-size: 18px; }
      p { margin: 0; color: #a8b3c2; font-size: 13px; }
      main { padding: 16px; }
      img { width: 100%; border-radius: 12px; border: 1px solid #20262d; background: #0b0f13; }
    </style>
  </head>
  <body>
    <header>
      <h1>${page.title}</h1>
      <p>${page.url}</p>
    </header>
    <main>
      <img id="shot" src="/v1/sessions/${sessionId}/debug/pages/${pageId}/screenshot?ts=${Date.now()}" alt="Live page" />
    </main>
    <script>
      const img = document.getElementById("shot");
      setInterval(() => {
        img.src = "/v1/sessions/${sessionId}/debug/pages/${pageId}/screenshot?ts=" + Date.now();
      }, 1500);
    </script>
  </body>
</html>`;
  }

  async captureLiveScreenshot(sessionId: string, pageId: string): Promise<Uint8Array | undefined> {
    return await this.manager.captureScreenshot(sessionId, pageId);
  }

  async listLogs(sessionId: string): Promise<BrowserbaseSessionLogResponse[] | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record) return undefined;
    if (!record.logSession) return [];
    return this.sessionLogs.get(sessionId) ?? [];
  }

  async getRecording(sessionId: string): Promise<unknown[] | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record) return undefined;
    if (!record.recordSession) return [];

    const pages = await this.manager.listPages(sessionId);
    const [first] = pages;
    const replay = await this.manager.getReplayTimeline(sessionId);
    const events = replay.map((entry, index) => ({
      sessionId,
      type: 5,
      timestamp: entry.at.getTime(),
      data: {
        tag: entry.type,
        payload: entry.payload ?? {},
        source: entry.source,
        sequence: index + 1
      }
    }));

    if (!first) return events;
    return [
      {
        sessionId,
        type: 4,
        timestamp: record.createdAt.getTime(),
        data: {
          href: first.url,
          width: 1280,
          height: 720
        }
      },
      ...events
    ];
  }

  async getDownloadsArchive(sessionId: string): Promise<Uint8Array | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record) return undefined;

    const downloads = await this.manager.listDownloads(sessionId);
    const zip = new JSZip();
    for (const download of downloads) {
      const content = await readFile(download.path, "binary");
      zip.file(download.filename, content, {
        binary: true,
        date: download.createdAt
      });
    }

    return await zip.generateAsync({ type: "uint8array" });
  }

  async uploadFile(sessionId: string, fileName: string, content: Uint8Array): Promise<BrowserbaseUploadResponse | undefined> {
    const record = await this.syncSessionRecord(sessionId);
    if (!record || record.status !== "RUNNING") return undefined;
    await this.ensureSessionArtifacts(sessionId);
    const filePath = await this.manager.writeUploadedFile(sessionId, fileName, content);
    if (!filePath) return undefined;
    return {
      message: `uploaded ${fileName} to ${filePath}`
    };
  }
}
