/**
 * Launch-time setup: find the app's Kanbanger project or create it, in the
 * team of whoever signed in. `create-gmacko-app` and the setup wizard's MCP
 * both call this, so they behave the same way.
 *
 * The team comes from the login: the `teams` the credential can see (for an
 * OAuth token, the workspace pinned at consent). One team is used as is;
 * with several, the caller must name one (`teamKey`), and `resolveTeam`
 * says which exist so the caller can ask.
 */
import { FEEDBACK_LABELS } from "./file";
import { type KanbangerClient, KanbangerError } from "./kanbanger";

export interface KanbangerTeam {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

export interface KanbangerProject {
  readonly id: string;
  readonly name: string;
  readonly url?: string | undefined;
}

export type ResolveTeamResult =
  | { readonly ok: true; readonly team: KanbangerTeam }
  | {
      readonly ok: false;
      readonly reason: "no-teams" | "ambiguous" | "unknown-key";
      readonly teams: ReadonlyArray<KanbangerTeam>;
    };

const TEAMS_QUERY = `query FeedbackTeams {
  teams(first: 100) { nodes { id key name } }
}`;

/** The team new projects go in, from the signed-in credential's teams. */
export const resolveTeam = async (
  client: KanbangerClient,
  options: { readonly teamKey?: string | undefined } = {},
): Promise<ResolveTeamResult> => {
  const data = await client.request<{
    teams: { nodes: ReadonlyArray<KanbangerTeam> };
  }>("list teams", TEAMS_QUERY);
  const teams = data.teams.nodes;
  if (options.teamKey !== undefined) {
    const wanted = options.teamKey.toLowerCase();
    const team = teams.find((t) => t.key.toLowerCase() === wanted);
    return team === undefined
      ? { ok: false, reason: "unknown-key", teams }
      : { ok: true, team };
  }
  const [only, ...rest] = teams;
  if (only === undefined) return { ok: false, reason: "no-teams", teams };
  if (rest.length > 0) return { ok: false, reason: "ambiguous", teams };
  return { ok: true, team: only };
};

const FIND_PROJECT = `query FeedbackFindProject($name: String!) {
  projects(filter: { name: { eq: $name } }, first: 10) { nodes { id name url } }
}`;

const CREATE_PROJECT = `mutation FeedbackCreateProject($input: ProjectCreateInput!) {
  projectCreate(input: $input) { success project { id name url } }
}`;

export interface EnsureProjectResult {
  readonly project: KanbangerProject;
  /** `false` when a project with that name already existed. */
  readonly created: boolean;
}

/**
 * The project named `name` (exact match, any team), or a new one in
 * `teamId`. Running it twice never makes a second project.
 */
export const ensureProject = async (
  client: KanbangerClient,
  options: { readonly name: string; readonly teamId: string },
): Promise<EnsureProjectResult> => {
  const name = options.name.trim();
  if (name === "") throw new KanbangerError("find project", "empty name");
  const found = await client.request<{
    projects: { nodes: ReadonlyArray<KanbangerProject> };
  }>("find project", FIND_PROJECT, { name });
  const existing = found.projects.nodes.find((p) => p.name === name);
  if (existing !== undefined) return { project: existing, created: false };
  const created = await client.request<{
    projectCreate: { success: boolean; project: KanbangerProject | null };
  }>("create project", CREATE_PROJECT, {
    input: { name, teamIds: [options.teamId] },
  });
  if (
    !created.projectCreate.success ||
    created.projectCreate.project === null
  ) {
    throw new KanbangerError(
      "create project",
      "projectCreate reported no project",
    );
  }
  return { project: created.projectCreate.project, created: true };
};

const LIST_LABELS = `query FeedbackLabels {
  issueLabels(first: 250) { nodes { id name team { id } } }
}`;

const LABEL_CREATE = `mutation FeedbackLabel($input: IssueLabelCreateInput!) {
  issueLabelCreate(input: $input) { success issueLabel { id } }
}`;

/** Creates the workspace-level `FEEDBACK_LABELS` that are missing; returns their names. */
export const ensureLabels = async (
  client: KanbangerClient,
): Promise<ReadonlyArray<string>> => {
  const data = await client.request<{
    issueLabels: {
      nodes: ReadonlyArray<{ name: string; team: { id: string } | null }>;
    };
  }>("list labels", LIST_LABELS);
  const present = new Set(
    data.issueLabels.nodes
      .filter((label) => label.team === null)
      .map((label) => label.name.toLowerCase()),
  );
  const createdNames: Array<string> = [];
  for (const name of FEEDBACK_LABELS) {
    if (present.has(name)) continue;
    await client.request("create label", LABEL_CREATE, { input: { name } });
    createdNames.push(name);
  }
  return createdNames;
};
