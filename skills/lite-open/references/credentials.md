# 凭证与受限来源

## Git

对已绑定仓库、HTTP(S) `.git` 地址或明确指定的 Git 仓库，优先使用现有仓库连接器，或通过本机 Git 读取。可用 `git ls-remote -- <仓库 URL>` 确认远端和引用；需要正文时读取对应提交中的文件，沿用该提交处理后续追问。

私有仓库使用当前仓库的只读 Access Token，通过 Git 凭证管理器或连接器的授权入口提供。令牌与仓库绑定，避免放入 URL、命令参数或仓库配置文件。

## Figma

- 优先使用已连接的 Figma 工具获取目标文件或节点。有个人访问令牌时，也可用下文脚本处理。读取顺序为本轮提供、已保存、环境变量 `FIGMA_TOKEN`。
- 用 `read figma <api.figma.com 的 HTTPS URL>` 读取 `/v1/files/<fileKey>` 或 `/v1/files/<fileKey>/nodes?ids=<nodeId>`，设计节点的分享链接中 `node-id` 的连字符需转换为冒号。需要视觉证据时读取 `/v1/images/<fileKey>?ids=<nodeId>`，再打开返回的图像。分享页和缩略图只能证明对应入口可访问。
- 如果需要 token，引导用户在 Figma 的 **Settings → Security → Personal access tokens** 创建具有 `file_content:read` 权限的 token，或提供目标截图。

## 需要登录的其他 URL

1. 优先验证当前任务中用户已提供的请求／凭证，其次使用已保存的同源凭证；有效时不重复索取。来源按 HTTPS 协议、主机名和端口匹配，不含路径和查询参数。
2. 缺少有效凭证或请求信息时，按下方「cURL 输入交互」索取。会话有效但目标无权限时，说明权限问题，不重复索取相同 Cookie。
3. 从 cURL 提取必要的同源凭证与请求信息，通过脚本重构只读请求。其他同源请求可用于验证会话，但仍需核对目标正文；无法复用时说明阻塞，请用户提供资料副本或截图。

### cURL 输入交互

- 有可用用户输入工具时，必须调用它显示普通自由文本输入框，优先异步；不可用或调用失败时，在聊天中索取并说明原因。
- 提示语：「当前资料需要授权，请获取凭证：【目标网站】登录后按 F12，点击 Network，点选 Fetch/XHR，再按 F5 刷新，右键任一条请求，选择 Copy → Copy as cURL (bash)，粘贴到输入框直接提交」
- 收到实际输入后再继续依赖凭证的请求；用户已在聊天中提供 cURL 时直接验证，空回复、拒绝或超时后不反复弹框。
- 默认用 `--request` 临时使用，不回显凭证或完整 cURL；保存需用户明确允许。

## 本机凭证

从本技能目录运行以下命令。脚本使用 Node.js 18+，通用网页读取另需 curl。凭证存放在运行目录的 `config/credentials.json` 中。运行目录依次取 `LITE_OPEN_HOME`、`<AI_SKILLS_HOME>/lite-open`、`~/.ai-skills/lite-open`（Windows 为 `%USERPROFILE%\.ai-skills\lite-open`）。

```text
node scripts/credentials.mjs show
node scripts/credentials.mjs save figma
node scripts/credentials.mjs read figma <api-url> [--request]
node scripts/credentials.mjs save web <request-url>
node scripts/credentials.mjs read web <request-url> [--saved-url|--request]
```

- `save figma` 从标准输入读取 `{"token":"<token>"}`。单次使用令牌时，给 `read figma` 加 `--request`，输入相同的 JSON。`save web` 读取 `{"cookie":"<cookie>","headers":{"authorization":"<value>"}}`。仅在用户允许时保存可复用的凭证字段。`show` 输出 `webOrigins` 和 `hasFigma`，目标权限以实际读取结果为准。
- `read web` 使用已保存的同源凭证发出 GET。已保存地址确实是当前目标的 GET 入口时，可加 `--saved-url`。
- `read web <request-url> --request` 从标准输入读取一次性 JSON，支持 `method`、`body`、`headers` 和 `cookie`，默认只使用本次提供的凭证。需要用已保存的凭证发起只读 POST 时，显式加 `"useSavedCredentials":true`，其他字段只提供正文和查询所需的非认证头，例如 `{"useSavedCredentials":true,"method":"POST","headers":{"content-type":"application/json"},"body":"{\"id\":1}"}`。
- 网页凭证仅用于 HTTPS，遇到重定向会停止。新提供的凭证值通过标准输入传入，避免放入命令参数、仓库、技能目录或回复。
- 等待保存锁超时时，确认没有保存进程运行后，可删除凭证目录中的 `credentials.lock` 并重试。
