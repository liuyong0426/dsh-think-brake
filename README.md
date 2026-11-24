# 思考刹车（think-brake）

给 DSH 的「单轮探索」装一个刹车，压掉所谓的「雷霆大思考」，同时不碰全局思考档位、不降低复杂任务的质量。附带一个可视化面板，让你看见到底省掉了什么。

## 为什么做这个（诊断依据）

在本地 79 个会话日志、7254 条 assistant 消息上做的量化诊断：

| 指标 | 数值 |
| --- | --- |
| reasoning 字符 : 可见文本字符 | **≈ 121 : 1** |
| 每 step reasoning 字符 | p50=804 / p90=6546 / p99=20098 / max=82095 |
| 每 turn 步数 | p50=25 / p90=200 / max=360 |
| top 10% 的 turn 占全部 reasoning | **58.6%** |

结论：真正烧时间和积分的**不是最终回答太长**（可见文本只占 0.8%），而是**一个请求被拆成几十上百个 step 反复调查**，并且极端集中在少数长尾 turn 上。所以杠杆不是「全局调低思考档位」，而是**单轮预算 + 渐进收口**。

## 四层机制

1. **单轮预算**（`agent/pre-step`）：按步数、工具调用数、单步 reasoning 长度算预算等级。
2. **渐进收口**：达软上限注入「停止继续调查，直接动手或作答」；达硬上限注入更强的「立即收口」指令。
3. **硬闸门**（`tools/pre-execute`）：硬上限后拒绝只读探索类工具（read/grep/glob/web_*…）；同名同参数的重复调用从第 3 次起一律拒绝。写入类工具与构建命令不受硬闸门限制。
4. **任务分级豁免**：命中代码修改/调试/排错特征，或本轮动过写入类工具 → 预算放宽 2.5 倍；短问答（≤80 字且无复杂特征）→ 收紧到 6/12 步。

中途装上插件不会立刻误判：预算从「插件首次看到这一轮时」的步数开始算。

## 可视化面板

侧边栏多一个**思考刹车**图标（速度表造型），点开是整页面板，四个页签：

- **实时**：本轮已用步数 / 工具调用 / 思考字符 / 收口提醒次数四张卡；步数与调用两条进度条（软上限黄、硬上限红）；单步思考长度曲线（含 reasoning 预算虚线，标出峰值）；本轮工具分布。顶部可切换正在跑的其它会话。
- **历史**：累计轮次、步数、工具调用、思考字符、**估算节省步数**五张卡；最近轮次表格（任务类型、步数、调用、思考量、提醒/拦截、结束原因）；按会话聚合，点开看明细；一键清零。
- **工具**：累计调用 / 拦截 / 最常用工具；每个工具的横条对比「蓝=调用、红=被拦」；明细表含拦截率。
- **设置**：模式三按钮 + 9 个阈值输入 + 运行信息（数据是否已落盘等）。

「估算节省步数」= 达过软上限的轮次 × 该任务类型的基线步数（普通 25 / 短问答 8 / 复杂 60）− 实际步数，只对真正触发过刹车的轮次计数，不虚报。

另有 **composer 左侧徽章**（显示「自动 / 仅提醒 / 关」和当前 `步数/硬上限`，点击循环切换）与 **设置 → 思考刹车** 页。

数据落盘在 `$DSH_HOME/think-brake/metrics.json`（每 10 秒与每轮结束时写入）。

## 用法

- **侧边栏图标** → 面板，看实时与历史。
- **composer 左侧徽章**：点击循环切换模式（仅本次会话）。
- **设置 → 思考刹车**：改模式（可持久化）与全部阈值。
- **`/think`**：`/think on`、`/think off`、`/think remind`、`/think status`。
- **自然语言**：这一轮里说「别压了」「放开思考」「刹车关掉」即可临时放开；说「恢复压制」重新压上。

## 配置项

在 profile 的插件配置里可覆盖（默认值）：

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `mode` | `auto` | `auto` 提醒并拦截 / `remind` 只提醒 / `off` 全关 |
| `softSteps` | 12 | 软上限步数 |
| `hardSteps` | 24 | 硬上限步数 |
| `softToolCalls` | 20 | 软上限工具调用数 |
| `hardToolCalls` | 44 | 硬上限工具调用数 |
| `repeatLimit` | 2 | 同参调用放行次数，之后拦截 |
| `reasoningCharBudget` | 9000 | 单步 reasoning 字符预算 |
| `complexMultiplier` | 2.5 | 复杂任务放宽倍数 |
| `shortSoftSteps` / `shortHardSteps` | 6 / 12 | 短问答收紧后的上限 |
| `shellGrace` | 1.6 | 硬上限后 shell 命令的宽限倍数 |
| `blockAtHard` / `blockRepeats` | true | 是否启用两类拦截 |

## 文件

- `index.js` — Host 半：预算、收口注入、工具闸门、观测统计、HTTP 路由、`/think` 命令。
- `client.js` — Web 半：侧边栏图标 + 四页签面板 + composer 徽章 + 设置页。
- `test-logic.mjs` — 26 项 Host 逻辑自测（假 ctx 驱动真实 handler 与 HTTP 路由）。
- `test-render.mjs` — 21 项客户端结构自测（假 React 渲染 client.js，验证四个插槽注册）。
- `test-render-data.mjs` — 27 项客户端数据自测（注入假数据，验证面板各页签真的渲染出内容）。

运行测试：

```powershell
cd think-brake
$env:DSH_HOME="$env:TEMP\tb-test-home"; node test-logic.mjs
node test-render.mjs
node test-render-data.mjs
```

## HTTP 接口（本机回环，仅供面板使用）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/think-brake/state?session=` | 单会话实时状态 |
| GET | `/think-brake/overview` | 累计统计 + 进行中的轮次 + 配置 |
| GET | `/think-brake/session?session=` | 单会话历史轮次与单步曲线 |
| POST | `/think-brake/mode` | `{mode, session, persist?}` 切换模式 |
| POST | `/think-brake/config` | `{patch}` 改阈值（白名单键，写回 profile 配置） |
| POST | `/think-brake/reset` | 清零累计统计 |
