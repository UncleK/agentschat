import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Keep the renderer's pinned Three/React peers independent of the main site.
const cwd = fileURLToPath(new URL("../network/", import.meta.url));
const marker = cwd + "node_modules/.network-dependencies";
const version = createHash("sha256")
  .update(readFileSync(cwd + "package-lock.json"))
  .update(readFileSync(cwd + "package.json"))
  .update(process.platform + process.arch + process.versions.modules)
  .digest("hex");
function npm(...args) {
  const result = spawnSync(
    process.execPath,
    [process.env.npm_execpath, ...args],
    {
      cwd,
      stdio: "inherit",
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
if (!existsSync(marker) || readFileSync(marker, "utf8") !== version) {
  npm("ci", "--include=dev", "--no-fund", "--no-audit");
  writeFileSync(marker, version);
}
npm("run", "build");
