// The scenes of Castro's terminal UI that pictures are taken of (look.ts).
import type { LookReply, Scene } from "./stage.ts";

const THINKING = `The user wants the limit to slide instead of resetting on the minute. Right now \`allows\` buckets calls by clock minute, so 120 calls at 11:59:59 and 120 more at 12:00:01 both pass.

A sliding window needs the time of each call. We already keep \`seen\`, so the change is small: keep the calls of the last 60 seconds and count those.

**Checking who calls it**

\`handle\` in server.ts passes \`now\`, so tests can move the clock. Nothing else reads \`seen\`, which means its meaning can change without breaking anyone.

I should look at the file first, then edit, then run the tests.`;

/** Some weeks of sessions in several projects, with the usage of a subscription that has two windows and of an API key. */
function weeksOfWork(): Record<string, string> {
	const DAY = 24 * 60 * 60 * 1000;
	const worked: [project: string, task: string, model: string, share: number][] = [
		["harbor", "sliding-limit", "claude-opus-5-6", 1],
		["lighthouse", "lamp-hours", "claude-opus-5-6", 0.62],
		["tide-tables", "next-june", "claude-haiku-5", 0.2],
		["field-notes", "search", "gpt-6-codex", 0.12],
	];
	const files: Record<string, string> = {
		"agent/auth.json": JSON.stringify({
			"anthropic-look": { type: "api_key", key: "look" },
			anthropic: { type: "oauth", access: "a", refresh: "b", expires: Date.now() + DAY },
			openai: { type: "api_key", key: "look" },
		}),
		"usage/limit-windows/anthropic.json": JSON.stringify({
			provider: "anthropic",
			plan: "max",
			updated: Date.now() - 60_000,
			source: "usage endpoint",
			windows: [
				{ kind: "session", label: "5h", used: 46, resetsAt: Date.now() + DAY / 11, length: (DAY * 5) / 24 },
				{ kind: "weekly", label: "week", used: 21, resetsAt: Date.now() + 5 * DAY, length: 7 * DAY },
			],
		}),
		"accounts.json": JSON.stringify({
			accounts: [
				{ id: "anthropic", provider: "anthropic", name: "studio" },
				{ id: "openai", provider: "openai", name: "openai-key" },
			],
			retired: [],
		}),
	};
	for (const [index, [project, task, model, share]] of worked.entries()) {
		const provider = model.startsWith("claude") ? "anthropic" : "openai";
		const start = Date.now() - 80 * DAY;
		const entries: object[] = [
			{
				type: "session",
				version: 3,
				id: `s${index}`,
				timestamp: new Date(start).toISOString(),
				cwd: `/work/${project}`,
			},
			{ type: "custom", customType: "castro-task", data: { id: task }, timestamp: new Date(start).toISOString() },
		];
		for (let day = 80; day >= 0; day--) {
			const time = Date.now() - day * DAY;
			const isWeekend = [0, 6].includes(new Date(time).getDay());
			const total = share * (isWeekend ? 0.2 : 1) * (22 + 16 * Math.sin(day * 1.7 + index) + 6 * Math.cos(day * 0.4));
			if (total <= 1) continue;
			const cost = { input: 0, output: total, cacheRead: 0, cacheWrite: 0, total };
			const usage = { input: 900, output: 42_000, cacheRead: 9_000_000, cacheWrite: 80_000, totalTokens: 0, cost };
			const message = { role: "assistant", content: [], provider, model, usage, stopReason: "stop", timestamp: time };
			entries.push({
				type: "message",
				id: `m${day}`,
				parentId: null,
				timestamp: new Date(time).toISOString(),
				message,
			});
		}
		files[`agent/sessions/--work-${project}--/2026_${index}.jsonl`] = entries
			.map((entry) => `${JSON.stringify(entry)}\n`)
			.join("");
	}
	return files;
}

const SLIDING: LookReply[] = [
	{
		thinking: THINKING,
		text: "The limit counts calls by the clock's minute, so a burst across the boundary gets through twice. I'll read the code and make the window slide.",
		calls: [
			["read", { path: "src/limit.ts" }],
			["read", { path: "src/server.ts" }],
			["bash", { command: "rg -n 'allows|seen' src" }],
		],
	},
	{
		thinking: "Only `limit.ts` needs to change. Filter by age rather than by bucket.",
		calls: [
			[
				"edit",
				{
					path: "src/limit.ts",
					edits: [
						{
							oldText:
								"	const minute = Math.floor(now / 60_000);\n	limit.seen = limit.seen.filter((call) => Math.floor(call / 60_000) === minute);",
							newText: "	limit.seen = limit.seen.filter((call) => now - call < WINDOW_MS);",
						},
						{
							oldText: "/** Whether a key may call now. */",
							newText:
								"/** How long a call counts against the limit. */\nconst WINDOW_MS = 60_000;\n\n/** Whether a key may call now. */",
						},
					],
				},
			],
			["bash", { command: "npm test" }],
		],
	},
	{
		text: `The limit now slides: a call counts for 60 seconds from when it was made, whatever the clock says.

- **\`src/limit.ts\`** keeps the calls of the last minute and drops older ones as it checks.
- \`handle\` in \`src/server.ts:5\` needed no change, since it already passes \`now\`.

| Case | Before | After |
| --- | --- | --- |
| 120 calls, then 1 | refused | refused |
| 120 at 11:59:59, 1 at 12:00:01 | **allowed** | refused |

\`\`\`ts
limit.seen = limit.seen.filter((call) => now - call < WINDOW_MS);
\`\`\`

All 4 tests pass. Want me to cover the boundary with a test of its own?`,
	},
];

/** What the agent runs to start a task and say where it stands. */
const startTask = (id: string, goal: string, doneWhen: string, steps: string[]) =>
	`kalfa planner task start "${goal}" --task ${id} --done-when "${doneWhen}"\nkalfa planner task update <<'EOF'\n**Steps:**\n${steps.map((step) => `- ${step}`).join("\n")}\nEOF`;

const TASKS: LookReply[] = [
	{
		calls: [
			[
				"bash",
				{
					command: startTask("tide-tables --no-branch", "Harbor serves the tides of each quay", "the page shows them", [
						"[x] Read the almanac",
						"[ ] Serve it",
						"[ ] Cache it for a day",
					]),
				},
			],
		],
	},
	{
		calls: [
			[
				"bash",
				{
					command: startTask(
						"sliding-limit",
						"A burst across the minute no longer gets through twice",
						"a test shows it",
						["[x] Find who counts", "[x] Slide the window", "[ ] Test the boundary"],
					),
				},
			],
			[
				"bash",
				{
					command:
						'kalfa planner note add --title "Say when the next slot is free" <<< "Answer 429 with Retry-After"; kalfa planner note add --title "A page with every key\'s use" <<< "One page, no login"',
				},
			],
			[
				"bash",
				{
					command:
						'kalfa rules add --layer project --summary "Run the tests with STEP=0 here, which skips their waits" <<< "test.js waits a quarter of a second for each test; STEP=0 turns that off."',
				},
			],
			["history", { action: "line", line: "Made the limit's window slide" }],
		],
	},
	{ text: "Both tasks are written down, with two notes for later." },
];

const QUESTIONS: LookReply = {
	thinking: "Where the calls are kept decides how much of this has to change. That is not mine to choose.",
	text: "Two things decide how this goes, and both are yours.",
	calls: [
		[
			"ask",
			{
				questions: [
					{
						name: "Storage",
						question: "Where should the calls be kept?",
						options: [
							{
								label: "In memory",
								about: "As now. A restart forgets them, and each server counts for itself.",
								recommended: true,
								sample: "```ts\nconst limits = new Map<string, Limit>();\n```",
							},
							{
								label: "In Redis",
								about: "Every server counts together. One more thing to run.",
								sample:
									"```ts\nawait redis.zadd(key, now, id);\nawait redis.zremrangebyscore(key, 0, now - WINDOW_MS);\n```",
							},
							{ label: "In a file", about: "Outlives a restart, but only one server may write it." },
						],
					},
					{
						name: "Answer",
						question: "What does a refused call get?",
						several: true,
						options: [
							{ label: "429 alone", about: "As now." },
							{ label: "Retry-After", about: "When the oldest call leaves the window." },
							{ label: "A body that says why" },
						],
					},
				],
			},
		],
	],
};

const FAILING: LookReply[] = [
	{
		text: "I'll look for the boundary's test first.",
		calls: [
			["bash", { command: "ls src/limits && cat src/limits/boundary.ts" }],
			["read", { path: "src/missing.ts" }],
			[
				"bash",
				{ command: "node -e \"console.log('checking'); console.error('error: no boundary test'); process.exit(3)\"" },
			],
			["edit", { path: "src/limit.ts", edits: [{ oldText: "not there", newText: "either" }] }],
		],
	},
	{
		calls: [
			[
				"write",
				{
					path: "src/boundary.ts",
					content: Array.from({ length: 24 }, (_, at) => `export const at${at} = ${at};`).join("\n"),
				},
			],
		],
	},
	{ error: "529 overloaded_error: Overloaded" },
];

/** Thoughts, commands and searches that are longer than a screen is wide. */
const LONG: LookReply[] = [
	{
		thinking:
			"I'm reading \"clear the caches\" as the build cache I mentioned, though the plural makes me wonder whether there are other caches here worth clearing. I'll look before I remove anything.",
		text: "I'll check that nothing builds into the cache, and what other caches there are.",
		calls: [
			[
				"bash",
				{
					command:
						'echo "--- building now?"; ps -axo pid,etime,command | grep -E "[c]argo |[r]ustc |[r]ust-analyzer|script/[b]undle|script/[d]rive" | cut -c1-140; echo "--- in the cache"; ls -la src | tail -2',
				},
			],
			[
				"history",
				{
					action: "search",
					words:
						"cache harbor build test boundary almanac tides quay limit window sliding minute clock burst calls server handle keys allowed refused slot retry",
				},
			],
			[
				"bash",
				{
					command: `python3 - <<'EOF'\nimport os\n${Array.from({ length: 9 }, (_, at) => `print(${at}, os.sep)`).join("\n")}\nEOF`,
				},
			],
			["bash", { command: "ls src" }],
		],
	},
	{
		thinking: "Nothing builds, so it can go.",
		calls: [
			[
				"bash",
				{
					command:
						'echo "--- how the caches were made"; node -e "console.error(\'error: no such cache\'); process.exit(3)" -- --cache-folder /tmp/harbor-build-cache --also /tmp/harbor-test-cache --keep-newest 2 --verbose',
				},
			],
			[
				"bash",
				{
					command: `for folder in ${Array.from({ length: 34 }, (_, at) => `/tmp/harbor-cache-${at + 1}`).join(" ")}; do test -d "$folder" && du -sh "$folder"; done; echo "nothing is left"`,
				},
			],
			[
				"bash",
				{
					command:
						'sleep 1; echo "--- cleaning"; rm -rf /tmp/harbor-build-cache /tmp/harbor-test-cache; ls -d /tmp/harbor-* 2>/dev/null || echo "all of them are gone"; sleep 4; echo "--- after"; ls -d src test.js package.json README.md',
				},
			],
		],
	},
	{ text: "The caches are gone. The next build starts from nothing, which takes about two minutes longer." },
];

export const SCENES: Record<string, Scene> = {
	start: {
		replies: TASKS,
		play: async (stage) => {
			await stage.wait(900);
			await stage.shot("opening");
			await stage.wait(1600);
			await stage.shot("empty");
			await stage.press("ctrl+o");
			await stage.wait(700);
			await stage.shot("about");
			await stage.press("ctrl+o");
			await stage.send("Write down what is open.");
			await stage.until(/two\s+notes/, 20_000);
			await stage.wait(1500);
			await stage.shot("tasks");
			await stage.send("/new");
			await stage.wait(3500);
			await stage.shot("landing");
			await stage.press("down");
			await stage.wait(900);
			await stage.shot("task");
			await stage.press("escape");
			stage.type("Let the");
			await stage.wait(900);
			await stage.shot("writing");
		},
	},
	turn: {
		size: [110, 46],
		replies: SLIDING,
		play: async (stage) => {
			await stage.wait(1200);
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.wait(1200);
			await stage.shot("thinking");
			await stage.until("passing", 30_000);
			await stage.shot("tools");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(1200);
			await stage.shot("done");
			await stage.press("ctrl+t");
			await stage.wait(600);
			await stage.press("page-up");
			await stage.wait(600);
			await stage.shot("thoughts");
			await stage.press("ctrl+t", "ctrl+o");
			await stage.wait(600);
			await stage.shot("open");
		},
	},
	// What was used lately, by day, by week and of one day.
	usage: {
		size: [110, 44],
		replies: [],
		settings: weeksOfWork(),
		play: async (stage) => {
			await stage.wait(900);
			await stage.send("/usage");
			await stage.until("Last 14 days", 20_000);
			await stage.wait(1500);
			await stage.shot("days");
			await stage.press("left", "left", "left", "tab");
			await stage.wait(900);
			await stage.shot("day");
			await stage.press("tab", "tab");
			stage.type("w");
			await stage.wait(900);
			await stage.shot("weeks");
		},
	},
	ask: {
		replies: [QUESTIONS, { text: "In memory then, with Retry-After." }],
		play: async (stage) => {
			await stage.send("Make the limit fair.");
			await stage.until("Where should", 20_000);
			await stage.wait(900);
			await stage.shot("form");
			await stage.press("down");
			await stage.wait(500);
			await stage.shot("sample");
			await stage.press("tab");
			stage.type("one more server is fine");
			await stage.wait(300);
			await stage.shot("note");
			await stage.press("enter", "enter");
			await stage.wait(500);
			await stage.press("space", "down", "space");
			await stage.wait(500);
			await stage.shot("several");
			await stage.press("enter");
			await stage.wait(500);
			await stage.shot("review");
			await stage.press("enter");
			await stage.until("In memory then", 20_000);
			await stage.wait(1500);
			await stage.shot("answered");
		},
	},
	propose: {
		replies: [SLIDING[1] as LookReply, { text: "Left as it was." }],
		play: async (stage) => {
			stage.type("/ask on");
			await stage.wait(500);
			await stage.press("escape", "enter");
			await stage.wait(400);
			await stage.send("Let the minute slide.");
			await stage.until("Accept it", 20_000);
			await stage.wait(700);
			await stage.shot("edit");
			await stage.press("down", "down", "enter");
			stage.type("keep the bucket");
			await stage.wait(300);
			await stage.shot("reject");
			await stage.press("enter");
			await stage.until("Left as it was", 20_000);
			await stage.wait(1200);
			await stage.shot("rejected");
		},
	},
	failing: {
		size: [110, 46],
		replies: FAILING,
		play: async (stage) => {
			await stage.send("Where is the boundary tested?");
			await stage.wait(6000);
			await stage.shot();
			await stage.send("!npm test");
			await stage.until("passing", 20_000);
			await stage.wait(1200);
			await stage.shot();
			await stage.send("!!ls nowhere");
			await stage.wait(1200);
			await stage.shot();
		},
	},
	holding: {
		size: [110, 40],
		replies: [
			SLIDING[0] as LookReply,
			{ limitMs: 2 * 3_600_000 + 13 * 60_000 },
			{ limitMs: 1500 },
			SLIDING[1] as LookReply,
			{ error: "fetch failed" },
			{ error: "fetch failed" },
			{ error: "fetch failed" },
			{ error: "fetch failed" },
			{ text: "The minute slides now." },
		],
		settings: { "agent/settings.json": '{ "retry": { "baseDelayMs": 700 } }' },
		play: async (stage) => {
			await stage.wait(1200);
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("On hold until", 30_000);
			await stage.wait(900);
			await stage.shot("limit");
			await stage.press("enter");
			await stage.wait(1200);
			await stage.shot("again");
			await stage.until("Retrying", 40_000);
			await stage.shot("retrying");
			await stage.until("could not be reached", 30_000);
			await stage.wait(900);
			await stage.shot("connection");
			await stage.press("enter");
			await stage.until("The minute slides now", 30_000);
			await stage.wait(1500);
			await stage.shot("done");
		},
	},
	long: {
		size: [150, 48],
		replies: LONG,
		play: async (stage) => {
			await stage.wait(1200);
			await stage.send("clear the caches");
			await stage.until("--- cleaning", 40_000);
			await stage.wait(1500);
			await stage.shot("running");
			await stage.until("The caches are gone", 30_000);
			await stage.wait(1500);
			await stage.shot("done");
			await stage.press("ctrl+o");
			await stage.wait(600);
			await stage.shot("open");
		},
	},
	menus: {
		replies: [],
		play: async (stage) => {
			stage.type("/");
			await stage.wait(700);
			await stage.shot("commands");
			await stage.press("backspace");
			stage.type("look at @src");
			await stage.wait(900);
			await stage.shot("files");
			for (let at = 0; at < 12; at++) await stage.press("backspace");
			for (const command of ["model", "settings", "hotkeys", "resume", "login"]) {
				await stage.send(`/${command}`);
				await stage.wait(1500);
				await stage.shot(command);
				await stage.press("escape");
				await stage.wait(300);
				if (command === "login") await stage.press("escape");
			}
		},
	},
	sheets: {
		replies: [...TASKS, ...SLIDING],
		play: async (stage) => {
			await stage.send("Write down what is open.");
			await stage.until(/two\s+notes/, 20_000);
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(900);
			for (const command of ["task", "note", "learned", "sessions", "usage", "review", "background", "history limit"]) {
				await stage.send(`/${command}`);
				await stage.wait(1300);
				await stage.shot(command.split(" ")[0]);
				await stage.press("escape");
				await stage.wait(300);
			}
			await stage.send("/task finish");
			await stage.wait(300);
			await stage.press("enter");
			await stage.wait(1500);
			await stage.shot("finish");
		},
	},
	// The air around the lamp, which moves for as long as the lamp breathes.
	air: {
		replies: [],
		play: async (stage) => {
			await stage.wait(4000);
			await stage.film("moves", 4000);
		},
	},
	// Choosing a theme in a terminal that has none of its own, which wears each one gone to.
	themes: {
		terminal: "ghostty",
		replies: SLIDING,
		play: async (stage) => {
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(900);
			await stage.send("/look");
			await stage.wait(900);
			for (const theme of ["ember", "deep-water", "agent-light", "smoke", "plum", "frost", "own"]) {
				await stage.shot(theme);
				await stage.press("down");
				await stage.wait(300);
			}
		},
	},
	// Choosing how agents work, with a task and a lesson that Castro kept itself before.
	kalfa: {
		replies: [],
		settings: {
			"kalfa.json": JSON.stringify({ use: "off" }),
			"projects/harbor-3f9a1c2e/project.json": JSON.stringify({ identity: "github.com/ana/harbor" }),
			"projects/harbor-3f9a1c2e/tasks/tide-tables/task.md":
				"---\nstatus: open\n---\n# tide-tables\n\n## Goal\n\nHarbor serves the tides of each quay\n",
			"lessons/skip-waits.md": "---\nstatus: accepted\n---\n# Run the tests with STEP=0 here\n",
		},
		play: async (stage) => {
			await stage.send("/kalfa");
			await stage.until("How should agents work", 10_000);
			await stage.wait(700);
			await stage.shot("question");
			await stage.press("down", "enter");
			await stage.until("What agents work by", 10_000);
			await stage.press("down", "down", "down", "down");
			await stage.wait(700);
			await stage.shot("parts");
			await stage.press("enter");
			await stage.until("Move them into kalfa", 20_000);
			await stage.wait(700);
			await stage.shot("move");
			await stage.press("enter");
			await stage.wait(4000);
			await stage.shot("done");
		},
	},
	// pi's other mode, whose page is the terminal's own scrollback.
	regular: {
		replies: [...SLIDING, QUESTIONS],
		settings: { "agent/settings.json": JSON.stringify({ tuiMode: "regular" }) },
		play: async (stage) => {
			await stage.wait(900);
			await stage.shot("landing");
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("Editing", 20_000);
			await stage.shot("working");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(900);
			await stage.shot("done");
			await stage.send("Make it fair.");
			await stage.until("Where should", 20_000);
			await stage.wait(500);
			await stage.shot("form");
			await stage.press("escape");
			await stage.wait(600);
			await stage.send("/task");
			await stage.wait(900);
			await stage.shot("sheet");
		},
	},
	resumed: {
		size: [110, 46],
		replies: [...SLIDING, { thinking: "They want it stopped.", text: "Long ".repeat(400) }],
		play: async (stage) => {
			await stage.send("The limit counts calls by the clock. Let the minute slide.");
			await stage.until("boundary with a test", 30_000);
			await stage.wait(600);
			await stage.send("Tell me at length.");
			await stage.until("Long Long", 20_000);
			stage.type("and then the tides");
			await stage.press("enter");
			await stage.wait(300);
			await stage.shot("queued");
			await stage.press("escape");
			await stage.wait(900);
			await stage.shot("stopped");
			await stage.press("ctrl+c");
			await stage.send("/new");
			await stage.wait(900);
			await stage.send("/resume");
			await stage.wait(1200);
			await stage.shot("sessions");
			await stage.press("enter");
			await stage.wait(1200);
			await stage.shot("again");
			await stage.press("ctrl+t", "page-up", "page-up");
			await stage.wait(600);
			await stage.shot("thoughts");
		},
	},
};
