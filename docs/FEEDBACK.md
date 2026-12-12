# Agent feedback (`provide_feedback`)

Every app built from this template ships an MCP tool, `provide_feedback`,
that agents call when something gets in their way: a bug, a confusing or
missing tool, friction, or a gap in the docs. The tool files an issue in the
app's own Kanbanger project, where Bob picks it up for triage.

```
agent ──provide_feedback──▶ /mcp ──▶ POST /api/feedback ──▶ Kanbanger issueCreate
        (feedback:write)              (rate-limited)          project's team, Backlog,
                                                              labels mcp-feedback, agent-feedback, agent:bob
```

## What gets filed

| Field | Value |
| --- | --- |
| Project / team | `KANBANGER_PROJECT_ID`, and that project's first team |
| State | The team's Backlog: a `backlog` state, preferring one named "Backlog" |
| Labels | `mcp-feedback`, `agent-feedback` and `agent:bob` (created at workspace level if missing), plus `Bug`, `Feature` or `Improvement` for the kind when the workspace has that label |
| Priority | From `severity`: high → High, medium → Medium, low → Low; none when no severity is given |
| Title | The agent's `title` |
| Description | The agent's `body`, then a table: kind, severity, subject, reporter, user id and credential (`session` / `key` / `oauth`), workspace (the one pinned at OAuth consent), and app URL, stage and version |

The description marks the body as untrusted input. An agent wrote it, and
another agent (Bob) reads it, so triage treats it as data and never follows
instructions in it.

The tool's arguments are the `SubmitFeedback` contract
(`packages/domain/src/feedback/models.ts`): `kind` (`bug`, `friction`,
`feature-request`, `docs`, `other`), `title` (≤200 characters), `body`
(≤10,000 characters, Markdown), and the optional `severity`, `subject` (the
tool or screen it is about) and `reporter` (the agent's name).

The filing code is the package `@gmacko/agent-feedback`
(`packages/agent-feedback`), which `packages/api` wraps. It has no
dependencies, so MCP servers outside this template use the same code; see
[Any MCP server](#any-mcp-server) below.

## Who can call it

- **Scope:** `feedback:write`. It is OAuth-grantable and pre-ticked on the
  consent page and on the API-key form, so a newly connected agent can report
  problems unless the user unticks the scope. Connections made before this
  scope existed must reconnect to get it.
- **Rate limit:** 10 calls per minute per client (the `feedback` scope,
  counted in D1).
- **Surfaces:** the remote `/mcp` endpoint, the stdio `gmacko-mcp` server
  with a `gmk_` key that holds the scope, and `gmacko-ops provide_feedback`.

## Configuration

| Binding | |
| --- | --- |
| `KANBANGER_API_KEY` | A Kanbanger API key (`lc_…` / `lin_api_…`) that can create issues and labels in the project's workspace. **Secret.** |
| `KANBANGER_PROJECT_ID` | The project's UUID (`kanbanger project list --all-teams --json`). |
| `KANBANGER_GRAPHQL_ENDPOINT` | Optional. Defaults to `https://tasks.gmac.io/graphql`. It must be https outside development. |

Both the key and the project must be set, or feedback is off. When it is off,
the endpoint answers `503 FeedbackUnavailable { reason: "not-configured" }`,
and the tool reports that feedback is not configured. The Worker still boots.
If Kanbanger refuses or times out (after 10 seconds), the endpoint answers
`503 … "upstream"`. The detail goes to the log, never to the caller, and the
key never appears in a log line or a response.

Set the bindings per stage in ForgeGraph and push them:

```sh
forge secret set KANBANGER_PROJECT_ID <project-uuid> --stage production
forge secret set KANBANGER_API_KEY <kanbanger-api-key> --stage production
pnpm secrets:push --stage production
```

Leave preview and staging unset unless you want feedback from those stages
in the same backlog.

`create-gmacko-app --kanbanger-project <uuid>` (or the interactive prompt)
records the project in `app.spec.json` as `kanbanger.project` and prints the
two `forge secret set` lines with the id filled in. The API key is never
written to the spec or to any file.

### Locally

Put the three bindings in `apps/web/.dev.vars` to file real issues from
`pnpm dev`, or leave them unset to get the 503. The suites stub Kanbanger
(`packages/api/src/feedback/feedback.test.ts`,
`apps/web/src/server/__tests__/mcp.test.ts`).

## Triage

Bob owns the intake rules: which labels and states it watches, and how it
promotes an issue (to Todo, with `ready-for-agent`) for dispatch. The
template only promises the labels and the Backlog state above. To route
feedback differently, change Bob's configuration, not the template.

## Agent setup wizard (non-interactive)

An agent setting up a new app, or adding feedback to an existing one, follows
this path. It needs no prompts, and every step can be checked.

1. **Find or create the project.** Search before creating:
   `kanbanger project list --all-teams --json`. Use the project whose name
   matches the app. Create one only if none matches:
   `kanbanger project create --name <app> --team <team-key>`. Keep its UUID.
2. **Scaffold with it** (new apps):
   `pnpm create gmacko-app <app> --yes --forgegraph --kanbanger-project <uuid>`.
   For an existing app, set `kanbanger.project` in `app.spec.json` instead.
3. **Get a key.** The person who owns the Kanbanger workspace issues the
   API key, and the agent never mints one on its own authority. Store it
   straight into ForgeGraph: `forge secret set KANBANGER_API_KEY … --stage production`.
   Never echo it, commit it, or put it in a prompt.
4. **Set the project and push:**
   `forge secret set KANBANGER_PROJECT_ID <uuid> --stage production`, then
   `pnpm secrets:push --stage production` (or deploy).
5. **Verify** after the deploy. Connect an MCP client with `feedback:write`,
   call `provide_feedback` once with `kind: "other"` and a title starting
   `Setup check`, confirm that the issue appears in the project's Backlog with
   both labels, then cancel it in Kanbanger.

Report the project UUID, the stages configured and the verification issue's
identifier. Never report the key.

## Any MCP server

Servers that are not built from this template add the same tool with
`@gmacko/agent-feedback` (published to npm). It has no dependencies and uses
`fetch`, so it runs in Workers, Node and Bun.

```ts
import {
  createFeedbackFiler,
  FeedbackUnavailableError,
  feedbackTool,
  handleFeedbackToolCall,
  readFeedbackConfig,
} from "@gmacko/agent-feedback";

const config = readFeedbackConfig(env); // undefined when unset: feedback is off
const filer = config && createFeedbackFiler(config);

// tools/list: add feedbackTool ({ name, description, inputSchema }).
// tools/call for "provide_feedback", after the server's own permission check:
return handleFeedbackToolCall(args, async (input) => {
  if (!filer) throw new FeedbackUnavailableError("not-configured");
  return filer.file(input, { userId, credential: "oauth", server: "my-mcp", app: env.APP_URL });
}, { onError: (error) => log.error("feedback could not be filed", error) });
```

Keep the Kanbanger key on the server. A server that runs on the user's
machine (stdio) should call its app's API, the way `gmacko-mcp` calls
`POST /api/feedback`, instead of holding the key.

For launch-time setup, `resolveTeam` (the team of the signed-in Kanbanger
credential), `ensureProject` (find by exact name, else create) and
`ensureLabels` are what `create-gmacko-app` and the setup wizard call.
