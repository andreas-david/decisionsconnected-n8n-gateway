# n8n-nodes-decisionsconnected

n8n community nodes for [DecisionsConnected](https://www.decisionsconnected.com/en/api), a decision log in which teams document decisions, their options and what depends on them.

With these nodes a workflow can **follow what the team decided**: branch by the chosen option, check whether a decision is made, ask the team a question, or draft a decision that a person then reviews and publishes.

The nodes never vote, decide or publish. They use the same API key as an AI participant in your project and have exactly the rights the project owner gave that key (read, drafts, comments).

[Installation](#installation) · [Credentials](#credentials) · [Decision Gateway](#decision-gateway) · [DecisionsConnected node](#decisionsconnected-node) · [Trigger](#decisionsconnected-trigger) · [Privacy](#privacy-and-limits) · [Examples](#examples)

## Installation

Follow the [community nodes installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) and install `n8n-nodes-decisionsconnected`.

## Credentials

1. In DecisionsConnected, a project owner adds an **AI participant** under *Participants*, picks the data scope and the rights (drafts, comments) and gets a key that starts with `dct_`. It is shown once.
2. In n8n create the credential **DecisionsConnected API** and paste the key. *Server URL* stays as it is.

One key belongs to one project. The credential test calls `GET /v1/projects`.

## Decision Gateway

A node with one input and several outputs, built from a decision:

1. Choose the credential and pick a decision **from the list**.
2. The node gets one output **Decision** and **one output per option** of that decision.
3. On every run it reads the current state of the decision.

![Decision Gateway with the outputs Decision and one output per option; only the output of the chosen option sends an item](docs/gateway-outputs.png)

| Output | What it sends |
|---|---|
| **Decision** | Always one item per input item, with the decision (`key`, `title`, `status`, `acceptedOption`, `needsReview`, `changeRequested`, `url`) and all `options` with `accepted` and `votes`. |
| **One per option** | `{ "option": "<title>", "result": true \| false }` |

The setting **Option Outputs** decides who sends:

- **Route** (default): only the output of the chosen option sends. The others stay empty, so you connect each branch directly and need no further check.
- **Report**: every option output sends an item, `true` for the chosen option and `false` for the others. Use an IF node on `result`.

While a decision is open or in voting, no option is chosen: in *Route* none sends, in *Report* all option outputs say `false`. The **Decision** output tells the status.

**Options change.** The outputs are fixed in the workflow, as in every n8n node. If someone adds an option later, pick the decision from the list again to get the new output. If the chosen option is not an output of the node, the run stops with *Outputs are out of date* instead of sending the items to a wrong branch. Options are matched by their key, so renaming an option does not break the workflow (the label on the output changes when you pick the decision again).

**By key.** If you give the decision by key (or by expression), the node has only the **Decision** output.

**Create Decision Draft.** The operation *Create Decision Draft* creates a draft with the title and options you give and then works like the gateway on that draft. The first run creates the draft, later runs find it again and create nothing twice. A person reviews, publishes and decides it in DecisionsConnected. Note that a test run in the editor creates the draft as well.

![Decision Gateway set to Create Decision Draft with a title, a description and two options](docs/gateway-create-draft.png)

## DecisionsConnected node

| Resource | Operations |
|---|---|
| Decision | Get, Get Many, **Check**, Get Impact, **Ask** |
| Draft | Create, Add Option |
| Comment | Create |
| Link | Propose |
| Graph | Get |
| Project | Get |

- **Check** returns `isDecided`, `status`, `acceptedOption`, `needsReview`, `changeRequested`, `affectedByChange` and `url`. With *Expected Option* it adds `matchesExpected`. Branch with an IF node.
- **Ask** looks for the same question first (`result: exists`, with the matches). If there is none, it creates a draft for the team with context, source, assumption and *Blocks Work* (`result: drafted`).
- **Create** operations send an idempotency key made from workflow, node, execution and item. Running the same execution again does not create anything twice.
- All operations can be used as a **tool for the n8n AI agent**.

## DecisionsConnected Trigger

Starts a workflow when something happens to a decision. It asks the API at the interval you set under *Poll Times* (every minute at the shortest), so a run starts up to a minute after the event. There are no webhooks.

| Event | When |
|---|---|
| `decided` | A decision was made. |
| `reopened` | A decision was reopened, the previous option no longer applies. |
| `change_requested` | A change request was made, the hearing is running. |
| `change_applied` | A change request was approved and carried out. |
| `review_needed` | A follow-up decision needs a check because its basis changed. |
| `published` | A new decision was published. |
| `due_soon`, `overdue` | The due date of an open decision is in three days or less, or has passed. |
| `link_requested`, `link_accepted`, `link_rejected` | A link between decisions was proposed, accepted or rejected. |
| `commented` | A new comment. |

Each item has `event` (`id`, `type`, `at`), `decision` (the current state with its options and `children`) and, where it fits, `previousOption`, `newOption`, `proposedOption`, `deviation`, `cause` and `reason` (data scope 2 and above). For `reopened`, `change_requested` and `change_applied` the item also has `impact`, the list of dependent decisions, so the workflow knows what to check or undo.

The workflow starts **from now on**: events from before it was activated are not replayed. The position (the last event ID) is kept in the static data of the workflow, so no event runs twice and none is lost across restarts. If the API is not reachable, the position stays and the next poll catches up. A test run in the editor shows the latest five events.

## Privacy and limits

- The key decides what the node sees: the data scope (1 to 3) limits descriptions, reasons and comments. Names of people are never included.
- In the **pseudonymised** mode of the AI participant, names and companies in texts are replaced by placeholders such as `[PERSON_1]`. Option titles then show placeholders, and write operations restore the originals. Use this mode if a language model in your workflow should not see real names.
- Rate limits: 1200 reads per hour per key, 30 drafts and links, 60 comments per hour.
- The API is in beta. See the [API overview](https://www.decisionsconnected.com/en/api).

## Examples

Import these workflows via *Import from file* ([`examples/`](examples)):

- `gate-a-deployment.json`: run a deployment only after a decision was made, and branch by the chosen option.
- `ask-the-team.json`: ask a question when a workflow needs an answer.

## Development

```bash
npm install
npm run dev     # starts n8n with the nodes and rebuilds on changes
npm run lint
npm run build
```

## License

[MIT](LICENSE)
