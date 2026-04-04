import { config } from "@liulanqi/config";
import { createBrowserRuntime } from "./provider.js";
export { createBrowserRuntime } from "./provider.js";
export type { BrowserRuntime } from "./provider.js";

const runtime = createBrowserRuntime({
  provider: config.browserProvider,
  browserServiceUrl: config.browserServiceUrl,
  browserServiceAccessToken: config.browserServiceAccessToken,
  sessionTtlMs: config.browserSessionTtlMs,
  maxConcurrentSessions: config.browserMaxSessions
});

export const createSession = () => runtime.createSession();
export const getSession = (sessionId: string) => runtime.getSession(sessionId);
export const listSessions = () => runtime.listSessions();
export const navigateSession = (sessionId: string, url: string) => runtime.navigateSession(sessionId, url);
export const extractFromSession = (sessionId: string, instruction: string) => runtime.extractFromSession(sessionId, instruction);
export const closeSession = (sessionId: string) => runtime.closeSession(sessionId);
export const heartbeatSession = (sessionId: string) => runtime.heartbeatSession(sessionId);
export const listSessionEvents = (sessionId: string) => runtime.listSessionEvents(sessionId);
export const getRuntimeStats = () => runtime.getStats();

export async function runBrowserInstruction(instruction: string): Promise<string> {
  const session = await createSession();
  await navigateSession(session.id, "about:blank");
  const result = await extractFromSession(session.id, instruction);
  await closeSession(session.id);
  return result ?? `mock-browser-output: ${instruction}`;
}
