# dsh-xai-oauth

Native xAI（Grok / X 订阅）OAuth 登录插件 for DeepSeek Harness。

用 SuperGrok 或 X Premium 订阅登录 xAI，**不需要 API key**。插件完成 xAI
设备码（RFC 8628 device-code）授权，把 access token 注入 DSH 凭据
（`XAI_OAUTH_TOKEN`），并在 token 接近过期时用 refresh token 自动续期，
让 `llm-pi-ai` 的 `xai` provider 路由每次请求都能拿到有效令牌。

## 安装

从 npm 安装（推荐）：

```sh
dsh plugin --profile web add dsh-xai-oauth
```

或从 GitHub 安装：

```sh
dsh plugin --profile web add github:tonylee2022/dsh-xai-oauth
```

本地源码安装（开发调试用）：

```sh
dsh plugin --profile web add ./dsh-xai-oauth
```

然后重启 web profile（`dsh --profile web`）。重启后在 **设置 → 模型提供方**
旁会出现 **xAI（Grok/X）** 设置页：点击“登录 xAI”→ 复制用户码 →
点“打开授权页”在 xAI 官方页面登录并批准 → 自动完成授权。

## 兼容性

- DSH 0.2.x、0.3.x 与 0.4.x：清单声明
  `engines.dsh: ">=0.2.0-rc.1 <0.5.0-0"`，0.4.0-rc.1 及后续 0.4.x 不会被
  插件兼容性门禁拒绝。三个 `@deepseek-ai/dsh-*` peer 范围也已扩到
  `^0.4.0-rc.1`。
- `dsh web` / 普通浏览器：页面 origin 是 `http://127.0.0.1:<port>`。
- DSH Desktop 0.2.1 起：Web UI 从特权 scheme `dsh-app://app` 加载，页面
  fetch 本机控制服务时带的是这个 origin。**0.1.5 起接受该 origin**；
  更早的版本会因 CORS 预检被拒而在登录时显示 “Failed to fetch”。

## 原理

1. 插件向 `https://auth.x.ai/oauth2/device/code` 申请设备码（客户端 id 与
   scope 与 xAI CLI / pi-ai 一致，scope 含 `grok-cli:access api:access`）。
2. 轮询 `https://auth.x.ai/oauth2/token` 直到用户批准，得到
   access token + refresh token，原子写入 `$DSH_HOME/xai-oauth.json`
   （0600 / 0700）。
3. 通过 `ctx.credentials` 把当前 access token 写入 `XAI_OAUTH_TOKEN`；
   bundle patch 给 `llm-pi-ai` 的 `xai` 路由配置
   `apiKeyEnv: XAI_OAUTH_TOKEN`，每次请求解析最新值。
4. 每 60 秒检查一次，距过期不足 5 分钟时用 refresh token 续期并重新写入。

## 配置（可选）

```yaml
- id: xai-oauth
  config:
    path: /secure/path/xai-oauth.json   # 默认 $DSH_HOME/xai-oauth.json
    controlPort: 1457                    # 本机状态服务端口
```

## 安全边界

- 令牌只保存在 Host 侧文件（owner-only 权限）；Web 页面不接触令牌。
- 本机控制服务只监听 `127.0.0.1:1457`，仅接受本地 DSH Web origin
  （`http://127.0.0.1:*`、`http://localhost:*`、`http://[::1]:*`，以及
  DSH Desktop 的 `dsh-app://app`）；登出请求带 CSRF token。
- access token 等效于该订阅的 API 凭据，请勿外泄。

## License

MIT

## 变更记录

### 0.1.8

- 在设置页展示 Grok 额度重置卡数量及有效期，按到期时间排序。每两分钟更新，点击「刷新用量」可立即查询。
- DSH Desktop（`dsh-app://app`）可选卡并二次确认兑换。兑换不可撤销，网络异常不会自动重试。普通 Web 请在 [Grok 用量页](https://grok.com/dashboard/usage) 兑换。
- 通过现有 xAI OAuth 向 grok.com 的非公开 ConsumerUiSvc 查询和兑换，不读取浏览器 Cookie。接口变更或验证失败会显示暂不可用，不等于零张。协议参考 [pi-better-grok](https://github.com/monotykamary/pi-better-grok)。

### 0.1.7

- 适配 DSH 0.4：将 `engines.dsh` 扩到 `>=0.2.0-rc.1 <0.5.0-0`，并把
  `dsh-atomic-write`、`dsh-credentials`、`dsh-home-paths` 的 peer 范围扩到
  `^0.4.0-rc.1`。已在 DSH 0.4.0-rc.1 的隔离 Web 实例中验证插件加载、
  xAI 设置页、本机桥接服务及设备码登录发起。
- 将 `@deepseek-ai/schemastery` 改为 peerDependencies，使用宿主随附的版本，
  避免插件重复安装依赖。

### 0.1.6

- 适配 DSH 0.3：新增 `engines.dsh`，并把三个 `@deepseek-ai/dsh-*` peer
  范围扩到 `^0.3.0-rc.1`，不再被 0.3.0-rc.1 的兼容性门禁拒绝。
- 移除 `system-prompt/assemble` 里针对 `grok-4.20-multi-agent` 的工具剥离。
  自 DSH 0.2.1-rc.2 起该瀑布不再携带工具声明（工具由步骤准入决定），返回的
  `tools` 会被忽略；而 0.3 随附的 pi-ai 模型目录里已没有该模型，留着的过滤
  只会悄悄删掉工具指引文本。需要“无工具请求”的模型请改用模型目录或
  Agent 预设侧的准入配置。
