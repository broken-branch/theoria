# 0001 — The run store is `node:sqlite`, three tables, migrations in one transaction

Date: 2026-09-20. Source: THEO-1 (#14), M0. Binding.

**Decision.** `packages/core/src/run-store.ts` holds every run on Node's built-in `node:sqlite`: tables `runs`,
`events`, `calls`. Each migration's DDL and its `schema_migrations` row commit in one `BEGIN IMMEDIATE`
transaction; connection pragmas are set once before migrations. No ORM, no native module.

**Why.** The only v1 module worth keeping was this idiom (proposal §6); the built-in driver removes a native
dependency from a local-first app that must run on `npm install -g` (M5). A test creates its file in a temporary
directory it removes.

**Consequence.** A schema change is a new migration, never an edit to an old one. Nothing outside `@theoria/core`
opens the database.
