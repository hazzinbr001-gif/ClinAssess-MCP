import express from "express";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { toolDefinitions } from "./tools.js";

const PORT = Number(process.env.PORT) || 8080;
const MCP_ACCESS_TOKEN = process.env.MCP_ACCESS_TOKEN;

if (!MCP_ACCESS_TOKEN) {
  console.warn(
    "[clinassess-mcp] WARNING: MCP_ACCESS_TOKEN is not set. The server will accept unauthenticated requests. " +
    "Set MCP_ACCESS_TOKEN before deploying anywhere reachable from the public internet.",
  );
}

function buildMcpServer(): McpServer {
  const server = new McpServer({
    name: "clinassess-mcp",
    version: "1.0.0",
  });

  for (const tool of toolDefinitions) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: (tool.inputSchema as any).shape ?? {},
      },
      async (args: any) => {
        try {
          const result = await tool.handler(args ?? {});
          return {
            content: [
              { type: "text" as const, text: JSON.stringify(result, null, 2) },
            ],
          };
        } catch (err: any) {
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({ error: err.message ?? String(err) }, null, 2),
              },
            ],
            isError: true,
          };
        }
      },
    );
  }

  return server;
}

const app = express();
app.use(express.json({ limit: "1mb" }));

app.get("/healthz", (_req, res) => {
  res.status(200).json({ status: "ok", service: "clinassess-mcp" });
});

// Bearer-token auth guard for the MCP endpoint. Health check stays open.
app.use("/mcp", (req, res, next) => {
  if (!MCP_ACCESS_TOKEN) return next(); // no-op if not configured (dev only)
  const auth = req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : undefined;
  if (token !== MCP_ACCESS_TOKEN) {
    res.status(401).json({ error: "Unauthorized. Provide 'Authorization: Bearer <token>'." });
    return;
  }
  next();
});

// Streamable HTTP transport, session-per-connection, stateless-friendly.
const transports = new Map<string, StreamableHTTPServerTransport>();

app.post("/mcp", async (req, res) => {
  const sessionId = req.header("mcp-session-id");
  let transport = sessionId ? transports.get(sessionId) : undefined;

  if (!transport) {
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        transports.set(id, transport!);
      },
    });
    transport.onclose = () => {
      if (transport!.sessionId) transports.delete(transport!.sessionId);
    };
    const server = buildMcpServer();
    await server.connect(transport);
  }

  await transport.handleRequest(req, res, req.body);
});

app.get("/mcp", async (req, res) => {
  const sessionId = req.header("mcp-session-id");
  const transport = sessionId ? transports.get(sessionId) : undefined;
  if (!transport) {
    res.status(400).json({ error: "No active session. POST to /mcp first to initialize." });
    return;
  }
  await transport.handleRequest(req, res);
});

app.delete("/mcp", async (req, res) => {
  const sessionId = req.header("mcp-session-id");
  const transport = sessionId ? transports.get(sessionId) : undefined;
  if (!transport) {
    res.status(400).json({ error: "No active session." });
    return;
  }
  await transport.handleRequest(req, res);
});

app.listen(PORT, () => {
  console.log(`[clinassess-mcp] listening on :${PORT}`);
  console.log(`[clinassess-mcp] registered ${toolDefinitions.length} tools`);
});
