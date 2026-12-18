import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
if (!existsSync(path.join(dist, "index.html"))) {
  console.error("dist/index.html is missing. Run `npm run build` first.");
  process.exit(1);
}

const remote = execFileSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8" }).trim();
const dir = mkdtempSync(path.join(tmpdir(), "chrt-pages-"));

try {
  cpSync(dist, dir, { recursive: true });
  writeFileSync(path.join(dir, ".nojekyll"), "");
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "inherit" });
  git("init", "-b", "gh-pages");
  git("add", "-A");
  git("commit", "-m", "Deploy site");
  git("push", "--force", remote, "gh-pages");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log("Published to the gh-pages branch.");
