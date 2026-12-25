// Without an Apple certificate, give the bundle a valid ad-hoc signature. An unsigned, modified
// Electron bundle is reported as "damaged" with no way past it; an ad-hoc signed one can be
// opened via System Settings → Privacy & Security → Open Anyway.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin' || process.env.CSC_LINK) return;
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
