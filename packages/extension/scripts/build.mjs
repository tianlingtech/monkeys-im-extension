import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

import { build } from "esbuild";
import { z } from "zod";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

const repository = new URL("../../../", import.meta.url);
const defaultOutput = new URL("../dist/", import.meta.url);
const outputDirectory = process.env.MIE_EXTENSION_OUTPUT_DIR
  ? new URL(`${process.env.MIE_EXTENSION_OUTPUT_DIR.replace(/\/$/, "")}/`, repository)
  : defaultOutput;
if (outputDirectory.href !== defaultOutput.href && !outputDirectory.href.startsWith(
  new URL(".e2e-test/", repository).href,
)) throw new Error("Custom extension output must be inside this repository's .e2e-test.");
const manifestUrl = new URL("../manifest.json", import.meta.url);
const VersionSchema = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) });
const packageInfo = VersionSchema.parse(JSON.parse(await readFile(
  new URL("../package.json", import.meta.url), "utf8",
)));
const manifest = VersionSchema.passthrough().parse(
  JSON.parse(await readFile(manifestUrl, "utf8")),
);
if (manifest.version !== packageInfo.version) {
  throw new Error("Extension manifest and package versions must match.");
}

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
const hashRuntime = await build({
  bundle: true,
  entryPoints: [new URL("../src/tools/request-hash-runtime.ts", import.meta.url).pathname],
  format: "iife", globalName: "mieHash", write: false,
  platform: "browser", target: "chrome120", minify: true,
});
const hashFactory = `(() => { ${hashRuntime.outputFiles[0].text}; ` +
  "return mieHash.create; })()";
await build({
  bundle: true,
  entryPoints: ["background.ts", "options.ts", "sidepanel.tsx"].map((name) =>
    new URL(`../src/${name}`, import.meta.url).pathname),
  format: "esm",
  minify: false,
  outdir: outputDirectory.pathname,
  platform: "browser",
  sourcemap: true,
  target: "chrome120",
  alias: { "@": new URL("../src/chat/monkeys", import.meta.url).pathname,
    "next-intl": "use-intl" },
  define: { __MIE_SHA256_FACTORY__: JSON.stringify(hashFactory) },
});

await writeFile(
  new URL("manifest.json", outputDirectory),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

const iconUrl = new URL("../../../public/brand/sheep.svg", import.meta.url);
await cp(iconUrl, new URL("sheep.svg", outputDirectory));
await cp(new URL("../icons/", import.meta.url),
  new URL("icons/", outputDirectory), { recursive: true });
const stylesheet = new URL("../sidepanel.css", import.meta.url);
const css = await postcss([tailwindcss()]).process(await readFile(stylesheet, "utf8"),
  { from: stylesheet.pathname });
await writeFile(new URL("sidepanel.css", outputDirectory), css.css);
for (const file of ["options.html", "options.css", "sidepanel.html"]) {
  await cp(new URL(`../${file}`, import.meta.url), new URL(file, outputDirectory));
}
