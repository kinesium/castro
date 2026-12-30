import type { Task } from "../../src/tasks/tasks.ts";

/** An open task as kalfa tells of one, but for what a test says of it. */
export function aTask(id: string, more: Partial<Task> = {}): Task {
	return {
		id,
		project: "/p",
		key: "github.com/o/p",
		label: "p",
		status: "open",
		goal: `Do ${id}`,
		created: 0,
		worked: 0,
		branches: [],
		steps: [],
		file: `/memory/tasks/${id}.md`,
		...more,
	};
}
