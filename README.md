# liulanqi MVP

这是一个可运行的 MVP Monorepo，用于把“规划 -> 执行 -> 存储 -> 暴露接口”这条主链路先跑通。

## 目录

- `apps/api`: HTTP API，提供任务执行入口
- `apps/worker`: Worker 进程，演示轮询执行
- `packages/shared`: 跨包类型定义
- `packages/planner`: 任务规划器
- `packages/llm-core`: LLM 适配层（当前为 mock）
- `packages/browser-runtime`: 浏览器执行层（当前为 mock）
- `packages/task-engine`: 任务编排引擎
- `packages/db`: 任务存储（当前为内存实现 + Prisma schema 占位）
- `packages/config`: 环境变量配置
- `packages/logger`: 统一日志

## 快速开始

```bash
npm install
npm run typecheck
npm run test
npm run dev:api
npm run dev:browser-service
```

新开一个终端：

```bash
curl -X POST http://localhost:3000/tasks \
  -H 'content-type: application/json' \
  -d '{"goal":"打开首页并提取标题","idempotencyKey":"demo-001"}'

# 返回 202 + taskId 后，再轮询任务状态
curl http://localhost:3000/tasks/<taskId>
```


## Browser Session API（MVP）

```bash
# 1) 创建会话
curl -X POST http://localhost:3000/sessions

# 1.1) 查看当前会话列表
curl http://localhost:3000/sessions

# 1.2) 查看运行时容量统计
curl http://localhost:3000/sessions/stats

# 2) 导航
curl -X POST http://localhost:3000/sessions/<sessionId>/navigate \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'

# 3) 抽取
curl -X POST http://localhost:3000/sessions/<sessionId>/extract \
  -H 'content-type: application/json' \
  -d '{"instruction":"提取页面标题"}'

# 4) 心跳续期（避免 session 过期）
curl -X POST http://localhost:3000/sessions/<sessionId>/heartbeat

# 5) 查看会话事件轨迹
curl http://localhost:3000/sessions/<sessionId>/events

# 6) 关闭
curl -X DELETE http://localhost:3000/sessions/<sessionId>
```

## API 鉴权与配额

- 默认关闭鉴权：`API_AUTH_ENABLED=false`
- 打开后需要：`API_KEYS=key1,key2`（Bearer Token）
- 会话配额：`API_PER_KEY_SESSION_LIMIT=3`
- 会话归属隔离：同一 API Key 仅可访问自己创建的 session

## Browser Provider

- 默认: `BROWSER_PROVIDER=mock`（单进程内存会话，便于本地开发）
  - `BROWSER_SESSION_TTL_MS=600000`（会话租约 TTL，默认 10 分钟）
  - `BROWSER_MAX_SESSIONS=5`（本地 provider 最大并发会话数）
- 可选: `BROWSER_PROVIDER=remote`（把 runtime 调到你自建的浏览器服务）
  - `BROWSER_SERVICE_URL=http://127.0.0.1:8787`
  - `BROWSER_SERVICE_ACCESS_TOKEN=your-token`（可选）


## 自建 Browser Service（本仓库内置）

你可以直接运行独立浏览器服务（用于 `BROWSER_PROVIDER=remote` 对接）：

```bash
npm run dev:browser-service
```

默认监听 `http://127.0.0.1:8787`，并提供以下接口：

- `GET /health`
- `POST /sessions`
- `GET /sessions`
- `GET /sessions/stats`
- `GET /sessions/:id`
- `POST /sessions/:id/navigate`
- `POST /sessions/:id/extract`
- `POST /sessions/:id/heartbeat`
- `GET /sessions/:id/events`
- `POST /sessions/:id/connect`（申请 CDP 通道 token）
- `GET /sessions/:id/cdp?token=...`（WS/CDP 通道骨架）
- `GET /sessions/:id/cdp/channels`
- `POST /sessions/:id/cdp/messages`
- `GET /sessions/:id/cdp/messages`
- `GET /sessions/:id/trace`
- `GET /sessions/:id/replay`
- `GET /sessions/:id/debug`
- `GET /sessions/:id/video`
- `DELETE /sessions/:id`

如需服务端鉴权，设置：`BROWSER_SERVICE_ACCESS_TOKEN=your-token`（Bearer Token）。

CDP 内部队列参数：`BROWSER_CDP_MAX_MESSAGES`（默认 200）、`BROWSER_CHANNEL_SWEEP_MS`（默认 30000ms）。
请求体大小上限：64KB（超限返回 `413 payload too large`）。

当前已加入 Playwright worker + session manager + ws/cdp 通道 + 录像/trace 基础骨架（worker 仍为内存模拟，后续替换真实 Playwright 池）。

## 数据库模式

- 默认: `DB_PROVIDER=memory`（内存）
- 可选: `DB_PROVIDER=prisma`（需要安装并配置 `@prisma/client` 和数据库连接）

## API

- `GET /health`
- `GET /metrics`（task-engine 运行计数）
- `GET /audit`（会话创建/关闭审计）
- `POST /tasks`（仅入队，返回 `202`；重复 `idempotencyKey` 返回已存在任务）
- `GET /tasks/:id`
- `POST /sessions`
- `GET /sessions`
- `GET /sessions/stats`
- `GET /sessions/:id`
- `POST /sessions/:id/navigate`
- `POST /sessions/:id/extract`
- `POST /sessions/:id/heartbeat`
- `GET /sessions/:id/events`
- `POST /sessions/:id/connect`（申请 CDP 通道 token）
- `GET /sessions/:id/cdp?token=...`（WS/CDP 通道骨架）
- `GET /sessions/:id/cdp/channels`
- `POST /sessions/:id/cdp/messages`
- `GET /sessions/:id/cdp/messages`
- `GET /sessions/:id/trace`
- `GET /sessions/:id/replay`
- `GET /sessions/:id/debug`
- `GET /sessions/:id/video`
- `DELETE /sessions/:id`

API 现在包含统一 JSON 解析与错误处理层。

## 下一步建议

1. 把 `packages/browser-runtime` 的 `remote` provider 对接到你自建浏览器执行器（Playwright/Chromium 池化服务）。
2. 为 `task-engine` 继续补充幂等、指标与可观测性。
