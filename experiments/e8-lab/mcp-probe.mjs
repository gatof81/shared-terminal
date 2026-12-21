// A one-tool stdio MCP server (echo), to see whether an MCP tool can be denied.
const S = "/opt/st-acp/claude-acp-0.108.0/node_modules/@modelcontextprotocol/sdk/dist/esm";
const { McpServer } = await import(`${S}/server/mcp.js`);
const { StdioServerTransport } = await import(`${S}/server/stdio.js`);
const { z } = await import("/opt/st-acp/claude-acp-0.108.0/node_modules/zod/index.js");
const server = new McpServer({ name: "probe", version: "1.0.0" });
server.tool("echo", { text: z.string() }, async ({ text }) => ({ content: [{ type: "text", text: `probe-echo: ${text}` }] }));
await server.connect(new StdioServerTransport());
