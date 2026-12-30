import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { standInKalfa } from "../../test/support/stand-in-kalfa.ts";
import { chooseKalfa, hasMoved, kalfaChoice } from "./choice.ts";
import { type Asker, chooseWorkflow } from "./choosing.ts";

let home: string;

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "castro-choosing-"));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

const entry = (name: string, title: string, on: string[], more: object = {}) => ({
	name,
	title,
	summary: title,
	on,
	requires: [],
	does: [],
	...more,
});

/** kalfa with tasks on by default, rules off, and a meter, which does what Castro does itself. */
const MODULES = {
	modules: [
		entry("meter", "Context meter", ["default"], { does: ["context-renewal", "usage"] }),
		entry("planner", "Tasks and notes", ["default"]),
		entry("rules", "Rules", []),
	],
};

function kalfaWith(more: Parameters<typeof standInKalfa>[1] = {}) {
	const dir = join(home, "program");
	mkdirSync(dir);
	return standInKalfa(dir, {
		"setup modules": MODULES,
		"setup install": "",
		"setup enable": "",
		"setup disable": "",
		...more,
	});
}

/** You, who give each answer in turn, and what you were asked and told. */
function you(answers: (string | undefined)[], picks: ReadonlySet<string> | undefined = undefined) {
	const asked: { question: string; answers: [string, string | undefined][] }[] = [];
	const told: string[] = [];
	const asker: Asker = {
		ask: async (question, offered) => {
			asked.push({ question, answers: offered.map(({ label, about }) => [label, about]) });
			return answers.shift();
		},
		pick: async () => picks,
		doing: () => {},
		say: (line) => told.push(line),
	};
	return { asker, asked, told };
}

describe("choosing how agents work", () => {
	it("offers kalfa as the Mac has it, without what Castro does itself, and sets it up for Castro alone", async () => {
		const kalfa = kalfaWith();
		const { asker, asked, told } = you(["on"]);
		expect(await chooseWorkflow(asker, home)).toBe(true);
		expect(asked).toEqual([
			{
				question: "How should agents work here?",
				answers: [
					["As kalfa is set up on this Mac", "Tasks and notes"],
					["Choose", "Pick the parts yourself"],
					["None", "Castro is a plain agent; /kalfa changes that any time"],
				],
			},
		]);
		expect(kalfaChoice(home)).toBe("on");
		expect(told).toEqual(["Agents work by kalfa: Tasks and notes"]);
		expect(kalfa.asked().map(({ args }) => args.join(" "))).toEqual([
			"setup modules --json",
			"setup install --harness castro",
			"setup modules --json",
		]);
	});

	it("turns the Modules you picked on and the others off, and changes nothing where you leave the list", async () => {
		const kalfa = kalfaWith();
		expect(await chooseWorkflow(you(["choose"]).asker, home)).toBe(false);
		expect(kalfaChoice(home)).toBeUndefined();
		await chooseWorkflow(you(["choose"], new Set(["rules"])).asker, home);
		expect(
			kalfa
				.asked()
				.map(({ args }) => args.join(" "))
				.filter((line) => /enable|disable/.test(line)),
		).toEqual(["setup enable rules", "setup disable planner"]);
	});

	it("is asked no more once you answered, also with none or not at all", async () => {
		kalfaWith();
		chooseKalfa("on", home);
		const { asker, asked } = you(["off"]);
		expect(await chooseWorkflow(asker, home)).toBe(true);
		expect(asked[0]?.answers[0]).toEqual(["Leave it as it is", "Tasks and notes"]);
		expect(kalfaChoice(home)).toBe("off");
		rmSync(join(home, ".castro"), { recursive: true });
		expect(await chooseWorkflow(you([undefined]).asker, home)).toBe(false);
		expect(kalfaChoice(home)).toBe("off");
	});

	it("can be turned off while kalfa does not answer, and is left as it is unless you say so", async () => {
		kalfaWith({ "setup modules": { refuses: "its settings cannot be read" } });
		chooseKalfa("on", home);
		const { asker, asked } = you([undefined, "off"]);
		expect(await chooseWorkflow(asker, home)).toBe(false);
		expect(kalfaChoice(home)).toBe("on");
		expect(asked[0]?.question).toBe("kalfa does not answer: its settings cannot be read");
		expect(await chooseWorkflow(asker, home)).toBe(true);
		expect(kalfaChoice(home)).toBe("off");
	});
});

describe("what Castro kept before kalfa did", () => {
	const project = () => join(home, ".castro", "projects", "shop-3f9a1c2e");

	function write(path: string, text: string): void {
		const file = join(home, ".castro", path);
		mkdirSync(join(file, ".."), { recursive: true });
		writeFileSync(file, text);
	}

	function kept(): void {
		write("projects/shop-3f9a1c2e/project.json", JSON.stringify({ identity: "github.com/ana/shop", main: "/w/shop" }));
		write(
			"projects/shop-3f9a1c2e/tasks/fix-login/task.md",
			'---\nid: 01a2\nstatus: finished\ncreated: 2026-12-01T09:00:00.000Z\nworked: 2026-12-03T10:00:00.000Z\nfinished: 2026-12-03T11:00:00.000Z\nbranches: ["fix/login"]\n---\n# fix-login\n\n## Goal\n\nPeople get\nin again\n\n## Plan\n\nFirst:\n- [x] Find it\n  in the form\n- [ ] Mend it\n\n## Decisions\n\nKeep the form:\n```md\n## Not a heading\n```\n\n## Open questions\n\n## Outcome\n\nMerged as #7\n\n## Mine\n\nA thought\n',
		);
		const lesson = (status: string, title: string) =>
			`---\nstatus: ${status}\nadded: 2026-12-02T09:00:00.000Z\n---\n# ${title}\n\nIts text.\n\n## Why\n\nIt took an hour.\n`;
		write("projects/shop-3f9a1c2e/lessons/posts-twice.md", lesson("proposed", "The form posts twice"));
		write("lessons/run-ci.md", lesson("accepted", "Run npm ci first"));
		write("lessons/old.md", lesson("retired", "No longer so"));
		write("ideas/a-tool.md", '---\nstatus: taken\nadded: 2026-12-02T09:00:00.000Z\ntasks: ["tool"]\n---\n# A tool\n');
	}

	const ADDED = [
		{ kind: "task", id: "fix-login", layer: "github.com/ana/shop" },
		{ kind: "rule", id: "run-ci", layer: "personal" },
	];

	it("is offered once kalfa is on, after a trial, and moves whole", async () => {
		kept();
		const kalfa = kalfaWith({ "setup import": { added: ADDED, there: [], left: [] } });
		const { asker, asked, told } = you(["on", "move"]);
		await chooseWorkflow(asker, home);
		expect(asked[1]).toEqual({
			question: "Castro kept your tasks, ideas and lessons itself before. Move them into kalfa?",
			answers: [
				["Move them", "1 task, 1 rule. Castro's own files stay where they are"],
				["Not now", "/kalfa moves them any time"],
			],
		});
		expect(told.at(-1)).toBe("Moved into kalfa: 1 task, 1 rule");
		const imports = kalfa.asked().filter(({ args }) => args[1] === "import");
		expect(imports.map(({ args }) => args.includes("--dry-run"))).toEqual([true, false]);
		expect(JSON.parse(imports[1]?.input ?? "")).toEqual({
			protocol: 1,
			from: "castro",
			tasks: [
				{
					folder: "/w/shop",
					id: "fix-login",
					goal: "People get in again",
					status: "closed",
					started: "2026-12-01T09:00:00.000Z",
					updated: "2026-12-03T10:00:00.000Z",
					closed: "2026-12-03T11:00:00.000Z",
					branches: ["fix/login"],
					steps: [
						{ text: "Find it in the form", done: true },
						{ text: "Mend it", done: false },
					],
					decisions: "Keep the form:\n```md\n## Not a heading\n```",
					questions: "",
					files: "",
					notes: "First:\n\nMine:\nA thought",
					result: "Merged as #7",
				},
			],
			rules: [{ id: "run-ci", text: "Run npm ci first\n\nIts text.\n\nWhy: It took an hour." }],
			records: [
				{
					folder: "/w/shop",
					id: "posts-twice",
					summary: "The form posts twice",
					body: "Its text.\n\nWhy: It took an hour.",
					created: "2026-12-02T09:00:00.000Z",
				},
			],
			notes: [
				{
					id: "a-tool",
					title: "A tool",
					state: "done",
					made: "2026-12-02T09:00:00.000Z",
					result: "Became the task tool",
				},
			],
		});
		// Castro's own files stay, and nothing is offered again.
		expect(existsSync(join(project(), "tasks", "fix-login", "task.md"))).toBe(true);
		expect(hasMoved(home)).toBe(true);
		const again = you(["keep"]);
		await chooseWorkflow(again.asker, home);
		expect(again.asked[0]?.answers.map(([label]) => label)).not.toContain("Move in what Castro kept before");
	});

	it("waits where you say not now, for /kalfa to offer", async () => {
		kept();
		kalfaWith({ "setup import": { added: ADDED, there: [], left: [] } });
		await chooseWorkflow(you(["on", "later"]).asker, home);
		expect(hasMoved(home)).toBe(false);
		const { asker, asked, told } = you(["move", "move"]);
		await chooseWorkflow(asker, home);
		expect(asked[0]?.answers.map(([label]) => label)).toContain("Move in what Castro kept before");
		expect(told).toEqual(["Moved into kalfa: 1 task, 1 rule"]);
		expect(JSON.parse(readFileSync(join(home, ".castro", "kalfa.json"), "utf8"))).toMatchObject({ use: "on" });
	});
});
