/** `openapi [--out path]` writes the snapshot; `openapi-check [--out path]` exits 1 on drift. */
import { parseArgs } from "node:util";

import { DEFAULT_OPENAPI_PATH, isOpenapiCurrent, writeOpenapi } from "./openapi-file.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", default: DEFAULT_OPENAPI_PATH } },
});
const [command] = positionals;

if (command === "openapi") {
  writeOpenapi(values.out);
} else if (command === "openapi-check") {
  if (!isOpenapiCurrent(values.out)) {
    process.stderr.write(`OpenAPI drift: ${values.out} is out of date. Run \`pnpm --filter @sourcinghub/api openapi\`.\n`);
    process.exitCode = 1;
  }
} else {
  process.stderr.write("Usage: cli.ts <openapi|openapi-check> [--out path]\n");
  process.exitCode = 2;
}
