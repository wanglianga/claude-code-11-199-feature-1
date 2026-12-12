/**
 * 本题 199 验收：东厅黑字校样 + 三色恢复 + 黑字首看 16 KiB 预算。
 *
 * 严格按题面协议，使用 800×640、deviceScaleFactor=1 的全新 Chromium
 * （每次运行 launch 新浏览器 + newContext，空缓存）：
 *
 *   F0 冷开 A 版·东厅·黑字校样（应用默认入口即 A/0/black；也可用
 *      ?edition=A&panel=0&mode=black 直达）。
 *      计量「从导航到首张黑字完整」实际收到的画面资料（/panels/ 帧响应），
 *      多口径断言 <= 16 KiB(16384 B)：
 *        - 黑字帧响应体字节（Playwright response.body）；
 *        - PerformanceResourceTiming.transferSize（浏览器实际收到的含头字节）；
 *        - 黑字完整时刻前所有 /panels/ 响应体之和。
 *      并断言冷启动窗口内只有 1 个面板请求：A-0.black.upd（4618 B），
 *      不触发整份 A.raw/B.raw。
 *
 *   白班交接序列（每次都等待 main[data-proof-state=complete][data-proof-key=...]
 *   且双 rAF 后才读真实画布）：
 *     F1  A 恢复三色      -> #target 必须逐字节 == A.raw[0] 原生槽 RGBA（红 298）
 *     F2  切 B 三色       -> == B.raw[0]（红 440），新取 B-0.color.ep 4613 B
 *     F3  切 B 黑字        -> == projectBlackOnly(B.raw[0])（黑 2178、红 0），
 *                             新取 B-0.black.upd 4618 B
 *     F4  切 B 三色        -> == B.raw[0]（红 440），三色帧缓存命中、新增 0 B
 *
 * 每步记录：脚本侧动作->完整 wallMs、应用 __proofDesk.waitMs、
 * #frame-log 台账行（字节/耗时/缓存）、新增网络请求、画布真实色槽计数。
 * 产物：scripts/blackproof-report.json（机器可读）与
 *       scripts/blackproof-record.md（人读记录）、scripts/shots-black/F0..F4.png。
 *
 * 用法：
 *   npm run verify                 # build:frames + build + 本脚本（自起 vite preview）
 *   BASE_URL=http://127.0.0.1:4173 npm run acceptance   # 对已运行服务验收
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = 192;
const H = 96;
const AREA = W * H;
const BUDGET_BYTES = 16 * 1024; // 16 KiB
const PORT = process.env.ACCEPT_PORT || '4173';
const BASE_URL = (process.env.BASE_URL || `http://127.0.0.1:${PORT}/`).endsWith('/')
  ? process.env.BASE_URL || `http://127.0.0.1:${PORT}/`
  : `${process.env.BASE_URL}/`;
const SHOT_DIR = join(ROOT, 'scripts', 'shots-black');
const REPORT_PATH = join(ROOT, 'scripts', 'blackproof-report.json');
const RECORD_PATH = join(ROOT, 'scripts', 'blackproof-record.md');

const PALETTE = [
  [247, 244, 231, 255], // 纸白
  [23, 29, 26, 255], // 黑墨
  [164, 36, 46, 255], // 红墨
];
const PALETTE_RGB = PALETTE.map(([r, g, b]) => [r, g, b]);
const POSITION_LABELS = ['东厅', '弧廊', '北门'];

const rawCache = new Map();
function rawSlice(file, position) {
  if (!rawCache.has(file)) {
    rawCache.set(file, readFileSync(join(ROOT, 'public', 'panels', `${file}.raw`)));
  }
  const buf = rawCache.get(file);
  return Uint8Array.from(buf.subarray(position * AREA, (position + 1) * AREA));
}

/** 本题正确黑字投影：只保留原生黑墨槽 1；红槽 2 与纸白 0 一律留纸白。 */
function projectBlackOnly(native) {
  return Uint8Array.from(native, (v) => (v === 1 ? 1 : 0));
}

function rgbaOf(slots) {
  const out = Buffer.alloc(AREA * 4);
  for (let i = 0; i < AREA; i += 1) {
    const [r, g, b, a] = PALETTE[slots[i]] ?? PALETTE[0];
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
}

function countSlots(slots) {
  const counts = [0, 0, 0];
  for (const v of slots) counts[v] += 1;
  return { paper: counts[0], black: counts[1], red: counts[2] };
}

/** 独立解码题目文档化的 2-bit 帧（与浏览器端 src/proof/frameData.ts 同口径）。 */
function unpack2bit(packed, count = AREA) {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = (packed[Math.floor(i / 4)] >> ((i % 4) * 2)) & 0b11;
  }
  return out;
}

function decodeBlackArtifact(buf) {
  if (buf[0] !== 1 || buf[1] !== 1) throw new Error('black.upd 头不是 [编码1][矩形1]');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const x = view.getUint16(2, true);
  const y = view.getUint16(4, true);
  const w = view.getUint16(6, true);
  const h = view.getUint16(8, true);
  if (x !== 0 || y !== 0 || w !== W || h !== H) throw new Error('black.upd 非整屏矩形');
  return unpack2bit(buf.subarray(10, 10 + Math.ceil((w * h) / 4)), w * h);
}

function decodeColorArtifact(buf) {
  if (buf[0] !== 0x45 || buf[1] !== 0x50) throw new Error('color.ep 缺少 EP 头');
  if (buf[2] !== 1) throw new Error('color.ep 编码非 1');
  return { editionCode: buf[3], panel: buf[4], slots: unpack2bit(buf.subarray(5, 5 + AREA / 4), AREA) };
}

const failures = [];
const checks = [];
function assert(cond, message, details) {
  checks.push({ ok: Boolean(cond), message, details: details ?? null });
  if (!cond) failures.push(`${message}${details ? ` :: ${JSON.stringify(details)}` : ''}`);
}

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE_URL, { signal: AbortSignal.timeout(1500) });
      if (res.ok || res.status === 404) return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`预览服务未在 ${BASE_URL} 就绪`);
}

/** 读取真实 #target 画布的 RGBA（验收脚本自身读回，不计入应用读回预算）。 */
async function readTargetCanvas(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById('target');
    if (!canvas) return { missing: true };
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const rgbPalette = [
      [247, 244, 231],
      [23, 29, 26],
      [164, 36, 46],
    ];
    const counts = [0, 0, 0];
    let offPalette = 0;
    const slots = new Uint8Array(canvas.width * canvas.height);
    for (let i = 0; i < canvas.width * canvas.height; i += 1) {
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      let slot = 0;
      for (let s = 0; s < 3; s += 1) {
        if (r === rgbPalette[s][0] && g === rgbPalette[s][1] && b === rgbPalette[s][2]) {
          slot = s;
          break;
        }
      }
      if (!(r === rgbPalette[slot][0] && g === rgbPalette[slot][1] && b === rgbPalette[slot][2])) {
        offPalette += 1;
      }
      slots[i] = slot;
      counts[slot] += 1;
    }
    let binary = '';
    const CHUNK = 16_384;
    for (let i = 0; i < data.length; i += CHUNK) {
      binary += String.fromCharCode(...data.subarray(i, Math.min(i + CHUNK, data.length)));
    }
    return {
      missing: false,
      width: canvas.width,
      height: canvas.height,
      rgbaB64: btoa(binary),
      counts: { paper: counts[0], black: counts[1], red: counts[2] },
      offPalette,
    };
  });
}

function compareRgba(canvasRead, expectedSlots) {
  const got = Buffer.from(canvasRead.rgbaB64, 'base64');
  const expected = rgbaOf(expectedSlots);
  let mismatchedBytes = 0;
  let firstIndex = -1;
  for (let i = 0; i < expected.length; i += 1) {
    if (got[i] !== expected[i]) {
      mismatchedBytes += 1;
      if (firstIndex < 0) firstIndex = i;
    }
  }
  return {
    ok: got.length === expected.length && mismatchedBytes === 0,
    mismatchedBytes,
    firstIndex,
    gotLength: got.length,
    expectedLength: expected.length,
  };
}

async function waitFrameComplete(page, key, timeoutMs = 12_000) {
  // 双信号：DOM 的 data-proof-* 门控状态 + 应用 __proofDesk 的完成键。
  // 后者在色槽画入画布之后才置 complete，避免任何「新键 + 旧完成态」竞态。
  await page.waitForFunction(
    (expectedKey) => {
      const main = document.querySelector('main');
      const desk = window.__proofDesk ? window.__proofDesk.snapshot() : null;
      return Boolean(
        main &&
          main.dataset.proofState === 'complete' &&
          main.dataset.proofKey === expectedKey &&
          desk &&
          desk.key === expectedKey &&
          desk.state === 'complete' &&
          desk.renderedKey === expectedKey,
      );
    },
    key,
    { timeout: timeoutMs },
  );
  // putImageData 在状态翻转前已完成；再等两个 rAF 确保合成与截图一致。
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function readControlState(page) {
  return page.evaluate(() => {
    const main = document.querySelector('main');
    const black = document.getElementById('black');
    const buttons = Array.from(document.querySelectorAll('.mode-btn')).map((el) => ({
      id: el.id,
      active: el.classList.contains('active'),
      ariaPressed: el.getAttribute('aria-pressed'),
      bg: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
    const budgetNote = document.getElementById('first-black-budget');
    return {
      main: main ? { ...main.dataset } : null,
      blackChecked: black ? black.checked : null,
      modeButtons: buttons,
      budgetNote: budgetNote
        ? {
            bytes: Number(budgetNote.dataset.bytes),
            limit: Number(budgetNote.dataset.limit),
            pass: budgetNote.dataset.pass,
            text: budgetNote.textContent?.trim() ?? '',
          }
        : null,
      desk: window.__proofDesk ? window.__proofDesk.snapshot() : null,
      frameRows: Array.from(document.querySelectorAll('#frame-log li')).map((el) => ({
        seq: Number(el.dataset.seq),
        key: el.dataset.key,
        mode: el.dataset.mode,
        edition: el.dataset.edition,
        position: Number(el.dataset.position),
        cached: el.dataset.cached === '1',
        bytes: Number(el.dataset.bytes),
        ms: Number(el.dataset.ms),
      })),
    };
  });
}

/** 五步协议；F0 的导航在 main() 中单独计时与计量。 */
const STEPS = [
  {
    id: 'F1',
    title: '白班接手：A 恢复三色',
    key: 'A-0-color',
    edition: 'A',
    panel: 0,
    mode: 'color',
    expected: () => rawSlice('A', 0),
    expectedCounts: countSlots(rawSlice('A', 0)),
    action: (page) => page.uncheck('#black'),
    expectNewFrame: { file: 'A-0.color.ep', bytes: 4613, cached: false },
    note: '取消「只查黑字」，按 A 版东厅原生色槽画回红墨；需新取三色帧 4613 B。',
  },
  {
    id: 'F2',
    title: '切 B 三色',
    key: 'B-0-color',
    edition: 'B',
    panel: 0,
    mode: 'color',
    expected: () => rawSlice('B', 0),
    expectedCounts: countSlots(rawSlice('B', 0)),
    action: (page) => page.selectOption('#edition', 'B'),
    expectNewFrame: { file: 'B-0.color.ep', bytes: 4613, cached: false },
    note: '版次 A→B，模式保持三色；取 B 版东厅原生三色帧 4613 B（红 440）。',
  },
  {
    id: 'F3',
    title: '切 B 黑字',
    key: 'B-0-black',
    edition: 'B',
    panel: 0,
    mode: 'black',
    expected: () => projectBlackOnly(rawSlice('B', 0)),
    expectedCounts: countSlots(projectBlackOnly(rawSlice('B', 0))),
    action: (page) => page.check('#black'),
    expectNewFrame: { file: 'B-0.black.upd', bytes: 4618, cached: false },
    note: '勾选「只查黑字」；B 版东厅仅保留原生黑墨 2178，440 个红位全部留纸白；取紧凑黑字帧 4618 B。',
  },
  {
    id: 'F4',
    title: '切 B 三色',
    key: 'B-0-color',
    edition: 'B',
    panel: 0,
    mode: 'color',
    expected: () => rawSlice('B', 0),
    expectedCounts: countSlots(rawSlice('B', 0)),
    action: (page) => page.uncheck('#black'),
    expectNewFrame: { file: 'B-0.color.ep', bytes: 4613, cached: true },
    note: '再次恢复 B 三色；F2 已缓存 B-0.color.ep，本次新增画面资料 0 B，仅本地重绘。',
  },
];

async function main() {
  mkdirSync(SHOT_DIR, { recursive: true });

  // —— 0) Node 侧独立校验随题生成的紧凑帧产物（不依赖浏览器）——
  const artifactChecks = [];
  for (const [edition, code] of [['A', 0], ['B', 1]]) {
    const native0 = rawSlice(edition, 0);
    const blackBuf = readFileSync(join(ROOT, 'public', 'panels', 'frames', `${edition}-0.black.upd`));
    const colorBuf = readFileSync(join(ROOT, 'public', 'panels', 'frames', `${edition}-0.color.ep`));
    const blackSlots = decodeBlackArtifact(blackBuf);
    const color = decodeColorArtifact(colorBuf);
    const expectBlack = projectBlackOnly(native0);
    artifactChecks.push({
      artifact: `${edition}-0.black.upd`,
      bytes: blackBuf.length,
      sizeUnder16KiB: blackBuf.length <= BUDGET_BYTES,
      decodesToCorrectBlackProjection: blackSlots.every((v, i) => v === expectBlack[i]),
      blackCounts: countSlots(blackSlots),
    });
    artifactChecks.push({
      artifact: `${edition}-0.color.ep`,
      bytes: colorBuf.length,
      headerEditionCode: color.editionCode,
      headerPanel: color.panel,
      decodesToNativeSlots: color.editionCode === code && color.panel === 0 && color.slots.every((v, i) => v === native0[i]),
      colorCounts: countSlots(color.slots),
    });
  }
  for (const check of artifactChecks) {
    if (check.artifact.endsWith('.black.upd')) {
      assert(check.sizeUnder16KiB, `产物 ${check.artifact} ${check.bytes} B <= 16 KiB`, check);
      assert(check.decodesToCorrectBlackProjection, `产物 ${check.artifact} 独立解码==正确黑字投影（红槽=0）`, check);
      assert(check.blackCounts.red === 0, `产物 ${check.artifact} 解码后红墨槽数量为 0`, check.blackCounts);
    } else {
      assert(check.decodesToNativeSlots, `产物 ${check.artifact} 独立解码==${check.artifact.startsWith('A') ? 'A' : 'B'}.raw[0] 原生色槽`, check);
    }
  }

  // —— 1) 启动/连接静态服务 ——
  let server = null;
  if (!process.env.BASE_URL) {
    const viteBin = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    server = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', PORT], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    let serverLog = '';
    server.stdout.on('data', (d) => {
      serverLog += d.toString();
    });
    server.stderr.on('data', (d) => {
      serverLog += d.toString();
    });
    await waitForServer();
    await new Promise((r) => setTimeout(r, 400));
    console.log(`[blackproof] preview server up at ${BASE_URL}`);
  } else {
    await waitForServer();
    console.log(`[blackproof] using external BASE_URL=${BASE_URL}`);
  }

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'],
  });
  // 全新上下文 = 空缓存（无 cookie / 磁盘缓存 / localStorage），与题面「空缓存 Chromium」一致。
  const context = await browser.newContext({
    viewport: { width: 800, height: 640 },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
  });
  const page = await context.newPage();

  // —— 网络计量：记录每个响应的 URL / 状态 / 实际响应体字节 ——
  const netEntries = [];
  page.on('response', (response) => {
    const url = response.url();
    const entry = {
      seq: netEntries.length + 1,
      url,
      pathname: (() => {
        try {
          return new URL(url).pathname;
        } catch {
          return url;
        }
      })(),
      status: response.status(),
      resourceType: response.request().resourceType(),
      contentLengthHeader: Number(response.headers()['content-length'] || 0),
      bodyBytes: null,
      bodySettled: false,
    };
    entry.bodyPromise = response
      .body()
      .then((buf) => {
        entry.bodyBytes = buf.length;
        entry.bodySettled = true;
      })
      .catch(() => {
        entry.bodyBytes = 0;
        entry.bodySettled = true;
      });
    netEntries.push(entry);
  });

  const stepReports = [];
  let f0Report = null;

  try {
    // ============ F0：冷开 A 版东厅黑字校样，计量首看预算 ============
    console.log('\n=== F0 冷开 A版·东厅·黑字校样（16 KiB 首看预算）===');
    const netMarkF0 = netEntries.length;
    const navStart = process.hrtime.bigint();
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // 等页面脚本安装验收钩子（main.tsx 在 React 渲染前安装 __proofDesk）。
    await page.waitForFunction(() => Boolean(window.__proofDesk), { timeout: 10_000 });
    await waitFrameComplete(page, 'A-0-black', 15_000);
    const navComplete = process.hrtime.bigint();
    const f0WallMs = Math.round(Number(navComplete - navStart) / 1e6 * 100) / 100;

    // 等所有 F0 窗口内响应体记账完成
    await Promise.all(netEntries.slice(netMarkF0).map((e) => e.bodyPromise));

    const timing = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((e) => ({
        name: e.name,
        transferSize: e.transferSize,
        encodedBodySize: e.encodedBodySize,
        decodedBodySize: e.decodedBodySize,
        durationMs: Math.round(e.duration * 100) / 100,
      })),
    );
    const panelTiming = timing.filter((e) => e.name.includes('/panels/'));
    const panelTransferBytes = panelTiming.reduce((s, e) => s + e.transferSize, 0);
    const panelEncodedBytes = panelTiming.reduce((s, e) => s + e.encodedBodySize, 0);

    const f0Net = netEntries.slice(netMarkF0);
    const f0Panel = f0Net.filter((e) => e.pathname.includes('/panels/'));
    const f0PanelBodyBytes = f0Panel.reduce((s, e) => s + (e.bodyBytes ?? 0), 0);
    const blackEntry = f0Panel.find((e) => e.pathname.endsWith('A-0.black.upd'));

    const f0Canvas = await readTargetCanvas(page);
    const f0Expected = projectBlackOnly(rawSlice('A', 0));
    const f0Compare = compareRgba(f0Canvas, f0Expected);
    const f0State = await readControlState(page);

    // —— F0 断言 ——
    assert(
      page.viewportSize()?.width === 800 && page.viewportSize()?.height === 640,
      '验收视口固定 800×640',
      page.viewportSize(),
    );
    assert(f0Panel.length === 1, `F0 导航到首黑完整仅产生 1 个 /panels/ 画面请求（实际 ${f0Panel.length}：${f0Panel.map((e) => e.pathname).join(', ')}）`, f0Panel.map((e) => e.pathname));
    assert(Boolean(blackEntry), 'F0 黑字首看请求的是紧凑帧 A-0.black.upd', f0Panel.map((e) => e.pathname));
    assert((blackEntry?.bodyBytes ?? 0) === 4618, `F0 A-0.black.upd 响应体 4618 B（实际 ${blackEntry?.bodyBytes}）`, blackEntry);
    assert((blackEntry?.bodyBytes ?? 0) <= BUDGET_BYTES, `F0 黑字帧响应体 ${blackEntry?.bodyBytes} B <= 16384 B`, { budget: BUDGET_BYTES });
    assert(panelTransferBytes <= BUDGET_BYTES, `F0 浏览器实际收到面板资料 transferSize 合计 ${panelTransferBytes} B <= 16384 B（含响应头）`, {
      panelTiming,
      panelTransferBytes,
    });
    assert(panelEncodedBytes <= BUDGET_BYTES, `F0 面板编码体合计 ${panelEncodedBytes} B <= 16384 B`, { panelEncodedBytes });
    assert(f0PanelBodyBytes <= BUDGET_BYTES, `F0 窗口内面板响应体合计 ${f0PanelBodyBytes} B <= 16384 B`, { f0PanelBodyBytes });
    assert(!f0Net.some((e) => e.pathname.endsWith('A.raw') || e.pathname.endsWith('B.raw')), 'F0 冷启动不整份拉取 A.raw/B.raw（55296 B）');
    assert(f0Canvas.ok !== false && !f0Canvas.missing, 'F0 #target 画布可读', f0Canvas);
    assert(f0Compare.ok, 'F0 真实 #target 画布 RGBA 与 A 东厅正确黑字投影逐字节一致', f0Compare);
    assert(f0Canvas.counts.black === 2145 && f0Canvas.counts.red === 0, `F0 画布真实色槽计数 黑=2145/红=0（实际 黑=${f0Canvas.counts.black} 红=${f0Canvas.counts.red}，纸白=${f0Canvas.counts.paper}）`, f0Canvas.counts);
    assert(f0Canvas.offPalette === 0, 'F0 画布全部像素落在三个确定性调色板色值上', { offPalette: f0Canvas.offPalette });
    assert(f0State.main?.proofKey === 'A-0-black' && f0State.main?.proofState === 'complete', 'F0 main data-proof-key/state = A-0-black/complete', f0State.main);
    assert(f0State.blackChecked === true, 'F0 #black 复选框为勾选（黑字模式）', { blackChecked: f0State.blackChecked });
    assert(f0State.modeButtons.find((b) => b.id === 'mode-black')?.active === true, 'F0 「黑字校样」分段按钮为激活态', f0State.modeButtons);
    assert(f0State.modeButtons.find((b) => b.id === 'mode-black')?.bg === 'rgb(23, 29, 26)', 'F0 激活按钮计算背景为墨色 #171D1A（无过渡中间态）', f0State.modeButtons);
    assert(f0State.budgetNote?.pass === 'true' && f0State.budgetNote.bytes === 4618, 'F0 页面内首黑预算台账 data-pass=true 且 bytes=4618', f0State.budgetNote);
    assert(f0State.desk?.state === 'complete' && f0State.desk?.renderedKey === 'A-0-black', 'F0 window.__proofDesk 报告 A-0-black 已完成', f0State.desk);
    const f0AppRow = f0State.frameRows.find((r) => r.key === 'A-0-black' && !r.cached);
    assert(Boolean(f0AppRow) && f0AppRow.bytes === 4618, 'F0 页面帧台账记录 A-0-black 实际收到 4618 B', f0State.frameRows);

    await page.screenshot({ path: join(SHOT_DIR, 'F0-A-black.png') });

    f0Report = {
      id: 'F0',
      title: 'F0 冷开 A版·东厅·黑字校样',
      key: 'A-0-black',
      wallMsFromNavigationToComplete: f0WallMs,
      appWaitMs: f0State.desk?.waitMs ?? null,
      budget: {
        limitBytes: BUDGET_BYTES,
        blackArtifact: 'panels/frames/A-0.black.upd',
        blackArtifactBodyBytes: blackEntry?.bodyBytes ?? null,
        blackArtifactContentLengthHeader: blackEntry?.contentLengthHeader ?? null,
        panelTransferSizeSum: panelTransferBytes,
        panelEncodedBodySum: panelEncodedBytes,
        panelResponseBodySum: f0PanelBodyBytes,
        panelRequestCount: f0Panel.length,
        pass:
          (blackEntry?.bodyBytes ?? Infinity) <= BUDGET_BYTES &&
          panelTransferBytes <= BUDGET_BYTES &&
          f0PanelBodyBytes <= BUDGET_BYTES,
      },
      canvas: { compare: f0Compare, counts: f0Canvas.counts, offPalette: f0Canvas.offPalette },
      controlState: {
        main: f0State.main,
        blackChecked: f0State.blackChecked,
        modeButtons: f0State.modeButtons,
        budgetNote: f0State.budgetNote,
        desk: f0State.desk,
      },
      panelResourceTiming: panelTiming,
      panelNetwork: f0Panel.map((e) => ({
        pathname: e.pathname,
        status: e.status,
        bodyBytes: e.bodyBytes,
        contentLengthHeader: e.contentLengthHeader,
      })),
      frameLedgerRows: f0State.frameRows,
    };
    stepReports.push(f0Report);
    console.log(
      `  F0 预算：黑字帧 ${blackEntry?.bodyBytes} B；transferSize 合计 ${panelTransferBytes} B；` +
        `导航→完整 ${f0WallMs} ms（应用记账 ${f0State.desk?.waitMs} ms）；画布计数 ${JSON.stringify(f0Canvas.counts)}；像素比对 ${f0Compare.ok ? '✓' : '✗'}`,
    );

    // ============ F1..F4：白班交接序列 ============
    for (const step of STEPS) {
      console.log(`\n=== ${step.id} ${step.title} ===`);
      console.log(`  语境：${step.note}`);
      const netMark = netEntries.length;
      const t0 = process.hrtime.bigint();
      await step.action(page);
      await waitFrameComplete(page, step.key, 12_000);
      const t1 = process.hrtime.bigint();
      const wallMs = Math.round(Number(t1 - t0) / 1e6 * 100) / 100;
      await Promise.all(netEntries.slice(netMark).map((e) => e.bodyPromise));

      const canvasRead = await readTargetCanvas(page);
      const expectedSlots = step.expected();
      const compare = compareRgba(canvasRead, expectedSlots);
      const state = await readControlState(page);

      const newNet = netEntries.slice(netMark).filter((e) => e.pathname.includes('/panels/'));
      const frameReq = newNet.find((e) => e.pathname.endsWith(`/${step.expectNewFrame.file}`));
      const ledgerRow = [...state.frameRows].reverse().find((r) => r.key === step.key);

      // —— 逐次色槽 / 版次 / 控件 / 资料核对 ——
      assert(
        state.main?.proofKey === step.key &&
          state.main?.proofState === 'complete' &&
          state.main?.proofEdition === step.edition &&
          Number(state.main?.proofPanel) === step.panel &&
          state.main?.proofMode === step.mode,
        `${step.id} main 数据契约 = ${step.key}（版次 ${step.edition}/展位 ${step.panel}/模式 ${step.mode}）`,
        state.main,
      );
      assert(
        canvasRead.width === W && canvasRead.height === H && !canvasRead.missing,
        `${step.id} #target 真实画布为 ${W}×${H}`,
        { width: canvasRead.width, height: canvasRead.height },
      );
      assert(compare.ok, `${step.id} 真实画布 RGBA 与独立计算的期望色槽逐字节一致`, compare);
      assert(
        canvasRead.counts.paper === step.expectedCounts.paper &&
          canvasRead.counts.black === step.expectedCounts.black &&
          canvasRead.counts.red === step.expectedCounts.red,
        `${step.id} 画布真实色槽计数 白${step.expectedCounts.paper}/黑${step.expectedCounts.black}/红${step.expectedCounts.red}（实际 白${canvasRead.counts.paper}/黑${canvasRead.counts.black}/红${canvasRead.counts.red}）`,
        { expected: step.expectedCounts, actual: canvasRead.counts },
      );
      assert(canvasRead.offPalette === 0, `${step.id} 画布像素全部属于确定性三色板`, { offPalette: canvasRead.offPalette });
      assert(state.blackChecked === (step.mode === 'black'), `${step.id} #black 勾选态=${step.mode === 'black'}`, { blackChecked: state.blackChecked });
      const activeBtn = state.modeButtons.find((b) => b.id === `mode-${step.mode}`);
      assert(activeBtn?.active === true && activeBtn?.ariaPressed === 'true', `${step.id} 「${step.mode === 'black' ? '黑字校样' : '三色恢复'}」按钮激活且 aria-pressed=true`, state.modeButtons);
      assert(activeBtn?.bg === 'rgb(23, 29, 26)', `${step.id} 激活按钮计算背景为墨色 #171D1A（切换后即为确定态）`, state.modeButtons);
      assert(state.desk?.renderedKey === step.key && state.desk?.state === 'complete', `${step.id} __proofDesk 完成键=${step.key}`, state.desk);

      if (step.expectNewFrame.cached) {
        assert(newNet.length === 0, `${step.id} 缓存命中：本次切换无新的 /panels/ 网络请求（实际 ${newNet.length}）`, newNet.map((e) => e.pathname));
        assert(ledgerRow?.cached === true && ledgerRow?.bytes === 0, `${step.id} 帧台账记录缓存命中、新增 0 B`, ledgerRow);
      } else {
        assert(newNet.length === 1, `${step.id} 本次切换恰好新增 1 个面板帧请求（实际 ${newNet.length}：${newNet.map((e) => e.pathname).join(',')}）`, newNet.map((e) => e.pathname));
        assert(Boolean(frameReq) && frameReq.status === 200, `${step.id} 新取 ${step.expectNewFrame.file} 且 HTTP 200`, frameReq);
        assert((frameReq?.bodyBytes ?? 0) === step.expectNewFrame.bytes, `${step.id} ${step.expectNewFrame.file} 实际收到 ${step.expectNewFrame.bytes} B（实际 ${frameReq?.bodyBytes}）`, frameReq);
        assert(
          ledgerRow && !ledgerRow.cached && ledgerRow.bytes === step.expectNewFrame.bytes,
          `${step.id} 页面帧台账记录 ${step.key} 新收 ${step.expectNewFrame.bytes} B`,
          ledgerRow,
        );
      }

      await page.screenshot({ path: join(SHOT_DIR, `${step.id}-${step.key.replace('-', '_')}.png`) });

      const report = {
        id: step.id,
        title: step.title,
        note: step.note,
        key: step.key,
        edition: step.edition,
        panel: step.panel,
        positionLabel: POSITION_LABELS[step.panel],
        mode: step.mode,
        wallMsActionToComplete: wallMs,
        appWaitMs: state.desk?.waitMs ?? null,
        canvas: { compare, counts: canvasRead.counts, offPalette: canvasRead.offPalette },
        expectedCounts: step.expectedCounts,
        controls: { main: state.main, blackChecked: state.blackChecked, modeButtons: state.modeButtons },
        desk: state.desk,
        newPanelRequests: newNet.map((e) => ({
          pathname: e.pathname,
          status: e.status,
          bodyBytes: e.bodyBytes,
          contentLengthHeader: e.contentLengthHeader,
        })),
        ledgerRow,
        frameLedgerAll: state.frameRows,
      };
      stepReports.push(report);
      console.log(
        `  结果：${step.key} 像素比对 ${compare.ok ? '✓' : '✗'} | 色槽 ${JSON.stringify(canvasRead.counts)} | ` +
          `等待 wall=${wallMs}ms app=${state.desk?.waitMs}ms | 新增资料 ${
            step.expectNewFrame.cached ? '0 B（缓存）' : `${frameReq?.bodyBytes ?? '?'} B`
          }`,
      );
    }

    // —— 全序列无整份 raw 请求（紧凑帧架构的全局保证）——
    const allRawRequests = netEntries.filter((e) => /\/panels\/[AB]\.raw$/.test(e.pathname));
    assert(allRawRequests.length === 0, 'F0–F4 全程浏览器未请求整份 A.raw/B.raw（核对流程未在本序列触发）', allRawRequests.map((e) => e.pathname));

    const browserVersion = browser.version();
    const ua = await page.evaluate(() => navigator.userAgent);

    const record = {
      task: '199-东厅黑字校样与三色恢复',
      generatedAt: new Date().toISOString(),
      environment: {
        node: process.version,
        playwright: '1.65.1',
        chromium: browserVersion,
        userAgent: ua,
        viewport: { width: 800, height: 640, deviceScaleFactor: 1 },
        cache: 'launch 新浏览器 + browser.newContext()，空缓存新会话',
        baseUrl: BASE_URL,
      },
      budget: f0Report.budget,
      allPassed: failures.length === 0,
      assertionCount: checks.length,
      checks,
      failures,
      artifactChecks,
      steps: stepReports,
      allNetwork: netEntries.map((e) => ({
        seq: e.seq,
        pathname: e.pathname,
        status: e.status,
        resourceType: e.resourceType,
        bodyBytes: e.bodyBytes,
      })),
    };

    writeFileSync(REPORT_PATH, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    writeFileSync(RECORD_PATH, renderMarkdownRecord(record), 'utf8');

    console.log(`\n[blackproof] 断言 ${checks.length} 项，失败 ${failures.length} 项`);
    console.log(`[blackproof] 报告：${REPORT_PATH}`);
    console.log(`[blackproof] 记录：${RECORD_PATH}`);
    if (failures.length) {
      console.error('[blackproof] FAILURES:\n - ' + failures.join('\n - '));
      process.exitCode = 1;
    } else {
      console.log('[blackproof] BLACK-FIRST BUDGET + FIVE FRAME COLOR-SLOT CHECKS ALL PASSED');
    }
  } finally {
    await context.close().catch(() => {});
    await browser.close();
    if (server) {
      server.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      try {
        process.kill(server.pid, 'SIGKILL');
      } catch {
        /* already exited */
      }
    }
  }
}

function renderMarkdownRecord(record) {
  const lines = [];
  lines.push('# 199 东厅黑字校样 · 三色恢复验收记录（自动生成）');
  lines.push('');
  lines.push(`- 生成时间：${record.generatedAt}`);
  lines.push(`- 环境：${record.environment.node} / Playwright ${record.environment.playwright} / ${record.environment.chromium}`);
  lines.push(`- 浏览器：800×640、deviceScaleFactor=1、${record.environment.cache}`);
  lines.push(`- 服务：${record.environment.baseUrl}`);
  lines.push(`- 结论：**${record.allPassed ? '全部达标' : '存在失败'}**（断言 ${record.assertionCount} 项，失败 ${record.failures.length} 项）`);
  lines.push('');
  lines.push('## 1. 首次黑字（F0）实际收到的画面资料与预算');
  lines.push('');
  const b = record.budget;
  lines.push('| 口径 | 字节数 | 上限 | 判定 |');
  lines.push('| --- | ---: | ---: | --- |');
  lines.push(`| 黑字帧响应体 \`panels/frames/A-0.black.upd\` | ${b.blackArtifactBodyBytes} | 16384 (16 KiB) | ${b.blackArtifactBodyBytes <= b.limitBytes ? '✅' : '❌'} |`);
  lines.push(`| PerformanceResourceTiming.transferSize 合计（含响应头） | ${b.panelTransferSizeSum} | 16384 | ${b.panelTransferSizeSum <= b.limitBytes ? '✅' : '❌'} |`);
  lines.push(`| 黑字完整前 /panels/ 响应体合计 | ${b.panelResponseBodySum} | 16384 | ${b.panelResponseBodySum <= b.limitBytes ? '✅' : '❌'} |`);
  lines.push(`| 黑字完整前面板请求数 | ${b.panelRequestCount}（仅 A-0.black.upd） | — | — |`);
  lines.push(`| 导航 → 首张黑字完整等待 | wall ${record.steps[0].wallMsFromNavigationToComplete} ms；应用记账 ${record.steps[0].appWaitMs} ms | — | — |`);
  lines.push('');
  lines.push(`F0 真实画布色槽计数：纸白 ${record.steps[0].canvas.counts.paper} / 黑墨 ${record.steps[0].canvas.counts.black} / 红墨 ${record.steps[0].canvas.counts.red}（红位全部留纸白；期望黑 2145、红 0）。`);
  lines.push('');
  lines.push('## 2. 白班交接序列：各次色槽、版次、新增资料与等待');
  lines.push('');
  lines.push('| 步 | 操作 | 帧键（版次·展位·模式） | 画布真实色槽 白/黑/红 | 像素逐字节 | 新增画面资料 | 脚本等待 wall(ms) | 应用记账(ms) |');
  lines.push('| --- | --- | --- | --- | --- | --- | ---: | ---: |');
  for (const s of record.steps) {
    const data = s.id === 'F0' ? null : s;
    if (s.id === 'F0') {
      lines.push(
        `| F0 | 冷开 A 东厅黑字 | ${s.key} | ${s.canvas.counts.paper}/${s.canvas.counts.black}/${s.canvas.counts.red} | ${s.canvas.compare.ok ? '✅' : '❌'} | A-0.black.upd ${b.blackArtifactBodyBytes} B | ${s.wallMsFromNavigationToComplete} | ${s.appWaitMs} |`,
      );
    } else {
      const net = s.newPanelRequests
        .map((r) => `${r.pathname.split('/').pop()} ${r.bodyBytes}B`)
        .join(' + ') || '缓存命中 0 B';
      lines.push(
        `| ${s.id} | ${s.title} | ${s.key} | ${s.canvas.counts.paper}/${s.canvas.counts.black}/${s.canvas.counts.red} | ${s.canvas.compare.ok ? '✅' : '❌'} | ${net} | ${s.wallMsActionToComplete} | ${s.appWaitMs} |`,
      );
    }
  }
  lines.push('');
  lines.push('## 3. 数据口径');
  lines.push('');
  lines.push('- 期望色槽由验收脚本直接解析 `public/panels/A.raw`、`B.raw` 对应 18432 字节切片独立计算；黑字期望为 `slot===1?1:0`（红槽 2 → 纸白 0）。');
  lines.push('- 紧凑帧由 `scripts/build-proof-frames.mjs` 按附件文档化格式生成：黑字帧为编码 1 局部更新包（2+8+4608=4618 B），三色帧为编码 1 `.ep`（5+4608=4613 B）；浏览器解码后在真实 `#target` 画布用 `getImageData` 读回并与期望 RGBA 逐字节比对。');
  lines.push('- 每次切换都同时等待 `main[data-proof-state="complete"][data-proof-key]` 与 `window.__proofDesk.snapshot()` 的 `state=complete/renderedKey=键`（色槽已画入真实画布），再经双 rAF 读画布；等待时间分别取脚本动作→完整的墙钟与应用帧台账（effect 发起到 putImageData）。');
  lines.push('- 本记录与 `blackproof-report.json`（含全部断言明细 `checks`、网络台账）均由 `scripts/acceptance.mjs` 真实运行生成；任一断言失败时脚本退出码为 1 并在控制台列出 `failures`。');
  lines.push('');
  return lines.join('\n');
}

main().catch((err) => {
  console.error('[blackproof] 运行异常：', err);
  process.exit(2);
});
