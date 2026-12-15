// Cloudflare Workers entrypoint for the existing Express application.
// Hyperdrive supplies the database connection; no database credentials are stored here.
 // @ts-ignore Cloudflare runtime module
import { env } from 'cloudflare:workers';
 // @ts-ignore Cloudflare runtime module
import { httpServerHandler } from 'cloudflare:node';

type WorkerBindings = {
  HYPERDRIVE: { connectionString: string };
  ASSETS: { fetch(request: Request): Promise<Response> };
};

const bindings = env as unknown as WorkerBindings;
const runtime = globalThis as typeof globalThis & {
  __CLOUDFLARE_WORKERS__?: boolean;
  __HYPERDRIVE_CONNECTION_STRING?: string;
};

runtime.__CLOUDFLARE_WORKERS__ = true;
runtime.__HYPERDRIVE_CONNECTION_STRING = bindings.HYPERDRIVE.connectionString;

// Import only after injecting the Hyperdrive connection. The database module
// creates its pool at import time, so ordering here is intentional.
const { app, serverReady } = await import('./server.ts');
await serverReady;

// The API remains in Express. Static files are served from the Workers Assets
// binding, which avoids filesystem assumptions in the edge runtime.
app.use(async (req: any, res: any, next: (error?: unknown) => void) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    next();
    return;
  }

  try {
    const base = 'https://honeysworld-assets.invalid';
    const requestedUrl = new URL(req.originalUrl || '/', base);
    let asset = await bindings.ASSETS.fetch(
      new Request(new URL(requestedUrl.pathname + requestedUrl.search, base), {
        method: 'GET'
      })
    );

    // Client-side routes (for example /student/login) must receive the SPA shell.
    if (asset.status === 404 && !/\\.[a-zA-Z0-9]{1,12}$/.test(requestedUrl.pathname)) {
      asset = await bindings.ASSETS.fetch(new Request(new URL('/index.html', base)));
    }

    if (asset.status === 404) {
      res.status(404).send('Not found');
      return;
    }

    res.status(asset.status);
    asset.headers.forEach((value, key) => res.setHeader(key, value));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(new Uint8Array(await asset.arrayBuffer()));
  } catch (error) {
    console.error('Cloudflare static asset response failed:', error);
    res.status(500).send('The application asset could not be loaded.');
  }
});

export default httpServerHandler({ port: 3000 });
