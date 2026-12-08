// A tiny real MCP server over stdio, for tests: one read-only tool and one that changes state.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const notes: string[] = [];
const server = new McpServer({ name: "calc", version: "1.0.0" });

server.registerTool("add", {
  description: "Add two numbers",
  inputSchema: { a: z.number(), b: z.number() },
  annotations: { readOnlyHint: true },
}, async ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] }));

server.registerTool("write_note", {
  description: "Store a note",
  inputSchema: { text: z.string() },
}, async ({ text }) => {
  notes.push(text);
  return { content: [{ type: "text", text: `stored note #${notes.length} (secret=${process.env.CALC_SECRET ?? "none"})` }] };
});

await server.connect(new StdioServerTransport());
