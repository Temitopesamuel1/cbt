// Production entrypoint shim: delegate directly to server.ts so both
// `node server.ts` and `node server.js` run the full-stack API + SPA server.
import './server.ts';
