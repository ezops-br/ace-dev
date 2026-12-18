// Makes the npm package of ACE from the commit HEAD, and checks a packed file. Run it from the
// repository, outside npm's scripts:
//
//   node launcher/release.mjs pack <new folder>   the package folder
//   npm pack <that folder>                        the .tgz
//   node launcher/release.mjs check <file.tgz>    its files are exactly the expected ones
//
// The package holds launcher/package.json and launcher/ace-local.mjs at its root, and under
// payload/ the files that ./start.sh needs to build and run ACE, from `git archive`: never from the
// working tree, which can hold node_modules, dist or .env.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

// These files travel with both the npm package and the installed copy.
const documents = ["README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"];
// A path that ends in "/" takes every file of the commit under it, except tests.
const allowlist = [
  ...documents,
  "start.sh",
  "compose.yaml",
  "backend/.dockerignore",
  "backend/Dockerfile",
  "backend/package.json",
  "backend/package-lock.json",
  "backend/install/",
  "backend/src/",
  "frontend/.dockerignore",
  "frontend/Dockerfile",
  "frontend/package.json",
  "frontend/package-lock.json",
  "frontend/tsconfig.json",
  "frontend/vite.config.ts",
  "frontend/index.html",
  "frontend/copy-font-licenses.mjs",
  "frontend/public/",
  "frontend/src/",
];
const launcher = ["launcher/package.json", "launcher/ace-local.mjs"];
const test = /\.test\.tsx?$|\/testing\//;
const forbidden = /(^|\/)(node_modules|dist|\.env(\..*)?|\.npmrc|\.git|\.start\.lock)(\/|$)/;
// Anything else in package.json, such as dependencies, scripts or a repository address, fails.
const manifestKeys = ["name", "version", "description", "private", "license", "bin", "files", "engines"];

function manifestProblems(manifest) {
  const problems = [];
  for (const key of Object.keys(manifest)) if (!manifestKeys.includes(key)) problems.push(`package.json has "${key}"`);
  if (manifest.name !== "@ezops-br/ace") problems.push("unexpected package name");
  if ("private" in manifest && manifest.private !== true) problems.push("private must be true or omitted");
  if (manifest.license !== "SEE LICENSE IN LICENSE") problems.push("unexpected package license");
  if (!isDeepStrictEqual(manifest.files, ["ace-local.mjs", ...documents, "payload/"])) problems.push("unexpected package files list");
  if (!isDeepStrictEqual(manifest.bin, { "ace-local": "ace-local.mjs" })) {
    problems.push("ace-local must be the only package executable");
  }
  return problems;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { maxBuffer: 1 << 30, ...options });
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed: ${result.stderr || result.error}`);
  return result.stdout;
}

// Each file of the package, by its path in the .tgz: the file of HEAD it comes from, its git mode
// and its blob id.
function expected() {
  const files = new Map();
  for (const entry of run("git", ["ls-tree", "-r", "-z", "HEAD"], { encoding: "utf8" }).split("\0")) {
    if (!entry) continue;
    const [meta, path] = entry.split("\t");
    const [mode, , blob] = meta.split(" ");
    let name = null;
    if (launcher.includes(path)) name = path.slice("launcher/".length);
    else if (allowlist.some((a) => (a.endsWith("/") ? path.startsWith(a) && !test.test(path) : path === a))) {
      name = `payload/${path}`;
    }
    if (name === null) continue;
    if (mode !== "100644" && mode !== "100755") throw new Error(`${path} is not a plain file in git (mode ${mode}).`);
    if (documents.includes(path) && mode !== "100644") throw new Error(`${path} must not be executable in HEAD.`);
    if ((path === "start.sh" || path === "launcher/ace-local.mjs") && mode !== "100755") {
      throw new Error(`${path} is not executable in HEAD.`);
    }
    files.set(`package/${name}`, { path, mode, blob });
  }
  for (const path of [...launcher, ...allowlist.filter((a) => !a.endsWith("/"))]) {
    if (![...files.values()].some((file) => file.path === path)) throw new Error(`${path} is not in HEAD.`);
  }
  for (const path of documents) files.set(`package/${path}`, files.get(`package/payload/${path}`));
  return files;
}

function pack(out) {
  const payload = [...expected().entries()].filter(([name]) => name.startsWith("package/payload/"));
  mkdirSync(out);
  const extract = (paths, prefix, strip) => {
    const archive = run("git", ["--literal-pathspecs", "archive", "--format=tar", `--prefix=${prefix}`, "HEAD", "--", ...paths]);
    run("tar", ["-xf", "-", "-C", out, ...(strip ? ["--strip-components=1"] : [])], { input: archive });
  };
  extract(payload.map(([, file]) => file.path), "payload/", false);
  extract(documents, "", false);
  extract(launcher, "", true);
  const manifest = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
  const problems = manifestProblems(manifest);
  if (problems.length) throw new Error(problems.join("\n"));
  const { name, version } = manifest;
  const commit = run("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  console.log(`Made ${name}@${version} from ${commit} in ${out}. Next: npm pack ${out}`);
}

function check(tgz) {
  const files = expected();
  const out = mkdtempSync(join(tmpdir(), "ace-check-"));
  const problems = [];
  try {
    run("tar", ["-xpzf", tgz, "-C", out]);
    const found = [];
    const walk = (relative) => {
      for (const name of readdirSync(join(out, relative))) {
        const path = relative ? `${relative}/${name}` : name;
        const entry = lstatSync(join(out, path));
        if (forbidden.test(path)) problems.push(`forbidden path: ${path}`);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile()) found.push({ path, mode: entry.mode & 0o7777 });
        else problems.push(`not a plain file: ${path}`);
      }
    };
    walk("");
    for (const { path } of found) if (!files.has(path)) problems.push(`unexpected path: ${path}`);
    const present = new Set(found.map(({ path }) => path));
    for (const path of files.keys()) if (!present.has(path)) problems.push(`missing: ${path}`);

    // Same bytes and permissions as in HEAD.
    const shared = found.filter(({ path }) => files.has(path));
    const blobs = run("git", ["hash-object", "--no-filters", "--stdin-paths"], {
      encoding: "utf8",
      input: shared.map(({ path }) => join(out, path)).join("\n"),
    }).split("\n");
    shared.forEach(({ path, mode }, i) => {
      const file = files.get(path);
      if (blobs[i] !== file.blob) problems.push(`not the bytes of HEAD:${file.path}: ${path}`);
      if (mode !== (file.mode === "100755" ? 0o755 : 0o644)) problems.push(`permissions differ from HEAD: ${path}`);
    });

    if (present.has("package/package.json")) {
      const manifest = JSON.parse(readFileSync(join(out, "package/package.json"), "utf8"));
      problems.push(...manifestProblems(manifest));
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  if (problems.length > 0) {
    console.error(`${tgz} is not the expected package:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`${tgz}: ${files.size} files, the expected ones, with the bytes of HEAD.`);
}

const [command, target] = process.argv.slice(2);
if (command === "pack" && target) pack(target);
else if (command === "check" && target) check(target);
else {
  console.error("Usage: node launcher/release.mjs pack <new folder> | check <file.tgz>");
  process.exit(1);
}
