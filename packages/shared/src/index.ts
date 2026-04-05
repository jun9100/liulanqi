export type TaskStatus = "queued" | "running" | "succeeded" | "failed";

export interface PlannedStep {
  id: string;
  instruction: string;
}

export interface Task {
  id: string;
  goal: string;
  idempotencyKey?: string;
  steps: PlannedStep[];
  status: TaskStatus;
  result?: string;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

export type BrowserSessionStatus = "active" | "closed" | "expired";

export interface BrowserSession {
  id: string;
  currentUrl?: string;
  status: BrowserSessionStatus;
  createdAt: Date;
  lastActiveAt: Date;
  expiresAt: Date;
}

export interface BrowserSessionEvent {
  sessionId: string;
  type: "created" | "navigated" | "extracted" | "heartbeat" | "expired" | "closed";
  payload?: Record<string, string>;
  createdAt: Date;
}

export interface BrowserPageElement {
  selector: string;
  tagName: string;
  text?: string;
  type?: string;
  placeholder?: string;
  href?: string;
  value?: string;
  ariaLabel?: string;
}

export interface BrowserSnapshotPage {
  id: string;
  url: string;
  title: string;
}

export interface BrowserSnapshotFrame {
  index: number;
  url: string;
  name?: string;
}

export interface BrowserPageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: BrowserPageElement[];
  currentPageId?: string;
  pages?: BrowserSnapshotPage[];
  currentFrameIndex?: number | null;
  frames?: BrowserSnapshotFrame[];
}

export type BrowserAgentAction =
  | { type: "navigate"; url: string }
  | { type: "back" }
  | { type: "forward" }
  | { type: "refresh" }
  | { type: "click"; selector: string }
  | { type: "type"; selector: string; text: string }
  | { type: "press"; selector: string; key: string }
  | { type: "read"; selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }
  | { type: "read_many"; items: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }> }
  | { type: "screenshot"; fullPage?: boolean }
  | { type: "wait"; ms: number }
  | { type: "done"; result: string }
  | { type: "fail"; reason: string };

export interface TaskExecutionRequest {
  goal: string;
}
