# DevGenie — Post-P01-A-02 Batch A Corrections R3
## PostgreSQL Lock Contention, Credential Registration & CI Recovery

**Date**: `2026-12-21`  
**Reviewed Baseline**: `d3d3aefdcd69dedade9ca3dc4dfdb7bab4ebf4d8`  
**Failed Hosted CI**: `https://github.com/DZT711/GeminiDevChatbot/actions/runs/50858922250` (`30/34` PostgreSQL integration tests passed; `4` failed: `DB13`, `EDIT01`, `EDIT02`, `KEY-DB10`; security CI failed due to `public/assets/aistudio/image_*.png`)  
**Status**: `IMPLEMENTED LOCALLY — INDEPENDENT REVIEW, HOSTED POSTGRESQL CI AND PRODUCTION CREDENTIAL REGISTRATION RETEST PENDING`

---

## 1. Confirmed Production Evidence & Root-Cause Attribution

- Observed on **Supabase PostgreSQL 17** during credential save (`[DB_TIMEOUT]`):
  - `2026-12-21 17:39:31.865 UTC` & `17:39:46.551 UTC`: `INSERT waiting` on `api_keys`, PID `829768` blocked by PID `829746`, lock context `users / FOR KEY SHARE`.
  - `2026-12-21 17:39:33.864 UTC` & `17:39:48.551 UTC`: `SQLSTATE 55P03` on `INSERT INTO api_keys`.
  - The blocking transaction ended before live activity inspection could confirm PID `829746`'s exact SQL statement.
- Source inspection confirmed `src/server/controllers/UserController.ts:729` was the **only** explicit row lock on `users` across `src/`, acquiring `FOR UPDATE` inside `PUT /api/user/state`. PostgreSQL FK checks during `INSERT INTO api_keys` acquire `FOR KEY SHARE` on `users`, which **conflicts with `FOR UPDATE`** and is **compatible with `FOR NO KEY UPDATE`**. Thus `PUT /api/user/state` is a strong candidate root cause (not independently proven as PID `829746`).

---

## 2. Corrections Implemented (`R3-01`–`R3-07`)

| ID | Summary | Files |
|---|---|---|
| **R3-01** | Replaced `.for('update')` with `.for('no key update')` on `users` in `PUT /api/user/state` so concurrent `api_keys` FK checks (`FOR KEY SHARE`) never block while state writes for the same user still serialize. Decoupled `user_preferences.activeKeyId` activation in `POST /api/user/keys` into a separate short bounded post-commit transaction (`lock_timeout=1500ms`, `statement_timeout=3000ms`), returning `activationSucceeded` and optional `activationWarning` so preference contention never rolls back a committed credential. | `UserController.ts`, `credentialRegistration.ts`, `KeysView.tsx` |
| **R3-03** | Replaced legacy `tx.delete(apiKeys)` + full reinsert in `PUT /api/user/state` with targeted upsert-only (`onConflictDoUpdate` on `apiKeys.id` with `setWhere: ${apiKeys.userId} = excluded.user_id`), skipping unchanged rows, preserving `created_at`, never deleting omitted keys, and never overwriting ciphertext with masked values. | `UserController.ts` |
| **R3-04** | Pre-normalized, deduplicated, and encrypted incoming unmasked `apiKeys` secrets **before** opening `db.transaction`; skipped unchanged `userPreferences` and `customSkills` writes; batched session ownership lookups into a single `inArray` query; skipped unchanged `sessions` and `messages` rows via `diffChangedMessageRows`. | `UserController.ts` |
| **R3-05** | Split `classifyDbError` & `classifySaveError` to distinguish `DB_LOCK_TIMEOUT` (`55P03`), `DB_TIMEOUT` (`57014`), `DB_CONNECTION_TIMEOUT` (`ETIMEDOUT`/connect timeout), `DB_UNAVAILABLE`, and `ACCOUNT_NOT_FOUND` (`23503`). Added privacy-safe numeric `timingsMs` (`authMs`, `encryptMs`, `txConnectMs`, `insertMs`, `activateMs`, `commitMs`, `totalMs` + opaque `correlationId` server-side; `submitToDispatchMs`, `persistRequestMs`, `reconcileMs`, `verifyMs`, `totalMs` client-side). | `UserController.ts`, `credentialRegistration.ts` |
| **R3-06** | Fixed the 4 hosted PostgreSQL CI failures: (1) **`DB13`**: required `!isKeepaliveWrite && (!isPartialWrite || authoritativeDelete === true)` for `deletedSessionIds`, added `DELETE /api/user/sessions/:id`, updated `useChatSessions.ts` (`authoritativeDelete: true`); (2) **`EDIT01`/`EDIT02`**: sent `authoritativeMessages: true` from `persistSessionSnapshot` on explicit edit/revert/truncate calls and updated `EDIT01` to test both non-pruning ordinary `partial: true` and pruning `authoritativeMessages: true`; (3) **`KEY-DB10`**: split `resolveDedicatedEncryptionSecret` (excludes `JWT_SECRET` — new writes fail closed with `503 ENCRYPTION_UNAVAILABLE`) from `resolveLegacyDecryptionSecrets` (read-only legacy `JWT_SECRET` fallback for pre-R3 ciphertexts). | `encryption.ts`, `UserController.ts`, `useChatSessions.ts`, `batchAPersistenceIntegration.test.ts` |
| **R3-07** | Removed unreferenced `public/assets/aistudio/image_04f6d977.png` and `image_dd03c589.png` (and empty directories) so `p01a01SecretIsolation.test.ts` passes without weakening the check. | `public/` |

---

## 3. Verification Assets & CI Wiring

- **New**: `src/server/tests/postgresLockContention.test.ts` (`npm run test:pg-locks`, `LOCK01–LOCK08`, wired into `.github/workflows/ci.yml` `persistence-integration` job — **`BLOCKED` locally**, no PostgreSQL).
- **New**: `src/server/tests/batchAR3.test.ts` (`npm run test:batch-a-r3`, wired into `run-ci-verification.mjs` and `.github/workflows/ci.yml`).
- **Updated**: `src/server/tests/batchAPersistenceIntegration.test.ts` (`DB13`, `EDIT01`, `KEY-DB10` — **`BLOCKED` locally**, no PostgreSQL).
- **Preserved**: `package-lock.json`, `p01a01SecretIsolation.test.ts`, and sentinel `src/server/tests/agentActivityPersistence.test.ts` (`sha256: f1d26799aa813f11692165fb733956e3a01104a8ef40e2d80eb112c1a3696809`).
- **Scope Preserved**: Batch B (`R57`, `R59`, `R60`) and `P01-A-03`–`P12` remain paused. No production credentials used; no production DB connections or configuration changes made.
