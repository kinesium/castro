// What an ACP client lets you choose for a session: ask before editing as its mode, the model with its account, and how
// much it thinks. Clients from before config options know modes alone, so the mode is offered both ways.
import type { SessionConfigOption, SessionModeState } from "@agentclientprotocol/sdk";
import type { AcpOrder, Choices } from "./messages.ts";

const EDITS = "edit";
const ASKS = "ask";

const MODES = [
	{ id: EDITS, name: "Edit", description: "The agent edits files at once" },
	{ id: ASKS, name: "Ask before editing", description: "Each edit and write of the agent's waits for your answer" },
];

const modeOf = (choices: Choices) => (choices.asksBeforeEditing ? ASKS : EDITS);

export function sessionModes(choices: Choices): SessionModeState {
	return { currentModeId: modeOf(choices), availableModes: MODES };
}

/** A session on a model no account of the folder's list has, as one just taken off it, keeps it among its choices. */
function modelGroups({ accounts, model }: Choices) {
	const groups = accounts.map(({ id, name, models }) => ({
		group: id,
		name,
		options: models.map((each) => ({ value: each.id, name: each.name })),
	}));
	if (!model || groups.some(({ options }) => options.some(({ value }) => value === model))) return groups;
	return [{ group: "session", name: "This session", options: [{ value: model, name: model }] }, ...groups];
}

export function configOptions(choices: Choices): SessionConfigOption[] {
	const { model, levels, level } = choices;
	const options: SessionConfigOption[] = [
		{
			id: "mode",
			name: "Mode",
			category: "mode",
			type: "select",
			currentValue: modeOf(choices),
			options: MODES.map(({ id, name, description }) => ({ value: id, name, description })),
		},
	];
	if (model) {
		options.push({
			id: "model",
			name: "Model",
			category: "model",
			type: "select",
			currentValue: model,
			options: modelGroups(choices),
		});
	}
	if (levels.length > 1) {
		options.push({
			id: "thinking",
			name: "Thinking",
			category: "thought_level",
			type: "select",
			currentValue: levels.includes(level) ? level : (levels[0] as string),
			options: levels.map((value) => ({ value, name: value.charAt(0).toUpperCase() + value.slice(1) })),
		});
	}
	return options;
}

/** What choosing a value has the agent do, or undefined where the session does not offer it. */
export function orderOf(choices: Choices, option: string, value: unknown): AcpOrder | undefined {
	if (typeof value !== "string") return undefined;
	switch (option) {
		case "mode":
			return MODES.some(({ id }) => id === value) ? { asks: value === ASKS } : undefined;
		case "model":
			return choices.accounts.some(({ models }) => models.some(({ id }) => id === value)) || value === choices.model
				? { model: value }
				: undefined;
		case "thinking":
			return choices.levels.includes(value) ? { level: value } : undefined;
		default:
			return undefined;
	}
}
