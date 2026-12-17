import { copyFileSync, mkdirSync, readFileSync } from "node:fs";

mkdirSync("dist/licenses", { recursive: true });
for (const family of ["inter", "archivo"]) {
  const source = `node_modules/@fontsource/${family}`;
  const { version } = JSON.parse(readFileSync(`${source}/package.json`, "utf8"));
  copyFileSync(`${source}/LICENSE`, `dist/licenses/fontsource-${family}-${version}.txt`);
}
