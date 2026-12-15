// Cloudflare Workers production builds never run the local Vite middleware.
// Wrangler aliases the development-only "vite" import to this module so the
// edge bundle does not include Vite's Node development server.
export async function createServer(): Promise<never> {
  throw new Error('The Vite development server is not available in the production Worker runtime.');
}
