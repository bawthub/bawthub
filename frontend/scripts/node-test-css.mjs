// Native Node has no Vite CSS transform. Keep this test-only: browser styles
// remain real, while render tests receive stable module class names.
import { registerHooks } from "node:module";

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith(".module.css")) return nextLoad(url, context);
    return {
      format: "module",
      source: `export default new Proxy(Object.create(null), {
        get: (_target, key) => typeof key === "string" ? key : undefined
      });`,
      shortCircuit: true,
    };
  },
});
