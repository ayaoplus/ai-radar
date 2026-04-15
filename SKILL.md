---
name: ai-radar
description:
  AI 博主每日选题漏斗。从 X List 抓精选推文，按 3 个时段生成"答题卡"式报告。
  触发场景：每日 AI 资讯采集、生成早间/午间/晚间 AI 雷达报告、查询 ai-radar 库。
  命令: /ai-radar collect, /ai-radar report [morning|noon|evening|now], /ai-radar query "..."
---

# AI Radar Skill

AI 博主的自动化选题漏斗。采集 X List → 落到独立 ikiw 库 → 按时段生成"答题卡"式报告。

## 架构

- **采集层**：`scripts/collect.mjs` 调 anyreach X adapter 抓 List
- **存储层**：`~/cortex/ai-radar/` 独立 ikiw 库（详见该目录 SCHEMA.md）
- **报告层**：LLM agent 基于 raw 文件 + 时段模板生成 wiki 报告
- **推送层**：（后续）Telegram 通知

## 核心配置

所有配置集中在 `~/.claude/skills/ai-radar/config.json`：
- `library.path`: ai-radar 库根目录
- `library.timezone`: 时区（默认 Asia/Shanghai）
- `sources.x_list.url`: X List 的完整 URL
- `reports.{slot}.template`: 各时段模板文件名

**任何时候执行 ai-radar 指令前，必须先读 `config.json` 确认库路径和时区。**

---

## 命令：`/ai-radar collect`

抓 X List 最新推文，去重追加到当天 raw 文件。

### 执行方式

```bash
node ~/.claude/skills/ai-radar/scripts/collect.mjs
```

### 脚本行为

1. 读 `config.json` 获取 List URL / 库路径 / 时区
2. 调 `anyreach/scripts/adapter-runner.mjs run <list_url> --ctx '{"limit":80}'`
3. 解析返回的 items（X adapter 已经 normalize 好）
4. 读当天 `raw/daily/YYYY-MM-DD.md`，提取所有 `/status/(\d+)` 做 ID 集合
5. 过滤新推文（不在已有 ID 集合的）
6. 按 `authoredAt.dateTime` 倒序排列新推文
7. 格式化成 SCHEMA 规定的 markdown 格式，插入到文件顶部第一个 `## ` 标题之前

### 故障排查

- `login_required`: anyreach 提示登录，按其 hint 指引用户登录 Chrome
- `no_adapter`: 极不可能，anyreach 内置 X adapter
- 空返回：可能 Chrome 没登录 X 或 List 被删除
- 可用 `--dry` 参数预览不写文件：`node collect.mjs --dry`

---

## 命令：`/ai-radar report [slot]`

生成时段报告。slot 取值：`morning` | `noon` | `evening` | `now`（`now` 表示根据当前时间自动选择最近的时段）。

### Agent 执行规范（必须严格按此步骤）

**Step 1 — 读配置**
```
Read ~/.claude/skills/ai-radar/config.json
```
提取：
- `library.path`（后称 `$LIB`）
- `library.timezone`（后称 `$TZ`）
- `reports.{slot}`（取出 template 文件名、window_hours、update_summaries 等）

**Step 2 — 确定日期与路径**

按 `$TZ` 取今天的 `YYYY-MM-DD`（后称 `$TODAY`）。如用户明确指定过日期，用指定值。

- `$RAW_FILE` = `$LIB/raw/daily/$TODAY.md`
- `$TEMPLATE_FILE` = `~/.claude/skills/ai-radar/templates/report-{slot}.md`
- `$WIKI_FILE` = `$LIB/wiki/daily/$TODAY-{slot}.md`

**Step 3 — 检查前置条件**

```
Read $RAW_FILE
```

- 如果文件不存在 或 推文条数 < 5：先执行 `/ai-radar collect` 一次，再继续
- 如果仍无数据：报告写入 `⚠️ 当日 raw 数据不足，无法生成完整报告`，不硬凑

**Step 4 — 读取时段模板**

```
Read $TEMPLATE_FILE
```
模板定义了这个时段要答哪些题、输出格式、判定规则。严格遵循模板的输出格式要求。

**Step 5 — 生成报告**

基于 Step 3 读到的 raw 内容 + Step 4 的模板要求，生成完整报告。

**关键原则：**
- 每题必须标注 Signal 强度（🟢🟢🟢 / 🟢🟢 / 🟢 / ⚪）
- 每题必有 Takeaway（evening 的 Q16/Q17 除外）
- 数据不足的题直接标 ⚪，不要编造
- 引用推文时附 source URL（raw 文件里已有）

**Step 6 — 写入 wiki 文件**

```
Write $WIKI_FILE
```

**Step 7（仅 evening）— 更新 summaries.md**

如果 `reports.{slot}.update_summaries === true`（即 evening 时）：

1. Read `$LIB/summaries.md`
2. 基于整个 raw 文件生成 5-7 句话的"当日 AI 圈概览"（按 SCHEMA.md 里的摘要 prompt 要求）
3. 用 Edit 把新条目插入到 `<!-- -->` 注释之后、第一个 `## ` 之前。格式：

```markdown
## YYYY-MM-DD
{5-7 句话概览}

```
（注意末尾保留空行以和下一条分隔）

**Step 8 — 输出结果**

向用户报告：
- 本次处理的推文总数
- 报告文件路径
- 是否更新了 summaries
- 报告核心要点（1-2 句）

---

## 命令：`/ai-radar query "问题"`

按 ikiw 查询流程：

1. Read `$LIB/summaries.md` 定位相关日期
2. Read `$LIB/raw/daily/YYYY-MM-DD.md` 查看原始推文
3. Read `$LIB/wiki/daily/YYYY-MM-DD-evening.md`（或 morning/noon）查看分析
4. 综合回答，每条依据标注来源日期和推文链接

---

## 定时调度（建议）

不在 skill 内实现。参考 `config.json.reports` 中的 `trigger_time`：

```cron
# 采集：每 90 分钟一次（08:00-23:00）
0,30 8-22/1 * * * node ~/.claude/skills/ai-radar/scripts/collect.mjs >> /tmp/ai-radar-collect.log 2>&1

# 报告：三个时段
0 8  * * * claude -p "/ai-radar report morning"
0 13 * * * claude -p "/ai-radar report noon"
0 20 * * * claude -p "/ai-radar report evening"
```

---

## 前置依赖

- `anyreach` skill 已安装（提供 X adapter）
- 用户本机 Chrome 已登录 X（anyreach CDP Proxy 直连用户 Chrome）
- Node.js 22+
- anyreach 的 CDP Proxy 已启动（首次运行会自动检查）

---

## 可移植性说明

- `collect.mjs` 为纯 Node 脚本，不依赖 Claude Code 运行时，可迁移到任何 Node 环境
- 报告模板为纯 markdown prompt，可喂给任何支持工具调用的 LLM agent（Claude Code / OpenCode / Codex / ...）
- 与 Claude Code 的唯一耦合点：`/ai-radar` slash command 约定。其他 agent 可以手动按 "Agent 执行规范" 步骤走一遍
