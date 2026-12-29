// castro kalfa, and the question before the first session (ADR-0031): how agents should work, asked in the terminal.
import { usesKalfa } from "../kalfa/choice.ts";
import { type Asker, chooseWorkflow, countedMove } from "../kalfa/choosing.ts";
import { describeMove, moveEarlier } from "../kalfa/earlier.ts";
import { ModulePicker } from "../kalfa/module-picker.ts";
import { loadModules } from "../kalfa/modules.ts";
import { log } from "../log.ts";
import { ask, show } from "../tui/before-session.ts";

const USAGE = `Usage: castro kalfa [move [--dry-run]]
Asks how agents should work: which parts of kalfa they have, which keeps their tasks, notes, rules and memory, or none.
  move       Move in what Castro kept itself before kalfa: tasks, ideas and lessons; its own files stay
  --dry-run  Show what would move, and write nothing`;

const inTerminal: Asker = {
	ask,
	pick: (modules) =>
		show(({ paint, requestRender, height }, done) => new ModulePicker(modules, { paint, requestRender, height, done })),
	doing: (line) => console.log(line),
	say: (line) => console.log(line),
};

/** Asks before your first session; what goes wrong is said, and the session starts without kalfa. */
export async function askHowToWork(): Promise<void> {
	try {
		await chooseWorkflow(inTerminal);
	} catch (error) {
		const { message } = error as Error;
		log("kalfa", `could not be set up: ${message}`);
		console.error(`kalfa could not be set up, so this session goes without it: ${message}`);
	}
}

export async function runKalfa(args: string[]): Promise<void> {
	const [command, ...options] = args;
	const isMove = command === "move" && options.every((option) => option === "--dry-run");
	if (args.includes("--help") || args.includes("-h")) console.log(USAGE);
	else if (args.length > 0 && !isMove) {
		console.error(`castro kalfa: unexpected ${args.join(" ")}\n${USAGE}`);
		process.exitCode = 2;
	} else {
		try {
			if (isMove) await move(options.length > 0);
			else if (process.stdin.isTTY && process.stdout.isTTY) await chooseWorkflow(inTerminal);
			else console.log(await state());
		} catch (error) {
			console.error(`castro kalfa: ${(error as Error).message}`);
			process.exitCode = 1;
		}
	}
}

async function move(isTrial: boolean): Promise<void> {
	if (isTrial) {
		console.log(await describeMove());
		return;
	}
	const moved = await moveEarlier(false);
	console.log(`Moved into kalfa: ${countedMove(moved) || "nothing new"}`);
	for (const { kind, id, why } of moved.left) console.log(`The ${kind} ${id} stayed behind: ${why}`);
}

async function state(): Promise<string> {
	if (!usesKalfa()) return "kalfa is off: Castro is a plain agent.";
	const on = (await loadModules()).filter(({ isOn }) => isOn).map(({ title }) => title);
	return `Agents work by kalfa: ${on.join(", ")}`;
}
