import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  base:"./",
  // P0 compiled the protocol for Node as CommonJS; bundle the same pure TS source for the browser.
  resolve:{alias:{"@assistant/protocol":fileURLToPath(new URL("../protocol/src/index.ts",import.meta.url))}},
  plugins:[react(),{
    name:"devferry-build-csp",
    apply:"build",
    transformIndexHtml(){
      return [{tag:"meta",attrs:{"http-equiv":"Content-Security-Policy",content:"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"},injectTo:"head-prepend"}];
    }
  }],
  build:{outDir:"dist"}
});
