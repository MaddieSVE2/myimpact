---
name: Stale composite dist causes phantom tsc errors
description: my-impact typechecks against lib/api-client-react dist .d.ts via project references; stale dist yields errors that look like source bugs.
---
`artifacts/my-impact/tsconfig.json` references `lib/api-client-react` (composite, emitDeclarationOnly → `dist/`). `tsc --noEmit` in my-impact resolves `@workspace/api-client-react` types from the built `dist/*.d.ts`, not `src/`.

**Why:** dist is gitignored and can lag behind `src/generated` after codegen, producing tsc errors (e.g. "property does not exist") that look like app-code bugs but aren't.

**How to apply:** if my-impact tsc errors point at api-client types, first run `npx tsc -b lib/api-client-react` from the repo root, then re-run the typecheck. Only touch app code if errors persist.

Same applies to `artifacts/api-server`: its referenced libs are `lib/db`, `lib/api-zod`, and `lib/integrations-openai-ai-server`. Stale dist there produces phantom errors (TS6305 "not built from source", missing zod exports, `unknown` index types) that look like route-code bugs. Run `npx tsc -b lib/db lib/api-zod lib/integrations-openai-ai-server` from the repo root before trusting `tsc --noEmit` output in api-server.

If an incremental build reports success but inferred Zod values remain `any` or `unknown`, rebuild the affected library with `pnpm exec tsc -b lib/api-zod --force`.

**Why:** cached declarations can retain the older Zod major's generic signature after dependency changes, and a normal incremental build can incorrectly consider those declarations current. Route annotations would only hide the stale-type problem.

**How to apply:** compare the emitted declaration's Zod signature to the installed major before changing application code; force-regenerate declarations when they disagree.
