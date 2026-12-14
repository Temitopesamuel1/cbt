// Production entrypoint shim: prefer the compiled ESM server bundle built by
// `npm run build` (works on any Node version), falling back to `server.ts`.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const compiledBundle = path.join(__dirname, 'dist-server', 'server.mjs');

if (fs.existsSync(compiledBundle)) {
  await import('./dist-server/server.mjs');
} else {
  await import('./server.ts');
}
