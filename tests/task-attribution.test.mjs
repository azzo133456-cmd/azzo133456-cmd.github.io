import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const m = src.match(/function taskAttribution\(task\) \{[\s\S]*?\n\}/);
assert.ok(m, "map.js 找不到 taskAttribution");
const taskAttribution = new Function(m[0] + "\nreturn taskAttribution;")();

test("清單顯示誰加的，時間一律用台灣時間（伺服器存的是 UTC）", () => {
  const utc = Date.UTC(2026, 11, 10, 7, 1, 29);
  assert.equal(taskAttribution({ added_by: "王小明", added_ms: utc }), "王小明 · 12/10 15:01");
  assert.equal(taskAttribution({ added_by: "王小明", added_ms: Date.UTC(2026, 11, 10, 16, 5) }), "王小明 · 12/11 00:05");
});

test("舊資料沒有加入者時只顯示時間，什麼都沒有就空白", () => {
  assert.equal(taskAttribution({ added_ms: Date.UTC(2026, 0, 2, 3, 4) }), "1/2 11:04");
  assert.equal(taskAttribution({}), "");
});
