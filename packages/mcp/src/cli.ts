#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { createMcpServer, serveStdio } from "./index.js";

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const server = createMcpServer({
    baseUrl:
      process.env.VERQUA_BASE_URL ??
      process.env.VERQUA_API_URL ??
      "http://127.0.0.1:8790",
    ...(process.env.VERQUA_TOKEN !== undefined
      ? { token: process.env.VERQUA_TOKEN }
      : process.env.VERQUA_API_TOKEN !== undefined
        ? { token: process.env.VERQUA_API_TOKEN }
        : {}),
  });
  serveStdio(server, process.stdin, process.stdout);
}
