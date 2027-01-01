# 圆桌会议插件 · 工具适配器对接文档（rc.21 M2）

> 面向：用户、另一个 AI、或想把自己的接口接入圆桌工具库的插件作者。
> 存储位置：`<DSH_HOME>/roundtable/tools/<toolId>/`
> 本文对应的宿主基线：DeepSeek Harness 0.4.0-rc.2。**本期不接 MCP**；工具全部是本地适配器。

## 1. 一个工具文件夹长什么样

```text
<DSH_HOME>/roundtable/tools/weather-lookup/
  manifest.json      工具卡片 + 参数 Schema + 运行入口 + 风险等级（必需）
  adapter.mjs        适配器脚本（语言不限，由 command 指定，必需）
  README.md          可选说明
  <其他配置>          适配器自己读取的文件（可选；不要把密钥提交到卡片里）
```

每个工具一个文件夹；`manifest.json` 里的 `id` 必须与文件夹名（归一化后）一致。

## 2. manifest.json 字段

```json
{
  "schemaVersion": 1,
  "id": "weather-lookup",
  "name": "天气查询",
  "description": "查询指定城市天气；数据来源：xxx",
  "interfaceSummary": "输入 city；返回当前温度与天气描述",
  "source": "custom",
  "command": ["node", "adapter.mjs"],
  "parameters": {
    "type": "object",
    "properties": {
      "city": { "type": "string", "description": "城市名" }
    },
    "required": ["city"]
  },
  "risk": "network",
  "timeoutMs": 30000,
  "env": ["WEATHER_API_KEY"],
  "workspaces": [],
  "status": "draft",
  "lastVerifiedAt": 0
}
```

字段说明：

- `id`：小写字母/数字/`-`/`_`，最长 64；也是 `roundtable_tool_call` 的 `name`。
- `name` / `description`：工具卡片与提示词里展示的名字和一句话介绍（必填）。
- `interfaceSummary`：接口摘要（可选，卡片里展示）。
- `source`：来源标签，缺省 `custom`。
- `command`：非空字符串数组，例如 `["node", "adapter.mjs"]`；**始终 `shell:false`**，不经过 shell。
- `parameters`：JSON Schema 对象（缺省 `{ type: "object", properties: {}, additionalProperties: true }`）。
- `risk`：`read` / `network` / `write` / `destructive` 之一（必填）。
  - `read` / `network`：首次调用（或 manifest/脚本版本变化后）询问用户；可选“允许本场”或“始终允许该版本”。
  - `write` / `destructive`：**每次调用**都询问用户，只提供“允许这一次 / 拒绝”。
- `timeoutMs`：子进程超时（100–300000，缺省 30000）；超时按失败处理。
- `env`：允许从插件进程透传给适配器的环境变量**名字**清单。不要把密钥值写进 manifest；插件不打印这些值。除清单外只透传运行必需的少量系统变量（PATH、SystemRoot、TEMP 等）。
- `workspaces`：可选的工作区路径/名称清单；空或缺省表示所有工作区可用。
- `status` / `lastVerifiedAt`：由插件在“验证”后维护（draft / verified / invalid）；保存后会重置为 draft。

## 3. 调用协议

插件用 `child_process.spawn(command[0], command.slice(1), { cwd: 工具文件夹, shell: false })`
启动适配器，工作目录 = 工具文件夹。stdin 传入 UTF-8 JSON：

```json
{
  "tool": "weather-lookup",
  "arguments": { "city": "深圳" },
  "context": {
    "meetingId": "会议 id",
    "agent": "captain 或 expert-key",
    "workspace": "工作区绝对路径",
    "round": 3
  }
}
```

stdout 输出（整段 JSON，或最后一行 JSON）：

```json
{ "ok": true, "result": "任意字符串或 JSON 对象" }
```

- 成功：`{"ok": true, "result": ...}`。
- 业务失败：`{"ok": false, "error": "..."}`。
- 进程失败：非零退出码 / 超时 / 无法启动都算失败；stderr 会截断后作为错误详情返回。
- `result` 可以是字符串、对象、数组或任意 JSON；不要输出无关日志到 stdout（日志请写 stderr）。

## 4. 安全与审批

- 工具库启用且该工具被选中，是调用的前提；`ctx.tools.guard` 与 `roundtable_tool_call` 自身都会校验。逐专家覆盖存在时，该专家只看到/只能调用覆盖集合。
- 首次运行或该工具 manifest/脚本内容变化（版本指纹变化）后，必须经用户确认；`write` / `destructive` 每次都要确认。
- 审批使用宿主 `userQuestions`，60 秒超时；超时、无审批服务、用户拒绝都按拒绝处理。方向决策开关不影响这类权限审批。
- 适配器调用不限制次数；工具库不做限额。
- 调用记录追加到会议目录的 `tool-calls.jsonl`（时间、发起者、工具、耗时、成功/失败、错误摘要；不记录密钥和参数原文）。

## 5. 验证与调试

- 在“设置 → 圆桌会议 → 工具库”或圆桌面板右侧的“工具库”快捷入口里编辑/保存/验证。
- “验证”会**实际运行**适配器，所以按钮会先要求确认；可以填写测试参数 JSON（缺省 `{}`）。
- 验证成功把状态记为 `verified` 并写 `lastVerifiedAt`；失败记为 `invalid` 并把截断错误写进 `lastError`。
- `roundtable_tool_save` 只保存/校验 manifest 和脚本，**不运行**适配器。
- 也可直接调用 RPC：`roundtable/tools.list`、`roundtable/tools.save`、`roundtable/tools.delete`、`roundtable/tools.verify`（`verify` 必须带 `confirm: true`，仅在你的界面已获得用户确认后传）。

## 6. 给另一个 AI 的对接提示词（可复制）

```text
请把下面的目标接口转换成圆桌会议插件（DSH RoundTable）的工具适配器。请直接输出两段：
1. manifest.json（schemaVersion=1；字段：id/name/description/interfaceSummary/source/command/parameters/risk/timeoutMs/env/workspaces）
2. 适配器脚本（例如 adapter.mjs）

协议：插件用子进程启动 command（shell:false），工作目录=工具文件夹；
stdin 传 {"tool":"工具id","arguments":{...},"context":{"meetingId":"...","agent":"captain 或专家 key","workspace":"...","round":0}}；
stdout 输出整段或最后一行 JSON：{"ok":true,"result":...}；失败用 {"ok":false,"error":"..."} 或非零退出；错误写 stderr（会被截断）。
risk 只能是 read/network/write/destructive；写入/破坏性每次调用都会让用户确认。
不要把密钥写进 manifest 或输出；需要密钥时在 manifest.env 声明环境变量名，值由用户在本机环境变量里提供。

目标接口（在这里粘贴说明 / API / 命令）：
<目标接口说明>
```

## 7. 最小示例

`manifest.json`：

```json
{
  "schemaVersion": 1,
  "id": "echo",
  "name": "回显",
  "description": "把输入原样返回；用于联调",
  "source": "custom",
  "command": ["node", "adapter.mjs"],
  "parameters": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] },
  "risk": "read",
  "timeoutMs": 30000
}
```

`adapter.mjs`：

```js
let raw = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { raw += chunk })
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(raw)
    process.stdout.write(JSON.stringify({ ok: true, result: { text: payload.arguments?.text ?? null } }))
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error) }))
  }
})
```

保存后在工具库中验证；会议设置卡高级区勾选“工具库”并选择该工具，主持人/专家通过
`roundtable_tool_call({ name: "echo", arguments: { text: "hi" } })` 调用。
