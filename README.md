# 电子纸展牌 · 现场回读校样（React + TypeScript + Vite）

馆员在布展现场核对电子纸屏是否真的刷成 B 版。目标校样与设备回读均为 **192×96** 的三色合成色槽：
**纸白 `0 = #F7F4E7`、黑墨 `1 = #171D1A`、红墨 `2 = #A4242E`**。

本工程是对随题基线（`fixture.zip` 中 `e-paper-proof-desk`）的修订版，修复了三个会导致误签的核心缺陷：

| 基线缺陷 | 后果 | 本修订 |
| --- | --- | --- |
| 倒装回读直接与目标原生坐标逐槽比较（`main.tsx` 中 `current[i]` 对 `input[i]`） | 倒装但内容正确的东厅新牌被判「整块有差异」 | 「设备回读」画布**保留实际装向**显示；核对时把从真实画布读回的色槽按 180°（行列均反向）对齐到目标校样原生坐标后再比较 |
| 签认只看 `session` 是否存在，`Sign` 按钮在任何核对后都可点；位置不符仅提示但不门禁 | 东厅未刷新的旧回读、来自邻近另一块牌的回读也能被收下（「用到货标签判断可签」） | 签认门禁 = **来源位置与所选展位一致** AND **对齐后 192×96 色槽逐像素一致**；任一不满足时「签认」按钮禁用，且结论带 `data-pass="false"` |
| 差异图沿用未对齐数据，且没有准确计数与读回预算 | 差异位置/颜色随装向错乱，无法审计 | 差异图统一在目标坐标生成：未变处纸白；差异中任一侧涉及红墨用红墨，其余用黑墨；给出准确 `total/red/black`；所有核对画布读回经 `readbackMeter` 记账并设 130000 原生像素硬预算 |

签认记录沿用基线 localStorage 键 **`verified-panels`**，在基线 `{ key, device }` 之上扩展位置、装向、差异计数与时间戳；同一目标位置 upsert，重开页面仍可查到两条签认。

## 目录结构

```
.
├── Dockerfile                 # 多阶段构建：node:22 构建 -> nginx:alpine 托管 dist
├── docker-compose.yml         # 一键启动（宿主机 8080 -> 容器 80）
├── docker/nginx.conf          # 静态资源与 panels/*.raw 托管
├── index.html
├── vite.config.ts             # base './'，可静态托管到任意路径
├── tsconfig.json
├── public/panels/             # 随题合成数据 A.raw / B.raw（各 3 切片）+ history-*.raw
├── scripts/
│   ├── acceptance.mjs         # 800×640 Chromium 六步验收（Playwright）
│   ├── acceptance-report.json # 最近一次验收的机器可读报告（运行产物）
│   └── shots/                 # 六步 + 重开截图（运行产物）
└── src/
    ├── main.tsx               # 入口，安装 window.__proofReadback 预算钩子
    ├── App.tsx                # 页面状态、核对/签认流程、控件契约（保留基线 id）
    ├── styles.css
    ├── components/SidePanels.tsx
    └── proof/
        ├── imaging.ts         # 192×96 常量、调色板、色槽画画布 / RGBA 解码
        ├── panels.ts          # 版次/展位/设备目录、raw 切片加载与缓存
        ├── orientation.ts     # 180° 旋转与「实际装向 -> 目标坐标」对齐
        ├── diff.ts            # 差异图色槽与准确计数（红墨规则）
        ├── check.ts           # 门禁判定与结论文案
        ├── readbackMeter.ts   # 实际画布 getImageData 读回记账 + 130000 预算
        ├── records.ts         # localStorage 签认记录
        └── activity.ts       # 操作轨迹类型
```

页面保留了基线的全部自动化契约 id：`#edition`、`#panel`、`#device`、`#invert`、
`#target`、`#device-view`、`#difference`、`#inspect`、`#sign`、`#status`（含
`data-key/data-affected/data-red/data-black/data-position-match/data-pass`）、`#records`、
以及 `main[data-ready]`。新增 `#readback-meter`（`data-total/data-budget/data-reads`）、
`#readback-log`、`#activity-log`、`#sign-records`，并暴露 `window.__proofReadback.snapshot()`。

## 本地开发与构建（Node 22）

运行时已预装 Node 22.14.0 / npm 10.9.2（`/opt/node-22/bin`）。依赖源已配置为
`https://registry.npmmirror.com`，如手工安装可显式指定：

```bash
# 1. 安装依赖（Playwright 的浏览器下载可跳过：验收使用环境中已缓存的 Chromium）
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --registry=https://registry.npmmirror.com

# 2. 本地开发（http://127.0.0.1:5173 ，热更新）
npm run dev

# 3. 严格类型检查 + 生产构建，产物在 dist/（相对路径 base ./）
npm run build

# 4. 本地静态发布版预览（http://127.0.0.1:4173 ）
npm run preview
```

也可以直接把 `dist/` 交给任意静态服务器 / 对象存储 / nginx；`panels/*.raw` 必须与
`index.html` 保持同级的 `panels/` 相对目录。

## Docker 一键启动（交付的静态发布版）

```bash
docker compose up --build        # 构建并启动，访问 http://127.0.0.1:8080
# 自定义宿主机端口：PORT=9000 docker compose up --build
```

或不用 Compose：

```bash
docker build -t e-paper-proof-desk:1.1.0 .
docker run --rm -p 8080:80 e-paper-proof-desk:1.1.0
# 打开 http://127.0.0.1:8080
```

镜像为多阶段构建：`node:22-alpine` 内 `npm ci && npm run build`，最终仅用
`nginx:alpine` 托管 `dist/`，并带健康检查。容器内不依赖 PostgreSQL/Redis
（本项目为纯前端，数据仅存浏览器 localStorage）。

## 测试账号

**本应用无登录/账号体系，不需要测试账号。** 所有核对与签认均在浏览器本地完成；
签认记录保存在当前浏览器的 `localStorage["verified-panels"]`，可用页面上的
「清空记录」按钮或浏览器站点数据清理复位。

## 本题验证方式（800×640 Chromium 六步脚本）

验收脚本 `scripts/acceptance.mjs` 使用 Playwright 启动 Chromium，视口固定
**800×640、deviceScaleFactor=1**，严格按题面操作六次核对，并在每一步：

1. 设置版次/展位/设备/装向，等待 `main[data-ready]`；
2. 点击 `#inspect`，等待 `#status` 的 `data-key` 与 `data-affected`；
3. 用 `getImageData` 读回 `#target`、`#device-view`、`#difference` 三块**真实画布**，
   与脚本直接解析 `public/panels/A.raw| B.raw` 独立计算的期望 RGBA **逐字节比对**；
4. 断言状态文案、红/黑计数、`data-pass`、`#sign` 禁用态；
5. 记录应用读回预算账（`window.__proofReadback`）与点击期间全局 `getImageData` 调用；
6. S3/S6 后点击签认并校验 localStorage；最后刷新页面校验两条签认仍在。

运行：

```bash
# 一键：构建 -> 自动起 vite preview(127.0.0.1:4173) -> 跑六步验收 -> 关闭服务
npm run verify

# 或先启动任一静态服务，再对其跑验收（脚本不再自启服务）
npm run preview &
BASE_URL=http://127.0.0.1:4173 npm run acceptance
```

依赖的 Chromium 为 Playwright 1.65.1 对应缓存（本机已存在
`~/.cache/ms-playwright/chromium-1255`）；若在干净环境运行，先执行
`npx playwright install chromium`。运行产物：`scripts/acceptance-report.json`
（120 项断言明细）与 `scripts/shots/S1..S6.png`、`R-reopened.png`。

### 实际执行结果（本容器内已真实运行）

环境：Node v22.14.0、Playwright 1.65.1 + 缓存 Chromium 1255、`npm run build` 通过
（`tsc --noEmit` 严格模式无错误，Vite 产出 `dist/`，含 13 个 `.raw`）。
执行 `node scripts/acceptance.mjs`（自起 preview）结果：**断言 120 项，失败 0 项，
`ALL SIX CHECKS + PERSISTENCE + BUDGET PASSED`**。六步期望值（由原始色槽独立计算，
并与三画布实际像素逐字节一致）：

| 步骤 | 操作（800×640） | 目标 / 实际回读画布 | 差异像素（红/黑） | 位置门禁 | 结论与签认 | 本次读回累计 |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | B 版·东厅；east-old 东厅未更新；正装 | B[0] vs A[0] 正装 | **241（208/33）** | 相符(0=0) | 存在差异，签认禁用 | 18 432 |
| S2 | 同一 east-old 切换**倒装** | B[0] vs A[0] 显示为 180°；对齐后=A[0] | **241（208/33）**，差异图与 S1 相同 | 相符 | 存在差异，签认禁用 | 36 864 |
| S3 | 更换设备为 east-new 东厅已更新；**倒装** | B[0] vs 显示 `rot180(B[0])`；对齐后逐槽相同 | **0（0/0）**，差异图全纸白 | 相符 | **可以签认 → 记录 `B-0/east-new`（倒装）** | 55 296 |
| S4 | 切到 B 版·**北门(2)**；选 east-new 东厅已更新；正装 | B[2]（北门“46/红4”）vs B[0]（东厅“26/红2”） | **600（195/405）** | **不符(选2 vs 来源0)** | **回读位置不符**，签认禁用 | 73 728 |
| S5 | north-old 北门未更新；**倒装** | B[2] vs `rot180(A[2])`；对齐后=A[2] | **162（129/33）** | 相符(2=2) | 存在差异，签认禁用 | 92 160 |
| S6 | 更换为 north-new 北门已更新；正装 | B[2] vs B[2] 正装 | **0（0/0）**，差异图全纸白 | 相符 | **可以签认 → 记录 `B-2/north-new`（正装）** | **110 592** |

重开（reload）后：`#records` 文本精确为
`B-0/east-new · B-2/north-new`；localStorage 恰好 2 条，明细属性
`(B-0, position=0, east-new, inverted=1, 倒装)` 与
`(B-2, position=2, north-new, inverted=0, 正装)` 全部断言通过；重开后读回计量会话归零。

**读回预算**：六次核对中应用仅在点击「核对回读」时对 `#device-view` 各做一次整画布
`getImageData(0,0,192,96)`，每次 18 432 原生像素，累计 **110 592 ≤ 130 000**
（剩余 19 408；覆盖与重复均按实际调用累计）。验收脚本另用 init script 包裹
`getImageData` 核对：每次点击核对期间全局仅发生 1 次、对象为 `#device-view`、
像素量 18 432；验收脚本自身的三画布比对读取发生在记账之后，不计入应用预算。
切换同一设备装向（S1→S2 的 east-old、S3→S4 的 east-new）与更换设备
（S2→S3、S4→S5、S5→S6）各自对应的读回身份与累计值均记录在
`scripts/acceptance-report.json` 的 `readbackEvents` 与各步 `readback` 字段，
页面 `#activity-log` / `#readback-log` 也有同名轨迹。

> 说明：本沙箱未安装 docker/podman 守护进程，因此 Docker 镜像未在本次会话实际构建；
> 容器配置按题目运行时约定编写，静态产物已由 `npm run build` 与 preview + Chromium 验收实证。

## 数据与判定口径

- `panels/A.raw`、`panels/B.raw` 各 55 296 字节 = 3 × 192×96 色槽，切片顺序
  `0=东厅、1=弧廊（仅供查看目标）、2=北门`；色槽值即上述 0/1/2。
- `history-*.raw` 为随题附带的历史单帧数据，本核对流程不使用。
- 设备来源映射与基线一致：`east-old→A[0]`、`east-new→B[0]`、
  `north-old→A[2]`、`north-new→B[2]`；倒装 = 收到回读行列均反向（扁平数组逆序 = 180°）。
- 签认门禁是硬 AND：`设备来源位置 === 所选展位` 且 `对齐后差异总数 === 0`；
  「签认」按钮在门禁不通过时为 `disabled`，无法通过点击或脚本绕过（处理函数内再次校验）。
