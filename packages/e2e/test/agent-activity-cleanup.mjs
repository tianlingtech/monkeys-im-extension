import { writeFile } from "node:fs/promises";

const detail = error => error instanceof Error ? error.stack : String(error);

export async function closeActivityFixture(fixture, directory, results,
  writeEvidence = writeFile) {
  if (!fixture) return;
  try {
    await writeEvidence(`${directory}/fixture.json`,
      JSON.stringify(fixture.audit(), null, 2));
  } catch (error) {
    results.push({ name: "fixture-evidence", status: "FAIL", detail: detail(error) });
  }
  try { await fixture.close(); }
  catch (error) {
    results.push({ name: "fixture-cleanup", status: "FAIL", detail: detail(error) });
  }
}
