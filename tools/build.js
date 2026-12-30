import { cpSync, globSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { minifySync } from "@swc/html";
import { transformSync } from "esbuild";

process.chdir(dirname(import.meta.dirname));
rmSync("dist", { recursive: true, force: true });
cpSync("public", "dist", { recursive: true });

for (const file of globSync("dist/**/*.{html,css,js}", { exclude: ["dist/assets/exif-reader.js"] })) {
  const source = readFileSync(file, "utf8");
  if (file.endsWith(".html")) {
    const { code, errors } = minifySync(source, {
      collapseWhitespaces: "conservative",
      tagOmission: false,
      quotes: true,
      normalizeAttributes: false,
      removeEmptyAttributes: false,
      removeRedundantAttributes: "none",
      minifyJs: false,
      minifyCss: false,
      minifyJson: false,
    });
    if (errors?.length) throw new Error(`${file}: ${errors[0].message}`);
    writeFileSync(file, code);
  } else {
    const loader = file.endsWith(".css") ? "css" : "js";
    const { code } = transformSync(source, { loader, minify: true, sourcefile: file, logLevel: "warning" });
    writeFileSync(file, code);
  }
}
