# Database schema migrations

## Policy

- Schema changes must use a unique, date-prefixed migration version and be recorded in `schema_migrations` only after the change succeeds.
- New migrations should use the transactional `applySchemaMigration` runner in `dashboard/lib/db.ts`. It obtains `BEGIN IMMEDIATE`, re-checks the version after acquiring the SQLite write lock, applies the change, records the version, and commits. Any failure rolls the entire migration back.
- Migration operations must be safe to retry when the version is absent. Prefer checking `PRAGMA table_info` before adding legacy-compatible columns and use explicit indexes/constraints.
- Existing installations keep their data; never drop or recreate an existing inventory table as a migration shortcut.
- Migrations are forward-only. A corrective change gets a new migration version rather than editing an already released migration.
- Back up the database before production upgrades and verify `PRAGMA integrity_check` after restore.

## Current ledger

The current ledger includes the admin audit tables (`20261230_001_admin_audit_log`), canonical asset registry (`20261230_002_canonical_asset_registry`), asset merge lifecycle (`20261230_003_asset_merge_lifecycle`), database admin users (`20261230_004_database_admin_users`), TOTP MFA columns (`20261230_005_admin_totp_mfa`) and legacy compatibility columns/indexes (`20261230_006_legacy_compatibility_columns`). The initial baseline `CREATE TABLE IF NOT EXISTS` setup remains idempotent bootstrap logic; all current ALTER TABLE compatibility changes are covered by versioned migrations.

## Multi-instance deployments

SQLite remains intended for a single central installation with a shared durable database file. The migration lock prevents duplicate execution by concurrent processes that can access the same SQLite file, but it does not make SQLite a multi-site database or replace a PostgreSQL migration/deployment coordinator.
