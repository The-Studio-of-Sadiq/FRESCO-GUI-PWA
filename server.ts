import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { handleMcpRequest } from "./server/mcp";
import { examples, fit, run } from "./server/restApi";

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: "10mb" }));

  // Health check
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", app: "FRESCO Nuclear Physics Simulator Engine" });
  });

  // Fortran Engine API Routes
  app.get("/api/fortran/status", async (_req, res) => {
    try {
      const { getFortranEngineStatus } = await import("./src/fortran/frescoWrapper");
      const status = await getFortranEngineStatus();
      res.json(status);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/fortran/compile", async (_req, res) => {
    try {
      const { compileFortranSources } = await import("./src/fortran/frescoWrapper");
      const result = await compileFortranSources();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/fortran/run-fresco", async (req, res) => {
    try {
      const { deckText, config, inputFiles } = req.body;
      const { runFortranFresco, getFortranEngineStatus } = await import("./src/fortran/frescoWrapper");
      const status = await getFortranEngineStatus();

      if (status.hasFrescoBinary || status.hasGfortran) {
        const result = await runFortranFresco(deckText || config, { inputFiles });
        return res.json(result);
      } else {
        // Fallback to TS engine if native Fortran binary is uncompiled/unavailable
        const { runFrescoSimulation } = await import("./src/physics/frescoEngine");
        const { parseFrescoDeck } = await import("./src/physics/frescoParser");
        const deckConfig = config || (deckText ? parseFrescoDeck(deckText) : null);

        if (!deckConfig) {
          return res.status(400).json({ error: "No valid FRESCO configuration or deck text provided." });
        }

        const output = await runFrescoSimulation(deckConfig);
        return res.json({
          success: true,
          engineUsed: "TypeScript High-Speed Physics Engine",
          exitCode: 0,
          output,
          stdout: output.frescoOut,
          stderr: "",
          fort16Raw: output.fort16,
          frescoOutRaw: output.frescoOut,
        });
      }
    } catch (err: any) {
      console.error("Fortran execution error:", err);
      return res.status(500).json({ error: err.message || "Fortran execution failed." });
    }
  });

  // Machine access: MCP (Streamable HTTP) and JSON endpoints, the same as the Vercel functions in /api
  // Bots may call these from other origins (browser-based agents)
  app.use(["/mcp", "/api/mcp", "/api/run", "/api/fit", "/api/examples"], (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });
  const mcp = async (req: express.Request, res: express.Response) => {
    try {
      await handleMcpRequest(req, res, req.body);
    } catch (err: any) {
      console.error("MCP error:", err);
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: err.message || "Internal error" }, id: null });
    }
  };
  app.all("/mcp", mcp);
  app.all("/api/mcp", mcp);

  const sendJson = (res: express.Response, result: { status: number; body: unknown }) => res.status(result.status).json(result.body);
  app.get("/api/examples", (_req, res) => sendJson(res, examples()));
  app.post("/api/run", async (req, res) => sendJson(res, await run(req.body)));
  app.post("/api/fit", async (req, res) => sendJson(res, await fit(req.body)));

  // Serve PWA manifest & service worker with explicit MIME types
  app.get("/manifest.json", (_req, res) => {
    res.setHeader("Content-Type", "application/manifest+json");
    res.sendFile(path.join(process.cwd(), "public", "manifest.json"));
  });

  app.get("/sw.js", (_req, res) => {
    res.setHeader("Content-Type", "application/javascript");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.sendFile(path.join(process.cwd(), "public", "sw.js"));
  });

  // Serve static public assets
  app.use(express.static(path.join(process.cwd(), "public")));

  // Serve static files / Vite middleware
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`FRESCO Applet Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
});
