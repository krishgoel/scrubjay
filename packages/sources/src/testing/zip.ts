import { crc32, deflateRawSync } from "node:zlib";

export interface TestEntry {
	name: string;
	data: string | Uint8Array;
	/** Lies to tell in the central directory. */
	claim?: {
		size?: number;
		compressed?: number;
		offset?: number;
		mode?: number;
		flags?: number;
		method?: number;
	};
	/** Put the sizes and offset in the ZIP64 extra field. */
	wide?: boolean;
}

/** Builds a ZIP in memory, so fixtures stay readable JSON and attacks are exact. */
export function buildZip(entries: TestEntry[], { zip64 = false } = {}): Buffer {
	const bodies: Buffer[] = [];
	const directory: Buffer[] = [];
	let offset = 0;
	for (const { name, data, claim = {}, wide } of entries) {
		const raw = Buffer.from(data);
		const packed = deflateRawSync(raw);
		const path = Buffer.from(name);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(8, 8);
		local.writeUInt16LE(path.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(claim.flags ?? 0, 8);
		central.writeUInt16LE(claim.method ?? 8, 10);
		central.writeUInt32LE(crc32(raw), 16);
		central.writeUInt32LE(claim.compressed ?? packed.length, 20);
		central.writeUInt32LE(claim.size ?? raw.length, 24);
		central.writeUInt16LE(path.length, 28);
		central.writeUInt32LE(((claim.mode ?? 0o100644) << 16) >>> 0, 38);
		central.writeUInt32LE(claim.offset ?? offset, 42);
		const extra = Buffer.alloc(wide ? 28 : 0);
		if (wide) {
			extra.writeUInt16LE(1, 0);
			extra.writeUInt16LE(24, 2);
			for (const [at, field] of [24, 20, 42].entries()) {
				const value = central.readUInt32LE(field);
				extra.writeBigUInt64LE(BigInt(value), 4 + at * 8);
				central.writeUInt32LE(0xffffffff, field);
			}
			central.writeUInt16LE(extra.length, 30);
		}
		bodies.push(local, path, packed);
		directory.push(central, path, extra);
		offset += 30 + path.length + packed.length;
	}
	const size = directory.reduce((sum, part) => sum + part.length, 0);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(size, 12);
	end.writeUInt32LE(offset, 16);
	if (!zip64) return Buffer.concat([...bodies, ...directory, end]);
	const record = Buffer.alloc(56);
	record.writeUInt32LE(0x06064b50, 0);
	record.writeBigUInt64LE(44n, 4);
	record.writeBigUInt64LE(BigInt(entries.length), 32);
	record.writeBigUInt64LE(BigInt(size), 40);
	record.writeBigUInt64LE(BigInt(offset), 48);
	const locator = Buffer.alloc(20);
	locator.writeUInt32LE(0x07064b50, 0);
	locator.writeBigUInt64LE(BigInt(offset + size), 8);
	end.fill(0xff, 8, 20);
	return Buffer.concat([...bodies, ...directory, record, locator, end]);
}
