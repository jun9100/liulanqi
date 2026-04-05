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
BROWSER_SERVICE_RUNTIME=local npm run dev:browser-service
```

首次启用真实本地浏览器模式前，先安装 Chromium：

```bash
npx playwright install chromium
```

如果只想跑 mock 骨架，也可以继续使用：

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
- `POST /sessions/:id/connect`（返回兼容层 `wsUrl`，`local` 模式下还会返回真实浏览器 `browserWsUrl`）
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

Browser Service 运行模式：

- `BROWSER_SERVICE_RUNTIME=mock`：默认模式，保留当前内存会话/占位 CDP 行为，适合跑测试
- `BROWSER_SERVICE_RUNTIME=local`：为每个 session 拉起一个本地 Chromium 进程，并返回真实 CDP `browserWsUrl`
- `BROWSER_HEADLESS=true`：`local` 模式下是否无头运行
- `BROWSER_PATCH_MOUSE_SCREENXY=true`：`local` 模式下注入 `MouseEvent.screenX/screenY` patch，降低 CDP 点击坐标特征暴露
- `BROWSER_EXECUTABLE_PATH=/custom/path/to/chromium`：指定自定义 Chromium 可执行文件
- `BROWSER_LAUNCH_TIMEOUT_MS=15000`：等待本地 Chromium 暴露 DevTools 端点的超时时间

CDP 内部队列参数：`BROWSER_CDP_MAX_MESSAGES`（默认 200）、`BROWSER_CHANNEL_SWEEP_MS`（默认 30000ms）。
请求体大小上限：64KB（超限返回 `413 payload too large`）。

当前已加入本地 Playwright/Chromium worker 模式、session manager、录像/trace 基础骨架，以及基础 stealth patch（`navigator.webdriver`、`MouseEvent.screenX/screenY` 等）；`/sessions/:id/cdp` 兼容层目前仍是轻量骨架，还不是完整透明的 CDP 代理。

## Docker

也可以直接把 Browserbase-like 服务跑成 Docker 容器：

```bash
cd /Volumes/Data/vscode/liulanqi
docker compose up --build
```

默认行为：

- 服务监听 `http://127.0.0.1:8787`
- 默认 `BROWSER_SERVICE_RUNTIME=local`
- 默认 `BROWSERBASE_API_KEY=bb-local`
- context / session 持久化目录挂载在 Docker volume `browserbase_data`

健康检查：

```bash
curl http://127.0.0.1:8787/health
```

如果你想自己用 `docker run`：

```bash
docker build -t liulanqi-browserbase-like:local .

docker run --rm -p 8787:8787 \
  -e BROWSER_SERVICE_RUNTIME=local \
  -e BROWSER_HEADLESS=true \
  -e BROWSERBASE_API_KEY=bb-local \
  -e BROWSERBASE_PROJECT_ID=proj-local \
  -e BROWSERBASE_DATA_DIR=/data/browserbase-like \
  -v liulanqi_browserbase_data:/data \
  --shm-size=1g \
  liulanqi-browserbase-like:local
```

## Browserbase 兼容层

本地服务现在额外提供一层 Browserbase 风格接口，方便 AI agent 直接把它当作本地 Browserbase 替代使用：

```bash
BROWSER_SERVICE_RUNTIME=local \
BROWSERBASE_API_KEY=bb-local \
BROWSERBASE_PROJECT_ID=proj-local \
npm run dev:browser-service
```

兼容层认证：

- `X-BB-API-Key: <your-key>`
- 或 `Authorization: Bearer <your-key>`

兼容层关键接口：

- `POST /v1/contexts`
- `GET /v1/contexts`
- `GET /v1/contexts/:id`
- `POST /v1/contexts/:id`（重新签发 uploadUrl）
- `DELETE /v1/contexts/:id`
- `PUT /v1/contexts/:id/upload?token=...`（signed upload URL，支持 zip 导入）
- `POST /v1/sessions`
- `GET /v1/sessions`
- `GET /v1/sessions/:id`
- `POST /v1/sessions/:id`（支持 `{"status":"REQUEST_RELEASE"}`）
- `GET /v1/sessions/:id/connect`（WebSocket/CDP 代理入口）
- `GET /v1/sessions/:id/debug`
- `GET /v1/sessions/:id/live_urls`
- `GET /v1/sessions/:id/logs`
- `GET /v1/sessions/:id/recording`
- `GET /v1/sessions/:id/downloads`
- `POST /v1/sessions/:id/uploads`

环境变量：

- `BROWSERBASE_API_KEY`：Browserbase 风格 API key
- `BROWSERBASE_PROJECT_ID`：默认 project id
- `BROWSERBASE_DATA_DIR`：本地 contexts 持久化目录

示例：

```bash
# 创建 context
curl -X POST http://127.0.0.1:8787/v1/contexts \
  -H 'x-bb-api-key: bb-local' \
  -H 'content-type: application/json' \
  -d '{"projectId":"proj-local"}'

# 用 create/update 返回的 uploadUrl 上传 zip 归档
curl -X PUT '<uploadUrl>' \
  -H 'content-type: application/zip' \
  --data-binary @./user-data-dir.zip

# 创建 session，返回 connectUrl
curl -X POST http://127.0.0.1:8787/v1/sessions \
  -H 'x-bb-api-key: bb-local' \
  -H 'content-type: application/json' \
  -d '{"projectId":"proj-local","keepAlive":true,"timeout":120,"region":"us-west-2","browserSettings":{"viewport":{"width":1024,"height":768},"logSession":true,"recordSession":true}}'

# 查看 live/debug URL
curl http://127.0.0.1:8787/v1/sessions/<sessionId>/debug \
  -H 'x-bb-api-key: bb-local'

# 查看 CDP 日志
curl http://127.0.0.1:8787/v1/sessions/<sessionId>/logs \
  -H 'x-bb-api-key: bb-local'

# 下载录制事件流（当前为 rrweb custom events + trace 近似实现）
curl http://127.0.0.1:8787/v1/sessions/<sessionId>/recording \
  -H 'x-bb-api-key: bb-local'

# 上传文件到 session 工作目录
curl -X POST http://127.0.0.1:8787/v1/sessions/<sessionId>/uploads \
  -H 'x-bb-api-key: bb-local' \
  -F 'file=@./local-file.txt'
```

`local` 模式下，返回的 `connectUrl` 已经可以直接被 `playwright.chromium.connectOverCDP()` 使用；断开连接时，`keepAlive=false` 的 session 会自动释放，`keepAlive=true` 会保持运行。

当前已新增这些 Browserbase-like 能力：

- `debug/live_urls`：返回本地 live view URL 和页面列表
- `logs`：记录通过 `connectUrl` 代理的 CDP 消息
- `recording`：返回 rrweb 风格事件数组（目前以 trace/custom events 为主）
- `downloads`：导出 session 内已捕获下载文件的 zip
- `uploads`：上传文件到 session 本地工作目录
- `seleniumRemoteUrl`：支持基础 W3C WebDriver 会话、导航、标题读取、URL 读取与退出
- `contexts upload`：支持 signed upload URL + zip 解包恢复到 context profile

当前已覆盖的 WebDriver 能力：

- 页面导航：`get`、`back`、`forward`、`refresh`
- 页面读取：`getTitle`、`getCurrentUrl`、`getPageSource`、`takeScreenshot`
- 元素查找：`findElement`、`findElements`、`findChildElement`、`findChildElements`
- 元素交互：`click`、`sendKeys`、`clear`
- 元素读取：`getText`、`getTagName`、`getAttribute`
- 脚本执行：`executeScript`、`executeAsyncScript`
- 窗口与标签页：`getWindowHandle`、`getAllWindowHandles`、`switchTo().window()`、`switchTo().newWindow()`、`close()`
- 焦点与 frame：`switchTo().activeElement()`、`switchTo().frame()`、`switchTo().parentFrame()`
- Cookie 管理：`addCookie`、`getCookie`、`getCookies`、`deleteCookie`、`deleteAllCookies`

当前已对齐的创建 session 行为：

- `timeout`：支持，且限制为 `60` 到 `21600` 秒
- `region`：当前接受 `us-west-2`、`us-east-1`、`eu-central-1`、`ap-southeast-1`、`local`
- `browserSettings.logSession`：关闭后 `/logs` 返回空数组
- `browserSettings.recordSession`：关闭后 `/recording` 返回空数组
- `browserSettings.viewport`：会在本地 Chromium session 创建后设置页面 viewport

当前已验证的 context 恢复范围：

- Cookies
- `localStorage`
- `sessionStorage`
- `IndexedDB`

Selenium 手动验收示例：

```bash
node --input-type=module - <<'EOF'
import http from 'node:http';
import { Builder } from 'selenium-webdriver';

class SigningKeyAgent extends http.Agent {
  constructor(signingKey) {
    super();
    this.signingKey = signingKey;
  }
  addRequest(req, options) {
    req.setHeader('x-bb-signing-key', this.signingKey);
    super.addRequest(req, options);
  }
}

const base = 'http://127.0.0.1:8787';
const headers = { 'x-bb-api-key': 'bb-local', 'content-type': 'application/json' };
const createRes = await fetch(`${base}/v1/sessions`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ timeout: 120, region: 'us-west-2' })
});
const session = await createRes.json();

const driver = await new Builder()
  .forBrowser('chrome')
  .usingServer(session.seleniumRemoteUrl)
  .usingHttpAgent(new SigningKeyAgent(session.signingKey))
  .build();

await driver.get('https://example.com');
console.log(await driver.getTitle());
console.log(await driver.getCurrentUrl());
await driver.quit();
EOF
```

## 数据库模式

- 默认: `DB_PROVIDER=memory`（内存）
- 可选: `DB_PROVIDER=prisma`（需要安装并配置 `@prisma/client` 和数据库连接）

## LLM Provider

- 默认: `LLM_API_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` 未配置时，`packages/llm-core` 走本地 mock 总结
- 配置后: `packages/llm-core` 会按 OpenAI 兼容接口调用远端模型

Qwen 网关示例：

```bash
export LLM_API_BASE_URL='https://sg.fansoar.com:28081/v1'
export LLM_API_KEY='your-key'
export LLM_MODEL='coder-model'
```

快速验证：

```bash
node --input-type=module - <<'EOF'
import { summarizeStepOutcome } from './packages/llm-core/dist/index.js';
const summary = await summarizeStepOutcome(
  '提取页面标题并总结',
  '页面标题是 Example Domain，页面 URL 是 https://example.com/。'
);
console.log(summary);
EOF
```

## Prompt Agent

当前已支持一条真正的 prompt 执行链路：

`Prompt -> Qwen -> 结构化动作 -> 浏览器执行 -> 观察反馈 -> 继续决策 -> 完成`

当前 agent 动作集：

- `navigate`
- `back`
- `forward`
- `refresh`
- `click`
- `type`
- `press`
- `read`
- `wait`
- `done`
- `fail`

使用前需要同时准备：

- `browser-service` 运行在 `local` 模式
- API 运行时配置 `BROWSER_PROVIDER=remote`
- 配置 OpenAI 兼容的 Qwen 网关：
  - `LLM_API_BASE_URL`
  - `LLM_API_KEY`
  - `LLM_MODEL`

示例启动：

```bash
# 终端 1：启动 browser-service
BROWSER_SERVICE_RUNTIME=local \
BROWSER_HEADLESS=true \
BROWSER_SERVICE_PORT=8787 \
BROWSERBASE_API_KEY=bb-local \
npm run dev:browser-service
```

```bash
# 终端 2：启动 API，并让 agent 通过 remote runtime 调 browser-service
PORT=3000 \
BROWSER_PROVIDER=remote \
BROWSER_SERVICE_URL=http://127.0.0.1:8787 \
BROWSER_SERVICE_ACCESS_TOKEN=bb-local \
LLM_API_BASE_URL='https://sg.fansoar.com:28081/v1' \
LLM_API_KEY='<YOUR_QWEN_API_KEY>' \
LLM_MODEL='coder-model' \
npm run dev:api
```

执行 prompt：

```bash
curl -X POST http://127.0.0.1:3000/agent/run \
  -H 'content-type: application/json' \
  -d '{"goal":"打开 http://127.0.0.1:8812/ 页面，在输入框里输入 hello，点击 Commit 按钮，读取输出区域文本，并直接返回最终文本。"}'
```

返回结果会包含：

- `taskId`
- `status`
- `result`
- `steps`（每一步的动作和当时页面快照）
- `finalSnapshot`

异步模式：

```bash
# 1) 创建异步 agent 任务
curl -X POST http://127.0.0.1:3000/agent/tasks \
  -H 'content-type: application/json' \
  -d '{"goal":"打开 http://127.0.0.1:8812/ 页面，在输入框里输入 hello，点击 Commit 按钮，读取输出区域文本，并直接返回最终文本。"}'

# 2) 轮询 agent 任务状态
curl http://127.0.0.1:3000/agent/tasks/<taskId>

# 3) 查看异步 agent 事件流
curl http://127.0.0.1:3000/agent/tasks/<taskId>/events
```

异步查询返回会包含：

- `task`
- `status`
- `steps`
- `finalSnapshot`

异步事件流返回会包含：

- `taskId`
- `events`

当前 agent 行为特性：

- 动作失败后会把失败信息带回下一轮规划
- 支持同步执行和异步轮询两种模式
- 真实浏览器执行依赖 `browser-service local` + `BROWSER_PROVIDER=remote`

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
