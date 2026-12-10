import { createInterface } from "node:readline";
import { createRegistry } from "../adapters/registry.js";
import { readWindowsPassword } from "./credential.js";
import { McpServer } from "./protocol.js";
import { AgentCatalog } from "./session.js";
import { resolveDataDir, SqliteStore } from "./store.js";

const catalog = new AgentCatalog(
  new SqliteStore(resolveDataDir()),
  { read: (connectionId) => readWindowsPassword(connectionId) },
  createRegistry(),
);
const server = new McpServer(catalog);
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });

process.stderr.write("GideonDB MCP pronto. Consulta somente leitura. Senhas não saem por aqui.\n");
for await (const line of lines) {
  try {
    const response = await server.handleLine(line);
    if (response) {
      process.stdout.write(`${response}\n`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Falha interna.";
    process.stderr.write(`GideonDB MCP: ${message}\n`);
  }
}
