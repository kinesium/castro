# kalfa is the workflow, and Castro a harness of it

Castro kept tasks, ideas, lessons and briefings of its own, and [kalfa](https://github.com/kinesium/kalfa) kept tasks, notes, rules and memory for Claude Code.
Two workflows had two words for each thing and two places to look, and what an agent learned in one never reached the other.

So what the work is, how agents should work and what they learned is kalfa's, for every harness, and Castro keeps what needs the running model, the screen or an account.
The line between them: **what should still hold after a change from Castro to Claude Code tomorrow is kalfa's.**

| kalfa's | Castro's |
|---|---|
| Tasks, plans and notes | Running the model, its tools and its sessions |
| Rules, and what was learned and decided | Everything drawn, and every question asked on screen |
| What an agent may not do | When the context is renewed, and the turn that does it |
| Sessions that give work to each other | Session history, checkpoints, review and undo |
| The same memory on several machines | Accounts, limits and what the use costs |

They meet in kalfa's contract, `docs/contract.md` in its repository, which any harness can speak:

- Castro asks what a session loads: skills, commands to ask before or to refuse, and variables for the agent's commands.
- It hands in what happens in a session, such as its start, your message, a command and a handoff, and gets back what the agent should read, what is refused and what to tell you.
- Its screens read tasks, notes and what was learned from kalfa's commands as JSON, and change them with its commands; Castro never reads or writes kalfa's files.
- It says what it does itself, renewing the context and showing its use, so kalfa's part for that stays out.

kalfa is yours to choose.
The first interactive `castro` run asks once, and `/kalfa` changes it any time: which of kalfa's Modules are on, or none, and then Castro is a plain agent without tasks.
Choosing it downloads kalfa's newest release, checked against its build provenance as Castro checks its own, unless the machine has a kalfa already, which Castro then uses as it is set up.
Its Modules are the machine's, so what is on holds in every harness that uses kalfa, but choosing in Castro writes no other harness's settings.

What Castro kept before moves into kalfa when you say yes to that, once kalfa is on, after a trial that says what would come; `castro kalfa move --dry-run` shows it by project.
Castro's own files stay where they were.

## Considered Options

- **kalfa inside Castro, as a library.** Two versions of it would share one storage on a machine where Claude Code uses kalfa too, and a write runs git and waits on a lock, which would stop the screen.
- **A pi extension of kalfa's, loaded by Castro.** pi's extension interface changes between its minor versions and Castro pins pi, so the two would have to be released together.
- **kalfa as an MCP server.** Its tools would sit in every session's cached prompt, and the events, rules and refusals would still need all of the above.
- **Both kept, with a bridge.** Two of everything would go on being built, and a bridge would have to join two sets of words.

## Consequences

- A call of kalfa takes 90 to 180 ms.
  Castro never waits for one while it draws: its screens show what kalfa said last, and ask again as its files change.
  Only a session's first run waits for kalfa's word on how it starts, 10 seconds at most, and a command of the agent that one of kalfa's Modules watches.
- A fault of kalfa never stops a session: Castro says it once, and goes on without it.
- The agent's `task`, `idea` and `lesson` tools are gone, and with them their definitions in every session's prompt; the agent runs kalfa's commands, as in any other harness, and keeps the session's own line with the `history` tool.
- An idea is a note, and a lesson a rule or a memory record, which count at once: `/learned` shows them afterwards and takes them back, since proposals waited unread.
  `/idea` and `/lessons` still work.
- It supersedes [ADR-0030](0030-castro-is-the-harness-alone.md) where that calls Castro the workflow too, and the parts of [ADR-0005](0005-handoffs-renew-context-compaction-is-a-safety-net.md) and [ADR-0008](0008-scouts-helpers-and-one-writer-per-workspace.md) on the task state, helpers and result notes, which are kalfa's Tasks and worker sessions; scouts stay Castro's.
