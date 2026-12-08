import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Config, ErrorCode, ProtocolError, clientSide, coreSide, decode, encodeNotification,
  encodeRequest, lineSplitter, parseResult, PROTOCOL_VERSION,
} from "../src/index.ts";

const code = (fn: () => unknown) => {
  try { fn(); } catch (e) { assert.ok(e instanceof ProtocolError); return e.code; }
  assert.fail("expected ProtocolError");
};

test("valid request round-trips and gets defaults filled in", () => {
  const line = encodeRequest(1, "thread/list", {}).trim();
  const m = decode(line, coreSide);
  assert.equal(m.kind, "request");
  assert.deepEqual(m.kind === "request" && m.params, { limit: 50, archived: false });
});

test("turn/start requires at least one input", () => {
  const line = encodeRequest(2, "turn/start", { threadId: "t1", input: [] }).trim();
  assert.equal(code(() => decode(line, coreSide)), ErrorCode.InvalidParams);
});

test("error codes: parse, envelope, unknown method", () => {
  assert.equal(code(() => decode("{nope", coreSide)), ErrorCode.ParseError);
  assert.equal(code(() => decode('{"jsonrpc":"1.0","id":1,"method":"x"}', coreSide)), ErrorCode.InvalidRequest);
  assert.equal(code(() => decode('{"jsonrpc":"2.0","id":1,"method":"rm/rf"}', coreSide)), ErrorCode.MethodNotFound);
});

test("core may not receive server-only methods, client may", () => {
  const line = encodeRequest("s1", "approval/exec",
    { threadId: "t", turnId: "u", itemId: "i", command: ["npm", "test"], cwd: "C:\\src" }).trim();
  assert.equal(code(() => decode(line, coreSide)), ErrorCode.MethodNotFound);
  assert.equal(decode(line, clientSide).kind, "request");
});

test("notifications validate their item payload", () => {
  const good = encodeNotification("item/started", {
    threadId: "t", turnId: "u",
    item: { id: "i1", type: "commandExecution", command: ["pwsh", "-c", "dir"], cwd: "C:\\", status: "running" },
  }).trim();
  assert.equal(decode(good, clientSide).kind, "notification");
  const bad = encodeNotification("item/started", { threadId: "t", turnId: "u", item: { id: "i", type: "nope" } }).trim();
  assert.equal(code(() => decode(bad, clientSide)), ErrorCode.InvalidParams);
});

test("results are checked against the called method", () => {
  assert.deepEqual(parseResult("turn/start", { turnId: "u1" }), { turnId: "u1" });
  assert.throws(() => parseResult("turn/start", {}));
  assert.ok(PROTOCOL_VERSION >= 1);
});

test("config: provider must exist and api keys are refs", () => {
  const provider = { name: "My Gateway", baseUrl: "https://llm.example.com/v1", wireApi: "chat", apiKeyRef: "credman:anvil/x" };
  const ok = Config.parse({ modelProvider: "gw", model: "m", providers: { gw: provider } });
  assert.equal(ok.sandboxMode, "workspace-write");
  assert.equal(ok.providers.gw?.maxRetries, 4);
  assert.throws(() => Config.parse({ modelProvider: "missing", model: "m", providers: { gw: provider } }));
  assert.throws(() => Config.parse({ modelProvider: "gw", model: "m", providers: { gw: { ...provider, baseUrl: "not a url" } } }));
});

test("lineSplitter handles split chunks and CRLF", () => {
  const lines: string[] = [];
  const push = lineSplitter((l) => lines.push(l));
  push('{"a":1}\r\n{"b"');
  push(':2}\n\n');
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}']);
});
