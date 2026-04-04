import type { IncomingMessage } from "node:http";
import { config } from "@liulanqi/config";
import { HttpError } from "./http.js";

interface AuditRecord {
  key: string;
  action: string;
  target?: string;
  at: string;
}

const sessionOwner = new Map<string, string>();
const sessionCount = new Map<string, number>();
const auditLogs: AuditRecord[] = [];

function getBearerToken(req: IncomingMessage): string | undefined {
  const auth = req.headers?.authorization;
  if (!auth) return undefined;
  const [scheme, token] = auth.split(" ");
  if (scheme?.toLowerCase() !== "bearer") return undefined;
  return token;
}

export function authenticate(req: IncomingMessage): string {
  if (!config.apiAuthEnabled) return "anonymous";

  const token = getBearerToken(req);
  if (!token) throw new HttpError(401, "missing bearer token");
  if (!config.apiKeys.includes(token)) throw new HttpError(403, "invalid api key");
  return token;
}

export function assertSessionQuota(key: string): void {
  if (key === "anonymous") return;
  const current = sessionCount.get(key) ?? 0;
  if (current >= config.apiPerKeySessionLimit) {
    throw new HttpError(429, `session quota exceeded: ${config.apiPerKeySessionLimit}`);
  }
}

export function assertSessionAccess(key: string, sessionId: string): void {
  if (key === "anonymous") return;
  const owner = sessionOwner.get(sessionId);
  if (!owner) return;
  if (owner !== key) {
    auditLogs.push({ key, action: "session_access_denied", target: sessionId, at: new Date().toISOString() });
    throw new HttpError(403, "forbidden session access");
  }
}


export function canAccessSession(key: string, sessionId: string): boolean {
  if (key === "anonymous") return true;
  const owner = sessionOwner.get(sessionId);
  if (!owner) return true;
  return owner === key;
}

export function onSessionCreated(key: string, sessionId: string): void {
  if (key !== "anonymous") {
    sessionOwner.set(sessionId, key);
    sessionCount.set(key, (sessionCount.get(key) ?? 0) + 1);
  }
  auditLogs.push({ key, action: "session_created", target: sessionId, at: new Date().toISOString() });
}

export function onSessionClosed(sessionId: string): void {
  const key = sessionOwner.get(sessionId);
  if (!key) return;
  sessionOwner.delete(sessionId);
  sessionCount.set(key, Math.max(0, (sessionCount.get(key) ?? 1) - 1));
  auditLogs.push({ key, action: "session_closed", target: sessionId, at: new Date().toISOString() });
}

export function getAuditLogs(): AuditRecord[] {
  return [...auditLogs];
}
