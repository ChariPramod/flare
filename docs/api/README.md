# HTTP contract

`openapi.json` is the contract of the `/v1` API that the dashboard, the SDK, the Python client and the `flare` command line use. It is edited by hand, in the same change as the route in `crates/`. The test `reference` of `flare-server` fails when a served `/v1` route is missing here or a described one is not served.

After an edit, run `pnpm openapi:generate`. It writes `packages/sdk/src/schema.ts` and `packages/sdk/src/operations.json`. `pnpm openapi:check` fails when those files do not match.

The Resend-compatible API (`/emails`, `/domains` and so on) has its own description, `crates/flare-server/src/openapi.json`. The server shows it at `/reference` and `/openapi.json`.

Native Postal and SNS callbacks use the signed raw body; they are not API-key endpoints. Session-only operations declare session authentication separately.

Use the generated SDK for typed path/query/body inputs. JSON payload schemas and provider-specific response fragments intentionally permit flexible JSON. Business constraints that JSON Schema cannot represent (tenant ownership, combined recipient totals, sender verification, version dependencies and state transitions) are enforced by the API.
