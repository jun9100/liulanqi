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
  static from(input: string, encoding?: string): Buffer;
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
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  export function symlink(target: string, path: string, type?: "dir" | "file" | "junction"): Promise<void>;
}

declare module "node:path" {
  export function dirname(path: string): string;
  export function resolve(...paths: string[]): string;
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
