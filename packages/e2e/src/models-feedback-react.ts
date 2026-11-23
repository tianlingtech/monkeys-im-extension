import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { z } from "zod";

const source = `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
function App() {
  const [value, setValue] = useState('hi');
  const [count, setCount] = useState(0);
  return React.createElement('section', {},
    React.createElement('h2', {}, 'Real React controlled textarea'),
    React.createElement('textarea', { 'aria-label': 'React textarea', value,
      onChange: event => setValue(event.target.value) }),
    React.createElement('button', { onClick: () => setCount(count + 1) },
      'React rerender'),
    React.createElement('output', { id: 'react-state' }, JSON.stringify({value,count}))
  );
}
createRoot(document.getElementById('react-root')).render(React.createElement(App));`;

export async function buildModelsReact(packageJson: string) {
  const path = z.string().startsWith("/").endsWith("/package.json")
    .parse(packageJson);
  const local = createRequire(path);
  const versions = {
    react: z.object({ version: z.string() }).parse(local("react/package.json"))
      .version,
    reactDom: z.object({ version: z.string() }).parse(local("react-dom/package.json"))
      .version,
  };
  const own = createRequire(new URL("../../extension/package.json", import.meta.url));
  const { build } = own("esbuild") as {
    build: (options: Record<string, unknown>) => Promise<unknown>;
  };
  const result = z.object({ outputFiles: z.array(z.object({ text: z.string() })) })
    .parse(await build({ stdin: { contents: source, resolveDir: dirname(path) },
      bundle: true, write: false, platform: "browser", format: "iife",
      define: { "process.env.NODE_ENV": '"production"' }, minify: true }));
  assertSingle(result.outputFiles.length);
  const bundle = result.outputFiles[0]!.text;
  return { bundle, versions,
    sha256: createHash("sha256").update(bundle).digest("hex") };
}

function assertSingle(length: number) {
  if (length !== 1) throw new Error("React fixture must produce exactly one bundle.");
}
