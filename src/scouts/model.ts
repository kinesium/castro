// Which model scouts run on (ADR-0035): the one your settings name, or else the cheapest of the session's own maker and
// generation, on the session's account, since looking around takes many steps and little thought.

/** What counts of a model, of all that pi's catalog has. */
export interface ModelFacts {
	provider: string;
	id: string;
	contextWindow: number;
	cost: { output: number };
	/** Only a chat model has none or says so. */
	type?: string;
}

/** The room a scout needs for what it reads. */
const LEAST_CONTEXT = 200_000;

/** Who makes a model, and its generation, by its id: that of eu.anthropic.claude-haiku-5-5 is 5, and deepseek-flash has none. */
function lineage(id: string): { maker: string; generation: number | undefined } {
	const [, maker = id, rest = ""] = /^((?:.*\/)?(?:[a-z]+\.)*[a-z]+)(.*)$/.exec(id) ?? [];
	const generation = /\d+/.exec(rest)?.[0];
	return { maker, generation: generation === undefined ? undefined : Number(generation) };
}

/** The model by its id, or by its provider's before it: on the session's account first. */
function named<M extends ModelFacts>(usable: readonly M[], session: M, name: string): M | undefined {
	const own = usable.filter((model) => model.provider === session.provider);
	return [...own, ...usable].find((model) => model.id === name || `${model.provider}/${model.id}` === name);
}

/** The model that scouts of a session run on; the session's own where its account has no smaller one. */
export function scoutModel<M extends ModelFacts>(usable: readonly M[], session: M, wanted?: string): M {
	const found = wanted === undefined ? undefined : named(usable, session, wanted);
	if (found) return found;
	const { maker, generation } = lineage(session.id);
	const smaller = usable.filter((model) => {
		const its = lineage(model.id);
		return (
			model.provider === session.provider &&
			(model.type ?? "chat") === "chat" &&
			its.maker === maker &&
			(its.generation === undefined || generation === undefined || its.generation === generation) &&
			model.contextWindow >= LEAST_CONTEXT &&
			// A price of nothing is one that is not known.
			model.cost.output > 0 &&
			model.cost.output < session.cost.output
		);
	});
	// A variant for one trade costs the same as the model itself, and has a longer name.
	return (
		smaller.sort((one, other) => one.cost.output - other.cost.output || one.id.length - other.id.length)[0] ?? session
	);
}
