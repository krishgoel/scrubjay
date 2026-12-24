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
}

/** Builds a ZIP in memory, so fixtures stay readable JSON and attacks are exact. */
export function buildZip(entries: TestEntry[]): Buffer {
	const bodies: Buffer[] = [];
	const directory: Buffer[] = [];
	let offset = 0;
	for (const { name, data, claim = {} } of entries) {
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
		bodies.push(local, path, packed);
		directory.push(central, path);
		offset += 30 + path.length + packed.length;
	}
	const size = directory.reduce((sum, part) => sum + part.length, 0);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(size, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...bodies, ...directory, end]);
}
