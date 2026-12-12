import { AREA, BLACK, PAPER, type Edition, type PositionIndex } from './imaging';

/**
 * 东厅黑字校样 / 三色恢复的紧凑帧数据层（本题 199）。
 *
 * 画面资料按「首看最小化、恢复按需取色槽」拆分：
 *   - black 模式：只取 <E>-<p>.black.upd —— 题目附件文档化的编码 1 局部更新包，
 *     内容是「仅当前版原生黑墨」的正确黑字投影（红槽留纸白），192×96 打包后
 *     整包 4618 字节（<= 16 KiB 首看预算）。
 *   - color 模式：取 <E>-<p>.color.ep —— 文档化 .ep 编码 1 成品帧，
 *     内容是该版原生 0/1/2 三色槽，恢复时红墨按原生槽 2 画回，4613 字节。
 *
 * 两类帧的编解码约定与 /task-input/fixture.zip 中 README 第 9、11 节及
 * src/codec.ts 完全一致（2-bit、每字节四个色号、先写低位）。
 */

/** 校样显示模式：black=夜班黑字校样；color=白班三色恢复。 */
export type ProofMode = 'black' | 'color';

export const PROOF_MODES: readonly ProofMode[] = ['black', 'color'] as const;

/** 首看预算：导航到首张黑字完整，实际收到的画面资料上限 16 KiB。 */
export const BLACK_FIRST_LOOK_BUDGET_BYTES = 16 * 1024;

const FRAME_BASE = `${import.meta.env.BASE_URL}panels/frames/`;
const FRAME_WIDTH = 192;
const FRAME_HEIGHT = 96;

/** 2-bit 解包：每字节 4 个两位色号，第 i 个色号位于 (i%4)*2 位（先写低位）。 */
export function unpack2bit(packed: Uint8Array, count: number = AREA): Uint8Array {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = (packed[Math.floor(i / 4)] >> ((i % 4) * 2)) & 0b11;
  }
  return out;
}

/**
 * 正确的黑字投影（本题核心修复）：
 * 只保留当前版的原有黑墨槽 {@link BLACK}；红墨槽 {@link RED} 的位置与纸白一样
 * 落为纸白 {@link PAPER}。旧校样 `color === 0 ? 0 : 1` 把红墨也画成黑，
 * 导致白班恢复三色前无法区分正式黑字与红色提示 —— 这里绝不沿用该映射。
 */
export function projectBlackOnly(native: Uint8Array): Uint8Array {
  const out = new Uint8Array(native.length);
  for (let i = 0; i < native.length; i += 1) {
    out[i] = native[i] === BLACK ? BLACK : PAPER;
  }
  return out;
}

/** 解码 `<E>-<p>.black.upd`：编码 1、单矩形、整屏 192×96 的 2-bit 黑字帧。 */
export function decodeBlackUpdate(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 10) throw new Error('黑字帧长度不足，缺少更新包头');
  const encoding = bytes[0];
  const rectCount = bytes[1];
  if (encoding !== 1) throw new Error(`黑字帧编码应为 1（2-bit 打包），实际为 ${encoding}`);
  if (rectCount !== 1) throw new Error(`黑字帧应恰好含 1 个矩形，实际为 ${rectCount}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const x = view.getUint16(2, true);
  const y = view.getUint16(4, true);
  const w = view.getUint16(6, true);
  const h = view.getUint16(8, true);
  if (x !== 0 || y !== 0 || w !== FRAME_WIDTH || h !== FRAME_HEIGHT) {
    throw new Error(`黑字帧必须是 ${FRAME_WIDTH}×${FRAME_HEIGHT} 整屏矩形，实际 (${x},${y},${w},${h})`);
  }
  const dataLength = Math.ceil((w * h) / 4);
  if (10 + dataLength > bytes.length) throw new Error('黑字帧像素数据不完整');
  return unpack2bit(bytes.subarray(10, 10 + dataLength), w * h);
}

/** 解码 `<E>-<p>.color.ep`：`EP` 头 + 编码 1 + 版次码 + 展位码 + 2-bit 原生槽。 */
export function decodeColorEp(bytes: Uint8Array): {
  readonly edition: Edition;
  readonly position: number;
  readonly slots: Uint8Array;
} {
  if (bytes.length < 5 || bytes[0] !== 0x45 || bytes[1] !== 0x50) {
    throw new Error('三色帧不是有效的 .ep 成品（缺少 45 50 头）');
  }
  const encoding = bytes[2];
  const editionCode = bytes[3];
  const position = bytes[4];
  if (encoding !== 1) throw new Error(`三色帧编码应为 1（2-bit 打包），实际为 ${encoding}`);
  if (editionCode !== 0 && editionCode !== 1) {
    throw new Error(`三色帧版次码非法：${editionCode}（应为 0=A / 1=B）`);
  }
  if (position < 0 || position > 2) throw new Error(`三色帧展位码非法：${position}`);
  const dataLength = Math.ceil(AREA / 4);
  if (5 + dataLength > bytes.length) throw new Error('三色帧像素数据不完整');
  return {
    edition: editionCode === 0 ? 'A' : 'B',
    position,
    slots: unpack2bit(bytes.subarray(5, 5 + dataLength), AREA),
  };
}

export interface FrameLoadRecord {
  readonly seq: number;
  /** 帧逻辑键：`<edition>-<position>-<mode>` */
  readonly key: string;
  readonly edition: Edition;
  readonly position: number;
  readonly mode: ProofMode;
  readonly url: string;
  /** 本次实际收到的帧字节数；缓存命中记 0（没有新的画面资料）。 */
  readonly bytes: number;
  /** 本次网络解码耗时（毫秒，保留两位小数）；缓存命中为 0。 */
  readonly durationMs: number;
  readonly cached: boolean;
  readonly at: string;
}

type FrameLoadListener = () => void;

/**
 * 帧资料加载台账：每次 fetch 真实帧或命中缓存都留一条记录，
 * 供页面「校样帧资料与等待」面板、window.__proofDesk 与验收脚本核对
 * 「首次黑字收到什么、恢复三色还要取得什么、各等了多久」。
 */
class FrameLoadMeter {
  private records: FrameLoadRecord[] = [];
  private seq = 0;
  private listeners = new Set<FrameLoadListener>();

  subscribe = (listener: FrameLoadListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 稳定引用的快照数组（配合 useSyncExternalStore）。 */
  getSnapshot = (): readonly FrameLoadRecord[] => this.records;

  recordLoad(input: Omit<FrameLoadRecord, 'seq' | 'at'>): FrameLoadRecord {
    this.seq += 1;
    const record: FrameLoadRecord = { ...input, seq: this.seq, at: new Date().toISOString() };
    this.records = [...this.records, record];
    this.listeners.forEach((listener) => listener());
    return record;
  }

  get totalReceivedBytes(): number {
    return this.records.reduce((sum, record) => sum + record.bytes, 0);
  }
}

export const frameLoadMeter = new FrameLoadMeter();

const frameCache = new Map<string, Promise<Uint8Array>>();

function frameFileName(edition: Edition, position: number, mode: ProofMode): string {
  return mode === 'black' ? `${edition}-${position}.black.upd` : `${edition}-${position}.color.ep`;
}

function frameUrl(edition: Edition, position: number, mode: ProofMode): string {
  return `${FRAME_BASE}${frameFileName(edition, position, mode)}`;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * 加载指定版次/展位/模式的校样色槽（按逻辑键缓存 Promise）。
 * 返回的是调用方持有的拷贝，可自由变换。
 */
export function loadProofSlots(
  edition: Edition,
  position: PositionIndex | number,
  mode: ProofMode,
): Promise<Uint8Array> {
  const pos = Number(position);
  const key = `${edition}-${pos}-${mode}`;
  const cachedPromise = frameCache.get(key);
  if (cachedPromise) {
    frameLoadMeter.recordLoad({
      key,
      edition,
      position: pos,
      mode,
      url: frameUrl(edition, pos, mode),
      bytes: 0,
      durationMs: 0,
      cached: true,
    });
    return cachedPromise.then((slots) => slots.slice());
  }

  const url = frameUrl(edition, pos, mode);
  const startedAt = nowMs();
  const promise = fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error(`校样帧资料不可用：${frameFileName(edition, pos, mode)}（HTTP ${response.status}）`);
      return response.arrayBuffer();
    })
    .then((buffer) => {
      const bytes = new Uint8Array(buffer);
      const durationMs = Math.round((nowMs() - startedAt) * 100) / 100;
      const slots = mode === 'black' ? decodeBlackUpdate(bytes) : decodeColorEp(bytes).slots;
      frameLoadMeter.recordLoad({
        key,
        edition,
        position: pos,
        mode,
        url,
        bytes: bytes.length,
        durationMs,
        cached: false,
      });
      return slots;
    })
    .catch((error: unknown) => {
      // 失败不缓存，允许切换回来时重试。
      frameCache.delete(key);
      throw error;
    });

  frameCache.set(key, promise);
  return promise.then((slots) => slots.slice());
}

/** 加载某版次某展位的完整原生三色槽（核对/签认门禁始终以原生色槽为目标）。 */
export function loadNativeColorSlots(
  edition: Edition,
  position: PositionIndex | number,
): Promise<Uint8Array> {
  return loadProofSlots(edition, position, 'color');
}
