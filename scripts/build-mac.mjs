#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function pickCodesignIdentity() {
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') {
    return null;
  }
  if (process.env.CSC_NAME && process.env.CSC_NAME.trim()) {
    return { hash: process.env.CSC_NAME.trim(), label: process.env.CSC_NAME.trim(), isDeveloperID: true };
  }
  try {
    const out = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
    const matches = [...out.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/gm)].map((m) => ({
      hash: m[1],
      label: m[2],
    }));
    const devId = matches.find((m) => m.label.startsWith('Developer ID Application:'));
    if (devId) return { ...devId, isDeveloperID: true };
    const appleDev = matches.find((m) => m.label.startsWith('Apple Development:'));
    if (appleDev) return { ...appleDev, isDeveloperID: false };
  } catch {
    // Keychain lookup unavailable; fall back to unsigned build.
  }
  return null;
}

const root = process.cwd();
const installFlag = process.argv.includes('--install');
const identity = pickCodesignIdentity();

execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'inherit' });

const builderArgs = ['--yes', 'electron-builder', '--mac', 'dmg', '--publish', 'never'];
const env = { ...process.env };

if (identity) {
  console.log(`[build-mac] Signing with "${identity.label}" (${identity.hash}) for permanent macOS TCC permission persistence.`);
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'true';
  env.CSC_NAME = identity.hash;
  builderArgs.push(`-c.mac.hardenedRuntime=${identity.isDeveloperID ? 'true' : 'false'}`);
} else {
  console.log('[build-mac] No Developer ID / Apple Development certificate found; building ad-hoc signed app.');
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  builderArgs.push('-c.mac.hardenedRuntime=false');
}

execFileSync('npx', builderArgs, { cwd: root, env, stdio: 'inherit' });

const appSrc = path.join(root, 'release', 'mac-arm64', 'Swann Browser.app');
if (installFlag && fs.existsSync(appSrc)) {
  const appDest = '/Applications/Swann Browser.app';
  if (fs.existsSync(appDest)) {
    fs.rmSync(appDest, { recursive: true, force: true });
  }
  execFileSync('ditto', [appSrc, appDest], { stdio: 'inherit' });
  console.log(`[build-mac] Installed signed app to ${appDest}`);
}
