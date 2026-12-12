import type { Edition } from './imaging';
import type { ProofMode } from './frameData';

/**
 * 校样帧渲染生命周期总线（本题 199）。
 *
 * React 组件在「发起加载 -> 色槽画入真实 #target 画布」的同一续体里调用
 * begin/complete，因此 `state==='complete'` 与 `whenFrame(key)` 表示的是
 * 画面已经实际绘制完成，而不只是数据到达。800×640 Chromium 验收脚本每一步
 * 都等待对应 key 的 complete 后才读画布，保证「每次等画面完整再继续」。
 *
 * 同时在 window.__proofDesk 暴露快照与 whenFrame，供外部验收/审计直接使用。
 */
export type FrameState = 'idle' | 'loading' | 'complete' | 'error';

export interface DeskFrameSnapshot {
  readonly edition: Edition | null;
  readonly position: number | null;
  readonly mode: ProofMode | null;
  /** 当前请求的逻辑键 `<edition>-<position>-<mode>` */
  readonly key: string;
  readonly state: FrameState;
  /** 最近一次真正绘制完成的键（可能与当前 key 不同：快速切换时的过期代次） */
  readonly renderedKey: string | null;
  readonly error: string | null;
  /** 当前 key 从 effect 发起到 putImageData 完成的毫秒数 */
  readonly waitMs: number | null;
  readonly completedAtMs: number | null;
}

export interface FrameCompleteInfo {
  readonly key: string;
  readonly waitMs: number;
}

interface FrameWaiter {
  readonly key: string;
  readonly resolve: (info: FrameCompleteInfo) => void;
}

class ProofDesk {
  private snapshot: DeskFrameSnapshot = {
    edition: null,
    position: null,
    mode: null,
    key: '',
    state: 'idle',
    renderedKey: null,
    error: null,
    waitMs: null,
    completedAtMs: null,
  };

  private waiters: FrameWaiter[] = [];

  begin(meta: { edition: Edition; position: number; mode: ProofMode; key: string }): void {
    this.snapshot = {
      ...this.snapshot,
      edition: meta.edition,
      position: meta.position,
      mode: meta.mode,
      key: meta.key,
      state: 'loading',
      error: null,
      waitMs: null,
    };
  }

  complete(key: string, waitMs: number): void {
    // 过期代次（用户已切到别的版次/模式）的完成事件不覆盖当前状态。
    if (this.snapshot.key !== key) return;
    this.snapshot = {
      ...this.snapshot,
      state: 'complete',
      renderedKey: key,
      waitMs,
      completedAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
    const due = this.waiters.filter((waiter) => waiter.key === key);
    this.waiters = this.waiters.filter((waiter) => waiter.key !== key);
    for (const waiter of due) waiter.resolve({ key, waitMs });
  }

  fail(key: string, message: string): void {
    if (this.snapshot.key !== key) return;
    this.snapshot = { ...this.snapshot, state: 'error', error: message };
  }

  getSnapshot = (): DeskFrameSnapshot => ({ ...this.snapshot });

  /** 等待指定键（默认当前键）绘制完成；若已完成立即 resolve。 */
  whenFrame(key?: string): Promise<FrameCompleteInfo> {
    const wanted = key ?? this.snapshot.key;
    if (this.snapshot.state === 'complete' && this.snapshot.renderedKey === wanted) {
      return Promise.resolve({ key: wanted, waitMs: this.snapshot.waitMs ?? 0 });
    }
    return new Promise<FrameCompleteInfo>((resolve) => {
      this.waiters.push({ key: wanted, resolve });
    });
  }
}

export const proofDesk = new ProofDesk();

export interface ProofDeskHook {
  readonly snapshot: () => DeskFrameSnapshot;
  readonly whenFrame: (key?: string) => Promise<FrameCompleteInfo>;
}

/** 安装 window.__proofDesk 验收钩子（与既有 window.__proofReadback 并存）。 */
export function installProofDeskHook(): ProofDeskHook {
  const hook: ProofDeskHook = {
    snapshot: () => proofDesk.getSnapshot(),
    whenFrame: (key) => proofDesk.whenFrame(key),
  };
  (window as unknown as { __proofDesk?: ProofDeskHook }).__proofDesk = hook;
  return hook;
}
