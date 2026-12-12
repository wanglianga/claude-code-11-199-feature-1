#!/usr/bin/env node
/**
 * 东厅黑字校样 · 紧凑画面资料生成器（本题 199）。
 *
 * 输入：public/panels/<A|B>.raw —— 3 个 192×96 切片，每像素一字节色号
 *       （0 纸白 / 1 黑墨 / 2 红墨），切片顺序 0 东厅、1 弧廊、2 北门。
 *
 * 输出到 public/panels/frames/，每个版次 × 展位两份帧：
 *   <E>-<p>.black.upd  黑字校样首看帧：题目附件 README 第 9 节文档化的
 *                       「局部更新文件格式」——头两字节 [编码=1][矩形数=1]，
 *                       矩形 x/y/w/h 均为 16 位小端，像素为编码 1 的
 *                       「每字节四个两位色号、先写低位」。
 *                       像素内容是正确的黑字投影：仅保留原生黑墨槽 1，
 *                       红墨槽 2 与纸白槽 0 一律落为纸白 0
 *                       （旧校样 color===0?0:1 会把红墨也画成黑，本生成器不这样做）。
 *                       192×96 -> 4608 打包字节，整包 2+8+4608 = 4618 字节，
 *                       远低于 16 KiB(16384) 首看预算。
 *   <E>-<p>.color.ep    三色恢复帧：题目附件 README 第 11 节文档化的成品 .ep
 *                       —— 五字节头 45 50 [编码=1] [版次 0=A/1=B] [展位]，
 *                       后接 2-bit 打包的该版原生色槽（红墨按原生槽 2 画回）。
 *                       5+4608 = 4613 字节。
 *
 * 两份产物都可由 src/proof/frameData.ts 的解码器无损还原为 18432 个色槽，
 * 验收脚本 scripts/acceptance.mjs 会在真实 Chromium 画布上逐字节核对。
 *
 * 用法：node scripts/build-proof-frames.mjs   （npm run build:frames）
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PANELS_DIR = join(ROOT, 'public', 'panels');
const OUT_DIR = join(PANELS_DIR, 'frames');

export const WIDTH = 192;
export const HEIGHT = 96;
export const AREA = WIDTH * HEIGHT;
const PACKED_BYTES = Math.ceil(AREA / 4); // 编码 1：每字节 4 个两位色号

/** 2-bit 打包：第 i 个色号放在字节 floor(i/4) 的 (i%4)*2 位，先写低位。 */
export function pack2bit(slots) {
  const packed = new Uint8Array(Math.ceil(slots.length / 4));
  for (let i = 0; i < slots.length; i += 1) {
    packed[Math.floor(i / 4)] |= (slots[i] & 0b11) << ((i % 4) * 2);
  }
  return packed;
}

/**
 * 正确的黑字投影：只保留当前版的原有黑墨（槽 1）；
 * 红墨位置（槽 2）必须留成纸白（槽 0），不得画黑。
 */
export function projectBlackOnly(native) {
  const out = new Uint8Array(native.length);
  for (let i = 0; i < native.length; i += 1) {
    out[i] = native[i] === 1 ? 1 : 0;
  }
  return out;
}

/** 构造整屏矩形的编码 1 局部更新包（与 fixture codec.makeUpdate 同格式）。 */
export function buildBlackUpdate(nativeSlice) {
  const blackOnly = projectBlackOnly(nativeSlice);
  const data = pack2bit(blackOnly);
  const packet = new Uint8Array(2 + 8 + data.length);
  packet[0] = 1; // 编码：2-bit 打包
  packet[1] = 1; // 矩形数
  const view = new DataView(packet.buffer);
  view.setUint16(2, 0, true); // x
  view.setUint16(4, 0, true); // y
  view.setUint16(6, WIDTH, true); // w
  view.setUint16(8, HEIGHT, true); // h
  packet.set(data, 10);
  return packet;
}

/** 构造编码 1 的 .ep 三色成品帧（与 fixture codec.makeFile 编码约定一致）。 */
export function buildColorEp(nativeSlice, editionCode, panel) {
  const data = pack2bit(nativeSlice);
  const packet = new Uint8Array(5 + data.length);
  packet[0] = 0x45; // 'E'
  packet[1] = 0x50; // 'P'
  packet[2] = 1; // 编码：2-bit 打包
  packet[3] = editionCode; // 0=A, 1=B
  packet[4] = panel; // 0 东厅 / 1 弧廊 / 2 北门
  packet.set(data, 5);
  return packet;
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const manifest = {
    format: 'proof-frames/v1',
    geometry: { width: WIDTH, height: HEIGHT, area: AREA },
    encoding: {
      black: 'documented-update-v1: [encoding=1][rectCount=1][x,y,w,h u16LE][2bit packed black-projected slots]',
      color: 'documented-ep-v1: [0x45,0x50][encoding=1][editionCode][panel][2bit packed native slots]',
    },
    frames: [],
  };

  for (const edition of ['A', 'B']) {
    const raw = readFileSync(join(PANELS_DIR, `${edition}.raw`));
    if (raw.length !== 3 * AREA) {
      throw new Error(`${edition}.raw 长度 ${raw.length} 不是 3×${AREA}`);
    }
    const editionCode = edition === 'A' ? 0 : 1;
    for (let panel = 0; panel < 3; panel += 1) {
      const native = raw.subarray(panel * AREA, (panel + 1) * AREA);
      const blackPacket = buildBlackUpdate(native);
      const colorPacket = buildColorEp(native, editionCode, panel);
      const blackName = `${edition}-${panel}.black.upd`;
      const colorName = `${edition}-${panel}.color.ep`;
      writeFileSync(join(OUT_DIR, blackName), blackPacket);
      writeFileSync(join(OUT_DIR, colorName), colorPacket);

      const counts = [0, 0, 0];
      for (const v of native) counts[v] += 1;
      manifest.frames.push({
        edition,
        panel,
        positionLabel: ['东厅', '弧廊', '北门'][panel],
        nativeCounts: { paper: counts[0], black: counts[1], red: counts[2] },
        blackFrame: {
          file: `panels/frames/${blackName}`,
          bytes: blackPacket.length,
          packedBytes: PACKED_BYTES,
          budget16KiB: blackPacket.length <= 16 * 1024,
        },
        colorFrame: {
          file: `panels/frames/${colorName}`,
          bytes: colorPacket.length,
          packedBytes: PACKED_BYTES,
        },
      });
    }
  }

  writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  for (const f of manifest.frames) {
    console.log(
      `${f.edition}#${f.panel} ${f.positionLabel} native(白${f.nativeCounts.paper}/黑${f.nativeCounts.black}/红${f.nativeCounts.red}) ` +
        `black=${f.blackFrame.bytes}B ${f.blackFrame.budget16KiB ? '<=16KiB OK' : 'BUDGET FAIL'} ` +
        `color=${f.colorFrame.bytes}B`,
    );
  }
  const worst = Math.max(...manifest.frames.map((f) => f.blackFrame.bytes));
  console.log(`[build-proof-frames] 6 组帧 + manifest 已写入 ${OUT_DIR}；最大黑字帧 ${worst} B`);
}

// 仅在直接执行时运行（被验收/测试 import 时不执行）；兼容相对路径调用（npm scripts）。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
