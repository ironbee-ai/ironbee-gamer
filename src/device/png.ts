/**
 * An RGB frame as a PNG, with Node's own zlib: what the live view shows of an Android game (the emulator's own PNG takes
 * ~150 ms a frame at full size; a 360-wide RGB frame comes in ~3 ms and encodes in a few).
 */

import { deflateSync } from "zlib";
import { RgbFrame } from "./emulator";

const CRC_TABLE: Uint32Array = ((): Uint32Array => {
    const table: Uint32Array = new Uint32Array(256);
    for (let n: number = 0; n < 256; n++) {
        let c: number = n;
        for (let k: number = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(data: Buffer): number {
    let c: number = 0xffffffff;
    for (let i: number = 0; i < data.length; i++) {
        c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
    const head: Buffer = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc: Buffer = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
}

export function encodePng(frame: RgbFrame): Buffer {
    const { width, height, data } = frame;
    const header: Buffer = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8; // bits a channel
    header[9] = 2; // RGB
    const stride: number = width * 3;
    const raw: Buffer = Buffer.alloc((stride + 1) * height);
    for (let y: number = 0; y < height; y++) {
        // Filter 0 (none) on every row: the frame is small, the encoding has to be quick.
        data.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(raw, { level: 1 })),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}
