import { execFileSync, spawnSync } from "node:child_process";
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

  it("refuses options it does not know, bad values and names that leave the output folder", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ply2d-bugs-"));
    const box = path.join(dir, "box.obj");
    const run = (...args: string[]) => spawnSync(process.execPath, [path.resolve("dist/cli.js"), ...args], { encoding: "utf8", cwd: dir });
    try {
      fs.writeFileSync(box, "  mtllib box.mtl\nusemtl r\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3\nusemtl s\nf 1 3 4\n");
      fs.writeFileSync(path.join(dir, "box.mtl"), "newmtl r\nKd 1 0 0\nnewmtl s\nKd 0 1 0\n");
      const refuse = (reason: RegExp, ...args: string[]) => {
        const r = run(...args, "-o", path.join(dir, "out"));
        expect(r.stderr).toMatch(reason);
        expect(r.status).toBe(1);
      };
      refuse(/Unknown option --colour/, "convert", "--colour", box);
      refuse(/Unknown option -x/, "convert", "-x", box);
      refuse(/Unknown option --no-sheet/, "convert", box, "--no-sheet");
      refuse(/--up expects y or z/, "convert", box, "--up", "x");
      refuse(/--resolution expects/, "convert", box, "--resolution");
      refuse(/one input file/, "convert", box, box);
      refuse(/must not contain a path/, "convert", box, "--name", "../x");
      expect(run("convert", box, "-o").stderr).toMatch(/-o expects a value/);
      expect(fs.readdirSync(dir).sort()).toEqual(["box.mtl", "box.obj"]);

      expect(run("convert", box, "--no-normals", "--up=Z", "--resolution", "8", "-o", "out").status).toBe(0);
      expect(fs.readdirSync(path.join(dir, "out")).sort()).toEqual(["box.stack.json", "box_slices.png"]);
      expect(JSON.parse(run("inspect", box).stdout).colors).toBe(2);
      fs.writeFileSync(path.join(dir, "out/evil.stack.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, "out/box.stack.json"), "utf8")), name: "../../evil" }));
      refuse(/must not contain a path/, "convert", path.join(dir, "out/evil.stack.json"));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
