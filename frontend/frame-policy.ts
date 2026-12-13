import type { Connect, Plugin } from "vite";

// No other page may frame the console: framed, a click could be steered onto
// an owner action (freeze, co-sign) that the server's signer then signs.

/** Sent with every answer the console's server gives a browser. */
export const FRAME_HEADERS = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

/**
 * Sets FRAME_HEADERS on every response of the dev and preview servers before
 * any other middleware runs: Vite's own server.headers reach only the files
 * Vite serves, not the console's API, its relays or the proxied signer. A
 * handler that writes its own Content-Security-Policy (the provider relay's
 * sandbox) replaces this one, so it must carry frame-ancestors itself.
 */
export function framePolicy(): Plugin {
  const install = (server: { middlewares: Connect.Server }) => {
    server.middlewares.use((_req, res, next) => {
      for (const [name, value] of Object.entries(FRAME_HEADERS)) res.setHeader(name, value);
      next();
    });
  };
  return { name: "console-frame-policy", enforce: "pre", configureServer: install, configurePreviewServer: install };
}
