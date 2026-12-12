import { type Edition, type PositionIndex } from './imaging';
import { loadNativeColorSlots } from './frameData';

/**
 * 设备来源目录。
 *
 * 回读位置通过设备来源知道：每台设备对应一块固定展位的成品色槽。
 * 随题合成数据中：
 *   panels/A.raw = 旧版（未更新）三份切片：东厅(0) / 弧廊(1) / 北门(2)
 *   panels/B.raw = B 版（已更新）三份切片
 * 切片顺序与 {@link PositionIndex} 一致。
 *
 * 运行时不再整份拉取 55296 字节的 <edition>.raw，而是经 {@link loadPanelSlice}
 * 取由同一批 raw 生成的紧凑三色帧 `panels/frames/<E>-<p>.color.ep`
 * （2-bit 打包，4613 字节，解码后与 raw 切片逐槽一致）。
 */
export type DeviceId = 'east-old' | 'east-new' | 'north-old' | 'north-new';

export interface DeviceMeta {
  readonly id: DeviceId;
  /** 界面下拉文案 */
  readonly label: string;
  /** 设备内成品所属版次文件 */
  readonly edition: Edition;
  /** 设备实际对应展位（回读来源位置） */
  readonly position: PositionIndex;
  /** 是否为已刷新的新版画面 */
  readonly refreshed: boolean;
}

export const DEVICES: Readonly<Record<DeviceId, DeviceMeta>> = {
  'east-old': {
    id: 'east-old',
    label: '东厅未更新',
    edition: 'A',
    position: 0,
    refreshed: false,
  },
  'east-new': {
    id: 'east-new',
    label: '东厅已更新',
    edition: 'B',
    position: 0,
    refreshed: true,
  },
  'north-old': {
    id: 'north-old',
    label: '北门未更新',
    edition: 'A',
    position: 2,
    refreshed: false,
  },
  'north-new': {
    id: 'north-new',
    label: '北门已更新',
    edition: 'B',
    position: 2,
    refreshed: true,
  },
};

export const DEVICE_IDS = Object.keys(DEVICES) as DeviceId[];

/**
 * 取某版次某展位的原生三色槽切片（拷贝，调用方可自由变换）。
 * 与直接解析 public/panels/<edition>.raw 的对应 18432 字节切片逐槽相同。
 */
export async function loadPanelSlice(
  edition: Edition,
  position: PositionIndex | number,
): Promise<Uint8Array> {
  return loadNativeColorSlots(edition, position);
}
