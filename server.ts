import express from "express";
import crypto from "crypto";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";

interface StoredPdf {
  buffer: Buffer;
  filename: string;
  expiresAt: number;
}

const pdfStore = new Map<string, StoredPdf>();
const PDF_TTL_MS = 5 * 60 * 1000;

function cleanupExpiredPdfs() {
  const now = Date.now();
  for (const [key, entry] of pdfStore.entries()) {
    if (entry.expiresAt <= now) {
      pdfStore.delete(key);
    }
  }
  while (pdfStore.size > 50) {
    const oldestKey = pdfStore.keys().next().value;
    if (!oldestKey) break;
    pdfStore.delete(oldestKey);
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    next();
  });

  // API routes can go here
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/api/pdf", express.json({ limit: "15mb" }), (req, res) => {
    try {
      const { filename, base64 } = req.body || {};
      if (typeof base64 !== "string" || !base64.length) {
        return res.status(400).json({ error: "Missing PDF data" });
      }
      const cleanBase64 = base64.includes(",") ? base64.split(",").pop() || "" : base64;
      const buffer = Buffer.from(cleanBase64, "base64");
      if (!buffer.length) {
        return res.status(400).json({ error: "Invalid PDF payload" });
      }

      const rawName = typeof filename === "string" && filename.trim() ? filename.trim() : "document.pdf";
      const safeName = (rawName.endsWith(".pdf") ? rawName : `${rawName}.pdf`).replace(/[^a-zA-Z0-9._-]/g, "_");

      cleanupExpiredPdfs();
      const id = crypto.randomUUID();
      pdfStore.set(id, {
        buffer,
        filename: safeName,
        expiresAt: Date.now() + PDF_TTL_MS,
      });

      return res.json({
        id,
        filename: safeName,
        downloadUrl: `/api/pdf/${id}?download=1`,
        inlineUrl: `/api/pdf/${id}`,
      });
    } catch (err) {
      console.error("Failed to stage PDF:", err);
      return res.status(500).json({ error: "Failed to prepare PDF" });
    }
  });

  app.get("/api/pdf/:id", (req, res) => {
    cleanupExpiredPdfs();
    const entry = pdfStore.get(req.params.id);
    if (!entry) {
      return res.status(404).send("PDF expired or not found");
    }

    const disposition = req.query.download === "1" ? "attachment" : "inline";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `${disposition}; filename="${entry.filename}"`);
    res.setHeader("Content-Length", String(entry.buffer.length));
    res.setHeader("Cache-Control", "no-store");
    return res.send(entry.buffer);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
    
    // Explicit SPA Fallback for Development
    app.get('*', async (req, res, next) => {
      const url = req.originalUrl;
      if (url.startsWith('/api/')) return next();
      
      try {
        let template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e) {
        next(e);
      }
    });
  } else {
    // In production, serve from dist
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    
    // SPA Fallback: Send index.html for any request that doesn't match a file
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer().catch(err => {
  console.error("Failed to start server", err);
  process.exit(1);
});
