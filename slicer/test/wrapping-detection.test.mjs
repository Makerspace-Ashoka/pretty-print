import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "wrapping-"));
process.env.USER_PRESETS = path.join(root, "presets");
process.env.BBL_PROFILES = path.join(root, "bbl");
process.env.DATA_DIR = path.join(root, "data");
fs.mkdirSync(path.join(root, "presets", "process"), { recursive: true });
const save = (name, values) => fs.writeFileSync(path.join(root, "presets", "process", `${name}.json`), JSON.stringify({ name, ...values }));
save("On", { enable_wrapping_detection: "1", wall_loops: "4" });
save("Child", { inherits: "On" });
save("Silent", { wall_loops: "2" });

const { materializePreset, resolvePreset } = await import("../src/presets.js");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("clumping detection is off whatever the profile file says", () => {
  assert.equal(resolvePreset("On").enable_wrapping_detection, "0");
  assert.equal(resolvePreset("Child").enable_wrapping_detection, "0");
  assert.equal(resolvePreset("On").wall_loops, "4");
  assert.equal("enable_wrapping_detection" in resolvePreset("Silent"), false);
});

test("a profile's own change can still turn it on", () => {
  const written = JSON.parse(fs.readFileSync(materializePreset("On", { enable_wrapping_detection: "1" }), "utf8"));
  assert.equal(written.enable_wrapping_detection, "1");
});
