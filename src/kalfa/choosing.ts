// Choosing how agents work (ADR-0031): the one question Castro asks as you first start it, and /kalfa and castro kalfa
// ask again any time. Choosing kalfa installs it where the Mac has none, turns on the Modules you pick, and offers to
// move in what Castro kept itself before. Who asks is the caller's, a terminal before a session or the agent's screen.
import { homedir } from "node:os";
import { log } from "../log.ts";
import type { Answer } from "../tui/before-session.ts";
import { projectDirs } from "../workspace.ts";
import { chooseKalfa, hasMoved, markMoved, usesKalfa } from "./choice.ts";
import { earlierCount, type MoveReport, moveEarlier } from "./earlier.ts";
import { type KalfaModule, loadModules, switchModules } from "./modules.ts";
import { findKalfa, kalfa } from "./program.ts";

/** Who asks you, and tells you what goes on. */
export interface Asker {
	ask(question: string, answers: readonly Answer[]): Promise<string | undefined>;
	/** The names of the Modules you left on, or nothing where you leave them as they are. */
	pick(modules: readonly KalfaModule[]): Promise<ReadonlySet<string> | undefined>;
	/** What goes on for a while. */
	doing(line: string): void;
	/** What came of it. */
	say(line: string): void;
}

const PLAIN = "Castro is a plain agent; /kalfa changes that any time";

const KINDS = { task: "task", rule: "rule", record: "memory record", note: "note" } as const;

/** What a move brings, as 3 tasks, 1 rule. */
export function countedMove({ added }: Pick<MoveReport, "added">): string {
	return Object.entries(KINDS)
		.map(([kind, name]) => ({ name, count: added.filter((each) => each.kind === kind).length }))
		.filter(({ count }) => count > 0)
		.map(({ name, count }) => `${count} ${name}${count === 1 ? "" : "s"}`)
		.join(", ");
}

const titlesOn = (modules: readonly KalfaModule[]): string =>
	modules
		.filter(({ isOn }) => isOn)
		.map(({ title }) => title)
		.join(", ");

/** Asks how agents should work, and sets that up; says whether anything changed. */
export async function chooseWorkflow(asker: Asker, home: string = homedir()): Promise<boolean> {
	const isOn = usesKalfa(home);
	const here = findKalfa(process.env, home)
		? await loadModules(home).catch((error: Error) => ({ fault: error.message }))
		: undefined;
	if (here && "fault" in here) return await askWithoutAnswer(asker, here.fault, home);
	const first: Answer = isOn
		? { value: "keep", label: "Leave it as it is", about: titlesOn(here ?? []) }
		: here
			? { value: "on", label: "As kalfa is set up on this Mac", about: titlesOn(here) }
			: { value: "on", label: "Recommended", about: "Tasks and notes, rules, memory, and no push to main" };
	const canMove = isOn && !hasMoved(home) && earlierCount(home) > 0;
	const answer = await asker.ask(isOn ? "Agents work by kalfa here" : "How should agents work here?", [
		first,
		{ value: "choose", label: "Choose", about: "Pick the parts yourself" },
		...(canMove
			? [{ value: "move", label: "Move in what Castro kept before", about: "Tasks, ideas and lessons" }]
			: []),
		{ value: "off", label: "None", about: isOn ? `${PLAIN}. What kalfa keeps stays` : PLAIN },
	]);
	log("kalfa", `asked how agents should work: ${answer ?? "left"}`);
	switch (answer) {
		case "on":
		case "choose":
			return await turnOn(asker, here, answer === "choose", home);
		case "move":
			await offerMove(asker, home);
			return true;
		case "off":
			chooseKalfa("off", home);
			asker.say(PLAIN);
			return isOn;
		default:
			// Left unanswered as it is first asked, it is not asked at every start.
			if (!isOn) chooseKalfa("off", home);
			return false;
	}
}

/** Asks whether to go on with a kalfa that does not answer, which could not be turned off otherwise. */
async function askWithoutAnswer(asker: Asker, fault: string, home: string): Promise<boolean> {
	log("kalfa", `it does not say which Modules there are: ${fault}`);
	const answer = await asker.ask(`kalfa does not answer: ${fault}`, [
		{ value: "later", label: "Leave it as it is", about: "/kalfa asks again any time" },
		{ value: "off", label: "None", about: PLAIN },
	]);
	if (answer !== "off") return false;
	const wasOn = usesKalfa(home);
	chooseKalfa("off", home);
	asker.say(PLAIN);
	return wasOn;
}

async function turnOn(
	asker: Asker,
	here: KalfaModule[] | undefined,
	isPicked: boolean,
	home: string,
): Promise<boolean> {
	if (!here) {
		asker.doing("Installing kalfa…");
		// It brings Sigstore along, which nothing else needs.
		const { installKalfa } = await import("./install.ts");
		asker.say(`kalfa ${(await installKalfa()).version} is installed`);
	}
	if (isPicked) {
		const chosen = await asker.pick(here ?? (await loadModules(home)));
		if (!chosen) return false;
		await switchModules(chosen, home);
	}
	await setUpForCastro(home);
	chooseKalfa("on", home);
	asker.say(`Agents work by kalfa: ${titlesOn(await loadModules(home))}`);
	await offerMove(asker, home);
	return true;
}

/** Has kalfa put down what its Modules need on this machine beside settings, as the hooks of the agent's git. */
export async function setUpForCastro(home: string = homedir()): Promise<void> {
	await kalfa(["setup", "install", "--harness", "castro"], { cwd: home });
}

/** Offers to move in what Castro kept itself before, after a trial that writes nothing. */
async function offerMove(asker: Asker, home: string): Promise<void> {
	if (hasMoved(home) || earlierCount(home) === 0) return;
	const trial = await moveEarlier(true, home);
	const tellLeft = ({ left }: MoveReport) => {
		for (const { kind, id, why } of left) asker.say(`The ${kind} ${id} stayed behind: ${why}`);
	};
	if (trial.added.length === 0) tellLeft(trial);
	else {
		const answer = await asker.ask("Castro kept your tasks, ideas and lessons itself before. Move them into kalfa?", [
			{ value: "move", label: "Move them", about: `${countedMove(trial)}. Castro's own files stay where they are` },
			{ value: "later", label: "Not now", about: "/kalfa moves them any time" },
		]);
		if (answer !== "move") return;
		asker.doing("Moving them…");
		const moved = await moveEarlier(false, home);
		log("kalfa", `moved in ${countedMove(moved)} of ${projectDirs(home).length} projects`);
		asker.say(`Moved into kalfa: ${countedMove(moved)}`);
		tellLeft(moved);
	}
	markMoved(home);
}
