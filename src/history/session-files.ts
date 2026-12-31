// pi's session files as they lie on disk, and reading what they gained: a file at a time, line by line, from where the
// last reading stopped, so nothing holds a whole file. The session index and the usage history both read them so.
import { createReadStream, readdirSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as nextMacrotask } from "node:timers/promises";

const NEWLINE = 0x0a;
/** Lines longer than this are read only when what they hold may matter, which their start tells. */
const LONG_LINE = 16 * 1024;
/** How much of a line's start tells what it holds. */
export const HEAD_BYTES = 600;
/** How many bytes are read between giving the event loop a turn. */
const YIELD_BYTES = 4 * 1024 * 1024;

/** Every session file in pi's session folder, which holds one folder of them per working folder. */
export function sessionFiles(sessionsDir: string): string[] {
	let dirs: string[];
	try {
		dirs = readdirSync(sessionsDir);
	} catch {
		return [];
	}
	const files: string[] = [];
	for (const dir of dirs) {
		let names: string[];
		try {
			names = readdirSync(join(sessionsDir, dir));
		} catch {
			continue;
		}
		for (const name of names) if (name.endsWith(".jsonl")) files.push(join(sessionsDir, dir, name));
	}
	return files;
}

export interface LineReader {
	/** Whether a long line is passed over, which its start tells. */
	passOver(head: Buffer): boolean;
	/** A whole line, and where in the file it starts. */
	line(bytes: Buffer, at: number): void;
}

/**
 * Reads a file's whole lines from one byte to another; returns how many bytes they took. A long line passed over is
 * skipped as it streams by, so no line is held whole unless it is read.
 */
export async function readLines(file: string, start: number, end: number, reader: LineReader): Promise<number> {
	if (start >= end) return 0;
	let consumed = 0;
	/** The line under way: its parts kept so far, how many bytes it has, and whether it is passed over. */
	let parts: Buffer[] = [];
	let kept = 0;
	let length = 0;
	let passing = false;
	let checked = false;
	let sinceYield = 0;
	const stream = createReadStream(file, { start, end: end - 1, highWaterMark: 256 * 1024 });
	for await (const chunk of stream as AsyncIterable<Buffer>) {
		let from = 0;
		while (from < chunk.length) {
			const at = chunk.indexOf(NEWLINE, from);
			const to = at === -1 ? chunk.length : at;
			length += to - from;
			if (!passing) {
				parts.push(chunk.subarray(from, to));
				kept += to - from;
				if (kept > LONG_LINE && !checked) {
					checked = true;
					passing = reader.passOver(Buffer.concat(parts, Math.min(kept, HEAD_BYTES)));
					if (passing) {
						parts = [];
						kept = 0;
					}
				}
			}
			if (at === -1) break;
			if (!passing && kept > 0) {
				reader.line(parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts, kept), start + consumed);
			}
			consumed += length + 1;
			parts = [];
			kept = 0;
			length = 0;
			passing = false;
			checked = false;
			from = at + 1;
		}
		sinceYield += chunk.length;
		if (sinceYield >= YIELD_BYTES) {
			sinceYield = 0;
			await nextMacrotask();
		}
	}
	return consumed;
}
