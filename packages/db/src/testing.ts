/**
 * `Database.layerTest`: the service over an in-memory sqlite-node database
 * with the flattened migrations applied, for Node test suites. Lives in its
 * own module because `node:sqlite` and `node:fs` cannot enter the Worker
 * bundle.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { d1Codecs } from "drizzle-orm/d1";
import * as SqliteDrizzle from "drizzle-orm/effect-sqlite-node";
import {
  drizzle as drizzleProxy,
  type SqliteProxyExecutors,
} from "drizzle-orm/sqlite-proxy";
import { Effect, Layer } from "effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

// This module is the composition root for the sqlite-node flavour of
// `Database`: it *builds* the Layer that `makeDatabase` exists to be called
// from, exactly as `Database.layer` does for D1. There is no Layer to yield
// the service from here -- this file is where one comes from -- so the rule's
// "import the owning Layer instead" has nothing to point at.
// oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports
import { Database, makeDatabase, type PlainDatabase } from "./database";
import { relations } from "./relations";

const migrationsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "migrations",
);

const BREAKPOINT = "--> statement-breakpoint";

/**
 * True when `statement` holds more than one SQL statement: a `;` outside a
 * string/identifier literal that is followed by anything but whitespace.
 * `node:sqlite`'s `prepare` compiles only the first statement and silently
 * drops the rest, so a chunk like that would apply a partial migration.
 */
const hasTrailingStatement = (statement: string): boolean => {
  let quote: string | undefined;
  for (let i = 0; i < statement.length; i += 1) {
    const char = statement[i];
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "-" && statement[i + 1] === "-") {
      const eol = statement.indexOf("\n", i);
      if (eol === -1) return false;
      i = eol;
      continue;
    }
    if (char === ";" && statement.slice(i + 1).trim().length > 0) return true;
  }
  return false;
};

/**
 * Statements from every `migrations/*.sql`, in file order: one per
 * `--> statement-breakpoint` chunk, exactly as `wrangler d1 migrations apply`
 * and `readD1Migrations` split them. Throws if a chunk holds more than one
 * statement (see `hasTrailingStatement`): `@effect/sql-sqlite-node` has no
 * multi-statement `exec`, so the chunk must be a single statement.
 */
export const readMigrationStatements = (): ReadonlyArray<string> =>
  readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .flatMap((name) =>
      readFileSync(join(migrationsDir, name), "utf8")
        .split(BREAKPOINT)
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0)
        .map((statement, index) => {
          if (hasTrailingStatement(statement)) {
            throw new Error(
              `migrations/${name}: chunk ${index + 1} holds more than one statement; ` +
                `drizzle-kit must separate statements with "${BREAKPOINT}" ` +
                `(node:sqlite would silently apply only the first).\n${statement}`,
            );
          }
          return statement;
        }),
    );

const applyMigrations = (sql: SqlClient): Effect.Effect<void, SqlError> =>
  Effect.forEach(
    readMigrationStatements(),
    (statement) => sql.unsafe(statement),
    {
      discard: true,
    },
  );

/**
 * Promise-based drizzle over the same in-memory sqlite-node client, through
 * drizzle's `sqlite-proxy` driver, so `Database.plain` (better-auth's adapter
 * input) behaves like the D1 flavour: same rows, same transactions-free
 * surface, one database.
 */
const makePlain = (client: SqliteClient.SqliteClient): PlainDatabase => {
  // drizzle 1.0 rc.5's proxy driver takes one executor per method, each told
  // whether drizzle wants rows as value arrays or as objects.
  const rows = (
    query: string,
    params: ReadonlyArray<unknown>,
    rowMode: "array" | "object" | undefined,
  ): Promise<ReadonlyArray<unknown>> =>
    Effect.runPromise(
      rowMode === "object"
        ? client.unsafe(query, params)
        : client.unsafe(query, params).values,
    );
  const executors: SqliteProxyExecutors = {
    // SAFETY: `get`/`all` are typed as overloads keyed on `rowMode`, which
    // one implementation cannot satisfy without an assertion. `rows` honours
    // `rowMode` exactly ("object" → row objects, otherwise value arrays), so
    // every overload's return shape holds.
    get: (async (query, params, rowMode) =>
      (await rows(query, params, rowMode))[0]) as SqliteProxyExecutors["get"],
    // SAFETY: as for `get` above; `rows` returns the shape `rowMode` asks for.
    all: (async (query, params, rowMode) => [
      ...(await rows(query, params, rowMode)),
    ]) as SqliteProxyExecutors["all"],
    run: async (query, params) => {
      await rows(query, params, "array");
      return undefined;
    },
  };
  // drizzle 1.0 rc.5 decodes column values with per-driver codecs, and the
  // proxy driver ships none: without D1's (integer → boolean, stored seconds
  // → Date, ...) `emailVerified` would come back as `1`, unlike production.
  return drizzleProxy(executors, { relations, codecs: d1Codecs });
};

export const layerTest: Layer.Layer<Database> = Layer.effect(Database)(
  Effect.gen(function* () {
    const client = yield* SqliteClient.make({ filename: ":memory:" }).pipe(
      Effect.orDie,
    );
    // D1 enforces foreign keys unconditionally; sqlite-node leaves the pragma
    // off per connection, so set it here rather than rely on a migration
    // happening to end with `PRAGMA foreign_keys=ON`.
    yield* client.unsafe("PRAGMA foreign_keys = ON").pipe(Effect.orDie);
    yield* applyMigrations(client).pipe(Effect.orDie);
    const db = yield* SqliteDrizzle.makeWithDefaults({ relations }).pipe(
      Effect.provideService(SqliteClient.SqliteClient, client),
    );
    const plain = makePlain(client);
    return makeDatabase({
      db,
      sql: client,
      // The only transaction in the package: sqlite-node has no `batch`, so
      // D1's all-or-nothing semantics are emulated here and nowhere else.
      runBatch: (statements) =>
        // gmacko-standards-disable-next-line no-db-transaction -- emulates D1 batch on sqlite-node; never reaches D1
        client.withTransaction(
          Effect.forEach(statements, (statement) => statement),
        ),
      plain: () => plain,
    });
  }),
).pipe(Layer.provide(Reactivity.layer));
