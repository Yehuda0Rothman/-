"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { attachOnline } = require("./online-server/server");

// הקבצים שמותר לשרת להגיש. כך אין אפשרות לבקש קבצים שרירותיים מהשרת.
const siteDirectory = path.join(__dirname, "chess-modular");
const publicFiles = new Map([
  ["/", "index.html"],
  ["/lan", "../SHACH-ALL-IN-ONE.html"],
  ["/index.html", "index.html"],
  ["/style.css", "style.css"],
  ["/chess-rules.js", "chess-rules.js"],
  ["/ai.js", "ai.js"],
  ["/game.js", "game.js"],
  ["/online.js", "online.js"],
  ["/knight.svg", "knight.svg"],
]);
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml"
};

function sendResponse(request, response, statusCode, headers, body = "") {
  // GET ו-HEAD מחזירים אותו אורך גוף; HEAD פשוט משמיט את הגוף עצמו.
  const responseHeaders = {
    "content-length": Buffer.byteLength(body),
    ...headers
  };
  response.writeHead(statusCode, responseHeaders);
  response.end(request.method === "HEAD" ? undefined : body);
}

function handleRequest(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    sendResponse(request, response, 405, { allow: "GET, HEAD" });
    return;
  }

  let pathname;
  try {
    pathname = new URL(request.url || "/", "http://localhost").pathname;
  } catch {
    sendResponse(request, response, 400, { "content-type": "text/plain; charset=utf-8" }, "Bad request");
    return;
  }

  if (pathname === "/health") {
    sendResponse(request, response, 200, { "content-type": "text/plain; charset=utf-8" }, "ok");
    return;
  }

  const fileName = publicFiles.get(pathname);
  if (!fileName) {
    sendResponse(request, response, 404, { "content-type": "text/plain; charset=utf-8" }, "Not found");
    return;
  }

  const filePath = path.join(siteDirectory, fileName);
  fs.readFile(filePath, (error, content) => {
    if (error) {
      sendResponse(request, response, 500, { "content-type": "text/plain; charset=utf-8" }, "Could not load the game file");
      return;
    }

    const headers = {
      "content-type": contentTypes[path.extname(fileName)],
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff"
    };
    sendResponse(request, response, 200, headers, content);
  });
}

const server = http.createServer(handleRequest);

// שרת המשחק המקוון מחובר ישירות לאותו שרת HTTP של SHACH.
const closeOnline = attachOnline(server);

const port = Number(process.env.PORT) || 10000;
server.listen(port, "0.0.0.0", () => {
  console.log("SHACH server listening on " + port);
  console.log("On this computer: http://localhost:" + port + "/lan");
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (!address.internal && (address.family === "IPv4" || address.family === 4)) {
        console.log("On another device in the same network: http://" + address.address + ":" + port + "/lan");
      }
    }
  }
});

process.on("SIGTERM", () => {
  closeOnline();
  server.close(() => process.exit(0));
});
