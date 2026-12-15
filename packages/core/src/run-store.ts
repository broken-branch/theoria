import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, mkdirSync, openSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ModelEventSchema, type ModelEvent } from "./events.ts";
import {
  ModeSchema,
  AudienceSchema,
  PlanSchema,
  ResearchSchema,
  RoleSchema,
  ScopeSchema,
  StakesSchema,
  TierSchema,
  VerificationSchema,
  ClaimNotesSchema,
  ClaimSchema,
  DecisionRecordSchema,
  type DecisionRecord,
  type Mode,
  type Audience,
  type Plan,
  type Research,
  type Scope,
  type Stakes,
  type Tier,
  type Verification,
  type ClaimNotes,
} from "./schemas.ts";

// Each migration applies exactly once, in the order listed, and is recorded in `schema_migrations` inside the
// same transaction as its DDL: a crash between the two can never leave a half-applied schema that re-runs a
// non-idempotent statement on the next open. Never edit a shipped migration; append a new one.
const MIGRATIONS: readonly { name: string; sql: string }[] = [
  {
    name: "001_runs_events_calls",
    sql: `
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        brief TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('research', 'decision')),
        tier TEXT NOT NULL CHECK (tier IN ('S', 'M', 'L')),
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
        finished_at INTEGER,
        report TEXT
      ) STRICT;
      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES runs(id),
        at INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE TABLE calls (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id),
        role TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cost_usd_estimate REAL NOT NULL,
        elapsed_ms INTEGER NOT NULL,
        recorded_at INTEGER NOT NULL
      ) STRICT;
    `,
  },
  {
    name: "002_runs_plan_scope",
    sql: `
      ALTER TABLE runs ADD COLUMN plan TEXT;
      ALTER TABLE runs ADD COLUMN scope TEXT;
    `,
  },
  {
    name: "003_runs_research",
    sql: "ALTER TABLE runs ADD COLUMN research TEXT;",
  },
  {
    name: "004_runs_verification",
    sql: "ALTER TABLE runs ADD COLUMN verification TEXT;",
  },
  {
    name: "005_runs_audience",
    sql: "ALTER TABLE runs ADD COLUMN audience TEXT NOT NULL DEFAULT 'human' CHECK (audience IN ('human', 'ai', 'both'));",
  },
  {
    name: "006_runs_claim_notes",
    sql: "ALTER TABLE runs ADD COLUMN claim_notes TEXT NOT NULL DEFAULT '{}';",
  },
  {
    name: "007_runs_decision",
    sql: "ALTER TABLE runs ADD COLUMN decision TEXT;",
  },
  {
    name: "008_runs_stakes",
    sql: "ALTER TABLE runs ADD COLUMN stakes TEXT NOT NULL DEFAULT 'normal' CHECK (stakes IN ('normal', 'high'));",
  },
  {
    // SQLite cannot change a CHECK in place, so the table is rebuilt under the old name.
    name: "009_runs_tier_names",
    sql: `
      CREATE TABLE runs_renamed (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        brief TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('research', 'decision')),
        tier TEXT NOT NULL CHECK (tier IN ('quick', 'standard', 'deep')),
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
        finished_at INTEGER,
        report TEXT,
        plan TEXT,
        scope TEXT,
        research TEXT,
        verification TEXT,
        audience TEXT NOT NULL DEFAULT 'human' CHECK (audience IN ('human', 'ai', 'both')),
        claim_notes TEXT NOT NULL DEFAULT '{}',
        decision TEXT,
        stakes TEXT NOT NULL DEFAULT 'normal' CHECK (stakes IN ('normal', 'high'))
      ) STRICT;
      INSERT INTO runs_renamed
        SELECT id, created_at, brief, mode,
               CASE tier WHEN 'S' THEN 'quick' WHEN 'M' THEN 'standard' WHEN 'L' THEN 'deep' END,
               status, finished_at, report, plan, scope, research, verification, audience, claim_notes, decision, stakes
        FROM runs;
      DROP TABLE runs;
      ALTER TABLE runs_renamed RENAME TO runs;
    `,
  },
  {
    // SQLite cannot change a CHECK in place; existing tier names are copied verbatim, including old quick rows.
    name: "010_runs_exhaustive_tier",
    sql: `
      CREATE TABLE runs_four_tiers (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        brief TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('research', 'decision')),
        tier TEXT NOT NULL CHECK (tier IN ('quick', 'standard', 'deep', 'exhaustive')),
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
        finished_at INTEGER,
        report TEXT,
        plan TEXT,
        scope TEXT,
        research TEXT,
        verification TEXT,
        audience TEXT NOT NULL DEFAULT 'human' CHECK (audience IN ('human', 'ai', 'both')),
        claim_notes TEXT NOT NULL DEFAULT '{}',
        decision TEXT,
        stakes TEXT NOT NULL DEFAULT 'normal' CHECK (stakes IN ('normal', 'high'))
      ) STRICT;
      INSERT INTO runs_four_tiers SELECT * FROM runs;
      DROP TABLE runs;
      ALTER TABLE runs_four_tiers RENAME TO runs;
    `,
  },
];

const jsonColumn = <T>(schema: z.ZodType<T>) =>
  z
    .string()
    .nullable()
    .transform((text): T | null => (text === null ? null : schema.parse(JSON.parse(text))));

const RunRowSchema = z.object({
  id: z.string(),
  created_at: z.number(),
  brief: z.string(),
  mode: ModeSchema,
  audience: AudienceSchema,
  tier: TierSchema,
  stakes: StakesSchema,
  status: z.enum(["running", "done", "failed"]),
  finished_at: z.number().nullable(),
  report: z.string().nullable(),
  plan: jsonColumn(PlanSchema),
  scope: jsonColumn(ScopeSchema),
  research: jsonColumn(ResearchSchema),
  verification: jsonColumn(VerificationSchema),
  claim_notes: z.string().transform((text) => ClaimNotesSchema.parse(JSON.parse(text))),
  decision: jsonColumn(DecisionRecordSchema),
});
export type RunRow = z.infer<typeof RunRowSchema>;

const CallRowSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  role: RoleSchema,
  input_tokens: z.number(),
  output_tokens: z.number(),
  cost_usd_estimate: z.number(),
  elapsed_ms: z.number(),
  recorded_at: z.number(),
});
export type CallRow = z.infer<typeof CallRowSchema>;

const EventRowSchema = z.object({
  at: z.number(),
  payload: z.string().transform((text) => ModelEventSchema.parse(JSON.parse(text))),
});

const AppliedRowSchema = z.object({ name: z.string() });

const PriorClaimRowSchema = z.object({
  run_id: z.string(),
  question: z.string(),
  claim: z.string().transform((text) => ClaimSchema.parse(JSON.parse(text))),
});
export type PriorClaimRow = z.infer<typeof PriorClaimRowSchema>;

export class RunStore {
  static readonly MEMORY = ":memory:";
  readonly #db: DatabaseSync;

  /**
   * Opens (creating the directory and file if absent) and migrates. Reopening an existing file is the resume path.
   * `RunStore.MEMORY` opens a private store that never touches the disk and is gone at `close()`: for runs nothing
   * reads back, such as calibration steps.
   */
  constructor(file: string) {
    if (file !== RunStore.MEMORY) {
      const directory = path.dirname(file);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if ((statSync(directory).mode & 0o777) !== 0o700) chmodSync(directory, 0o700);
      try {
        closeSync(openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      chmodSync(file, 0o600);
    }
    this.#db = new DatabaseSync(file);
    // Connection posture is set once, before migrations, so every statement runs under it. `PRAGMA synchronous`
    // is illegal inside a transaction, which is why it is not part of a migration.
    this.#db.exec(
      "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
    );
    this.#migrate();
  }

  close(): void {
    this.#db.close();
  }

  createRun(input: { brief: string; mode: Mode; tier: Tier; audience?: Audience; stakes?: Stakes }): RunRow {
    const row = {
      id: randomUUID(),
      created_at: Date.now(),
      brief: input.brief,
      mode: input.mode,
      audience: input.audience ?? "human",
      tier: input.tier,
      stakes: input.stakes ?? "normal",
      status: "running" as const,
      finished_at: null,
      report: null,
      plan: null,
      scope: null,
      research: null,
      verification: null,
      claim_notes: {},
      decision: null,
    };
    this.#db
      .prepare(
        "INSERT INTO runs (id, created_at, brief, mode, audience, tier, stakes, status) VALUES (:id, :created_at, :brief, :mode, :audience, :tier, :stakes, :status)",
      )
      .run({
        id: row.id,
        created_at: row.created_at,
        brief: row.brief,
        mode: row.mode,
        audience: row.audience,
        tier: row.tier,
        stakes: row.stakes,
        status: row.status,
      });
    return row;
  }

  /** The user's answers and the settled tree; the tier they settled on replaces the one the run was created with. */
  setPlan(id: string, tier: Tier, plan: Plan): void {
    this.#db
      .prepare("UPDATE runs SET tier = :tier, plan = :plan WHERE id = :id")
      .run({ id, tier, plan: JSON.stringify(plan) });
  }

  setScope(id: string, scope: Scope): void {
    this.#db.prepare("UPDATE runs SET scope = :scope WHERE id = :id").run({ id, scope: JSON.stringify(scope) });
  }

  setResearch(id: string, research: Research): void {
    this.#db.prepare("UPDATE runs SET research = :research WHERE id = :id").run({ id, research: JSON.stringify(research) });
  }

  setVerification(id: string, verification: Verification): void {
    this.#db
      .prepare("UPDATE runs SET verification = :verification WHERE id = :id")
      .run({ id, verification: JSON.stringify(verification) });
  }

  /** Decision mode only: the record the report is rendered from, so the export serialises the same data. */
  setDecision(id: string, decision: DecisionRecord): void {
    this.#db.prepare("UPDATE runs SET decision = :decision WHERE id = :id").run({ id, decision: JSON.stringify(decision) });
  }

  setClaimNotes(id: string, notes: ClaimNotes): void {
    this.#db.prepare("UPDATE runs SET claim_notes = :notes WHERE id = :id").run({ id, notes: JSON.stringify(notes) });
  }

  finishRun(id: string, outcome: { status: "done"; report: string } | { status: "failed" }): void {
    this.#db
      .prepare("UPDATE runs SET status = :status, finished_at = :now, report = :report WHERE id = :id")
      .run({ id, status: outcome.status, now: Date.now(), report: outcome.status === "done" ? outcome.report : null });
  }

  getRun(id: string): RunRow | undefined {
    const row = this.#db.prepare("SELECT * FROM runs WHERE id = :id").get({ id });
    return row === undefined ? undefined : RunRowSchema.parse(row);
  }

  listRuns(): RunRow[] {
    return this.#db
      .prepare("SELECT * FROM runs ORDER BY created_at, id")
      .all()
      .map((row) => RunRowSchema.parse(row));
  }

  /**
   * The prior-findings cache's read path: every claim a done run verified, with the text of the sub-question it
   * answered, oldest run first. Flagged and dropped claims stay out; a claim's own `sub_question` still indexes
   * that run's scope, so the caller re-keys it.
   */
  listVerifiedClaims(): PriorClaimRow[] {
    return this.#db
      .prepare(
        `SELECT runs.id AS run_id, json_extract(sq.value, '$.question') AS question, c.value AS claim
         FROM runs, json_each(runs.verification, '$.claims') AS c
         JOIN json_each(runs.scope, '$.subQuestions') AS sq ON sq.key = json_extract(c.value, '$.sub_question') - 1
         WHERE runs.status = 'done' AND json_extract(c.value, '$.verification') = 'verified'
         ORDER BY runs.created_at, runs.id`,
      )
      .all()
      .map((row) => PriorClaimRowSchema.parse(row));
  }

  /** Persists one model event; a finished call also becomes its `calls` row, in the same transaction. */
  recordEvent(runId: string, event: ModelEvent): void {
    const now = Date.now();
    this.#tx(() => {
      this.#db
        .prepare("INSERT INTO events (run_id, at, type, payload) VALUES (:run_id, :at, :type, :payload)")
        .run({ run_id: runId, at: now, type: event.type, payload: JSON.stringify(event) });
      if (event.type === "call.finished") {
        this.#db
          .prepare(
            `INSERT INTO calls (id, run_id, role, input_tokens, output_tokens, cost_usd_estimate, elapsed_ms, recorded_at)
             VALUES (:id, :run_id, :role, :input_tokens, :output_tokens, :cost_usd_estimate, :elapsed_ms, :recorded_at)`,
          )
          .run({
            id: event.callId,
            run_id: runId,
            role: event.role,
            input_tokens: event.usage.inputTokens,
            output_tokens: event.usage.outputTokens,
            cost_usd_estimate: event.usage.costUsdEstimate,
            elapsed_ms: event.elapsedMs,
            recorded_at: now,
          });
      }
    });
  }

  listCalls(runId: string): CallRow[] {
    return this.#db
      .prepare("SELECT * FROM calls WHERE run_id = :run_id ORDER BY recorded_at, rowid")
      .all({ run_id: runId })
      .map((row) => CallRowSchema.parse(row));
  }

  listEvents(runId: string): { at: number; event: ModelEvent }[] {
    return this.#db
      .prepare("SELECT at, payload FROM events WHERE run_id = :run_id ORDER BY id")
      .all({ run_id: runId })
      .map((row) => {
        const parsed = EventRowSchema.parse(row);
        return { at: parsed.at, event: parsed.payload };
      });
  }

  #migrate(): void {
    this.#db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT;",
    );
    const applied = new Set(
      this.#db
        .prepare("SELECT name FROM schema_migrations")
        .all()
        .map((row) => AppliedRowSchema.parse(row).name),
    );
    const record = this.#db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (:name, :now)");
    const pending = MIGRATIONS.filter((migration) => !applied.has(migration.name));
    if (pending.length === 0) return;
    // A migration that rebuilds a table drops the old one, which foreign-key enforcement would refuse while
    // events and calls still point at it; the check runs once the migration is whole, before it commits.
    this.#db.exec("PRAGMA foreign_keys = OFF");
    try {
      for (const migration of pending) {
        this.#tx(() => {
          this.#db.exec(migration.sql);
          if (this.#db.prepare("PRAGMA foreign_key_check").all().length > 0) {
            throw new Error(`migration ${migration.name} left dangling foreign keys`);
          }
          record.run({ name: migration.name, now: Date.now() });
        });
      }
    } finally {
      this.#db.exec("PRAGMA foreign_keys = ON");
    }
  }

  /** Every multi-statement write runs under BEGIN IMMEDIATE and rolls back on any error. */
  #tx<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.#db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.#db.exec("ROLLBACK");
      } catch {
        // The original error is the one worth surfacing.
      }
      throw err;
    }
  }
}
