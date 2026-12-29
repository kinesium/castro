// A stand-in for kalfa in unit tests: a program that answers as a test says, and keeps what it was asked.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chooseKalfa } from "../../src/kalfa/choice.ts";
import { KALFA_VARIABLE } from "../../src/kalfa/program.ts";

export interface Asked {
	args: string[];
	input: string;
	cwd: string;
	session?: string;
}

/** What it prints for the commands that start with some words: text, a document, or why it refuses. */
type Answers = Record<string, string | object | { refuses: string }>;

const PROGRAM = `
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
const input = readFileSync(0, "utf8");
const dir = import.meta.dirname;
appendFileSync(dir + "/asked", JSON.stringify({ args, input, cwd: process.cwd(), session: process.env.KALFA_HARNESS_SESSION }) + "\\n");
const answers = JSON.parse(readFileSync(dir + "/answers", "utf8"));
const words = Object.keys(answers).find((each) => args.join(" ").startsWith(each));
const answer = words === undefined ? { refuses: "nobody said what to answer to " + args.join(" ") } : answers[words];
if (answer.refuses) {
	console.error("kalfa " + args.slice(0, 3).join(" ") + ": " + answer.refuses);
	process.exitCode = 1;
} else console.log(typeof answer === "string" ? answer : JSON.stringify(answer));
`;

/** Puts one in a folder and makes it this machine's kalfa, which you chose to use. */
export function standInKalfa(dir: string, answers: Answers): { asked: () => Asked[]; answer: (more: Answers) => void } {
	const program = join(dir, "kalfa.mjs");
	const said = { ...answers };
	const write = () => writeFileSync(join(dir, "answers"), JSON.stringify(said));
	writeFileSync(program, PROGRAM);
	writeFileSync(join(dir, "asked"), "");
	write();
	process.env[KALFA_VARIABLE] = program;
	chooseKalfa("on");
	return {
		asked: () =>
			readFileSync(join(dir, "asked"), "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as Asked),
		answer(more) {
			Object.assign(said, more);
			write();
		},
	};
}
