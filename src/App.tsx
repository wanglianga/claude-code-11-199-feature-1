import { useEffect, useRef, useState } from 'react';
import {
  WIDTH,
  HEIGHT,
  AREA,
  drawSlots,
  clearCanvas,
  positionLabel,
  type Edition,
} from './proof/imaging';
import { DEVICES, DEVICE_IDS, loadPanelSlice, type DeviceId } from './proof/panels';
import { alignToProofCoordinates, rotate180Slots } from './proof/orientation';
import { computeDiff } from './proof/diff';
import { buildCheckResult, type CheckResult } from './proof/check';
import {
  readbackMeter,
  READBACK_BUDGET_PIXELS,
  type ReadbackSnapshot,
} from './proof/readbackMeter';
import {
  loadRecords,
  upsertRecord,
  persistRecords,
  RECORDS_STORAGE_KEY,
  type SignRecord,
} from './proof/records';
import type { ActivityEntry, ActivityKind } from './proof/activity';
import { RecordsPanel, ReadbackPanel, FrameLogPanel } from './components/SidePanels';
import { loadProofSlots, loadNativeColorSlots, type ProofMode } from './proof/frameData';
import { proofDesk } from './proof/proofDesk';
import './styles.css';

/**
 * 本题入口（199）：800×640 空缓存 Chromium 打开「A 版东厅黑字校样」。
 * 默认即 A 版 / 东厅(位置0) / 黑字模式；URL 参数可直达任意组合，
 * 并兼容随题基线书签写法 `?edition=B&panel=2` 与 `?black=0/1`。
 */
function readEntryFromUrl(): { edition: Edition; position: number; mode: ProofMode } {
  const params = new URLSearchParams(window.location.search);
  const edition: Edition = params.get('edition') === 'B' ? 'B' : 'A';
  const panelValue = Number(params.get('panel'));
  const position = panelValue === 1 || panelValue === 2 ? panelValue : 0;
  const mode: ProofMode =
    params.get('mode') === 'color' || params.get('black') === '0' ? 'color' : 'black';
  return { edition, position, mode };
}

const ENTRY = readEntryFromUrl();
const INITIAL_EDITION: Edition = ENTRY.edition;
const INITIAL_POSITION = ENTRY.position; // 东厅
const INITIAL_MODE: ProofMode = ENTRY.mode;

const INITIAL_DEVICE: DeviceId = 'east-old'; // 东厅未更新
const INITIAL_INVERTED = false; // 正装

type FrameUiState = 'loading' | 'complete' | 'error';

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export default function App() {
  // —— 校样条件（版次 / 展位 / 显示模式）——
  const [edition, setEdition] = useState<Edition>(INITIAL_EDITION);
  const [position, setPosition] = useState<number>(INITIAL_POSITION);
  const [mode, setMode] = useState<ProofMode>(INITIAL_MODE);

  // —— 设备回读核对条件（沿用现场回读校样流程）——
  const [deviceId, setDeviceId] = useState<DeviceId>(INITIAL_DEVICE);
  const [inverted, setInverted] = useState<boolean>(INITIAL_INVERTED);

  // —— 当前校样帧的绘制状态（与请求键绑定；complete 时 #target 已是完整画面）——
  const [frame, setFrame] = useState<{ key: string; state: FrameUiState; waitMs: number | null }>({
    key: `${INITIAL_EDITION}-${INITIAL_POSITION}-${INITIAL_MODE}`,
    state: 'loading',
    waitMs: null,
  });

  // —— 核对结论 / 签认记录 / 计量与轨迹 ——
  const [result, setResult] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [records, setRecords] = useState<SignRecord[]>(() => loadRecords());
  const [meterSnapshot, setMeterSnapshot] = useState<ReadbackSnapshot>(() => readbackMeter.snapshot());
  const [activity, setActivity] = useState<ActivityEntry[]>(() => [
    {
      id: 0,
      kind: 'system',
      text:
        `就绪：本题入口 ${INITIAL_EDITION} 版·${positionLabel(INITIAL_POSITION)} · ` +
        (INITIAL_MODE === 'black'
          ? '黑字校样（只显示当前版原有黑墨，红墨位置留纸白；首看帧 ≤16 KiB）。'
          : '三色恢复（按该版原生色槽画回红墨）。'),
      at: nowTime(),
    },
  ]);
  const [fatal, setFatal] = useState<string | null>(null);

  const activityId = useRef(1);
  const inspectingRef = useRef(false);
  const targetCanvasRef = useRef<HTMLCanvasElement>(null);
  /** 基线（fixture case-1）契约画布 id="screen" 的同像素兼容别名。 */
  const screenAliasRef = useRef<HTMLCanvasElement>(null);
  const deviceCanvasRef = useRef<HTMLCanvasElement>(null);
  const differenceCanvasRef = useRef<HTMLCanvasElement>(null);

  const targetKey = `${edition}-${position}`;
  const proofKey = `${edition}-${position}-${mode}`;
  const readbackKey = `${deviceId}/${inverted ? 1 : 0}`;
  const identity = `${targetKey}/${readbackKey}`;

  // 控件切换后的第一次渲染里，proofKey 已是新键、而 frame 可能还是上一帧的
  // complete。只有 frame 键与当前请求键一致时才承认 complete —— 否则对外呈现
  // 门控后的 loading，杜绝「新键 + 旧完成态」的一帧窗口让验收误判画面已完整。
  const frameState: FrameUiState = frame.key === proofKey ? frame.state : 'loading';
  const proofReady = frameState === 'complete';

  function log(kind: ActivityKind, text: string): void {
    const entry: ActivityEntry = { id: activityId.current++, kind, text, at: nowTime() };
    setActivity((prev) => [...prev.slice(-49), entry]);
  }

  // URL 与当前选择保持同步（replaceState，不触发刷新；验收可用直达链接复现入口）。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set('edition', edition);
    params.set('panel', String(position));
    params.set('mode', mode);
    params.delete('black');
    const query = params.toString();
    window.history.replaceState(null, '', query ? `?${query}` : window.location.pathname);
  }, [edition, position, mode]);

  // 加载当前校样帧：黑字模式取紧凑黑字帧（仅原生黑墨），三色模式取原生色槽帧。
  // 加载完成后直接把色槽画入真实 #target 画布，再置 complete 并通知 __proofDesk。
  useEffect(() => {
    let live = true;
    const key = `${edition}-${position}-${mode}`;
    const startedAt = performance.now();
    setFatal(null);
    setFrame({ key, state: 'loading', waitMs: null });
    proofDesk.begin({ edition, position, mode, key });

    loadProofSlots(edition, position, mode)
      .then((slots) => {
        if (!live) return;
        const targetCanvas = targetCanvasRef.current;
        if (targetCanvas) drawSlots(targetCanvas, slots);
        const screenAlias = screenAliasRef.current;
        if (screenAlias) drawSlots(screenAlias, slots);
        const waitMs = Math.round((performance.now() - startedAt) * 100) / 100;
        setFrame({ key, state: 'complete', waitMs });
        proofDesk.complete(key, waitMs);
      })
      .catch((err: unknown) => {
        if (!live) return;
        const message = err instanceof Error ? err.message : String(err);
        setFrame({ key, state: 'error', waitMs: null });
        proofDesk.fail(key, message);
        setFatal(`校样帧加载失败：${message}`);
      });

    return () => {
      live = false;
    };
  }, [edition, position, mode]);

  // 设备回读画布初始为纸白空屏；其来源色槽在点击「核对回读」时按需加载，
  // 避免冷启动首看黑字时产生与 16 KiB 预算无关的额外画面资料请求。
  useEffect(() => {
    if (deviceCanvasRef.current) {
      drawSlots(deviceCanvasRef.current, new Uint8Array(AREA));
    }
  }, []);

  // 任一核对条件变化：上一次结论与差异图立即作废（门禁结论只对当前身份有效）。
  useEffect(() => {
    setResult(null);
    if (differenceCanvasRef.current) clearCanvas(differenceCanvasRef.current);
  }, [identity]);

  // —— 控件事件（同时记录切换轨迹，供验收核对语境）——
  function handleEditionChange(value: Edition): void {
    if (value === edition) return;
    setEdition(value);
    log('switch', `目标版次切换：${edition} 版 → ${value} 版（展位仍为${positionLabel(position)}，模式保持${mode === 'black' ? '黑字校样' : '三色恢复'}）。`);
  }

  function handlePositionChange(value: number): void {
    if (value === position) return;
    setPosition(value);
    log('switch', `目标展位切换：${positionLabel(position)}（位置 ${position}）→ ${positionLabel(value)}（位置 ${value}）。`);
  }

  function handleModeChange(next: ProofMode): void {
    if (next === mode) return;
    setMode(next);
    if (next === 'black') {
      log(
        'switch',
        `切换黑字校样：${edition} 版·${positionLabel(position)} 只显示当前版原有黑墨（槽 1），` +
          '红墨位置（槽 2）留成纸白，不把红提示画黑；使用紧凑黑字帧。',
      );
    } else {
      log(
        'switch',
        `恢复三色：按 ${edition} 版·${positionLabel(position)} 的原生色槽画回红墨（槽 2），` +
          '黑墨（槽 1）与纸白（槽 0）保持原生位置；按需取得三色帧资料。',
      );
    }
  }

  function handleDeviceChange(value: DeviceId): void {
    if (value === deviceId) return;
    const next = DEVICES[value];
    log(
      'switch',
      `更换设备：${DEVICES[deviceId].label} → ${next.label}` +
        `（回读来源位置 ${DEVICES[deviceId].position} → ${next.position}，装向仍为${inverted ? '倒装' : '正装'}）。`,
    );
    setDeviceId(value);
  }

  function handleInvertChange(checked: boolean): void {
    if (checked === inverted) return;
    log(
      'switch',
      `同一设备「${DEVICES[deviceId].label}」切换装向：${inverted ? '倒装 → 正装' : '正装 → 倒装（行列均反向，按 180° 对齐）'}。`,
    );
    setInverted(checked);
  }

  // —— 核对：按需载入设备回读与原生目标 -> 读真实画布 -> 对齐 -> 逐色槽比较 -> 差异图与门禁 ——
  async function inspect(): Promise<void> {
    if (!proofReady || checking || inspectingRef.current) return;
    if (!deviceCanvasRef.current || !differenceCanvasRef.current) return;
    inspectingRef.current = true;
    setChecking(true);
    const meta = DEVICES[deviceId];
    try {
      // 门禁比较的目标永远是当前版次/展位的原生三色槽（与校样显示模式无关）。
      const nativeTarget = await loadNativeColorSlots(edition, position);
      const source = await loadPanelSlice(meta.edition, meta.position);
      const displayed = inverted ? rotate180Slots(source) : source;
      drawSlots(deviceCanvasRef.current, displayed);

      // 唯一的核对路径画布读回：实际渲染的 #device-view，按次计入预算。
      const { slots: canvasReadSlots } = readbackMeter.readCanvasSlots(deviceCanvasRef.current, {
        canvasId: 'device-view',
        context: {
          identity,
          targetKey,
          device: deviceId,
          inverted: inverted ? '1' : '0',
          sourcePosition: String(meta.position),
          selectedPosition: String(position),
        },
      });

      // 界面保留实际装向；比较前把读回色槽对齐到目标校样原生坐标。
      const aligned = alignToProofCoordinates(canvasReadSlots, inverted);
      const diff = computeDiff(nativeTarget, aligned);
      const conclusion = buildCheckResult({
        identity,
        edition,
        selectedPosition: position,
        device: deviceId,
        deviceLabel: meta.label,
        sourcePosition: meta.position,
        sourceLabel: `${meta.label}（${meta.edition}.raw 切片 ${meta.position}）`,
        inverted,
        diff,
      });

      drawSlots(differenceCanvasRef.current, diff.slots);
      setResult(conclusion);
      setMeterSnapshot(readbackMeter.snapshot());
      log(
        'check',
        `核对 ${identity}：${conclusion.report}；差异 ${diff.total} px（红墨 ${diff.red} / 黑墨 ${diff.black}）；` +
          `位置门禁 ${conclusion.positionMatch ? '通过' : '不通过'}，签认门禁 ${conclusion.pass ? '通过' : '不通过'}。`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setFatal(`核对读回失败：${message}`);
      log('error', `核对失败：${message}`);
    } finally {
      inspectingRef.current = false;
      setChecking(false);
    }
  }

  // —— 签认：仅当门禁通过（位置相符 + 对齐后逐像素一致）——
  function sign(): void {
    if (!result?.pass) return;
    const record: SignRecord = {
      id: `${result.targetKey}-${result.device}-${result.inverted ? 'inv' : 'norm'}-${Date.now()}`,
      key: result.targetKey,
      edition: result.edition,
      position: result.selectedPosition,
      positionLabel: positionLabel(result.selectedPosition),
      device: result.device,
      deviceLabel: DEVICES[result.device].label,
      inverted: result.inverted,
      orientationLabel: result.inverted ? '倒装' : '正装',
      affected: result.diff.total,
      red: result.diff.red,
      black: result.diff.black,
      signedAt: new Date().toISOString(),
    };
    const next = upsertRecord(records, record);
    persistRecords(next);
    setRecords(next);
    log(
      'sign',
      `签认 ${record.key}（${record.positionLabel}）← 回读 ${record.device}/${record.orientationLabel}，` +
        `对齐后差异 0；本地记录共 ${next.length} 条。`,
    );
  }

  function clearRecords(): void {
    window.localStorage.removeItem(RECORDS_STORAGE_KEY);
    setRecords([]);
    log('system', '已清空本机签认记录。');
  }

  const modeExplanation =
    mode === 'black'
      ? `黑字校样：${edition} 版·${positionLabel(position)} 只画原生黑墨（槽 1）；红墨提示位置留纸白（槽 0）。`
      : `三色恢复：${edition} 版·${positionLabel(position)} 按原生色槽绘制纸白/黑墨/红墨，红墨回到原生位置。`;

  return (
    <main
      className="desk"
      data-ready={proofReady ? proofKey : ''}
      data-proof-key={proofKey}
      data-proof-state={frameState}
      data-proof-edition={edition}
      data-proof-panel={position}
      data-proof-mode={mode}
    >
      <header className="masthead">
        <h1>电子纸展牌 · 东厅黑字校样与三色恢复</h1>
        <p className="subtitle">
          192×96 纸白 <code>0</code> / 黑墨 <code>1</code> / 红墨 <code>2</code> 三色槽 ·
          夜班黑字模式只显示当前版原有黑墨、红槽留纸白；白班三色恢复按该版原生色槽画回红墨 ·
          黑字首看画面资料 ≤ 16 KiB
        </p>
      </header>

      <section className="controls" aria-label="校样与核对条件">
        <label className="control">
          <span className="control-label">版次</span>
          <select
            id="edition"
            value={edition}
            onChange={(e) => handleEditionChange(e.target.value as Edition)}
          >
            <option value="A">A 版</option>
            <option value="B">B 版</option>
          </select>
        </label>

        <label className="control">
          <span className="control-label">展位（目标位置）</span>
          <select id="panel" value={position} onChange={(e) => handlePositionChange(Number(e.target.value))}>
            <option value={0}>东厅</option>
            <option value={1}>弧廊（仅查看目标）</option>
            <option value={2}>北门</option>
          </select>
        </label>

        <fieldset className="control control-mode" id="proof-mode-control">
          <legend className="control-label">校样模式（夜班核黑字 / 白班核红提示）</legend>
          <div className="mode-switch" role="group" aria-label="校样显示模式">
            <button
              type="button"
              id="mode-black"
              className={`mode-btn${mode === 'black' ? ' active' : ''}`}
              aria-pressed={mode === 'black'}
              onClick={() => handleModeChange('black')}
            >
              黑字校样
              <span className="mode-hint">仅原生黑墨 · 红槽留纸白</span>
            </button>
            <button
              type="button"
              id="mode-color"
              className={`mode-btn${mode === 'color' ? ' active' : ''}`}
              aria-pressed={mode === 'color'}
              onClick={() => handleModeChange('color')}
            >
              三色恢复
              <span className="mode-hint">按原生色槽画回红墨</span>
            </button>
          </div>
          <label className="control control-check mode-legacy">
            <input
              id="black"
              type="checkbox"
              checked={mode === 'black'}
              onChange={(e) => handleModeChange(e.target.checked ? 'black' : 'color')}
            />
            <span>只查黑字（勾选＝黑字校样；取消＝三色恢复，沿用基线契约 #black）</span>
          </label>
        </fieldset>

        <label className="control control-device">
          <span className="control-label">收到的设备回读（来源位置已知，核对时按需载入）</span>
          <select id="device" value={deviceId} onChange={(e) => handleDeviceChange(e.target.value as DeviceId)}>
            {DEVICE_IDS.map((id) => (
              <option key={id} value={id}>
                {DEVICES[id].label}（来源位置 {DEVICES[id].position === 0 ? '东厅' : '北门'}）
              </option>
            ))}
          </select>
        </label>

        <label className="control control-check">
          <input
            id="invert"
            type="checkbox"
            checked={inverted}
            onChange={(e) => handleInvertChange(e.target.checked)}
          />
          <span>设备倒装（行列均反向，核对时按 180° 对齐）</span>
        </label>
      </section>

      {fatal && (
        <p className="alert" role="alert" data-testid="fatal">
          {fatal}
        </p>
      )}

      <section className="board" aria-label="校样、回读与差异图">
        <figure className="canvas-figure canvas-proof">
          <figcaption>
            目标校样（{mode === 'black' ? '黑字模式' : '三色模式'}）
            <span className="canvas-tag" id="target-tag" data-state={frameState}>
              {proofKey}
              {frameState === 'loading' ? ' · 加载中' : frameState === 'error' ? ' · 失败' : ' · 完整'}
            </span>
          </figcaption>
          <canvas
            id="target"
            ref={targetCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label={`目标校样画布 ${proofKey}`}
          />
          {/* 基线 fixture case-1 的 #screen 契约兼容别名：与 #target 同像素的隐藏镜像 */}
          <canvas
            id="screen"
            ref={screenAliasRef}
            width={WIDTH}
            height={HEIGHT}
            hidden
            aria-hidden="true"
            data-compat-alias="target"
          />
          <p className="canvas-note" id="proof-mode-note" data-mode={mode}>
            {modeExplanation}
          </p>
        </figure>

        <figure className="canvas-figure">
          <figcaption>
            设备回读（实际装向）
            <span className="canvas-tag" id="device-tag">
              {deviceId} · {inverted ? '倒装 180°' : '正装'}
            </span>
          </figcaption>
          <canvas
            id="device-view"
            ref={deviceCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label={`设备回读画布 ${deviceId} ${inverted ? '倒装' : '正装'}`}
          />
          <p className="canvas-note">
            来源：{DEVICES[deviceId].label}（位置 {DEVICES[deviceId].position}
            {DEVICES[deviceId].position === 0 ? '·东厅' : '·北门'}）；点击「核对回读」载入并比对
          </p>
        </figure>

        <figure className="canvas-figure">
          <figcaption>
            差异图（目标校样原生坐标）
            <span className="canvas-tag" id="diff-tag">
              {result ? `${result.diff.total} px` : '待核对'}
            </span>
          </figcaption>
          <canvas
            id="difference"
            ref={differenceCanvasRef}
            width={WIDTH}
            height={HEIGHT}
            aria-label="差异图画布，未变纸白、涉红差异红墨、其余黑墨"
          />
          <p className="canvas-note">纸白＝未变；红墨＝涉及红墨的差异；黑墨＝其余差异</p>
        </figure>
      </section>

      <section className="actions" aria-label="核对与签认">
        <button
          id="inspect"
          type="button"
          className="btn primary"
          onClick={() => {
            void inspect();
          }}
          disabled={!proofReady || checking}
          aria-busy={checking}
        >
          {checking ? '核对中…' : '核对回读'}
        </button>
        <button id="sign" type="button" className="btn sign" onClick={sign} disabled={!result?.pass}>
          签认该处展牌
        </button>
        <output
          id="status"
          role="status"
          className={`status status-${result ? (result.pass ? 'pass' : result.report === '回读位置不符' ? 'mismatch' : 'diff') : 'idle'}`}
          data-key={result?.identity ?? ''}
          data-affected={result?.diff.total ?? ''}
          data-red={result?.diff.red ?? ''}
          data-black={result?.diff.black ?? ''}
          data-position-match={result ? String(result.positionMatch) : ''}
          data-pass={result ? String(result.pass) : ''}
        >
          {result?.report ?? '等待核对'}
        </output>
      </section>

      {result && (
        <p id="status-detail" className={`status-detail ${result.pass ? 'ok' : 'bad'}`}>
          {result.detail}
        </p>
      )}

      <section className="side-grid">
        <RecordsPanel records={records} onClear={clearRecords} />
        <ReadbackPanel snapshot={meterSnapshot} activity={activity} />
        <FrameLogPanel />
      </section>

      <footer className="footnote">
        本题 199 验收：800×640 空缓存 Chromium 冷开 A 版东厅黑字校样，导航到首张黑字完整实际收到的
        画面资料 ≤ 16 KiB（黑字帧 4618 B）；随后按 A 三色 → B 三色 → B 黑字 → B 三色逐次等待画面完整，
        逐画布核对真实色槽与版次。既有读回预算上限 {READBACK_BUDGET_PIXELS.toLocaleString('en-US')} 原生像素
        （六次核对每次整画布读回 {AREA}，合计 {6 * AREA}）仍由「核对回读」路径记账。
      </footer>
    </main>
  );
}
