import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../map.js", import.meta.url), "utf8");
const m = src.match(/function matchTask\(t, q\) \{[\s\S]*?\n\}/);
assert.ok(m, "map.js 找不到 matchTask");
const matchTask = new Function(m[0] + "\nreturn matchTask;")();

const lamp = { id: "0617718", address: "桃園市觀音區保生里對面厝50-1號", added_by: "外勤任務" };
const custom = { id: "custom_1", label: "富元街100巷", added_by: "王小明" };

test("清單搜尋：編號可打部分數字，地址、加入者都找得到", () => {
  assert.ok(matchTask(lamp, "7718"));
  assert.ok(matchTask(lamp, "對面厝"));
  assert.ok(matchTask(lamp, "外勤任務"));
  assert.ok(matchTask(custom, "富元街"));
  assert.ok(matchTask(custom, "王小明"));
  assert.ok(!matchTask(lamp, "富元街"));
});

test("多個關鍵字用空白隔開要全部符合；空白搜尋顯示全部", () => {
  assert.ok(matchTask(lamp, "觀音 7718"));
  assert.ok(!matchTask(lamp, "觀音 9999"));
  assert.ok(matchTask(lamp, ""));
  assert.ok(matchTask({ id: "A01", address: "Abc路" }, "abc"));
});
