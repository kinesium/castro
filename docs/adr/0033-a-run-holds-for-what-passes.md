# A run holds for what passes, and goes on by itself

A run stopped for good at its account's limit, and a few seconds after its connection was lost, once pi had tried three times.
Both pass by themselves, but the work stood still until someone came back to it, which on a night or a few days away is most of the time an agent has.

Now such a run holds: it waits until what stopped it is over and sends the same request again, in the same turn.
At a limit that is the provider's reset, at a lost connection the moment the provider can be reached again, and for a provider that fails a while that grows with each failure in a row.
It is the default, and `[runs]` in `~/.castro/config.toml` turns either off.

What goes on after a reset should be small, since every step reads the whole context again.
So a run whose account has used 98% of a limit window hands off between two of its requests, while the account can still write the handoff, and its continued session goes on at once.
Where the limit came sooner, the run hands off as it goes on.

## Considered Options

- Ending the run and starting another later: what waits for a turn's end would take the work for finished, as kalfa does with a worker's result and Casterm with a pane to close after the turn, and the conversation would gain a message that says nothing.
- More of pi's own tries, up to a minute apart: it asks a spent account again and again, repeats a large request to a provider that fails for good, and cannot tell a lost connection from either.
- A process beside the agents that wakes them: against [ADR-0011](0011-no-background-service.md), and it would have to reach into each agent for what the agent knows itself.
- Moving to the next account in the list: still only by your choice ([ADR-0009](0009-accounts-allowed-per-project-and-switched-by-choice.md)); while a run holds, `/model` has it go on at once with the one you pick.
- Compacting in place before the limit: a summary piles up in one session, where a handoff starts a new one ([ADR-0005](0005-handoffs-renew-context-compaction-is-a-safety-net.md)).

## Consequences

- A run that holds is still under way for everything that asks: it counts as working, takes your messages for when it goes on, and Esc, `/new` and quitting stop it.
  The open session's record says that it holds, and until when.
- Castro does it with pi's extension API alone: as pi is about to settle a failed run, Castro takes the failed answer out of the context and has the run continue, and the next turn waits before its request, on the run's abort signal.
- A hold goes by the clock rather than by a timer, which stands still while the Mac sleeps, so a Mac that wakes after the reset goes on at once.
- An agent that restarts, or whose terminal goes away, takes its hold up again as it starts with the session, from the session's own entries; one you quit does not.
- Credit that ran out comes back with a payment rather than with time, so there Castro still asks which model carries the work on.
- While a run works or holds, Castro keeps the Mac from going to sleep by itself, with macOS's own `caffeinate`; closing the lid still does.
