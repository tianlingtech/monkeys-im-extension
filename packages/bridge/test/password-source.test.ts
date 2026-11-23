import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preparePasswordInput } from "../src/password-source.js";

let directory: string;
let key: string;
let grant: string;
const dummy = " dummy-canary-不是真密钥\n";
const target = { expectedOrigin: "https://example.test", expectedPathname: "/password" };
const prepare = () => preparePasswordInput({ tabId: 1, backendNodeId: 2,
  filePath: key, ...target }, grant, new AbortController().signal);

it("binds legacy grants to default and requires explicit named-profile grants", async () => {
  const input = { profile: "profile1", tabId: 1, backendNodeId: 2,
    filePath: key, ...target };
  await expect(preparePasswordInput(input, grant, new AbortController().signal))
    .rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
  await fs.writeFile(grant, JSON.stringify({ version: 1, grants: [
    { filePath: key, ...target, profile: "profile1" },
  ] }));
  await expect(preparePasswordInput(input, grant, new AbortController().signal))
    .resolves.toMatchObject({ secret: dummy });
  await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
});

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "mie-password-"));
  key = path.join(directory, "dummy.key");
  grant = path.join(directory, "grants.json");
  await fs.writeFile(key, dummy, { mode: 0o600 });
  await fs.writeFile(grant, JSON.stringify({ version: 1,
    grants: [{ filePath: key, ...target }] }), { mode: 0o600 });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(directory, { recursive: true, force: true });
});

it("reads only an exact grant and preserves content without returning filePath", async () => {
  expect(await prepare()).toEqual({ tabId: 1, backendNodeId: 2, ...target, secret: dummy });
  await fs.writeFile(grant, JSON.stringify({ version: 1, grants: [] }));
  await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
});

it.each(["filePath", "expectedOrigin", "expectedPathname"] as const)(
  "rejects mismatched grant %s before opening the key", async (field) => {
    await fs.writeFile(grant, JSON.stringify({ version: 1,
      grants: [{ filePath: key, ...target, [field]: field === "expectedOrigin"
        ? "https://other.test" : "/other" }] }));
    const open = vi.spyOn(fs, "open");
    await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
    expect(open.mock.calls.every(([file]) => file !== key)).toBe(true);
  },
);

it.each(["key", "grant"])("rejects symlink %s", async (which) => {
  const file = which === "key" ? key : grant;
  await fs.rename(file, `${file}.original`);
  await fs.symlink(`${file}.original`, file);
  await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
});

it.each(["key", "grant"])("rejects public permissions on %s", async (which) => {
  await fs.chmod(which === "key" ? key : grant, 0o644);
  await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
});

it.each(["", "x".repeat(4097), "bad\0key", Buffer.from([0xff, 0xfe])])(
  "rejects invalid bytes without echoing their contents", async (bytes) => {
    await fs.writeFile(key, bytes);
    await expect(prepare()).rejects.toMatchObject({
      message: "Password source is not authorized or is invalid.",
    });
  },
);

it("rejects a directory and a malformed grant with fixed errors", async () => {
  await fs.unlink(key);
  await fs.mkdir(key, { mode: 0o600 });
  await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
  await fs.writeFile(grant, dummy);
  await expect(prepare()).rejects.toMatchObject({
    message: "Password source is not authorized or is invalid.",
  });
});

it("does not read when canceled and never propagates filesystem errors", async () => {
  const controller = new AbortController();
  controller.abort(dummy);
  const open = vi.spyOn(fs, "open");
  await expect(preparePasswordInput({ tabId: 1, backendNodeId: 2,
    filePath: key, ...target }, grant, controller.signal)).rejects
    .toMatchObject({ code: "INVALID_SECRET_SOURCE" });
  expect(open).not.toHaveBeenCalled();
  open.mockRejectedValueOnce(new Error(dummy));
  await expect(prepare()).rejects.toMatchObject({
    message: "Password source is not authorized or is invalid.",
  });
});

it("rejects a parent directory writable by other users before opening a source", async () => {
  await fs.chmod(directory, 0o777);
  const open = vi.spyOn(fs, "open");
  await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
  expect(open).not.toHaveBeenCalled();
});

it("rejects a parent substituted with a symlink between verification and open", async () => {
  const parent = path.join(directory, "parent");
  const other = path.join(directory, "other");
  await fs.mkdir(parent);
  await fs.mkdir(other);
  const movedKey = path.join(parent, "dummy.key");
  await fs.rename(key, movedKey);
  key = movedKey;
  await fs.writeFile(path.join(other, "dummy.key"), "different-dummy", { mode: 0o600 });
  await fs.writeFile(grant, JSON.stringify({ version: 1,
    grants: [{ filePath: key, ...target }] }));
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (file, flags, mode) => {
    if (file === key) {
      await fs.rename(parent, `${parent}.original`);
      await fs.symlink(other, parent);
    }
    return open(file, flags, mode);
  });
  await expect(prepare()).rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
});
