# 电子纸展牌 · 东厅黑字校样与三色恢复（React + TypeScript + Vite）

馆员夜班先核黑字：红墨提示的位置必须留成纸白，旧校样却把红墨也画成黑，
白班切回三色时无法分辨哪些是正式黑字。本工程（迭代 **199**，版本 1.2.0）
修订了**东厅黑字校样**与**三色恢复**，并把「冷开 A 版东厅黑字首看」的实际
画面资料压到 **16 KiB 预算以内**；同时完整保留上一轮交付的设备回读装向对齐、
色槽级签认门禁与画布读回预算流程（回归验收 120 项断言全过）。

合成展牌为 **192×96** 原生像素，色槽值即三色：
**纸白 `0 = #F7F4E7 (247,244,231)`、黑墨 `1 = #171D1A (23,29,26)`、
红墨 `2 = #A4242E (164,36,46)`**。`public/panels/A.raw`、`B.raw` 各 55 296 字节
= 3 个 18 432 字节切片，顺序 `0=东厅、1=弧廊、2=北门`，每像素一字节色号。

## 1. 本题缺陷与修订

| 环节 | 随题基线（`fixture.zip` 的 CASE=1 黑字校样） | 本修订（v1.2.0） |
| --- | --- | --- |
| 黑字投影 | `pixels.map(c => c===0 ? 0 : 1)`：**红槽 2 被映射成黑槽 1**，红提示位置被画黑 | `projectBlackOnly`：`slot === 1 ? 1 : 0`，**只保留当前版原有黑墨；红槽 2 与纸白 0 一律落纸白** |
| 首看资料 | 冷开即整份拉取 `panels/A.raw` = **55 296 B**（单切片也有 18 432 B，均超 16 KiB） | 黑字模式只取紧凑黑字帧 `panels/frames/<E>-<p>.black.upd` = **4 618 B**（文档化更新包，2-bit 打包的正确黑字投影） |
| 三色恢复 | 取消勾选后复用已下载的整份 raw，红墨靠客户端映射还原 | 三色模式按该版**原生色槽帧** `<E>-<p>.color.ep`（**4 613 B**，文档化 `.ep` 编码 1）画回红墨；按键缓存，重复切回零新增 |
| 完成判定 | `main[data-ready]` 单信号，切换首渲染存在「新键 + 旧 complete」一帧竞态 | 帧状态与请求键绑定并门控；`main[data-proof-state]` 与 `window.__proofDesk` 双信号，色槽 `putImageData` 后才置 complete |
| 计量记录 | 无 | `#frame-log` / `#first-black-budget` / `window.__proofDesk` + 验收报告与 Markdown 记录，逐次字节与等待可审计 |

**基线缺陷已在本容器用附件原样复现**（解包至 `/tmp/fixture-inspect`，
`npm ci && npm run build` 通过，其 `.env` 为 `VITE_PANEL_CASE=1`）：
800×640 全新 Chromium 打开其黑字校样，`#screen` 真实画布色槽计数为
`纸白 15989 / 黑墨 2443 / 红墨 0`——恰为 A 东厅原生 `黑 2145 + 红 298`，
298 个红位全部被画黑；黑字完整前唯一面板请求是 `/panels/A.raw`，响应体
**55 296 B**。取消「只查黑字」后才得到正确三色 `15989 / 2145 / 298`。

本修订对应 A 东厅黑字首看的真实画布计数为
`纸白 16287 / 黑墨 2145 / 红墨 0`（15 989 原生纸白 + 298 红位留纸白），
黑墨像素数与原生黑槽完全一致。

### 紧凑帧格式（与附件 README 第 9、11 节及 `src/codec.ts` 同口径）

由 `scripts/build-proof-frames.mjs` 从权威 raw 确定性生成到
`public/panels/frames/`（6 个展位×2 类帧 + `manifest.json`）：

- `<E>-<p>.black.upd`（4 618 B）：局部更新包
  `[编码=1][矩形数=1][x=0 u16LE][y=0][w=192][h=96]` + 4 608 字节
  2-bit 打包像素（每字节 4 个两位色号、先写低位），内容为正确黑字投影。
- `<E>-<p>.color.ep`（4 613 B）：成品帧
  `[0x45 'E'][0x50 'P'][编码=1][版次 0=A/1=B][展位]` + 4 608 字节
  2-bit 打包的**原生三色槽**。

浏览器端 `src/proof/frameData.ts` 无损解码；验收脚本另有独立 Node 解码器，
并在真实 Chromium 画布上 `getImageData` 后与 raw 独立计算的期望 RGBA
逐字节比对。

## 2. 16 KiB 黑字首看预算与白班交接实测

验收脚本 `scripts/acceptance.mjs` 以 Playwright 1.65.1 启动缓存中的
Chromium（实测 `159.0.8154.6`），视口固定 **800×640、deviceScaleFactor=1**，
每次运行 launch 新浏览器并 `newContext()`（**空缓存新会话**）。
下表为最终一次 `npm run verify`（退出码 0，**79 项断言 0 失败**）的真实记录
（机器可读明细见 `scripts/blackproof-report.json`，人读记录见
`scripts/blackproof-record.md`，截图见 `scripts/shots-black/F0..F4.png`）：

**F0 冷开 A 版·东厅·黑字校样（默认入口即 `A/0/black`）**

| 计量口径 | 实测 | 上限 | 结论 |
| --- | ---: | ---: | --- |
| 黑字帧响应体 `A-0.black.upd`（Playwright `response.body`，解码后画面资料） | **4 618 B（4.51 KiB）** | 16 384 B | ✅ 余量 11 766 B |
| 黑字完整前 `/panels/` 响应体合计 | 4 618 B（仅 1 个面板请求） | 16 384 B | ✅ |
| `PerformanceResourceTiming.transferSize` 合计（vite preview 对帧做了压缩：体 162 B + 响应头） | 462 B | 16 384 B | ✅ |
| 全程是否请求整份 `A.raw/B.raw` | 否（0 次） | — | ✅ |
| 导航 → 首张黑字完整等待 | 墙钟 155.71 ms；应用帧台账 21.0 ms | — | — |
| 真实 `#target` 色槽 白/黑/红 | 16 287 / **2 145** / **0** | 期望 16 287/2 145/0 | ✅ RGBA 逐字节一致 |

> 预算口径说明：16 KiB 约束的是「画面资料」（校样帧像素数据），不含
> React/Vite 应用代码（JS/CSS，任何 React 方案都远超 16 KiB）。
> Docker 的 nginx 配置未对这些帧开启压缩，线上传输即约 4 618 B + 响应头，
> 仍显著低于 16 KiB；preview 的压缩只会更小。

**白班交接序列（每次等待画面完整后再读画布）**

| 步 | 操作（真实控件事件） | 帧键 | 真实画布色槽 白/黑/红 | 像素比对 | 本步新增画面资料 | 等待 wall / 应用记账 ms |
| --- | --- | --- | --- | --- | --- | ---: |
| F1 | 取消 `#black`：**A 恢复三色** | `A-0-color` | 15 989 / 2 145 / **298** | ✅ | `A-0.color.ep` **4 613 B** | 125.74 / 31.6 |
| F2 | `#edition` 切 **B**（三色保持） | `B-0-color` | 15 814 / 2 178 / **440** | ✅ | `B-0.color.ep` **4 613 B** | 60.12 / 17.6 |
| F3 | 勾选 `#black`：**B 黑字** | `B-0-black` | 16 254 / **2 178** / **0** | ✅ | `B-0.black.upd` **4 618 B** | 94.55 / 18.5 |
| F4 | 取消 `#black`：**B 三色** | `B-0-color` | 15 814 / 2 178 / **440** | ✅ | 缓存命中 **0 B**（F2 已取） | 60.62 / 0.7 |

每步还断言：`<main>` 的 `data-proof-key/state/edition/panel/mode` 与版次一致、
`#black` 勾选态、`#mode-black/#mode-color` 激活类与计算背景色
（激活为墨色 `rgb(23,29,26)`，无过渡中间态）、`window.__proofDesk` 完成键、
`#frame-log` 台账行字节/缓存标记、本步新增网络请求的文件与字节数。
修复一帧竞态后，`scripts/acceptance.mjs` 曾**连续 3 次独立运行均为 79 项全过**。

## 3. 目录结构

```
.
├── Dockerfile                 # 多阶段：node:22-alpine 内生成帧+构建 -> nginx:alpine 托管 dist
├── docker-compose.yml         # 一键启动（宿主机 8080 -> 容器 80，镜像 tag 1.2.0）
├── docker/nginx.conf          # SPA 回退 + /panels/（含 frames/）静态托管
├── index.html
├── vite.config.ts             # base './'，dev 5173 / preview 4173，host 127.0.0.1
├── tsconfig.json              # strict + noUnusedLocals/Parameters
├── public/panels/
│   ├── A.raw B.raw            # 权威三色数据（各 3 切片）
│   ├── history-*.raw          # 随题历史帧（本流程不使用）
│   └── frames/                # 由生成器产出的 12 个紧凑帧 + manifest.json
├── scripts/
│   ├── build-proof-frames.mjs # 从 raw 生成 black.upd / color.ep（npm run build:frames）
│   ├── acceptance.mjs         # ★ 本题 199 验收：800×640 空缓存 Chromium 五帧+预算（79 断言）
│   ├── acceptance-readback.mjs# 上一轮六步回读/签认回归（120 断言，自起 preview）
│   ├── blackproof-report.json # 本题验收机器可读报告（运行产物）
│   ├── blackproof-record.md   # 本题验收人读记录（字节/等待/色槽表，运行产物）
│   ├── acceptance-readback-report.json
│   ├── shots-black/           # F0..F4 截图（运行产物）
│   └── shots-readback/        # S1..S6 + 重开截图（运行产物）
└── src/
    ├── main.tsx               # 入口；安装 __proofReadback 与 __proofDesk 钩子
    ├── App.tsx                # 模式/版次/展位状态、帧加载绘制、核对/签认流程、控件契约
    ├── styles.css
    ├── components/SidePanels.tsx  # 签认记录 / 读回预算与轨迹 / 帧资料台账
    └── proof/
        ├── imaging.ts         # 192×96、调色板、drawSlots、RGBA→色槽解码
        ├── frameData.ts       # 2-bit 解包、正确黑字投影、upd/ep 解码、带计量缓存加载
        ├── proofDesk.ts       # 帧生命周期总线 + window.__proofDesk（whenFrame/snapshot）
        ├── panels.ts          # 设备目录；loadPanelSlice 改走紧凑三色帧
        ├── orientation.ts     # 180° 旋转与「实际装向→目标坐标」对齐
        ├── diff.ts            # 差异图色槽与准确红/黑计数
        ├── check.ts           # 位置+色槽硬门禁与结论文案
        ├── readbackMeter.ts   # 画布 getImageData 读回记账 + 130000 像素预算
        ├── records.ts         # localStorage["verified-panels"] 签认记录
        └── activity.ts        # 操作轨迹类型
```

## 4. 控件与自动化契约

- 直达入口（默认即本题入口）：`http://<host>/?edition=A&panel=0&mode=black`；
  兼容基线书签 `?edition=B&panel=2` 与 `?black=0`（=三色）。页面内切换会
  `replaceState` 同步查询串，不刷新。
- 既有 id 全部保留：`#edition`（A/B）、`#panel`（0 东厅/1 弧廊/2 北门）、
  `#device`、`#invert`、`#target`（目标校样真实画布）、`#device-view`、
  `#difference`、`#inspect`、`#sign`、`#status`（`data-key/data-affected/
  data-red/data-black/data-position-match/data-pass`）、`#records`、
  `#sign-records`、`#readback-meter`、`#readback-log`、`#activity-log`、
  `main[data-ready]`。
- 本题新增：
  - 模式分段按钮 `#mode-black` / `#mode-color`（`aria-pressed`、`.active`）；
  - 基线 CASE=1 契约复选框 `#black`（勾选=黑字校样，取消=三色恢复），与分段按钮双向同步；
  - `<main>` 上 `data-proof-key`（如 `A-0-black`）、`data-proof-state`
    （`loading/complete/error`，键不匹配时门控为 loading）、
    `data-proof-edition/data-proof-panel/data-proof-mode`；
  - 主校样画布 `#target`；另有隐藏的同像素兼容别名画布 `#screen`
    （对齐 fixture CASE=1 的画布 id，内容与 `#target` 每次同绘）；
  - `#frame-log`（每行 `data-key/data-mode/data-cached/data-bytes/data-ms`）、
    `#frame-meter`、`#first-black-budget`（`data-bytes/data-limit/data-pass`）；
  - `window.__proofDesk.snapshot()` 与 `window.__proofDesk.whenFrame(key?)`；
    既有 `window.__proofReadback.snapshot()` 不变。

## 5. 本地开发、构建与验证（Node 22）

运行时已预装 Node `v22.14.0` / npm `10.9.2`（`/opt/node-22/bin`），
npm 源已配置为 `https://registry.npmmirror.com`；验收用 Chromium 为
Playwright 1.65.1 缓存（`~/.cache/ms-playwright/chromium-1255`，本容器实测可用）。

```bash
# 1. 安装依赖（跳过 Playwright 浏览器下载，使用环境已缓存的 Chromium）
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --registry=https://registry.npmmirror.com

# 2.（可选）从 public/panels/*.raw 重新生成紧凑帧；仓库已附带生成产物
npm run build:frames

# 3. 严格类型检查 + 生产构建（产物 dist/，base './' 可子路径托管）
npm run build

# 4. 本地开发（http://127.0.0.1:5173，热更新）
npm run dev

# 5. 托管 dist 的静态预览（http://127.0.0.1:4173）
npm run preview

# 6. ★ 本题一键验证：生成帧 -> 构建 -> 自起 preview -> 800×640 五帧+预算验收
npm run verify

# 或先启动任意静态服务，再对其跑验收（脚本不自启服务）
npm run preview &
BASE_URL=http://127.0.0.1:4173 npm run acceptance

# 7. 上一轮六步回读/签认回归（同样自起 preview，120 项断言）
npm run acceptance:readback
```

验收脚本退出码：全部断言通过为 0，有失败为 1，脚本异常为 2。
运行 `npm run acceptance` 后查看 `scripts/blackproof-record.md` 与
`scripts/blackproof-report.json`；截图在 `scripts/shots-black/`。

### 本次会话实际执行过的验证（均在本容器内）

- `npm ci`（工作区 70 包）与按 Docker 同参数的 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci` 均成功；
- `node scripts/build-proof-frames.mjs` 生成 6 组帧；独立解码器对 6 个版次×展位
  全部往返一致（黑字帧红槽计数均为 0，A-0 黑 2145；A-0 三色红 298、B-0 红 440）；
- `tsc --noEmit` 严格模式 0 错误；`npm run build` 成功，`dist/panels/frames/` 含 12 帧；
- `node scripts/acceptance.mjs`：修复脚本自身两处问题与应用一帧竞态后，
  连续 3 次运行 **79/79 通过**；最终 `npm run verify` **79/79 通过**（结果见上表）；
- `npm run acceptance:readback`：**120/120 通过**，六步三画布逐字节比对、
  签认持久化、读回累计 110 592 ≤ 130 000 预算全部成立；
- 附件 `/task-input/fixture.zip` 已解包到独立目录 `/tmp/fixture-inspect` 并
  `npm ci && npm run build` 成功，其 CASE=1 应用经 Chromium 复现了上述旧缺陷与 55 296 B 首看流量。

## 6. Docker 一键启动

```bash
docker compose up --build        # 构建并启动，访问 http://127.0.0.1:8080
PORT=9000 docker compose up --build   # 自定义宿主机端口
# 或
docker build -t e-paper-proof-desk:1.2.0 .
docker run --rm -p 8080:80 e-paper-proof-desk:1.2.0
```

镜像为多阶段构建：`node:22-alpine` 内 `npm ci` 后执行
`npm run build:frames && npm run build`（在镜像内由权威 raw 重新生成帧），
最终用 `nginx:alpine` 托管 `dist/`，`docker/nginx.conf` 以
`location /panels/` 托管 raw 与 `frames/` 帧并带 `try_files` 与缓存头，
带健康检查。纯前端应用，不依赖 PostgreSQL/Redis，数据仅在浏览器 localStorage。

> 诚实说明：本沙箱未安装/未运行 Docker 守护进程（`docker` CLI 亦不存在），
> 因此镜像未在本会话实际 `docker build`；Dockerfile/compose 按题目运行时约定
> 编写并随本次帧生成步骤更新，其构建等价链路（`npm ci`、`build:frames`、
> `tsc`、`vite build`、preview + Chromium 验收）已在容器内真实跑通。

## 7. 测试账号

**本应用无登录/账号体系，不需要测试账号。** 黑字/三色切换、核对与签认均在
浏览器本地完成；签认记录保存在当前浏览器 `localStorage["verified-panels"]`，
可用页面「清空记录」按钮或清理站点数据复位。验收使用 Playwright 全新上下文，
每次都是空缓存、无历史记录。

## 8. 既有现场回读核对流程（保留并回归通过）

页面下半部保留上一轮能力：选择版次/展位/设备来源（`east-old→A[0]`、
`east-new→B[0]`、`north-old→A[2]`、`north-new→B[2]`）与装向；点击
「核对回读」时按需载入设备三色帧，对真实 `#device-view` 画布做一次
`getImageData`（192×96=18 432 像素，经 `readbackMeter` 记账，硬预算 130 000），
倒装按 180° 对齐到目标原生坐标后逐槽比较，差异图统一在目标坐标着色
（涉红用红、其余用黑，给出准确 total/red/black）。签认硬门禁为
**来源位置一致 AND 对齐后 192×96 色槽逐像素一致**，不满足时 `#sign` 禁用且
处理函数内二次校验。`scripts/acceptance-readback.mjs` 的六步结果与
`scripts/acceptance-readback-report.json` 同基线口径：

| 步骤 | 场景 | 差异(红/黑) | 门禁/签认 |
| --- | --- | --- | --- |
| S1 | B 东厅 × east-old 正装 | 241 (208/33) | 存在差异，禁签 |
| S2 | 同设备倒装 | 241 (208/33)，差异图同 S1 | 存在差异，禁签 |
| S3 | east-new 倒装 | 0 (0/0) | 可签 → `B-0/east-new` |
| S4 | B 北门 × east-new 正装 | 600 (195/405) | 位置不符，禁签 |
| S5 | north-old 倒装 | 162 (129/33) | 存在差异，禁签 |
| S6 | north-new 正装 | 0 (0/0) | 可签 → `B-2/north-new` |

重开后 `#records` 精确为 `B-0/east-new · B-2/north-new`，localStorage 恰好 2 条；
六次核对应用侧累计读回 110 592 ≤ 130 000。注意该回归脚本会先取消 `#black`
进入三色模式，以原生三色目标比对。
