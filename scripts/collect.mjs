#!/usr/bin/env node
// ai-radar collect: 抓取 X List 最新推文，去重后追加到当天 raw 文件。
//
// 依赖：
//   - anyreach skill 已安装，CDP Proxy 正常运行
//   - 用户 Chrome 已登录 X
//
// 用法：
//   node ~/.claude/skills/ai-radar/scripts/collect.mjs [--dry]
//
// --dry: 只打印抓取结果统计，不写入文件。

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '..', 'config.json');

const DRY_RUN = process.argv.includes('--dry');

const config = JSON.parse(await readFile(CONFIG_PATH, 'utf-8'));
const libraryPath = config.library.path;
const timezone = config.library.timezone || 'Asia/Shanghai';
const listUrl = config.sources.x_list.url;
const fetchLimit = config.sources.x_list.fetch_limit_per_run || 80;
const anyreachDir = config.anyreach.skill_dir;

function log(msg) {
  process.stderr.write(`[ai-radar collect] ${msg}\n`);
}

function getTodayDate() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function formatLocalTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone,
    month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${byType.month}-${byType.day} ${byType.hour}:${byType.minute}`;
}

function runAnyreach(url, ctx) {
  return new Promise((resolve, reject) => {
    // anyreach 的 adapter-runner.mjs 在 ESM 模式下用 import.meta.url 做 main 检测，
    // 会解析为真实路径；若 config.anyreach.skill_dir 指向 symlink，
    // main 条件会失配并静默退出。这里提前 realpath 绕开。
    const runnerRaw = path.join(anyreachDir, 'scripts', 'adapter-runner.mjs');
    const runner = realpathSync(runnerRaw);
    const args = ['run', url, '--ctx', JSON.stringify(ctx)];
    log(`invoke: node ${runner} run "${url}" --ctx '${JSON.stringify(ctx)}'`);
    const child = spawn('node', [runner, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      stderr += text;
      process.stderr.write(text);
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) {
        reject(new Error(`anyreach exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(new Error(`anyreach stdout is not valid JSON: ${e.message}\n--- stdout head ---\n${stdout.slice(0, 500)}`));
      }
    });
  });
}

async function readExistingIds(rawPath) {
  if (!existsSync(rawPath)) return new Set();
  const content = await readFile(rawPath, 'utf-8');
  const ids = new Set();
  const re = /\/status\/(\d+)/g;
  let m;
  while ((m = re.exec(content)) !== null) ids.add(m[1]);
  return ids;
}

function mlookup(metrics, ...keys) {
  for (const k of keys) {
    if (metrics?.[k]) return metrics[k].display || String(metrics[k].numeric ?? '');
  }
  return '0';
}

function formatTweet(tweet) {
  const handle = tweet.author?.handle || '(unknown)';
  const name = tweet.author?.name || '';
  const localTime = formatLocalTime(tweet.authoredAt?.dateTime) || tweet.authoredAt?.text || '';
  const url = tweet.statusUrl || '';
  const type = tweet.entryType || 'tweet';

  const rt = mlookup(tweet.metrics, 'retweet');
  const reply = mlookup(tweet.metrics, 'reply');
  const like = mlookup(tweet.metrics, 'like');
  const views = tweet.views?.display || '';

  const mediaBits = [];
  if (tweet.media?.images?.length) mediaBits.push(`${tweet.media.images.length} image${tweet.media.images.length > 1 ? 's' : ''}`);
  if (tweet.media?.hasVideo) mediaBits.push('video');
  if (tweet.longformPreview?.title) mediaBits.push(`article: "${tweet.longformPreview.title}"`);

  const quotedLine = tweet.quotedTweet
    ? (() => {
        const qAuthor = tweet.quotedTweet.authors?.[0];
        const qHandle = qAuthor?.handle || '(unknown)';
        const qText = (tweet.quotedTweet.texts?.[0] || '').slice(0, 140);
        const qUrl = tweet.quotedTweet.statusUrls?.[0] || '';
        return `🔗 quote: ${qHandle} — ${qText}${qUrl ? ` [${qUrl}]` : ''}`;
      })()
    : '';

  const externalLine = tweet.externalCard?.url
    ? `🔗 link: ${tweet.externalCard.url}`
    : '';

  const bodyText = tweet.text || '(no text)';

  const lines = [];
  lines.push(`## ${handle}${name ? ` (${name})` : ''} · ${localTime} · [source](${url})`);
  lines.push(`type: ${type}${tweet.isTruncated ? ' · truncated' : ''}`);
  lines.push('');
  lines.push(bodyText);
  lines.push('');
  let stats = `📊 ${rt} RT · ${reply} 💬 · ${like} ❤️`;
  if (views) stats += ` · ${views} views`;
  lines.push(stats);
  if (mediaBits.length) lines.push(`🖼️ ${mediaBits.join(' · ')}`);
  if (quotedLine) lines.push(quotedLine);
  if (externalLine) lines.push(externalLine);
  lines.push('');
  lines.push('---');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  const today = getTodayDate();
  const rawDir = path.join(libraryPath, 'raw', 'daily');
  const rawPath = path.join(rawDir, `${today}.md`);
  await mkdir(rawDir, { recursive: true });

  log(`date=${today} tz=${timezone}`);
  log(`list=${listUrl} limit=${fetchLimit}`);

  const result = await runAnyreach(listUrl, { limit: fetchLimit });

  if (result?.error) {
    log(`anyreach error: ${result.error}`);
    if (result.hint) log(`hint: ${result.hint}`);
    process.exit(2);
  }

  const items = Array.isArray(result?.items) ? result.items : [];
  log(`fetched ${items.length} items from list "${result?.list?.name || '(no name)'}"`);

  const withId = items.filter(t => t.statusId);
  const existing = await readExistingIds(rawPath);
  const newTweets = withId.filter(t => !existing.has(t.statusId));
  log(`existing=${existing.size} new=${newTweets.length}`);

  if (DRY_RUN) {
    log('--dry set, not writing file');
    console.log(JSON.stringify({
      date: today,
      fetched: items.length,
      with_id: withId.length,
      existing: existing.size,
      new: newTweets.length,
      sample: newTweets.slice(0, 3).map(t => ({
        handle: t.author?.handle,
        time: t.authoredAt?.dateTime,
        text: (t.text || '').slice(0, 80),
      })),
    }, null, 2));
    return;
  }

  if (newTweets.length === 0) {
    log('no new tweets, done');
    return;
  }

  // 时间倒序（最新在前）
  newTweets.sort((a, b) => {
    const aT = new Date(a.authoredAt?.dateTime || 0).getTime();
    const bT = new Date(b.authoredAt?.dateTime || 0).getTime();
    return bT - aT;
  });

  const newBlocks = newTweets.map(formatTweet).join('');

  let finalContent;
  if (!existsSync(rawPath)) {
    const header = [
      `# AI Radar Raw — ${today}`,
      '',
      `本日 X List 原始采集。时间倒序（最新在上）。`,
      `List: ${listUrl}`,
      '',
      '---',
      '',
    ].join('\n');
    finalContent = header + newBlocks;
  } else {
    const existingContent = await readFile(rawPath, 'utf-8');
    // 找第一个二级标题的位置，新推文插入到它之前
    const firstHeadingIdx = existingContent.search(/^## /m);
    if (firstHeadingIdx >= 0) {
      finalContent = existingContent.slice(0, firstHeadingIdx) + newBlocks + existingContent.slice(firstHeadingIdx);
    } else {
      finalContent = existingContent + newBlocks;
    }
  }

  await writeFile(rawPath, finalContent, 'utf-8');
  log(`wrote ${rawPath}`);
  log(`added ${newTweets.length} new tweet(s)`);
}

main().catch(err => {
  log(`ERROR: ${err.message}`);
  process.exit(1);
});
