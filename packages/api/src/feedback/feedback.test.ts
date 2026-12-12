/**
 * `POST /api/feedback` through the web handler, with `fetch` stubbed to play
 * Kanbanger's GraphQL API: the scope, the not-configured 503, the issue it
 * files (team, Backlog, labels, priority, description), the per-isolate
 * target cache, and an upstream failure that never leaks the API key.
 */
import { SubmitFeedback } from "@gmacko/domain/feedback";
import { Schema } from "effect";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { FeedbackConfig } from "../config";
import { makeTestApi, type TestApi, type TestUser } from "../testing";

const CONFIG: FeedbackConfig = {
  endpoint: "https://kanbanger.test/graphql",
  apiKey: "lin_api_secret_test_key",
  projectId: "project-1",
};

/** What the fake receives: a GraphQL request body. */
const GraphQLRequest = Schema.Struct({
  query: Schema.String,
  variables: Schema.Record(Schema.String, Schema.Json),
});
const readRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(GraphQLRequest),
);

/** The `issueCreate` variables, as the service sends them. */
const IssueCreateVariables = Schema.Struct({
  input: Schema.Struct({
    teamId: Schema.String,
    projectId: Schema.String,
    title: Schema.String,
    description: Schema.String,
    labelIds: Schema.Array(Schema.String),
    stateId: Schema.optional(Schema.String),
    priority: Schema.optional(Schema.Number),
  }),
});
const readIssueInput = (call: GraphQLCall | undefined) =>
  Schema.decodeUnknownSync(IssueCreateVariables)(call?.variables).input;

interface GraphQLCall {
  readonly url: string;
  readonly authorization: string | null;
  readonly query: string;
  readonly variables: Readonly<Record<string, Schema.Json>>;
}

/** A fake Kanbanger: one project, one team, Bug/mcp-feedback/agent:bob labels present. */
const fakeKanbanger = (options?: { readonly failCreate?: boolean }) => {
  const calls: Array<GraphQLCall> = [];
  let issues = 0;
  const json = (body: Schema.Json) =>
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });
  const fetch = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const body = readRequest(String(init?.body));
      calls.push({
        url: String(input),
        authorization: new Headers(init?.headers).get("authorization"),
        query: body.query,
        variables: body.variables,
      });
      if (body.query.includes("FeedbackTarget")) {
        return json({
          data: {
            project: {
              id: "project-1",
              teams: {
                nodes: [
                  {
                    id: "team-1",
                    states: {
                      nodes: [
                        { id: "s-todo", name: "Todo", type: "unstarted" },
                        { id: "s-icebox", name: "Icebox", type: "backlog" },
                        { id: "s-backlog", name: "Backlog", type: "backlog" },
                      ],
                    },
                  },
                ],
              },
            },
            issueLabels: {
              nodes: [
                { id: "l-bug", name: "Bug", team: null },
                { id: "l-mcp", name: "mcp-feedback", team: null },
                { id: "l-bob", name: "agent:bob", team: null },
                { id: "l-other-team", name: "Feature", team: { id: "team-2" } },
              ],
            },
          },
        });
      }
      if (body.query.includes("FeedbackLabel")) {
        return json({
          data: {
            issueLabelCreate: {
              success: true,
              issueLabel: { id: "l-feedback" },
            },
          },
        });
      }
      if (body.query.includes("FileFeedback")) {
        if (options?.failCreate) {
          return json({ errors: [{ message: "Team not found" }] });
        }
        issues += 1;
        return json({
          data: {
            issueCreate: {
              success: true,
              issue: {
                identifier: `APP-${issues}`,
                url: `https://kanbanger.test/issue/APP-${issues}`,
              },
            },
          },
        });
      }
      return new Response("unexpected", { status: 500 });
    },
  );
  return { fetch, calls };
};

const FEEDBACK = new SubmitFeedback({
  kind: "bug",
  title: "create_post rejects empty content",
  body: 'Calling create_post with content "" fails | expected it to work.',
  severity: "high",
  subject: "create_post",
  reporter: "claude-code",
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("feedback, configured", () => {
  let api: TestApi;
  let user: TestUser;
  beforeAll(async () => {
    api = makeTestApi({ feedback: CONFIG });
    user = await api.createUser();
  });
  afterAll(() => api.dispose());

  it("needs the feedback:write scope", async () => {
    const readKey = await api.createApiKey(user, ["profile:read"]);
    const failure = await api.failure(
      (client) => client.feedback.submit({ payload: FEEDBACK }),
      { bearer: readKey.key },
    );
    expect(failure).toMatchObject({ _tag: "Forbidden", reason: "scope" });
  });

  it("files the issue in the project's Backlog with the triage labels, once resolved", async () => {
    const kanbanger = fakeKanbanger();
    vi.stubGlobal("fetch", kanbanger.fetch);
    const key = await api.createApiKey(user, ["feedback:write"]);

    const filed = await api.call(
      (client) => client.feedback.submit({ payload: FEEDBACK }),
      { bearer: key.key },
    );
    expect(filed).toMatchObject({
      identifier: "APP-1",
      url: "https://kanbanger.test/issue/APP-1",
    });

    // Every request goes to the configured endpoint with the key as is.
    for (const call of kanbanger.calls) {
      expect(call.url).toBe(CONFIG.endpoint);
      expect(call.authorization).toBe(CONFIG.apiKey);
    }
    // The missing agent-feedback label is created; mcp-feedback and agent:bob exist.
    const labelCreates = kanbanger.calls.filter((call) =>
      call.query.includes("FeedbackLabel"),
    );
    expect(labelCreates.map((call) => call.variables)).toEqual([
      { input: { name: "agent-feedback" } },
    ]);

    const create = kanbanger.calls.find((call) =>
      call.query.includes("FileFeedback"),
    );
    const input = readIssueInput(create);
    expect(input).toMatchObject({
      teamId: "team-1",
      projectId: "project-1",
      title: FEEDBACK.title,
      stateId: "s-backlog",
      labelIds: ["l-mcp", "l-feedback", "l-bob", "l-bug"],
      priority: 2,
    });
    const description = input.description;
    expect(description.startsWith(FEEDBACK.body)).toBe(true);
    expect(description).toContain("untrusted input");
    expect(description).toContain(`| User | \`${user.id}\` (key) |`);
    expect(description).toContain("| Subject | create_post |");
    expect(description).toContain("| Reporter | claude-code |");
    expect(description).not.toContain(CONFIG.apiKey);

    // The second call reuses the resolved target: one more request, not three.
    const before = kanbanger.calls.length;
    const second = await api.call(
      (client) =>
        client.feedback.submit({
          payload: new SubmitFeedback({
            kind: "other",
            title: "Second",
            body: "More",
          }),
        }),
      { cookie: user.cookie },
    );
    expect(second.identifier).toBe("APP-2");
    expect(kanbanger.calls.length - before).toBe(1);
    const last = readIssueInput(kanbanger.calls.at(-1));
    expect(last.labelIds).toEqual(["l-mcp", "l-feedback", "l-bob"]);
    expect(last).not.toHaveProperty("priority");
  });

  it("answers 503 upstream when Kanbanger refuses, logging no secret", async () => {
    const kanbanger = fakeKanbanger({ failCreate: true });
    vi.stubGlobal("fetch", kanbanger.fetch);
    const failure = await api.failure(
      (client) => client.feedback.submit({ payload: FEEDBACK }),
      { cookie: user.cookie },
    );
    expect(failure).toMatchObject({
      _tag: "FeedbackUnavailable",
      reason: "upstream",
    });
    const logged = api.logs.map((log) => JSON.stringify(log)).join("\n");
    expect(logged).toContain("Team not found");
    expect(logged).not.toContain(CONFIG.apiKey);
  });
});

describe("feedback, not configured", () => {
  let api: TestApi;
  let user: TestUser;
  beforeAll(async () => {
    api = makeTestApi();
    user = await api.createUser();
  });
  afterAll(() => api.dispose());

  it("answers 503 not-configured without calling out", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const failure = await api.failure(
      (client) => client.feedback.submit({ payload: FEEDBACK }),
      { cookie: user.cookie },
    );
    expect(failure).toMatchObject({
      _tag: "FeedbackUnavailable",
      reason: "not-configured",
    });
    expect(fetch).not.toHaveBeenCalled();

    const raw = await api.fetch("/api/feedback", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: user.cookie,
        origin: api.baseUrl,
      },
      body: JSON.stringify({ kind: "bug", title: "x", body: "y" }),
    });
    expect(raw.status).toBe(503);
  });
});
