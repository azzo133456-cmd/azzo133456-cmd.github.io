import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");

test("帳號管理視窗不能超出螢幕：高度上限要蓋過 dialog.modal 的 max-height: none", () => {
  const rule = css.match(/dialog\.modal\.auth-modal\s*\{([^}]*)\}/);
  assert.ok(rule, "要用 dialog.modal.auth-modal（權重高於 dialog.modal），否則 max-height 會被蓋掉");
  assert.match(rule[1], /max-height:\s*\d+dvh/);
  assert.match(rule[1], /overflow:\s*auto/);
});
