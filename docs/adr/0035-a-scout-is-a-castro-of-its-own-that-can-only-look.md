# A scout is a castro of its own that can only look

[ADR-0008](0008-scouts-helpers-and-one-writer-per-workspace.md) decided on scouts: hidden, read-only and short-lived, each with one question and a short answer, on a cheaper model.
Every leading harness has such helpers by now, and what the web and a large project give an agent to read is what fills its context fastest.

The agent has one tool for them, `scout`, which takes up to six questions at once.
Each goes to a castro in print mode, as a process of its own beside the agent, with pi's tools that only look, the editor's definitions and usages in Casterm, and the search tools of a web package that is installed.
The agent gets back the answers and nothing else; the page has a line for each scout while it is out, and the answers once you open the step.

They run on the session's own account, so the account list of a folder holds for them too.
Their model is the cheapest of the session's maker and generation there, as Haiku for Opus, unless `model` under `[scouts]` names one.

## Considered Options

- An agent inside the agent's own process, by pi's SDK: it starts a quarter of a second sooner, but what it loads and reads shares the memory and the one thread of the agent that draws your screen, and a fault of it could end both.
- A list of small models by name: providers call theirs by names of their own, which change with each generation; the price is told by pi's catalog for nearly all of them.
- Scouts with bash, held to commands that only read: what a command does cannot be told from its text, and searching and reading need none.
- Scouts that know the project's instructions, rules and tasks: each would spend more on those than on its question, and whoever sends it can say what matters.
- One tool call for each scout: models then send them one after the other more often than not.

## Consequences

- A scout knows nothing of the conversation, so its question has to be whole, and the agent is told so.
- It leaves no session: what it read is gone with it, and its cost is in the session that sent it.
- What an extension registers with a name Castro does not know is no tool of a scout's, also where it only looks.
- Esc calls all of them back, and one that is not back after ten minutes is given up; the others' answers count.
