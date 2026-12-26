import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("ply2d CLI arguments", () => {
  it("accepts --flag=value and drops an upper-case extension from the output name", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ply2d-bugs-"));
    try {
      fs.writeFileSync(path.join(dir, "Box.OBJ"), "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\n");
      execFileSync(process.execPath, [path.resolve("dist/cli.js"), "convert", path.join(dir, "Box.OBJ"), `--out=${dir}/out`, "--resolution=8"]);
      expect(fs.readdirSync(path.join(dir, "out"))).toContain("Box.stack.json");
      expect(JSON.parse(fs.readFileSync(path.join(dir, "out/Box.stack.json"), "utf8")).size[0]).toBe(8);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
