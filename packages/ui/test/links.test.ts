import { test } from "node:test";
import assert from "node:assert/strict";
import { codeTarget, linkTarget, resolveIn } from "../src/links.ts";

test("markdown links: files vs web addresses", () => {
  assert.equal(linkTarget("https://example.com/a.ts"), undefined);
  assert.equal(linkTarget("mailto:x@y.z"), undefined);
  assert.equal(linkTarget("#heading"), undefined);
  assert.deepEqual(linkTarget("src/app.ts"), { path: "src/app.ts" });
  assert.deepEqual(linkTarget("src/app.ts:42"), { path: "src/app.ts", line: 42 });
  assert.deepEqual(linkTarget("app.ts:42"), { path: "app.ts", line: 42 });
  assert.deepEqual(linkTarget("src/app.ts:42:7"), { path: "src/app.ts", line: 42 });
  assert.deepEqual(linkTarget("src/app.ts#L10-L20"), { path: "src/app.ts", line: 10 });
  assert.deepEqual(linkTarget("C:\\proj\\Program.cs:5"), { path: "C:\\proj\\Program.cs", line: 5 });
  assert.deepEqual(linkTarget("file:///C:/proj/a%20b.cs"), { path: "C:/proj/a b.cs" });
  assert.deepEqual(linkTarget("file:///home/u/x.py#L3"), { path: "/home/u/x.py", line: 3 });
  assert.deepEqual(linkTarget("docs/My%20Guide.md"), { path: "docs/My Guide.md" });
});

test("inline code is a file only when it plainly is one", () => {
  assert.deepEqual(codeTarget("src/app.ts:42"), { path: "src/app.ts", line: 42 });
  assert.deepEqual(codeTarget("package.json"), { path: "package.json" });
  assert.deepEqual(codeTarget("apps/desktop/build/icon.icns"), { path: "apps/desktop/build/icon.icns" });
  assert.deepEqual(codeTarget("C:\\proj\\Program.cs"), { path: "C:\\proj\\Program.cs" });
  assert.deepEqual(codeTarget("Makefile.custom:3"), { path: "Makefile.custom", line: 3 });
  for (const s of ["npm test", "user.name", "foo()", "a = b", "src/", "--flag", "https://x.y/a.ts", "x.y.z", "`", "", "**/*.ts", "$env:TEMP"]) {
    assert.equal(codeTarget(s), undefined, s);
  }
});

test("relative paths resolve against the thread folder, keeping its separators", () => {
  assert.equal(resolveIn("/home/u/proj", "src/a.ts"), "/home/u/proj/src/a.ts");
  assert.equal(resolveIn("/home/u/proj/", "./src/a.ts"), "/home/u/proj/src/a.ts");
  assert.equal(resolveIn("C:\\proj", "src/a.ts"), "C:\\proj\\src\\a.ts");
  assert.equal(resolveIn("C:\\proj", "D:\\other\\b.ts"), "D:\\other\\b.ts");
  assert.equal(resolveIn("/home/u/proj", "/etc/hosts"), "/etc/hosts");
  assert.equal(resolveIn(undefined, "a.ts"), "a.ts");
});
