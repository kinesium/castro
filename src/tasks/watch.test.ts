import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { standInKalfa } from "../../test/support/stand-in-kalfa.ts";
import { watchKalfa } from "./watch.ts";

it("follows kalfa's folders, also those that come with its first write on the Mac", async () => {
	const root = mkdtempSync(join(homedir(), "watch-"));
	const memory = join(root, "kalfa", "memory");
	standInKalfa(root, { "setup doctor": { watch: [memory] } });
	const changed = vi.fn();
	const stop = watchKalfa(changed);
	try {
		await new Promise((resolve) => setTimeout(resolve, 500));
		mkdirSync(memory, { recursive: true });
		await vi.waitFor(() => expect(changed).toHaveBeenCalled(), 5_000);
		await new Promise((resolve) => setTimeout(resolve, 300));
		changed.mockClear();
		writeFileSync(join(memory, "task.md"), "A task");
		await vi.waitFor(() => expect(changed).toHaveBeenCalled(), 5_000);
	} finally {
		stop();
		rmSync(root, { recursive: true, force: true });
	}
});
