import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { preview } from 'vite';
import { fileURLToPath } from 'node:url';

const path = fileURLToPath(new URL('../.local-only/sky_equirect_rgbe8.hdr', import.meta.url));
const route = '/__fps-local-sky/sky_equirect_rgbe8.hdr';
const expected = '0878748598538c0dbb13299ad3099961a681dc90b052ed6ebbfa7838d3add653';
const privateSky = {
  name: 'local-sky-rgbe8',
  configurePreviewServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url !== route) return next();
      if (req.method !== 'GET') { res.statusCode = 405; res.end(); return; }
      try {
        const bytes = await readFile(path);
        if (bytes.length !== 2920623 || createHash('sha256').update(bytes).digest('hex') !== expected) {
          res.statusCode = 422; res.end('Invalid private sky digest'); return;
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store'); res.end(bytes);
      } catch { res.statusCode = 404; res.end('Private sky file unavailable'); }
    });
  },
};
// The private asset is served only by this separate loopback preview.
const server = await preview({ configFile: false, plugins: [privateSky], build: { outDir: 'web-dist' }, preview: { host: '127.0.0.1', port: 0, open: false } });
const address = server.httpServer.address();
if (!address || typeof address === 'string') throw new Error('No loopback address');
const base = `http://127.0.0.1:${address.port}`;
const query = '?gameplay=offline-training-v1&match=complete-v1&squads=offline-v1&environment=courtyard-v1&art=standards-v1&lighting=courtyard-light-v1&materials=ai-courtyard-full-v1&dressing=courtyard-dressing-v1&relayPilot=relay-service-v1&qualityCapture=courtyard-gap';
console.log('FPS_LOOPBACK='+base);
console.log('A '+base+query);
console.log('B '+base+query+'#local-sky-rgbe8');
let closing = false;
const close = () => { if (closing) return; closing = true; server.httpServer.closeAllConnections(); server.httpServer.close(); };
process.once('SIGINT', close); process.once('SIGTERM', close);
