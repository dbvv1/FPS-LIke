import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { preview } from 'vite';

// Fixed endpoints only: no user-controlled path is resolved on disk.
const maps = new Map([
  ['ground.webp', [632158, '0d4c1d6be4bf87ff3c6451a3d062b94ebc1dacce66e479437249d6be8d0d7af3']],
  ['ground_normal.webp', [1679922, 'fb4b7b6a37d468ed3e93918316f07088573d8f188281704a3a9d2477bacae654']],
  ['ground_orm.webp', [326690, 'fa3c6235d68f061b9574abe91deae11a5cf87653a7039df0cd068f382e9d5a40']],
]);
const prefix = '/__fps-local-ground/';
const server = await preview({configFile:false, build:{outDir:'web-dist'}, preview:{host:'127.0.0.1',port:0,open:false,cors:false}, plugins:[{
  name: 'private-ground-v2b',
  configurePreviewServer(server) {
    server.middlewares.use(async (req,res,next) => {
      if (!req.url?.startsWith(prefix)) return next();
      res.setHeader('Cache-Control','no-store'); res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      res.setHeader('X-Content-Type-Options','nosniff');
      const host = '127.0.0.1:' + req.socket.localPort;
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host) ||
          req.headers['sec-fetch-site'] === 'cross-site') { res.statusCode=403; res.end(); return; }
      if (req.method !== 'GET') {res.statusCode=405; res.end(); return;}
      const name = req.url.slice(prefix.length), spec = maps.get(name);
      if (!spec) { res.statusCode=404; res.end(); return; }
      try {
        const bytes = await readFile(new URL('../.local-only/ground-v2b/'+name,import.meta.url));
        if (bytes.length !== spec[0] || createHash('sha256').update(bytes).digest('hex') !== spec[1]) {
          res.statusCode=422; res.end(); return;
        }
        res.setHeader('Content-Type','image/webp'); res.end(bytes);
      } catch { res.statusCode=404; res.end(); }
    });
  },
}]});
const address = server.httpServer.address();
if (!address || typeof address === 'string') throw Error('No loopback address');
const base = 'http://127.0.0.1:'+address.port;
const query = '?gameplay=offline-training-v1&match=complete-v1&squads=offline-v1&environment=courtyard-v1&art=standards-v1&lighting=courtyard-light-v1&materials=ai-courtyard-full-v1&dressing=courtyard-dressing-v1&relayPilot=relay-service-v1&qualityCapture=courtyard-gap';
console.log('FPS_LOOPBACK='+base+'\nA '+base+query+'#local-ground-reference\nB '+base+query+'#local-ground-v2b');
let closing=false;
const close=()=>{if(closing)return;closing=true;server.httpServer.closeAllConnections();server.httpServer.close();};
process.once('SIGINT',close); process.once('SIGTERM',close);
