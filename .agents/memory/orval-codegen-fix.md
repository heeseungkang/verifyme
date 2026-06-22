---
name: Orval codegen duplicate export fix
description: Why lib/api-spec/package.json codegen script has a node -e patch step after orval runs
---

## The Rule
After `orval --config ./orval.config.ts` runs, it regenerates `lib/api-zod/src/index.ts` with both:
  export * from "./generated/api";
  export * from './generated/types';

When a schema name appears in both generated/api.ts (as a zod const) AND generated/types/ (as a TS interface), TypeScript raises TS2308 ambiguity error.

**Fix:** The codegen script in lib/api-spec/package.json overwrites index.ts after orval runs:
```
node -e "require('fs').writeFileSync(...index.ts path..., 'export * from \"./generated/api\";\n')"
```

**Why:** orval's `schemas: {...}` option was removed to stop generating the types/ folder, but orval still writes the index.ts referencing the now-absent types folder. The patch step keeps only the zod schemas export, which is all consumers need (they use `.safeParse()`, not raw TS interfaces).

**How to apply:** Never remove the `node -e` patch step from the codegen script in lib/api-spec/package.json. If adding new schemas causes TS2308 again, check whether orval regenerated the index.ts with the types reference.
