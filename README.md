# AI Radar

> AI 博主的每日选题漏斗。从 X List 抓精选推文，按 3 个时段生成"答题卡"式报告，辅助日常内容创作决策。

## 它是什么

一个为 AI 内容创作者设计的**信息漏斗 skill**：

- **采集**：定时抓取你精选的 X (Twitter) List，落到本地 markdown
- **分析**：按 3 个时段（早/午/晚）生成结构化的"答题卡"报告，每份报告回答 7-17 个预设问题（话题声量、争议、案例、实用技巧、中英文温差、选题推荐 ...）
- **沉淀**：每日一条摘要进入时间轴索引，长期可查询
- **可移植**：纯 markdown prompt + Node 脚本，可在 Claude Code / OpenCode / Codex 等任意 LLM agent 运行

灵感来自 [@刘小排的龙虾日报](https://x.com/xiaopai) 的"预设问题 + 信号交叉验证 + Takeaway"模式，重新设计为 AI 博主视角的问题集。

## 为什么不用通用 feed 阅读器

普通 RSS/feed 阅读器给你一堆未分类的信息，你还要花时间判断"今天该写什么"。AI Radar 的设计哲学是：

> **信息 ≠ 价值**。价值 = 信息 × 你的视角 × 可执行性

每份报告不是"今天发生了什么"，而是"**所以你今天该写什么 + 怎么写**"。信息层 + 创作建议层两层结构，让 AI 在采集环节就完成判断。

## 架构

```
项目代码                                     库实例（用户数据）
━━━━━━━━━━━━━━━━━━━━━━━━━━━━                ━━━━━━━━━━━━━━━━━━━━━━━━━━━━
~/development/ai-radar/                      ~/path/to/your-library/
├── SKILL.md           skill 入口规范          ├── SCHEMA.md       库规则（从 template 派生）
├── SCHEMA.template.md 库模板                  ├── raw/daily/      原始推文原料
├── config.json        你的配置（gitignore）    │   └── YYYY-MM-DD.md
├── scripts/                                   ├── wiki/daily/     生成的时段报告
│   └── collect.mjs    抓 X List → 写 raw      │   ├── YYYY-MM-DD-morning.md
└── templates/                                 │   ├── YYYY-MM-DD-noon.md
    ├── report-morning.md                      │   └── YYYY-MM-DD-evening.md
    ├── report-noon.md                         └── summaries.md    当日概览时间轴
    └── report-evening.md

~/.claude/skills/ai-radar → symlink → ~/development/ai-radar
```

**采集层** 是 Node 脚本，独立可运行。**报告层** 是让 LLM agent 读 raw + template 生成 wiki，完全 prompt 驱动。

底层采集依赖 [anyreach](https://github.com/ayaoplus/anyreach) 的 X adapter，走 CDP 直连用户日常 Chrome（复用登录态，零 API 成本）。

## 3 份时段报告

| 时段 | 生成时间 | 窗口 | 聚焦 |
|---|---|---|---|
| 🌅 早间简报 | 08:00 | 过去 12-15h | 海外 overnight 事件 / 中英温差 / 窗口预警 |
| 🌞 午间快讯 | 13:00 | 过去 5h | 突发事件 / 新增争议（没事就诚实说"无大事"） |
| 🌆 全天主报告 | 20:00 | 完整 24h | 完整 17 题 + **今日选题推荐**（含标题候选 + 开篇） |

每题都标 🟢🟢🟢/🟢🟢/🟢/⚪ 的信号强度（跨源交叉验证强度），每题必有 Takeaway。

## 快速开始

### 1. 前置依赖

- **Node.js 22+**
- **[anyreach](https://github.com/ayaoplus/anyreach) skill 已安装**：提供 X adapter，走 CDP 直连用户 Chrome
- **Chrome 已登录 X**：anyreach 依赖登录态

### 2. 安装

```bash
# clone 到 ~/development（或你喜欢的位置）
git clone https://github.com/ayaoplus/ai-radar.git ~/development/ai-radar

# 建立 symlink 让 Claude Code 识别为 skill
ln -s ~/development/ai-radar ~/.claude/skills/ai-radar
```

### 3. 配置

```bash
cd ~/development/ai-radar
cp config.example.json config.json
```

编辑 `config.json`：
- `library.path` 改为你的库根目录（例如 `~/Documents/ai-radar-library`）
- `sources.x_list.url` 填入你的 X List URL
- `anyreach.skill_dir` 填入 anyreach 的真实路径

### 4. 初始化库

```bash
# 简单方式：手动建
mkdir -p "$LIB_PATH"/{raw/daily,wiki/daily}
cp SCHEMA.template.md "$LIB_PATH"/SCHEMA.md   # 可自定义
touch "$LIB_PATH"/summaries.md
```

### 5. 跑一次采集

```bash
# 预检（不写文件）
node scripts/collect.mjs --dry

# 正式采集
node scripts/collect.mjs
```

### 6. 生成报告（在 Claude Code 里）

```
/ai-radar report evening
```

Agent 会按 SKILL.md 里的 8 步流程：读 config → 读 raw → 读 template → 生成报告 → 写 wiki → 更新 summaries。

### 7. 设置定时（可选）

```cron
# 采集：每 90 分钟一次（08:00-23:00）
0,30 8-22/1 * * * node ~/development/ai-radar/scripts/collect.mjs >> /tmp/ai-radar.log 2>&1

# 报告：三个时段
0 8  * * * claude -p "/ai-radar report morning"
0 13 * * * claude -p "/ai-radar report noon"
0 20 * * * claude -p "/ai-radar report evening"
```

## 定制 17 题问题集

`templates/report-*.md` 是纯 markdown prompt，可直接改。每题的设计思路见 [SCHEMA.template.md](./SCHEMA.template.md)。

我的 v0.1 版问题集按**信息层**（话题脉搏 / 观点战场 / 案例故事 / 实用干货 / 企业落地 / Edge 信号）+ **创作建议层**（选题推荐 / 窗口预警）两层组织。你可以：

- **调整问题**：觉得某题总拿不到好答案就砍掉
- **调整侧重**：企业咨询方向的博主可以重点强化"企业落地信号"（Q-E）
- **新增维度**：比如做技术解读的加一个"今日值得深读的论文"

## 设计原则

1. **预设问题 > 开放浏览** —— 把"今天该看什么"从开放题变成填空题
2. **跨源交叉验证** —— 单点爆发不算信号，多源独立验证才是
3. **每题必有 Takeaway** —— 不止"发生了 X"，要到"所以你该 Y"
4. **数据不足就标 ⚪** —— 拒绝为填满版面而编造
5. **短生命周期漏斗** —— 这个库不做长期沉淀，好内容人工搬去其他库

## 相关项目

- [ikiw](https://github.com/ayaoplus/ikiw) — 本项目的库结构遵循 ikiw 范式（raw + summaries + wiki）
- [anyreach](https://github.com/ayaoplus/anyreach) — 底层抓取能力

## License

MIT
