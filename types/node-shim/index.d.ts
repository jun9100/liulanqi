declare const process: {
  env: Record<string, string | undefined>;
};

declare const console: {
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};

declare function setInterval(handler: () => void | Promise<void>, timeout?: number): unknown;
declare function setTimeout(handler: () => void, timeout?: number): unknown;
declare function clearTimeout(handle: unknown): void;

declare class Buffer extends Uint8Array {
  static concat(chunks: readonly Uint8Array[]): Buffer;
  static from(input: string | Uint8Array | ArrayLike<number>, encoding?: string): Buffer;
  toString(encoding?: string): string;
}

declare module "node:http" {
  interface IncomingMessage extends AsyncIterable<Uint8Array> {
    url?: string;
    method?: string;
    headers?: Record<string, string | undefined>;
  }

  interface ServerResponse {
    writeHead(statusCode: number, headers?: Record<string, string>): this;
    end(body?: string): void;
  }

  export function createServer(
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  ): {
    listen(port: number, callback?: () => void): void;
  };
}

declare module "node:crypto" {
  export function randomUUID(): string;
}

declare module "node:fs/promises" {
  export function cp(source: string, destination: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  export function readFile(path: string, encoding: string): Promise<string>;
  export function readdir(path: string): Promise<string[]>;
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function symlink(target: string, path: string, type?: "dir" | "file" | "junction"): Promise<void>;
  export function writeFile(path: string, data: string, encoding: string): Promise<void>;
}

declare module "node:path" {
  export function dirname(path: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare namespace NodeJS {
  type Signals = string;
}

declare module "node:child_process" {
  interface ChildProcess {
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill(signal?: NodeJS.Signals): boolean;
    on(event: "error", listener: (error: Error) => void): this;
    on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
    removeListener(event: "error", listener: (error: Error) => void): this;
    removeListener(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  }

  interface ReadableStreamLike {
    on(event: "data", listener: (chunk: Buffer | string) => void): this;
    removeListener(event: "data", listener: (chunk: Buffer | string) => void): this;
  }

  export interface ChildProcessWithoutNullStreams extends ChildProcess {
    stderr: ReadableStreamLike;
  }

  export function spawn(
    command: string,
    args?: string[],
    options?: { stdio?: ["ignore" | "pipe", "ignore" | "pipe", "ignore" | "pipe"] }
  ): ChildProcessWithoutNullStreams;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
}

declare module "@prisma/client" {
  export class PrismaClient {
    task: {
      create(args: { data: unknown }): Promise<unknown>;
      update(args: { where: { id: string }; data: unknown }): Promise<unknown>;
      findUnique(args: { where: { id: string } }): Promise<unknown | null>;
      findFirst(args: { where: { idempotencyKey: string } }): Promise<unknown | null>;
      findMany(args: { where: { status: string }; take: number; orderBy: { createdAt: "asc" } }): Promise<unknown[]>;
    };
  }
}


declare interface Response {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

declare function fetch(url: string, init?: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<Response>;

declare module "ws" {
  export class WebSocket {
    static readonly CONNECTING: number;
    static readonly OPEN: number;
    static readonly CLOSING: number;
    static readonly CLOSED: number;
    constructor(url: string);
    readyState: number;
    on(event: "open", listener: () => void): this;
    on(event: "message", listener: (data: Uint8Array | string, isBinary: boolean) => void): this;
    on(event: "close", listener: () => void): this;
    on(event: "error", listener: () => void): this;
    send(data: Uint8Array | string, options?: { binary?: boolean }): void;
    close(code?: number, reason?: string): void;
  }

  export class WebSocketServer {
    constructor(options: { noServer?: boolean });
    handleUpgrade(
      req: unknown,
      socket: unknown,
      head: Uint8Array,
      callback: (socket: WebSocket) => void
    ): void;
  }
}
