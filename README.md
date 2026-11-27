# 思考刹车（think-brake）

给 DSH 的「单轮探索」装一个刹车，压掉所谓的「雷霆大思考」，同时不碰全局思考档位、不降低复杂任务的质量。附带一个可视化面板，让你看见到底省掉了什么。

## 安装

> **当前状态**：npm 包 `@liuyong0426/dsh-think-brake` 还没发布，**从源码安装现在就能用**；npm 安装命令等首次发布后再启用。

### 从源码安装（现在可用）

```bash
git clone https://github.com/liuyong0426/dsh-think-brake.git
cd dsh-think-brake
```

然后在 DSH 桌面版「插件 → 添加插件」里填本仓库目录路径（以 link 方式安装），启用后重启 DSH 生效。插件不依赖构建步骤，也不需要 `pnpm install`。

### 从 npm 安装（发布后可用）

DSH 桌面版：**插件 → 添加插件**，输入 `@liuyong0426/dsh-think-brake`，安装后启用。

命令行（`dsh web` 等其他 profile）：

```bash
dsh plugin --profile web add @liuyong0426/dsh-think-brake@latest
```

### 本地开发时不要和发布版撞名

本仓库的包名就是发布名 `@liuyong0426/dsh-think-brake`，`cordis.patch.yml` 里的 `name` 与 `client.js` 里 `__ModuleLoader__.load({ id })` 的模块 id 也都是这个名字。以 link 方式装本地目录时，profile 里只会有这一份包，不会和将来从 npm 装的同名包并存冲突。如果你在同一个 profile 里同时保留了旧的无 scope 版本（`think-brake`），先卸载它再装本包。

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
   **收口提示不进对话**：它写进该 agent 作用域的动态系统提示段落（`agent.ctx.systemPrompt.section`，order 901），
   对话里不出现任何「用户消息」，不会打断回复。只在预算等级跃迁（0→1、1→2）时写一次，每轮封顶 `maxSteersPerTurn` 次。
3. **硬闸门**（`tools/pre-execute`）：硬上限后拒绝只读探索类工具（read/grep/glob/web_*…）；同名同参数的重复调用从第 3 次起一律拒绝。写入类工具与构建命令不受硬闸门限制。
4. **任务分级豁免**：命中代码修改/调试/排错特征，或本轮动过写入类工具 → 预算放宽 `complexMultiplier`（默认 2.5）倍；短问答（≤80 字且无复杂特征）→ 收紧到 6/12 步。任务分级可在本轮中途升级（先问短句、随后要改文件时会自动撤销 short）。

其他行为：

- **中途装上插件不会立刻误判**：预算从「插件首次看到这一轮时」的步数开始算。
- **按思考档位微调**（`effortAware`）：`low` 档收紧、`xhigh` 档放宽，避免正常复杂任务被误伤。
- **一句话开关**：短句里说「别压了 / 别想太多 / 简单点」→ 本会话关闭；说「恢复压制 / 仔细想」→ 重新压上。
- **LRU 状态淘汰**：多会话并发时淘汰最久未活动的会话状态，不会一次清空全部。

## 可视化面板

侧边栏多一个**思考刹车**图标（速度表造型），点开是整页面板，四个页签：

- **实时**：本轮已用步数 / 工具调用 / 思考字符 / 收口提醒次数四张卡；步数与调用两条进度条（软上限黄、硬上限红）；单步思考长度曲线（含 reasoning 预算虚线，标出峰值）；本轮工具分布。顶部可切换正在跑的其它会话。
- **历史**：累计轮次、步数、工具调用、思考字符、**估算节省步数**五张卡；最近轮次表格（任务类型、步数、调用、思考量、提醒/拦截、结束原因）；按会话聚合，点开看明细；一键清零。
- **工具**：累计调用 / 拦截 / 最常用工具；每个工具的横条对比「蓝=调用、红=被拦」；明细表含拦截率。
- **设置**：模式三按钮 + 9 个阈值输入 + 运行信息（数据是否已落盘等）。

「估算节省步数」= 达过软上限的轮次 × 该任务类型的基线步数（普通 25 / 短问答 8 / 复杂 60）− 实际步数，只对真正触发过刹车的轮次计数。**它是估算，不是对照实验测量值**，面板上已标注。

另有 **composer 左侧徽章**（显示「自动 / 仅提醒 / 关」和当前 `步数/硬上限`，点击循环切换）与 **设置 → 思考刹车** 页。

### 对话内的「本轮战报」

每一轮结束时，对话流末尾（该轮的操作按钮行之前）会贴一张小卡片：

```
本轮战报   第 4 轮 · 复杂任务 · 21m  · 触发过刹车
[步数 109] [工具 88] [思考 201.7k 字符] [拦截 3] [估算少走 …]
```

它按**该轮结束事件的序列号**精确定位（不是按 turn 编号猜），所以回滚、分支、历史会话里都不会贴错轮次。没有数据或定位不到时组件返回 `null`，不会留空壳。好处是不用切到侧边栏就能看到「这一轮到底花了多少」——刹车有没有生效，在对话里直接可见。

数据落盘在 `$DSH_HOME/think-brake/metrics.json`（每 10 秒与每轮结束时写入）。

## 用法

| 方式 | 操作 |
| --- | --- |
| 徽章 | composer 左侧点一下，循环 自动 → 仅提醒 → 关闭 |
| 面板 | 侧边栏「思考刹车」图标 → 实时 / 历史 / 工具 / 设置 |
| 命令 | `/think on`、`/think off`、`/think remind`、`/think status` |
| 自然语言 | 「别压了」「别想太多」「简单点」→ 关；「恢复压制」「仔细想」→ 开 |
| 配置 | `cordis.patch.yml` 里 `think-brake.config`，或面板设置页（走 configEditor 正规写回） |

## 配置项

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `mode` | `auto` | `auto` 压制 / `remind` 只提醒 / `off` 关闭 |
| `softSteps` | 12 | 软上限步数 |
| `softToolCalls` | 20 | 软上限工具调用数 |
| `hardSteps` | 24 | 硬上限步数 |
| `hardToolCalls` | 44 | 硬上限工具调用数 |
| `repeatLimit` | 2 | 同名同参调用放行次数，超出即拦 |
| `reasoningCharBudget` | 9000 | 单步 reasoning 字符预算 |
| `complexMultiplier` | 2.5 | 复杂任务预算放宽倍数 |
| `shortSoftSteps` | 6 | 短问答软上限 |
| `shortHardSteps` | 12 | 短问答硬上限 |
| `shellGrace` | 1.6 | 硬上限后命令行的宽限倍数 |
| `maxSteersPerTurn` | 2 | 每轮最多注入几次收口提示 |
| `injectSteeringMessages` | false | 兼容开关：把提示作为可见用户消息插入对话（默认关闭） |
| `effortAware` | true | 按思考档位微调预算 |
| `injectSteering` | true | 是否注入收口提示 |
| `blockAtHard` | true | 硬上限后是否拦只读工具 |
| `blockRepeats` | true | 是否拦完全重复调用 |
| `trackReasoning` | true | 是否统计 reasoning 字符 |
| `debug` | false | 写 `$DSH_HOME/think-brake/debug.log` |

## HTTP 接口（仅本机）

| 方法与路径 | 作用 |
| --- | --- |
| `GET /think-brake/state?session=` | 当前会话本轮快照 |
| `GET /think-brake/overview` | 累计统计 + 正在跑的轮次 + 配置 |
| `GET /think-brake/session?session=` | 单会话明细 |
| `GET /think-brake/turn?session=&seq=` | 某一轮的战报（按 turn 结束序列号定位，供对话内卡片用） |
| `POST /think-brake/mode` | `{mode, session, persist?}` |
| `POST /think-brake/config` | `{patch, session}`（白名单键） |
| `POST /think-brake/reset` | 清零累计统计 |

## 测试

```powershell
cd think-brake
$env:DSH_HOME="C:\Users\L\AppData\Local\Temp\tb-test-home"
node test-logic.mjs      # 26 项：预算/拦截/豁免/开关/路由/累计一致性
node test-invisible.mjs  # 16 项：收口提示不进对话、走 agent 作用域段落
node test-render.mjs     # 24 项：插槽注册与组件渲染
node test-render-data.mjs # 38 项：四页签在有数据时的渲染内容
node test-turn.mjs       # 21 项：对话内「本轮战报」卡片与 /turn 路由
```

共 **125 项**，全部通过。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 侧：预算、收口、闸门、观测层、HTTP 路由、`/think` 命令 |
| `client.js` | Client 侧：侧边栏图标、整页面板、composer 徽章、对话内战报、设置页 |
| `cordis.patch.yml` | bundle 补丁：插入 `think-brake` 行 |
| `locale/{zh,en}.json` | 显示元数据（标题/描述）与 UI 文案字典 |
| `icon.svg` | 原创图标（速度表） |
| `test-*.mjs` | 五套自测 |

## 视觉验证（无头浏览器）

DSH Web 需要 URL 里的 `?token=`，无头浏览器直接打开会 401。因此 `visual.mjs` 走「真实浏览器 + 真实 client.js + 最小 React 运行时」：

1. 生成 `visual.html`，注入全套 `--dsw-alias-*` 浅色 token；
2. 内置一个最小 React（`createElement` / `useState` / `useEffect`，支持函数组件递归、SVG 命名空间、style 对象、`defaultValue`）；
3. `fetch('./client.js')` 加载真实客户端代码，用假 `__ModuleLoader__` 截获 factory、假 `ctx.slots` 收集注册项；
4. 假 `fetch` 返回演示数据，把四个挂载点（侧边栏图标 / 徽章 / 面板四页签 / 设置页）渲染到一页；
5. 原生 CDP（Node 内置 `WebSocket`，无 npm 依赖）连本机 Playwright 自带 chromium，逐页签截图。

```powershell
node visual.mjs   # 产出 visual.png / visual-history.png / visual-tools.png
```

产物不入库（见 `.gitignore`）。这套验证能确认布局、配色 token、图表、表格、输入框预填值是否正确，但**不是 DSH 外壳内**的真实渲染环境，最终观感仍建议在应用里扫一眼。
