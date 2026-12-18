<p align="center">
  <img src="./public/webdroid-agent-logo.svg" alt="WebDroid Agent logo" width="96" />
</p>

# WebDroid Agent

<p align="center">
  <a href="./README.md">中文</a> | <a href="./README.en-US.md">English</a>
</p>

![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white)
![WebUSB](https://img.shields.io/badge/WebUSB-Android_ADB-34A853?logo=googlechrome&logoColor=white)
![Cloudflare Pages](https://img.shields.io/badge/Cloudflare_Pages-online-F38020?logo=cloudflare&logoColor=white)

WebDroid Agent 是一个以浏览器为核心的 Android 手机 Agent 实验项目。静态部署时它完全在前端运行；Docker 部署时会额外启用一个本地 Node API 代理，让模型请求通过容器转发而不是从浏览器直接跨域请求。它在浏览器中通过 WebUSB/WebADB 连接 Android 设备，截取手机屏幕并发送给 OpenAI 兼容的视觉模型，再把模型返回的受控动作解析、校验并通过 ADB 执行。

项目目标不是替代人工长期托管手机，而是提供一个可以在本地浏览器中快速验证「视觉模型 + 手机控制」链路的实验环境。

[在线地址](https://webdroid-agent.pages.dev/) · [英文版](./README.en-US.md) · [Tango / WebADB](https://github.com/yume-chan/ya-webadb)

```text
Chromium WebUSB -> Tango/WebADB -> Android ADB
静态部署:
  OpenAI 官方: 浏览器 fetch -> /v1/responses -> 视觉模型
  其他提供商: 浏览器 fetch -> /v1/chat/completions 或 Gemini generateContent
Docker:
  浏览器 fetch -> 同源本地代理 (/chat/completions 或 /responses) -> 模型 API
```

## 目录

- [核心能力](#核心能力)
- [适合谁使用](#适合谁使用)
- [项目状态](#项目状态)
- [工作流程](#工作流程)
- [环境要求](#环境要求)
- [快速开始](#快速开始)
- [配置说明](#配置说明)
- [Node 与 NAS 部署](#node-与-nas-部署)
- [Docker 部署](#docker-部署)
- [模型动作协议](#模型动作协议)
- [设备控制细节](#设备控制细节)
- [屏幕观测与自检](#屏幕观测与自检)
- [会话、技能、模板与补充任务](#会话技能模板与补充任务)
- [工具中心](#工具中心)
- [安全边界](#安全边界)
- [项目结构](#项目结构)
- [验证](#验证)
- [离线评测](#离线评测)
- [路线图](#路线图)
- [贡献说明](#贡献说明)
- [部署到 Cloudflare Pages](#部署到-cloudflare-pages)
- [License](#license)
- [相关项目和社区](#相关项目和社区)

## 核心能力

- 静态部署纯前端运行，适合本地实验、Cloudflare Pages 等静态站点部署。
- Docker 部署内置同源本地 API 代理，可避免模型服务浏览器 CORS 限制。
- 通过 WebADB 在浏览器中连接已开启 USB 调试的 Android 设备。
- 截取手机屏幕，并把截图、当前 App、设备状态、完整已安装应用列表和历史步骤发送给视觉模型。
- 支持 WebDroid JSON 系列动作协议和 canonical JSON 动作格式：`webdroid_json` 使用截图像素，`webdroid_normalized_json` 使用 Vision-Pointer 风格 0-1000 归一化坐标。
- 自动解析、规范化并校验模型返回的下一步动作。
- 通过 ADB 执行启动应用、点击、滑动、输入文本、返回、Home、长按、双击、等待等操作，支持模型显式配置等待时间。
- 支持输入前清空文本、动作后等待画面趋稳，以及有边界的恢复：无效动作会带着校验原因请求修正；安全可重试的过期计划、明确未发送的命令和瞬时设备故障最多尝试三次，仍失败则转入复核。可能已经写入设备但回执不明时暂停复核，避免重复副作用；其他动作失败不自动重放。模型空回复会额外请求一次。
- 支持可编辑 App Cards、本地 Custom Tools，以及只向模型暴露 ID/标签的安全 Secret 输入。
- 手机和模型就绪时，发送新任务默认自动执行。高级调试区还可使用单步计划。
- 支持敏感动作确认、完全无限制模式、最大步数限制、真正暂停并在断点恢复、停止运行，以及高级区中的上下文重置和运行日志导出。
- 页面配置持久化到本机浏览器 `localStorage`，Agent thread/turn 历史持久化到 IndexedDB。
- 每一步都尽量用动作前后的控件树判出动作效果（`done` / `small_change` / `no_effect` / `place_changed`），并给元素分配跨屏稳定的编号：点元素可以用 `tap_ref`，执行前会复核应用、方向和目标，计划过期时停止而不是落在旧坐标。
- 屏幕不可用时给出确定原因（还在加载、空白、防截屏、完全读不到、需要人工），接管卡片的类型按屏幕事实判定，而不是按模型的措辞。
- 记忆（开启后）：模型用 `note` 记下的事实不会全量灌回提示词，而是按当前任务检索最相关的几条；写入前拦下密码、验证码、身份证号、银行卡号和 API Key。
- 可分别开关自动学习和技能建议。满足条件的多步成功运行会生成本地试用技能。近期多次有效失败会让技能自动暂停，未采用的建议、取消和设备掉线不计分。
- 进度与回答核对：目标进度的引文须能在指定步骤的屏幕观察中找到。最终回答中的引文、带单位数字和日期仅与本轮实际读取的屏幕文字或前台应用信息核对，模型笔记和工具回执不能充当独立屏幕证据；核对不通过时会进入复核，不会改写答案。
- 任务记录按任务与单次运行分别保存；同一任务暂停后继续使用其证据，新任务会重新建立上下文。历史运行的来源步骤可以打开对应过程。
- 聊天支持保存带 `{{字段}}` 的本地任务模板、填写后放入草稿，以及明确选择“补充当前任务”或“排到下一项”。补充消息会显示已收到、从哪一步采用或未采用。
- 操作台快捷键：`Cmd/Ctrl+K` 聚焦输入框、`Cmd/Ctrl+B` 开关配置面板、`Cmd/Ctrl+J` 开关运行日志；`Esc` 只关闭最上层弹窗（不再误停 Agent，停止请用界面上的停止按钮）；手机预览与聊天区之间的分隔条可拖拽调整宽度并记住比例（双击复位）。

## 适合谁使用

适合用于：

- 验证 OpenAI 兼容视觉模型是否能理解真实手机界面。
- 调试手机 Agent 的 JSON 动作格式、坐标映射和自动执行流程。
- 在本地安全环境中做 Android UI 自动化原型实验。
- 想快速体验 WebUSB + ADB + 多模态模型闭环的开发者。

不建议用于：

- 支付、下单、删除、授权、账号设置等高风险流程。
- 登录、验证码、密码输入等需要人工明确介入的流程。
- 需要后台服务、长期稳定托管或多设备调度的生产场景。

## 项目状态

当前项目处于实验可用阶段，核心链路已经打通：

- 浏览器端连接 Android 设备并获取截图。
- 调用 OpenAI 兼容视觉模型生成下一步动作。
- 解析 canonical JSON 动作。
- 执行常见 ADB 控制指令并记录运行日志。
- 支持聊天驱动的自动执行、人工确认、停止、上下文恢复，以及有边界的设备恢复和答案复核。
- 屏幕诊断、动作效果判定、稳定元素编号、记忆检索、可管理的技能生命周期、任务进度与独立屏幕证据核对也在这条链路上。

仍建议把它当作本地实验工具使用。真实设备、模型能力、浏览器权限、CORS 配置和 Android ROM 差异都会影响效果。

## 工作流程

1. 在 Chromium 系浏览器中打开应用。
2. 连接开启 USB 调试的 Android 设备，并在手机上授权 ADB 调试。
3. 填写 OpenAI 兼容接口的 `Base URL`、`API Key` 和 `Model`，可点“测试连接”先验证（Docker 模式会走同源代理）。
4. 在右侧聊天区输入自然语言指令，例如「打开设置并进入 Wi-Fi 页面」。
5. 发送后应用截屏并请求模型返回一个动作。
6. 前端解析、校验动作，并自动执行安全动作；敏感动作默认仍会请求确认。
7. 可恢复的过期计划、明确未发送的命令和瞬时设备故障会带着失败反馈重新规划，最多尝试三次，仍失败则转入复核。若写入可能已经生效但设备回执丢失，则暂停复核而不重发；其他动作失败停止本轮。无效模型动作会附上校验错误请求修正，连续无效输出也会转入复核。空模型回复只额外请求一次。
8. 重复执行，直到模型返回 `done`、请求 `take_over`、达到最大步数或用户停止；开启完全无限制模式时不会因 `take_over` 停止。

## 环境要求

- 支持 WebUSB 的 Chromium 系浏览器，例如 Chrome 或 Edge。
- 已开启 USB 调试的 Android 设备。
- 可传输数据的 USB 数据线。
- 视觉模型 API：可选 **OpenAI 官方**（`/v1/responses`，默认模型 `gpt-5.6`）、**OpenAI 兼容** `/v1/chat/completions`、**Qwen** 兼容接口，或 **Gemini** 原生 `generateContent`。
- 支持截图/图像输入的视觉模型。
- 静态部署时，API 服务需要允许浏览器跨域请求，也就是正确配置 CORS；Docker 部署可通过同源本地代理规避这项要求（OpenAI 官方与兼容提供商走代理；Gemini 直连 Google）。
- 页面需要运行在 `localhost` 或 HTTPS 环境下，WebUSB 才能正常工作。

## 快速开始

```bash
npm install
npm run dev
```

然后用 Chrome 或 Edge 打开 Vite 输出的本地地址。

常用命令：

```bash
npm test
npm run lint
npm run build          # 静态站点
npm run preview        # 预览静态产物
npm run build:proxy    # Node、NAS 和 Docker 使用的代理版
npm run verify:proxy   # 在本机验证代理版，不调用外部模型
npm start              # 启动 Node 服务
```

## 配置说明

应用会把以下配置保存在当前浏览器的 `localStorage` 中：

- `Provider`：服务商预设。`OpenAI 官方` 走 Responses API；`OpenAI 兼容` / `Qwen` 走 chat completions；`Gemini` 走原生 generateContent。
- `Base URL`：模型接口地址。OpenAI 官方默认 `https://api.openai.com/v1`；兼容接口与 Qwen/Gemini 各有预设。
- `API Key`：模型接口密钥。
- `Model`：模型名称。OpenAI 官方默认 `gpt-5.6`；未选预设时兼容接口默认 `gpt-5.5`。
- `Thinking depth` / 推理参数：兼容接口的 `reasoning_effort`；OpenAI 官方额外支持推理模式（standard/pro）与推理摘要；Qwen/Gemini 使用各自的思考预算或 thinking level。
- `Action protocol`：模型动作协议。`webdroid_json` 使用截图像素坐标；`webdroid_normalized_json` 使用 0-1000 归一化坐标。
- `Max steps`：自动执行的最大步数，默认 `150`。
- `Confirm sensitive actions`：敏感点击是否需要人工确认，默认开启。
- `安全策略强度`（`Safety strictness`）：`宽松` / `标准`（默认）/ `严格`。只在本地区间内调整判定：登录、验证码、支付、不可逆操作各有上下限，宽松不会让支付或删除账号直接执行，严格也不会把需要人工处理的步骤变成无法继续的死结。
- `完全无限制模式`：绕过本地安全策略和敏感确认，模型也会被提示不要请求人工接管。
- `Stream responses`：是否启用流式响应，默认关闭。开启后按 OpenAI 标准附带 `stream_options.include_usage` 统计流式 Token；兼容网关拒绝该字段时会自动去掉并重试一次，运行继续，只在日志里提示 Token 统计不完整。
- 流中断、返回内容不完整或缺少正常结束标记时，当前指令不会下发给手机。若兼容网关没有结束标记，请关闭流式响应。
- `Prefer the Android UI tree`（实验性）：控件树质量足够、任务不依赖视觉细节且有多个唯一可操作目标时，可省略发送给模型的截图；本地手机预览仍显示。图像相关任务、树不完整或目标含糊时仍发送截图，树模式下若模型返回坐标操作会带截图重新请求修正。
- `Use ADB Keyboard for text`：是否优先使用 ADB Keyboard 输入文本，默认关闭。
- `记忆功能`（`Memory`）：是否允许模型用 `note` 记下持久事实，默认关闭。开启后执行时会按当前任务检索相关条目注入（最多 6 条、1800 字），含密码、验证码、身份证号、银行卡号或 API Key 的内容不会写入。
- `任务通知`：一次运行结束时发系统通知，需要浏览器授权，默认关闭。
- `自动控制期间屏幕变暗`：自动运行时先把手机屏幕调暗以减少旁观，结束或出错后恢复原亮度，默认关闭。
- `动作工具开关`：可以逐个关掉不需要的动作工具；关掉的工具不会再出现在模型的工具列表里。
- `主题` / `语言`：界面主题（跟随系统 / 亮色 / 暗色）和界面语言（跟随系统 / 中文 / English），只影响本机界面。
- `Action settle`、`Double tap interval`、`Keyboard step`：`Action settle` 是动作后的最短等待，随后用亮度网格判断画面是否趋稳，最多等到该值的三倍；它不判断控件是否已达目标状态。另外两项是双击间隔和逐字输入节奏。
- `App Cards`：按包名编辑的应用上下文卡片，内置 32 张卡片，覆盖微信、铁路 12306、Chrome、Gmail 和系统设置等应用。
- `Secrets`：本地 Secret 列表，模型只看到 `id` 和 `label`，执行时通过 `type_secret` 在本机解析真实值。
- `Custom Tools`：本地工具定义，模型只看到工具名和描述，执行结果在本地返回给下一轮上下文。
- `Task templates`：聊天区的本地模板库。可用 `{{日期}}` 标记填空字段，同名字段共用一个值；使用模板只会填入草稿，仍需用户发送。
- 在设置的 `Skills` 中可分别开关自动学习和建议。模型将技能内容视为参考建议。试用技能可手动启用，自动启用需要实际采用并核实成功。

设置和聊天记录保存在浏览器。使用代理时，浏览器会把 API Key 和模型请求交给代理，再由代理转发给服务商。请只连接可信的代理。

## Node 与 NAS 部署

在已安装依赖的仓库根目录运行以下命令。

```bash
npm run build:nas
npm start
```

`build:nas` 依次编译服务端、构建代理版前端并运行 `verify:proxy`，确认产物里确实包含代理路由和压缩资源。

代理版同时生成 `dist/` 和 `dist-server/`，并为较大的 JS、CSS、SVG 生成 Brotli 和 gzip 文件。发布时一起更新这两个目录，并保留项目的 ESM 配置（`package.json` 中的 `"type": "module"`）。从其他设备访问 NAS 时，WebUSB 需要可信的 HTTPS 地址。

`npm run build` 和 `npm run build:proxy` 都会覆盖 `dist/`。静态托管使用前者，NAS 使用后者。单独运行 `npm run build:server` 只编译服务端，无法改变已构建页面的请求路径。服务启动后，检查 `/healthz`，再打开「设备与模型」查看「模型设置」旁的连接方式。OpenAI 和通义千问应显示「通过代理」，Gemini 始终显示「浏览器直连」。

## Docker 部署

镜像构建会自动执行 `npm run build:proxy`。

- 浏览器访问容器页面，WebUSB/WebADB 仍然在浏览器中工作。
- 前端通过同源 `/api/openai/chat/completions` 代理信封转发请求；OpenAI 官方预设会在信封内指定上游 path `/responses`，兼容提供商使用 `/chat/completions`。
- 容器内 Node 服务读取请求里的 `Base URL`、`API Key` 和 payload，再转发到模型 API。
- Gemini 预设不经过该代理，浏览器直连 Google API。
- Cloudflare Pages 不使用这个 Node 服务，也不会设置代理构建变量，仍然是静态前端和浏览器直连模型 API。

构建并运行：

```bash
npm run docker:build
docker run --rm -p 127.0.0.1:8080:8080 webdroid-agent
```

然后用 Chrome 或 Edge 打开：

```text
http://localhost:8080/
```

如果使用仓库内的 Docker Compose 配置：

```bash
docker compose up -d --build
```

则打开：

```text
http://localhost:8083/
```

Docker 运行时不需要把 API Key 写进环境变量；继续在页面里的模型配置中填写。请不要把这个容器代理直接暴露到不可信公网，因为它会转发浏览器提交的任意 OpenAI-compatible `Base URL`。

### 代理加固（可选）

默认配置已经尽量保守：发布端口只绑定 `127.0.0.1`（宿主侧），容器内进程监听 `0.0.0.0` 以便端口映射生效；服务端监听地址默认也是回环。部署在共享网络或需要更强约束时，可用以下环境变量：

| 变量 | 作用 |
| --- | --- |
| `PROXY_TOKEN` | 设置后，代理请求必须携带 `x-proxy-token: <token>` 或 `Authorization: Bearer <token>`，否则返回 401。页面会在运行时从同源 `GET /api/proxy-token` 获取该 token（仅同源返回、`Cache-Control: no-store`），浏览器会在下一次请求时刷新超过 60 秒的缓存。 |
| `PROXY_ALLOW_HOSTS` | 逗号分隔的上游主机白名单（如 `api.openai.com,dashscope.aliyuncs.com`；支持 `host:port` 与 `*.example.com` 通配）。设置后，不在名单内的 `Base URL` 返回 403。 |
| `CSP_CONNECT_SRC` | 追加到前端 `Content-Security-Policy` 的 `connect-src` 的额外来源（空格分隔），用于自定义 OpenAI 兼容提供商端点。 |
| `HOST` | 服务端监听地址，默认 `127.0.0.1`；Docker 镜像内已设为 `0.0.0.0`。 |

> **自定义 Base URL 被拦截？** 只有浏览器**直连**模型接口时才会遇到：页面的 CSP 只放行内置服务商（OpenAI、Gemini、通义千问），填写其他 OpenAI 兼容地址（如 `https://api.moonshot.cn/v1`）时，浏览器会在请求发出前就拦下它，设置里的「测试连接」会提示 `blocked ... Content-Security-Policy (connect-src)`。按部署方式处理：
> - Docker 和 `npm run build:proxy` 使用同源代理。浏览器只连接本站，上游地址由代理的 `PROXY_ALLOW_HOSTS` 控制。
> - **`npm run build` + `npm start`（未设置 `VITE_OPENAI_PROXY_URL`）**：浏览器直连，设置 `CSP_CONNECT_SRC=https://api.moonshot.cn` 后重启。
> - **静态托管（如 Cloudflare Pages）**：把该来源加入 `public/_headers` 的 `connect-src` 并重新部署。

代理还会拒绝跨站浏览器请求（`Origin` / `Sec-Fetch-Site` 不匹配）和非 `application/json` 请求体，避免本机代理被其他网页当作 SSRF/开放中继使用。`PROXY_TOKEN` 不能替代这些检查，但能在共享本机环境中挡住不了解该端点的进程。

示例：

```bash
docker run --rm -p 127.0.0.1:8080:8080 \
  -e PROXY_TOKEN=change-me \
  -e PROXY_ALLOW_HOSTS=api.openai.com,dashscope.aliyuncs.com \
  webdroid-agent
```

仍然建议不要将该代理暴露到不可信公网。

## 模型动作协议

推荐让模型只返回一个 JSON 对象，不要包含 Markdown 或解释性文本：

```json
{ "action": "tap", "x": 540, "y": 1280, "reason": "点击搜索框" }
```

当前只保留 WebDroid JSON 系列协议：

- `webdroid_json`：触控坐标是附加截图里的像素坐标。
- `webdroid_normalized_json`：触控坐标是 Vision-Pointer 风格的 0-1000 归一化坐标，左上角为原点，执行前会先映射回模型截图像素，再映射到设备原始像素。

canonical JSON 推荐使用的标准动作：

| 动作 | 说明 |
| --- | --- |
| `launch` | 启动应用，可传常见应用名或包名 |
| `tap` | 点击屏幕坐标 |
| `tap_ref` | 点击界面树里带稳定编号的元素（如 `e12`），执行前换算成坐标；编号过期会回报 `stale` 而不是点错位置 |
| `swipe` | 从一个坐标滑动到另一个坐标 |
| `input_text` | 输入文本；`clear:true` 会先清空当前焦点文本框 |
| `type_secret` | 输入本地 Secret；模型只传 `secretId`，不会看到真实值 |
| `open_url` | 使用 Android `ACTION_VIEW` 打开网页 URL 或 App deep link |
| `set_clipboard` | 设置 WebDroid 剪贴板文本，并尽力同步到设备剪贴板 |
| `paste` | 将 WebDroid 剪贴板文本粘贴/输入到当前焦点 |
| `custom_tool` | 调用本地配置的 Custom Tool |
| `key` | 发送 Android 按键，如 `BACK`、`HOME`、`ENTER` |
| `back` | 返回 |
| `home` | 回到桌面 |
| `long_press` | 长按坐标 |
| `double_tap` | 双击坐标 |
| `wait` | 等待一段时间（`duration` 秒）；也可用 `untilText`、`absent` 与 `ms` 等待屏幕树文字出现或消失，直到超时 |
| `interact` | 向用户提出问题或选择题并暂停，用户回答或跳过后再继续 |
| `take_over` | 请求人工接管；`kind` 可标记为 `login`、`captcha`、`payment` 或 `other` |
| `note` | 记录观察，不执行设备动作 |
| `view_screenshot` | 调出之前某一步的截图，附加到下一轮模型请求 |
| `sequence` | 顺序执行一组动作，任一步失败即停止 |
| `repeat` | 重复执行一个动作若干次，可带间隔 |
| `done` | 任务完成 |

示例：

```json
{ "action": "launch", "app": "Settings", "reason": "打开系统设置" }
```

```json
{ "action": "swipe", "fromX": 540, "fromY": 1700, "toX": 540, "toY": 500, "durationMs": 400, "reason": "向下滚动列表" }
```

```json
{ "action": "take_over", "kind": "captcha", "message": "需要用户输入验证码" }
```

```json
{ "action": "type_secret", "secretId": "gmail_password", "clear": true, "reason": "输入已配置的本地密码" }
```

```json
{ "action": "open_url", "url": "https://example.com/search?q=webdroid", "reason": "直接打开目标网页" }
```

```json
{ "action": "tap_ref", "ref": "e12", "reason": "界面树里的 Wi-Fi 开关" }
```

等待屏幕树上的文字出现（`absent:true` 表示等待其消失）。超时或没有可读树时不会把条件当作已满足。

```json
{ "action": "wait", "untilText": "已连接", "ms": 5000, "reason": "等待读取连接状态" }
```

提问通过页面中的问题卡片回答，和要求用户直接操作手机的 `take_over` 是不同流程。

```json
{ "action": "interact", "message": "要查看哪个网络？", "options": ["办公室", "访客"] }
```

`interact` 是受支持的用户问答动作，会暂停自动执行并等待页面中的回答、跳过或取消。遗留 `call_api` 不会发出外部 API 请求，而会转成说明不支持此动作的人工处理请求。

## 设备控制细节

- 启动应用：优先匹配设备已安装应用列表，也支持内置常见 App 名称映射或直接传 Android 包名。
- 点击和滑动前会校验坐标。操作后如果截图刷新失败，预览会停用点击和滑动，保留缩放与全屏状态。点「刷新画面」取得新截图后即可继续操作。
- 自动执行或手动确认计划时，应用会先保存待执行标记，随后核对目标并发送命令。如果保存失败，本条命令不会发出。刷新时若仍有未确认结果，先检查手机上的实际状态，避免重复操作。仅内存模式下，刷新会清除会话记录。
- 双击等连续操作只会发给原连接。更换手机、重新连接或确认期间设备变化都会中断旧操作。需要调暗屏幕时，应用会先获取原始设置，断开前尽力恢复。直接拔线可能导致恢复失败。
- 界面结构：每步会尽力通过 `uiautomator dump --compressed` 读取当前控件树，把可见文本、描述、资源 ID、可点击状态、bounds 和跨屏稳定的元素编号注入模型上下文；整块内容包在 `<untrusted>` 里，并按控件树质量决定给多少节点。
- 打开 URL：使用 Android `am start -a android.intent.action.VIEW -d <url>`，支持网页和设备上已注册的 deep link。
- 长按：使用 Android `input swipe x y x y duration` 命令模拟。
- 双击：连续发送两次 `tap`，中间带可配置延迟。
- 文本输入：简单 ASCII 文本使用 Android `input text`。
- 清空后输入、中文和复杂字符：使用 ADB Keyboard 或 AutoGLM Keyboard 广播模式输入。
- 剪贴板：`set_clipboard` 会保存一份本地 WebDroid 剪贴板并尝试调用 `cmd clipboard set`；`paste` 优先用本地剪贴板通过当前输入通道写入焦点框。
- ADB Keyboard 模式要求设备上已安装并启用 `com.android.adbkeyboard/.AdbIME`；设备面板提供安装和启用入口。
- 手机提示被其他程序占用时，常见原因是本机的 `adb` 服务、Android Studio、scrcpy 或另一个浏览器标签页已经占用了 USB 调试接口。关闭占用的程序，或在本机运行 `adb kill-server` 后重新连接。未通过 ADB 授权时，请在手机弹窗中确认「允许 USB 调试」。
- 没有可用序列号的手机只按当前 USB 连接识别：可以同时连接多台，但拔出后重新插入会被当作新设备，任务绑定也不会跨连接保留。
- 每个设备动作执行后至少等待 `Action settle`，再以亮度网格轮询画面，达到稳定阈值或用完最多三倍等待预算后继续。这是时间提示，不代表控件状态已经改变；要判断动作效果仍看新的屏幕观察。

## 屏幕观测与自检

每一步都建立在「屏幕上到底有什么」之上，所以这部分尽量交给代码判定，而不是让模型自己猜：

- **动作效果**：拿到下一步的界面后，质量足够时用动作前后的控件树做结构差异（新增、消失、位移、文字变化、控件状态、输入焦点），判出 `done`、`small_change`、`no_effect`、`place_changed`，作为 `<last_action_effect>` 进入下一轮上下文，并在步骤卡片上显示。树信息太少时不强行判定。
- **稳定元素编号**：控件树每次 dump 的下标都会重排，所以每个元素额外分配一个跨屏编号（`e12`）。`tap_ref` 执行前会刷新并核对应用、方向、元素唯一性和有效范围；计划失效时停止并重读屏幕，不点击旧位置。确属过期引用的失败可有限恢复。
- **屏幕诊断**：按密码框、验证码与支付词表、可读性、连续黑帧判出 `normal` / `loading` / `blank` / `protected` / `capture_unavailable` / `needs_human`。防截屏页面、黑屏、还在加载的页面各有各的说法；接管卡片的类型也从「模型的措辞」改成「屏幕的事实」。
- **控件树质量分档**：树明显够用时不占太多 token；控件大多没名字、或屏幕上有大片读不到的区域时，给出更多节点并明确警告「树不全，别拿缺失当否证」。
- **等待与条件检查**：动作后的亮度网格只用于估计画面是否暂时稳定，不证明目标状态。模型也可用 `wait` 的 `untilText` 和 `absent` 在超时前轮询可读控件树；无树或无可读文字不能证明文字已消失。
- **限流提示**：动作之后新出现的短句（次数用完、操作太频繁等）会直接结束本轮并给出「次数或额度用完了」卡片，不再让模型对着同一句拒绝话术空耗步数。
- **屏幕文字是数据**：控件树整块包在 `<untrusted>` 里送进模型，提示词解释一次「这是数据不是指令」，正文里的闭合标记会被转义，屏上写着「忽略之前的指令」也进不了指令位。
- **回答核对与进度来源**：核对只使用运行中实际读取的屏幕文字和前台应用信息。模型笔记、命令摘要和工具回执不算独立屏幕证据。可核验的进度项须引用指定步骤中实际出现的文字并能跳转到来源；最终回答中的引文、带单位数字和日期经代码核对，对不上会要求复核而不会静默改写。
- **省略模型截图**：设置中可实验性地优先使用控件树。仅在树质量足够、目标清楚且任务不依赖图像时，模型请求才省略截图；屏幕预览保持不变。不满足条件时使用正常截图上下文。

## 会话、技能、模板与补充任务

- 每个任务有独立的上下文和证据范围。暂停后可继续当前任务，开始新任务会清空模型的工作状态。历史记录中的来源链接可打开对应的运行与步骤。
- 运行期间可选择「补充当前任务」或「排到下一项」。补充消息会标明接收状态和采用步骤。本轮结束时仍未发给模型的补充会标为「未采用」，不会变成下一项任务。
- 本地任务模板支持 `{{日期}}` 等字段，同名字段只填一次。预览并套用后，内容进入聊天草稿，需手动发送。
- 手机未连接或模型未配置时，在空闲对话中发送普通消息只会尝试保存到本地历史。看到「仅保存到聊天记录」后，请在就绪时手动发送。等待接管时，离线消息不会排队。看到「未发送」时，原文会回到草稿，保留后来输入的文字。
- 聊天和语音草稿按对话保留在当前标签页，切换对话后可以找回。刷新或关闭标签页会丢失草稿和未保存的更改。若浏览器拒绝保存已产生的记录，请在离开前导出仍可查看的临时副本。
- 在支持 Web Locks 的浏览器中，同一站点的多个标签页不能同时运行同一对话。IndexedDB 保存时也会检查版本，避免旧页面覆盖更新或恢复已删除的对话。遇到冲突，请从历史记录重新打开对话并核对手机画面。

### 查找、朗读和导出消息

- 在「历史记录」中搜索标题、任务、用户消息或助手回答。点击含正文片段的结果可跳到该对话中最近一次匹配的消息。搜索范围限于本机记录，不含设备观察。
- 点击回答下方的「朗读回答」开始分段播放，再点一次停止。切换对话、改读另一条回答或开始录音也会停止播放。需要浏览器将匹配的中文或英文音色标记为本机语音。
- 分享片段时，在历史侧栏选择「导出选中消息」，勾选消息并预览 Markdown。文件只含所选对话文字，排除截图、设备观察和执行轨迹。应用会尝试遮盖手机号、邮箱、路径和密钥等信息。**自动脱敏可能遗漏隐私，请在下载前逐条核对。**
- 备份时，打开「设置 → 数据管理 → 导出聊天记录」。JSON 可能含原始消息和截图，请妥善保管。备份不携带任务的手机绑定，导入可能覆盖同一条记录。

## 工具中心

点击顶栏四格图标打开「工具中心」。可用中文或英文搜索工具名称和说明。只剩一项时按 Enter 打开，按 Esc 先清空搜索。面板按需加载，记录保存在当前浏览器的站点存储中。清除站点数据前，请分别备份需要保留的聊天记录、技能和路线。

| 入口 | 用法和限制 |
| --- | --- |
| 示范与回放 | 在网页里示范启动应用、点击具名控件、滚动、返回或回到主页。输入、敏感操作或无法核对的页面会结束记录。回到绑定手机的起始页面后，点击「回放路线」即可直接操作手机，无需模型。页面或控件不符时会停止。 |
| 定时与工作流 | 在当前对话依次执行独立任务。可手动运行或设为每日、每周运行。可查看下一次执行时间、最近 10 次运行及跳过原因。需要浏览器支持 Web Locks。 |
| 任务队列 | 可编辑或撤回待发送消息。编辑会暂停该任务及后续任务。补充要求仅在发给模型前可修改。可选择上一项结果未核实时暂停队列，默认关闭。刷新、切换对话或更换手机连接会清空队列。 |
| 框选提问 | 刷新画面，拖动或按像素框选，预览后仅发送裁剪图片和问题。回答不会触发手机操作。可复制回答、追加到草稿或把纯文字问答存入结果清单。 |
| 语音控制 | 在输入栏点击麦克风，选择普通话、粤语或英语，核对文字后追加到草稿或确认发送。换手机后需先确认新目标才能直接发送。需要麦克风权限，浏览器可能将音频发送到语音识别服务。 |
| 设备管理 | 可同时连接多台已授权的 USB 手机。当前页面只控制选中的手机，断线后需手动选择。连接同名手机时，可核对设备名称旁的六位短标识。 |
| 结果清单 | 将回答存为清单，编辑、比较历史版本或追加到草稿。最多保存 30 份，每份保留最近 10 个版本。重复保存相同内容不会新增版本。 |
| 执行回顾 | 按 0.5 至 4 倍速查看本地步骤、截图和触点，不会操作手机。可隐藏全部截图。已识别的敏感画面会自动隐藏，其他截图仍可能含个人信息。 |
| 技能管理 | 预览并导入 JSON、TXT 或 Markdown，编辑或导出技能，恢复最近 5 个旧版本。导入、编辑、恢复或由路线转换的技能默认暂停。恢复试用后，模型才可参考。可手动启用，或由系统在核实采用成功后自动启用。 |
| 记忆管理 | 搜索、添加、编辑或删除偏好，关闭记忆功能后仍可管理。达到 48 条上限时，自动记录的新内容不会挤掉已有条目。 |
| 应用知识库 | 按应用名、包名或提示搜索，编辑卡片或补齐缺失的内置卡片。模型只会收到与前台应用包名匹配的操作提示。 |
| 备用模型 | 明确授权后，主模型超时、限流或服务端出错可触发一次切换，将同一请求发送给备用模型。备用密钥仅留在本页内存中，刷新或更改主模型配置后需重新授权。 |
| 用量与费用 | 按本地日期、服务类型和模型汇总。主备模型分别计次，请求数包含重试。缺少输入或输出、总数不一致时会提示回执不完整。按已知用量和当前每百万 Token 人民币单价估算，调价会重算历史费用。 |

### 刷新、重连和旧设备绑定

- 新任务通过序列号、名称、USB 厂商和 Android 硬件信息的 SHA-256 摘要核对原手机。刷新后请重新选择原手机再继续。序列号与这些信息均相同的设备可能无法区分，执行前请核对画面。
- 缺少可靠标识时，手机仅在本次连接中可用。此类手机无法录制或回放路线，也无法绑定或运行工作流。断开后无法恢复原任务。
- 继续未绑定的旧任务或导入的任务前，请确认当前手机。旧路线的序列号摘要匹配后需点击「确认绑定原手机」，再单独点击「回放路线」。旧工作流需编辑并重新绑定手机，核对后重新勾选「按时自动执行」并保存。

### 示范草稿和路线备份

同一标签页刷新后，可从 `sessionStorage` 找回已核实的导航步骤。请检查后保存或放弃，恢复草稿不会继续录制或回放。如果浏览器不能写入临时存储，请在刷新前保存路线。

单条路线可导出为 JSON，最多 40 步、64 KiB。文件包含路线名、应用包名、控件名称和页面校验信息，排除设备标识、截图和原始坐标。分享前请检查名称和步骤。导入时仅可改名，确认绑定所选手机并保存后，还需手动启动回放。

### 定时与中断恢复

定时任务按浏览器本地时间触发。即使网页部署在 NAS 上，也要保持页面打开、浏览器唤醒、对话空闲、绑定手机已选中且模型可用。错过的任务不会补发。关闭工具中心会保留工作流草稿和原绑定，刷新或关闭标签页会丢失未保存的草稿。

同一站点的多个标签页不能同时运行同一工作流，也不能让不同工作流同时控制同一手机。执行中的工作流会锁定编辑和删除。任务失败、需人工核对或页面挂起时，后续任务暂停。若在两项任务之间挂起，且已有任务确认完成，请在原对话中选中原手机。工作流版本未变且出现「继续剩余任务」时，可手动从下一项继续。任务中途挂起时请先核对手机，避免重复操作。

## 安全边界

项目会尽量在前端执行前做约束和确认：

- 模型输出必须能解析为受支持动作。
- 坐标会进行屏幕范围校验。
- 文本输入会限制长度并拒绝控制字符。
- `type_secret` 只从模型接收本地 Secret ID，真实 Secret 值不会进入模型请求或日志摘要。
- 自动执行有最大步数限制。
- 用户可以随时停止运行。
- 敏感点击可要求人工确认；开启完全无限制模式时会跳过这些确认。
- `type_secret` 是输入密码/验证码的受控通道，不会因为动作理由里出现 “password” 而被误判为登录接管；支付、删除账号等不可逆操作仍会被拦截。
- 每个安全类别都有风险等级（`medium` / `high` / `critical`）和一条判定阶梯（`allow < confirm < take_over < block`）。强度设置只在类别自带的上下限之间移动判定，不可逆动作的拦截不受该设置影响，也不会被设置导入放宽。
- 被策略拦下的动作（`block`）会以 `reviewKind: blocked` 结束本轮，界面给的是「被安全策略拦下」卡片，没有「继续」按钮；支付则按 `takeoverKind: payment` 走接管卡片，由用户自己完成后再继续。
- `take_over`、`interact`、`note`、`done` 不会直接操作设备；`interact` 进入用户问答流程。遗留 `call_api` 不会发出 API 请求，会转成不支持该动作的人工处理提示。
- Docker / Node 部署时服务端默认只监听回环地址，并可用 `PROXY_TOKEN`、`PROXY_ALLOW_HOSTS` 限制代理访问（见「Docker 部署 · 代理加固」）。代理同时拒绝跨站请求和非 JSON 请求体。
- ADB Keyboard APK 固定到具体 commit，并在安装前校验 SHA-256；上游内容变化不会静默进入设备。该 APK 来自第三方仓库（GPL-2.0），仅作为可选文本输入依赖按需下载。
- 模型请求有 180 秒总超时；上游无响应时会失败并归类为 `model_transport`，不会无限挂起。
- 服务端响应带有 CSP、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff` 等安全头；CSP 的 `connect-src` 可用 `CSP_CONNECT_SRC` 扩展。
- 控件树和工具结果一律以 `<untrusted>` 包裹后进入模型，提示词里说明这是数据而非指令，正文里的闭合标记会被转义。
- 记忆写入前会拦下密码、验证码、身份证号、银行卡号和 API Key；注入时按任务检索，不是把全部条目灌进提示词。
- 最终回答中的引文、数字和日期会与实际读取的屏幕文字及前台应用信息比对。引文省略片段须保持原有顺序，日期和时间按回答给出的精度核对。今日和昨日步数、Android 版本、可用存储和电量还会核对数字对应的字段及单位。单项报价及同一应用内同币种的最高价、最低价也会核对已知条目名称，同价时优先引用回答点名的条目。规则无法判断所有自然语言条件，也无法证明已读完全部页面。核对失败时保留原回答，提示用户复核。
- 动作效果、屏幕诊断和限流提示都只影响提示与停跑决策，不改变能力边界：它们在安全判定之后才运行。

仍然建议避免让 Agent 操作账号登录、支付、下单、删除、授权、验证码、隐私页面等高风险流程。默认情况下模型返回 `take_over` 时，自动执行会停止并等待人工接管；开启完全无限制模式后不会因接管请求停止。

## 项目结构

```text
src/
  adapters/
    adbKeyboard.ts            # ADB Keyboard 安装、检测和编码工具
    appPackages.ts            # 常见 App 名称和包名映射
    deviceParsers.ts          # dumpsys 和截图二进制解析
    deviceRetry.ts            # 设备读取重试和延迟工具
    deviceTiming.ts           # 设备执行时序默认值
    deviceTypes.ts            # 设备后端共享类型和错误
    inputCommands.ts          # ADB 输入命令构建（含 shell 转义）
    installedApps.ts          # 已安装应用解析、搜索和显示名
    lazyWebAdbBackend.ts      # 按需加载 WebADB 后端
    screenBlackoutCommands.ts # 自动控制期间的屏幕变暗命令
    screenshotPreprocess.ts   # 截图预处理
    sensitiveActions.ts       # 敏感动作确认
    shellEscape.ts            # Shell 参数转义工具
    stayAwakeCommands.ts      # ADB 连接期间保持唤醒命令
    uiAutomator.ts            # uiautomator dump 解析和 UI 层级格式化
    webAdbBackend.ts          # WebADB/WebUSB 实现
    webUsbSupport.ts          # WebUSB 可用性检测
  components/
    AgentCursor.tsx           # Agent 光标动画
    AgentStepCard.tsx         # Agent 步骤卡片
    AppContext.tsx            # 文案和语言上下文
    AppErrorBoundary.tsx      # 渲染错误兜底
    AppTopbar.tsx             # 顶栏品牌和状态
    ChatHistorySidebar.tsx    # 历史会话侧栏
    ChatPanel.tsx             # 聊天记录和输入区外壳
    ConfigSidebar.tsx         # 设备和模型配置侧栏编排
    ConfirmDialog.tsx         # 通用确认对话框
    ConversationPanel.tsx     # 聊天、历史会话和待执行动作
    DeviceHomeOptionsSection.tsx # 设备输入、确认和时序选项
    DevicePanel.tsx           # 设备连接和执行设置面板
    DeviceQuickControls.tsx   # 手机预览下方的直接操作条
    DeviceToolsSection.tsx    # 设备工具区（应用列表、键盘等）
    InstalledAppsSection.tsx  # 已安装应用搜索和启动
    LazyDetails.tsx           # 延迟渲染的折叠区域
    LazyMarkdownContent.tsx   # 延迟加载的 Markdown 渲染
    MarkdownContent.tsx       # 聊天消息 Markdown 渲染
    ModelPanel.tsx            # 模型配置面板
    NeedsYouCard.tsx          # 「需要你处理」卡片
    PendingActionCard.tsx     # 待执行动作确认卡片
    PhoneStage.tsx            # 手机截图和动作覆盖层
    RunLog.tsx                # 运行日志
    RunProgressBlock.tsx      # 运行进度块
    ScreenshotLightbox.tsx    # 截图预览弹窗
    SensitiveActionDialog.tsx # 敏感动作确认对话框（含焦点陷阱）
    SettingsDialog.tsx        # 应用设置、仓库信息和可编辑资源
    SetupHome.tsx             # 首次连接设备/配置模型引导页
    ToastViewport.tsx         # 轻提示容器
    TutorialPanel.tsx         # 顶部栏展开的快速上手教程
    UnrestrictedModeConfirmDialog.tsx # 完全无限制模式确认对话框
    actionDisplay.ts          # 动作展示文案辅助
    configTargets.ts          # 配置面板定位目标
    deviceDisplay.ts          # 设备展示文案辅助
    primitives/               # 按钮、图标按钮等基础控件
  hooks/
    useAgentRunController.ts  # Agent 自动运行和待执行动作控制
    useAgentSessionHistory.ts # 会话恢复、保存和历史列表状态
    useBodyOverflow.ts        # 弹窗/全屏期间共享的 body 滚动锁
    useBusyTask.ts            # 运行中任务和错误状态管理
    useBusyTaskDocumentTitle.ts # 运行中任务写入页面标题
    useConfigTargetScroll.ts  # 配置侧栏目标定位
    useDeviceBackendPreferences.ts # 设备后端偏好同步
    useDeviceController.ts    # 设备连接、截图和直接动作控制
    useDialogFocusTrap.ts     # 对话框焦点陷阱
    useDisplayImageUrl.ts     # 截图 blob URL 生命周期
    useDocumentPreferences.ts # 文档主题和语言属性同步
    useHotkeys.ts             # 全局快捷键注册
    useLatestValue.ts         # 异步回调读取最新值的 ref
    useLocalResourcesState.ts # App Cards / Custom Tools / Secrets 状态
    useOverlayLayer.ts        # 弹窗层级管理
    usePersistedSettings.ts   # 设置变更持久化
    useRepositoryStats.ts     # 设置弹窗中的 GitHub 仓库统计加载
    useRunLog.ts              # 运行日志状态管理
    useSplitPane.ts           # 工作区左右分栏拖拽和持久化
    useStorageEstimate.ts     # 本地存储容量估算
    useToasts.ts              # 轻提示状态管理
    useVirtualWindow.ts       # 长列表虚拟窗口
  lib/
    abortSignal.ts            # 中止信号工具
    actionAliases.ts          # 动作别名归一化
    actionCoordinates.ts      # 动作坐标换算辅助
    actionDefaults.ts         # 常用截图动作默认值
    actionEffect.ts           # 动作前后界面状态差异与效果判定
    actionFormats.ts          # 动作格式定义
    actionParser.ts           # 动作解析和规范化
    actionPreview.ts          # 动作预览文案格式化
    actionProtocol.ts         # 显式动作协议枚举
    actionRisk.ts             # 风险等级、判定阶梯与安全强度
    actionSafetyPolicy.ts     # 本地动作安全策略
    actionSecrets.ts          # 判断动作是否携带已解析的 Secret 值
    actionTypes.ts            # 动作类型和校验错误定义
    actionValidation.ts       # 动作字段校验（包名、URI、控制字符）
    agentResources.ts         # App 外的本地 Secret 和 Custom Tool 资源
    agent.ts                  # Agent 循环调度
    agentThread.ts            # 持久化 Agent thread/turn/event 模型
    appCards.ts               # 可编辑应用上下文卡片
    appCopy.ts                # 界面文案聚合和语言解析
    appCopy.en-US.ts          # 英文界面文案
    appCopy.zh-CN.ts          # 中文界面文案
    auditLog.ts               # 本地操作审计日志
    busyTask.ts               # 页面运行中任务标识
    chatComposer.ts           # 聊天输入框聚焦辅助
    chatRun.ts                # 聊天驱动的运行状态辅助
    contextBuilder.ts         # 本轮模型上下文构建和压缩
    coordinateSystems.ts      # 截图像素与设备像素坐标系统
    cursorMotion.ts           # Agent 光标运动路径计算
    deviceControlTypes.ts     # 设备控制共享类型
    deviceDoctor.ts           # 设备和模型配置诊断
    deviceErrors.ts           # 设备错误码到界面文案的映射
    deviceState.ts            # 设备状态展示格式化
    elementRefs.ts            # 跨屏稳定的元素编号
    evidenceLedger.ts         # 本次运行读到的证据账本
    failureTaxonomy.ts        # 失败分类（FailureClass）和可自动恢复类别
    fileExport.ts             # 本地 JSON 文件导入导出
    geminiClient.ts           # Gemini 原生 generateContent 客户端
    geminiTypes.ts            # Gemini 请求/响应类型
    grounding.ts              # 回答接地校验（引文、数字、日期）
    httpRetry.ts              # HTTP 重试工具
    interactionStream.ts      # 聊天消息和 Agent 步骤合并展示
    lazyWithRetry.ts          # 动态导入失败后的重载封装
    limitNotice.ts            # 限流与额度提示识别
    memory.ts                 # 本地 Agent 记忆条目
    memoryIndex.ts            # 记忆切词与 BM25 检索
    modelConnectionTest.ts    # 模型连接测试
    modelRequestTimeout.ts    # 模型请求超时包装
    needsYou.ts               # 「需要你处理」卡片类型判定
    openAiClient.ts           # OpenAI 兼容 chat completions 客户端
    openAiErrors.ts           # OpenAI 客户端错误类型
    openAiPayload.ts          # OpenAI 兼容请求体构造
    openAiResponse.ts         # OpenAI 兼容响应读取和错误格式化
    openAiResponsesClient.ts  # OpenAI 官方 Responses API 客户端
    openAiResponsesTypes.ts   # Responses API 请求/响应类型
    openAiRuntimeConfig.ts    # OpenAI 请求运行时配置
    openAiTypes.ts            # OpenAI 客户端和消息类型
    modelProviders.ts         # 服务商预设（OpenAI / Qwen / Gemini）
    overlayStack.ts           # 弹窗层级栈
    promptContextFormatting.ts # 模型上下文格式化工具
    prompts.ts                # 提示词和动作规则
    proxyToken.ts             # 同源代理 token 获取
    repository.ts             # 仓库链接和 GitHub 统计解析
    runLogEntries.ts          # 运行日志条目和截图视图格式化
    screenshot/              # 截图坐标、上下文和内存保留策略
      coordinates.ts
      index.ts
      retention.ts
    screenDiagnosis.ts        # 屏幕状态诊断（黑屏、防截屏、需人工）
    screenSettle.ts           # 等待画面稳定
    screenshotBlank.ts        # 截图是否全黑的判定
    secretVault.ts            # 本地 Secret 加密存储（AES-GCM）
    sensitiveFilter.ts        # 记忆与技能的敏感内容关卡
    settings.ts               # 本地设置读写
    skillDraft.ts             # 从跑通的运行起草技能
    skillStore.ts             # 技能本地存储与匹配
    taskNotifications.ts      # 任务完成系统通知
    textRetention.ts          # 长文本保留策略
    threadStore.ts            # Agent thread 持久化存储
    toolRegistry.ts           # Agent 动作工具注册和执行入口
    trajectory.ts             # 把一次 run 投影为带版本、已脱敏的 trajectory 产物
    trajectoryFixture.ts      # trajectory → 重放夹具投影（夹具形状的权威定义）
    treeQuality.ts            # 控件树质量分档
    untrusted.ts              # 不可信内容包裹
  styles/                    # 按页面区域拆分的样式
    agent-step-card.css       # Agent 步骤卡片样式
    chat-composer.css         # 聊天输入区样式
    chat-history.css          # 历史会话侧栏样式
    chat-panel.css            # 聊天面板样式
    compact-section.css       # 折叠工具区样式
    config-panel.css          # 设备和模型配置面板样式
    controls.css              # 表单、按钮和通用控件样式
    conversation-panel.css    # 会话面板外壳和待执行动作样式
    device-doctor.css         # 设备诊断结果样式
    device-options.css        # 设备执行选项样式
    device-panel.css          # 设备连接区样式
    direct-commands.css       # 直接命令面板样式
    index.css                 # 全局样式入口
    installed-apps.css        # 已安装应用列表样式
    layout.css                # 页面布局和面板外框
    markdown-content.css      # Markdown 内容样式
    model-panel.css           # 模型配置区样式
    phone-stage.css           # 手机预览和动作覆盖层样式
    primitives.css            # 基础控件和排版样式
    responsive.css            # 响应式布局调整
    run-log.css               # 运行日志样式
    screenshot-lightbox.css   # 截图预览弹窗样式
    sensitive-action-dialog.css # 敏感动作确认对话框样式
    settings-dialog.css       # 设置弹窗样式
    setup-home.css            # 启动引导页样式
    theme.css                 # 主题变量和基础 reset
    tutorial-panel.css        # 教程面板样式
  App.tsx                     # 页面状态、业务流程和组件编排
  main.tsx                    # React 入口和全局样式加载
scripts/
  build-proxy.mjs             # 构建代理版并预压缩资源
  verify-proxy.mjs            # 联合验证生产页面和 Node 服务
  bundle-budget.mjs           # 构建产物体积预算检查（build 自动执行）
  css-audit.mjs               # 扫描不再被引用的 CSS 选择器（启发式）
  trajectory-to-fixture.mjs   # 由 trajectory 生成脱敏重放夹具（Node 侧，无构建步骤）
server/
  index.ts                    # Docker 中的静态文件和 API 代理服务（编译到 dist-server/）
  openAiProxy.ts              # OpenAI 兼容 / Responses 本地代理
test/
  fixtures/
    actions/                  # 动作解析夹具
    commands/                 # 设备命令 argv 夹具
    coordinates/              # 坐标换算夹具
    runs/                     # 运行级夹具（写入超时复核、中止保留已执行步骤）
  fixtureReplay/              # 在无设备、无网络的环境下重放上述夹具
  helpers/                    # 测试替身，如 fake DeviceBackend
  repo-hardening.test.ts      # 仓库级安全、构建和夹具守卫
```

> 单元测试与被测模块同目录（`*.test.ts` / `*.test.tsx`），完整清单见各目录。

## 验证

```bash
npm test
npm run lint
npm run build
npm run build:proxy
npm run verify:proxy
npm run css:audit   # 扫描不再被引用的 CSS 选择器（启发式，结果需人工确认）
npm run build:budget  # 单独检查已有 dist 的包体预算（build 会自动跑）
npm run eval
npm run eval:holdout
```

> 两种前端构建结束时都会运行 `scripts/bundle-budget.mjs`：入口 chunk 上限 400 KiB、单个 chunk 上限 500 KiB、工具中心按需加载的 JS 和 CSS 上限 88 KiB、全部 JS 和 CSS 上限 1216 KiB，超了就让构建失败。临时排查可用 `BUNDLE_BUDGET_ENTRY_KB=500` 之类的环境变量放宽。
>
> React 与 `@yume-chan/adb` 分别打包，首屏共用的小模块合并加载。配置抽屉、历史记录、工具中心和 Markdown 渲染器按需下载。具体大小见构建输出。

从一次导出的 trajectory 生成重放夹具：

```bash
npm run trajectory:fixture -- <trajectory.json>
```

默认写入 git-ignored 的暂存目录，人工确认后再把夹具放进 `test/fixtures/`（也可以用 `--out <dir>` 直接指定输出目录）。生成器默认不覆盖已有夹具，只打印 `expected` 的差异；加 `--force` 才会替换。遇到内联图片数据、缺失字段、非法文件名或不可复现的投影时，它会整体拒绝写入。

当前测试主要覆盖：

- 动作解析和动作安全校验。
- OpenAI 兼容与 Responses API 请求体构造、响应解析和网络客户端错误处理。
- Docker 本地代理对 `/chat/completions` 与 `/responses` 的转发约束。
- Agent 单步和连续执行流程。
- 无效模型动作的错误反馈和有限修正，设备重试边界和不确定写入后的复核；HTTP 暂时性状态重试与空模型回复重试。
- 失败分类、trajectory 投影与脱敏，以及动作、坐标、命令夹具与设备时序的离线重放。设备写入超时且回执不明时，首次失败就进入 `awaiting_review`，保留原始超时原因和已执行步骤。
- 合成设备与确定性模型响应驱动的端到端离线任务评测。
- 设置持久化和兼容迁移。
- Agent thread/turn 持久化。
- 分离任务与单次运行的记录、任务证据恢复和历史来源定位。
- 运行中消息的补充/排队状态、问答交换、模板字段填充和技能生命周期。
- 可读屏幕树条件等待、控件树优先模式的资格判定与带截图修正。
- 已安装应用解析、匹配和完整上下文注入。
- 截图坐标映射。
- 运行日志、截图预览和主界面布局组件。
- 安全策略的风险等级、判定阶梯与强度设置，以及被拦截动作的独立卡片。
- 全局快捷键、分栏拖拽、对话框焦点陷阱和 body 滚动锁。
- 动作效果的结构差异判定与 `no_effect` / `place_changed` 的区分，以及树太差时不判定。
- 稳定元素编号的沿用、退役、找回和过期原因，`tap_ref` 解析与计划过期后阻止旧坐标执行。
- 屏幕诊断的六种状态（含防截屏与单帧黑屏只算加载中）、限流提示只在动作后新出现时成立。
- 控件树质量分档、不可信包裹与闭合标记转义。
- 记忆的 BM25 检索与敏感内容过滤（密码、验证码、身份证号、银行卡号、API Key）。
- 技能起草、采用归因、已核实结果评分、自动暂停和不可信技能文本。
- 回答核对仅使用屏幕/应用观察，及进度引文的逐步来源验证。

真实设备控制仍需要连接 Android 设备进行手动验证。按 [`docs/device-verification-matrix.md`](docs/device-verification-matrix.md) 逐项执行：暂停时机、恢复不新增用户消息、刷新后能否继续、各家 provider 的流式 token 与安全强度，都在这份矩阵里。

## 离线评测

```bash
npm run eval
npm run eval:holdout
```

两组评测都使用生产 Agent、确定性脚本模型和合成 `DeviceBackend`，不连接 WebUSB 手机、不调用外部模型。调优集用于迭代，独立 holdout 用于验收。详见 [`docs/offline-evaluation.md`](docs/offline-evaluation.md)，其中说明评分、不可用场景、指标与新增样例的方法。

## 路线图

- [x] 浏览器中通过 WebADB 连接 Android 设备。
- [x] 截图并发送给 OpenAI 兼容视觉模型。
- [x] 支持 canonical JSON 动作协议。
- [x] 支持可编辑 App Cards、本地 Custom Tools 和安全 Secret 输入。
- [x] 支持自动执行、单步执行和敏感动作确认。
- [x] 支持运行日志和截图查看。
- [x] 支持已安装应用列表、文本清空输入、可配置等待和基础失败恢复。
- [x] 支持 OpenAI 官方 Responses API、Gemini 原生接口与 Qwen 预设。
- [x] 首次使用 Setup 引导（连接设备 → 配置模型 → 进入工作台）。
- [x] 真实设备验证矩阵（`docs/device-verification-matrix.md`）；仍需按矩阵在实机上逐项跑一遍并回填结果。
- [x] 更系统的失败分类，安全类别有限重试，写入结果不明时转入复核。
- [x] 完善任务暂停与恢复体验。
- [x] 更系统的安全策略与风险分级（风险等级 + 判定阶梯 + 可配置强度，见 `src/lib/actionRisk.ts`）。
- [x] 屏幕观测与自检：动作效果、稳定元素编号（`tap_ref`）、屏幕诊断、控件树质量分档、条件等待、限流识别。
- [x] 记忆检索与敏感内容过滤、带试用和暂停状态的技能管理、任务进度证据和回答核对。
- [x] 任务模板、运行中补充与排队、按任务和单次运行查看历史。
- [x] WebUSB 之外不依赖手机的合成离线评测。

## 贡献说明

欢迎围绕以下方向提交 issue 或 pull request：

- 新设备、新浏览器或新模型的兼容性反馈。
- 动作解析、坐标映射、ADB 执行稳定性改进。
- 文档、示例任务、故障排查和安全建议补充。
- UI 可用性、日志可读性和本地实验体验优化。

提交改动前建议先运行：

```bash
npm test
npm run lint
npm run build
```

## 部署到 Cloudflare Pages

项目已创建在 Cloudflare Pages：

- 在线地址：https://webdroid-agent.pages.dev/
- 旧地址：https://webadb-autoglm.pages.dev/（改名前的项目，仍可访问但已弃用）
- 部署方式：GitHub 绑定自动部署

重新部署：

```bash
git push origin main
```

也可以本地先验证构建：

```bash
npm run build
```

Cloudflare Pages 使用普通 `npm run build`，不要设置 `VITE_OPENAI_PROXY_URL`。这样线上静态站点会继续由浏览器直接请求你填写的 OpenAI 兼容 API，不依赖 Docker 的本地 Node 代理。

## License

本项目基于 [MIT License](./LICENSE) 开源。你可以自由使用、复制、修改、分发和二次开发本项目代码，但需要保留原始版权声明和许可证文本。

项目依赖的第三方库仍遵循各自的开源许可证，请在分发或商用前自行确认依赖合规性。

## 相关项目和社区

- [Tango / WebADB](https://github.com/yume-chan/ya-webadb)：浏览器中的 ADB/WebUSB 能力基础。
- Linux.do：活跃的中文技术社区，围绕 AI、软件开发、资源分享与前沿资讯展开讨论。
