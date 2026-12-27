# Each session of an ACP client is a castro of its own

Zed, JetBrains' IDEs and others talk to any agent over the [Agent Client Protocol](https://agentclientprotocol.com), one agent process with several sessions at once.
Castro and pi keep much of a session's state for a whole process: its folder, its accounts, its background commands, its task, its record as an open session.

So `castro acp`, which the client starts, only speaks the protocol, and runs a `castro --mode rpc` for each session, in the session's folder.
pi's RPC mode, which is documented and unforked, gives it the session's events and takes its prompts, and it turns the one into the other without loading pi itself.

What pi's RPC does not tell, as the task's plan, the models of each account, a handoff's course or a proposed edit, Castro's extension in the session's process sends inside pi's own dialog messages: what it reports as a status under a key of its own, and what it asks as an input dialog whose placeholder holds the request.
They come in order with pi's events that way, on the one stream, so nothing is shown late or a prompt answered early.

It speaks version 1 of the protocol.

## Considered Options

- Every session in one process, on pi's SDK: every part of Castro that keeps something for its process would have to keep it per session, for the sake of 145 MB and a fifth of a second that each process costs.
- A second channel between the two processes, as Node's own: two channels keep no order between them, so a plan or an end could overtake the answer it belongs to.
- Version 2 of the protocol, in which work may start by itself: its SDK calls it experimental, Zed speaks it only behind a flag, and a client of version 2 gets version 1 back from an agent that has no other.
  Work that starts by itself is shown in version 1 too, as updates outside a prompt.
- The client's own file and terminal methods: version 2 drops them, and checkpoints, `/review` and the commands of a session work on the disk.
- The protocol written by hand rather than with its official SDK, which is 157 kB in the bundle and checks each message against the schema.

## Consequences

- A prompt of version 1 lasts until its work is done, so it is answered once the session rests: after its run, and where a handoff held it, after the run that answers it in the continued session.
- A session and those that continue it are one to the client, by the first one's id, which opens the latest; the session index records whose handoff a session starts with, to tell a continued session from a forked one.
- A session in a client counts as one you work in: it hands off, is listed by the orchestrator, and warns of a second agent in its checkout.
  Castro's own views stay in its terminal interface.
- An extension that waits for an answer as a session starts works only in a terminal, as pi's RPC mode takes answers only once the session runs; that session fails with a message that says so.
