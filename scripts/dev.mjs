import { spawn, execSync } from 'node:child_process';
import { createServer } from 'vite';

execSync('npm run build:electron && npm run build:sandbox', { stdio: 'inherit' });

const server = await createServer({ server: { port: 5173, strictPort: true } });
await server.listen();
const devUrl = `http://localhost:5173`;
console.log(`[emergent-browser] Vite ready at ${devUrl}`);

const electronBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const child = spawn(electronBin, ['electron', '.'], {
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: devUrl },
});

child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
