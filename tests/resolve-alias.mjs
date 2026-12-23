// Lets plain Node load the app's TypeScript files, which import each other as "@/lib/...".
import { existsSync } from "node:fs";
import { register } from "node:module";
import { isMainThread } from "node:worker_threads";

const root = new URL("../", import.meta.url);

if (isMainThread) register(import.meta.url);

export async function resolve(specifier, context, next) {
  if (specifier.startsWith("@/")) {
    for (const ending of [".ts", ".tsx"]) {
      const url = new URL(specifier.slice(2) + ending, root);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
  }
  return next(specifier, context);
}
