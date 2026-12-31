import { describe, expect, it } from "vitest";
import { type ModelFacts, scoutModel } from "./model.ts";

const model = (provider: string, id: string, output: number, more: Partial<ModelFacts> = {}): ModelFacts => ({
	...{ provider, id, contextWindow: 1_000_000, cost: { output } },
	...more,
});
const MODELS = [
	model("anthropic", "claude-opus-5-6", 20),
	model("anthropic", "claude-sonnet-5-6", 10),
	model("anthropic", "claude-haiku-5-5", 0.5),
	model("anthropic", "claude-haiku-4-5", 0.4, { contextWindow: 200_000 }),
	model("anthropic-2", "claude-haiku-5-5", 0.5),
	model("openai", "gpt-6.3-astra", 40),
	model("openai", "gpt-6-luna-healthcare", 0.5),
	model("openai", "gpt-6-luna", 0.5),
	model("openai", "gpt-6-tiny", 0.1, { contextWindow: 32_000 }),
	model("openai", "gpt-6-image", 0.2, { type: "image" }),
	model("openai", "gpt-5.4-nano", 1.25),
	model("deepseek", "deepseek-v4-pro", 4),
	model("deepseek", "deepseek-flash", 1.2),
	model("openrouter", "anthropic/claude-opus-5.6", 20),
	model("openrouter", "anthropic/claude-haiku-5.5", 0.5),
	model("openrouter", "deepseek/deepseek-flash", 0.1),
	model("amazon-bedrock", "eu.anthropic.claude-opus-5-6", 22),
	model("amazon-bedrock", "eu.anthropic.claude-haiku-5-5", 0.55),
	model("amazon-bedrock", "amazon.nova-lite-v1:0", 0.24),
	model("xai", "grok-4.7", 6),
	model("kimi", "k3.1-pro", 10),
	model("kimi", "k3.2-flash", 0),
];
const chosen = (provider: string, id: string, wanted?: string) => {
	const session = MODELS.find((each) => each.provider === provider && each.id === id) as ModelFacts;
	const { provider: on, id: name } = scoutModel(MODELS, session, wanted);
	return `${on} ${name}`;
};

describe("the model of a session's scouts", () => {
	it.each([
		["anthropic", "claude-opus-5-6", "anthropic claude-haiku-5-5"],
		["openai", "gpt-6.3-astra", "openai gpt-6-luna"],
		["deepseek", "deepseek-v4-pro", "deepseek deepseek-flash"],
		["openrouter", "anthropic/claude-opus-5.6", "openrouter anthropic/claude-haiku-5.5"],
		["amazon-bedrock", "eu.anthropic.claude-opus-5-6", "amazon-bedrock eu.anthropic.claude-haiku-5-5"],
	])("is the small one of the same maker and generation, for %s %s", (provider, id, expected) => {
		expect(chosen(provider, id)).toBe(expected);
	});

	it("is the session's own where its account has no smaller one, or none whose price is known", () => {
		expect(chosen("xai", "grok-4.7")).toBe("xai grok-4.7");
		expect(chosen("kimi", "k3.1-pro")).toBe("kimi k3.1-pro");
		expect(chosen("anthropic", "claude-haiku-5-5")).toBe("anthropic claude-haiku-5-5");
	});

	it("is the one your settings name, on the session's account first, unless nobody offers it", () => {
		expect(chosen("anthropic", "claude-opus-5-6", "claude-sonnet-5-6")).toBe("anthropic claude-sonnet-5-6");
		expect(chosen("anthropic", "claude-opus-5-6", "anthropic-2/claude-haiku-5-5")).toBe("anthropic-2 claude-haiku-5-5");
		expect(chosen("anthropic", "claude-opus-5-6", "gpt-6-luna")).toBe("openai gpt-6-luna");
		expect(chosen("anthropic", "claude-opus-5-6", "gone")).toBe("anthropic claude-haiku-5-5");
	});
});
