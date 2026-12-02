const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

/**
 * electron-builder afterSign hook for Apple Notarization using native `xcrun notarytool`.
 * Runs automatically when APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, and APPLE_TEAM_ID are set.
 * Skips cleanly on unsigned local builds so `npm run dist:mac` never hangs.
 */
exports.default = async function notarizeApp(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appleId = process.env.APPLE_ID;
  const password = process.env.APPLE_APP_SPECIFIC_PASSWORD;
  const teamId = process.env.APPLE_TEAM_ID;

  if (!appleId || !password || !teamId) {
    console.log('[notarize] Skipping notarization (APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID not set).');
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`[notarize] App bundle not found at ${appPath}`);
  }

  const zipPath = path.join(os.tmpdir(), `${appName}-notarize-${Date.now()}.zip`);
  try {
    console.log(`[notarize] Archiving ${appPath}...`);
    execFileSync('ditto', ['-c', '-k', '--keepParent', appPath, zipPath], { stdio: 'inherit' });

    console.log('[notarize] Submitting to Apple notarytool...');
    execFileSync(
      'xcrun',
      [
        'notarytool',
        'submit',
        zipPath,
        '--apple-id',
        appleId,
        '--password',
        password,
        '--team-id',
        teamId,
        '--wait',
      ],
      { stdio: 'inherit' }
    );

    console.log('[notarize] Stapling notarization ticket...');
    execFileSync('xcrun', ['stapler', 'staple', appPath], { stdio: 'inherit' });
    console.log('[notarize] Notarization & stapling complete!');
  } finally {
    if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });
  }
};
