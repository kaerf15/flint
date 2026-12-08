/* electron-builder configuration (replaces electron-builder.yml so signing can follow the environment).
 *
 *   pnpm dist                  local .app/.dmg/.zip → release/ (auto-signs with local Apple cert when available; FLINT_SIGN=0 for unsigned)
 *   ../../scripts/dist.sh --apple   Developer ID sign + notarize + staple (see APPLE_SIGNING.md)
 *
 * Signing comes from scripts/load-apple-creds.sh, which imports the Developer ID certificate into a temporary
 * keychain and exports CSC_NAME / CSC_KEYCHAIN (never CSC_LINK: electron-builder's import hits a keychain
 * partition-list bug). Notarization needs APPLE_API_KEY (path to .p8) + APPLE_API_KEY_ID + APPLE_API_ISSUER.
 *
 *   FLINT_SIGN=1|0       force signing on / off
 *   FLINT_NOTARIZE=0     skip notarization on a signed build
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_IDENTITY = "Ramakrishna Satyavolu (VTQW687WBQ)";
const stripPrefix = (name) => (name || "").replace(/^(Developer ID Application|Developer ID Installer|Apple Development|Apple Distribution):\s*/i, "").trim();

/**
 * Picks a stable local macOS code-signing identity so local builds keep the same Designated Requirement
 * and macOS Keychain ("Flint Safe Storage") does not re-prompt on every rebuild.
 */
function detectLocalIdentity() {
  if (process.platform !== "darwin") return null;
  try {
    const out = execFileSync("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], {
      encoding: "utf8",
      timeout: 3000,
    });
    const matches = [...out.matchAll(/^\s*\d+\)\s+[0-9A-F]{40}\s+"([^"]+)"/gm)].map((m) => m[1]);
    return (
      matches.find((name) => /^Developer ID Application:/i.test(name))
      || matches.find((name) => /^Apple Development:/i.test(name))
      || null
    );
  } catch {
    return null;
  }
}

// The shared loader exports APPLE_API_KEY = key id and APPLE_API_KEY_PATH = .p8 path; electron-builder wants the path.
if (process.env.APPLE_API_KEY_PATH && fs.existsSync(process.env.APPLE_API_KEY_PATH)) {
  const isPath = process.env.APPLE_API_KEY && (process.env.APPLE_API_KEY.includes(path.sep) || process.env.APPLE_API_KEY.endsWith(".p8"));
  if (!isPath) {
    if (!process.env.APPLE_API_KEY_ID && process.env.APPLE_API_KEY) process.env.APPLE_API_KEY_ID = process.env.APPLE_API_KEY;
    process.env.APPLE_API_KEY = process.env.APPLE_API_KEY_PATH;
  }
}

const hasReleaseIdentity = Boolean(process.env.CSC_KEYCHAIN || process.env.CSC_NAME);
const localIdentity = !hasReleaseIdentity && process.env.FLINT_SIGN !== "0" ? detectLocalIdentity() : null;
const sign = process.env.FLINT_SIGN !== "0" && (process.env.FLINT_SIGN === "1" || hasReleaseIdentity || Boolean(localIdentity));
const hasNotary = Boolean(process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER);
const notarize = sign && hasNotary && process.env.FLINT_NOTARIZE !== "0";
const macIdentity = sign
  ? (hasReleaseIdentity || process.env.FLINT_SIGN === "1" ? stripPrefix(process.env.CSC_NAME || DEFAULT_IDENTITY) : localIdentity)
  : null;
const isReleaseSign = sign && (hasReleaseIdentity || process.env.FLINT_SIGN === "1");
const isDevCert = sign && typeof macIdentity === "string" && /^Apple Development:/i.test(macIdentity);
if (sign && macIdentity) process.env.CSC_NAME = macIdentity;

process.stderr.write(
  sign
    ? `[electron-builder] Signing as ${macIdentity}; notarization ${notarize ? "on" : "off"}\n`
    : "[electron-builder] Building unsigned (run scripts/dist.sh --apple for a release)\n",
);

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: "co.xanom.flint",
  productName: "Flint",
  copyright: "Xanom",
  directories: { output: "release", buildResources: "build" },
  asar: true,
  // runAsNode stays on: the flint command wrapper runs the bundled CLI with ELECTRON_RUN_AS_NODE.
  electronFuses: {
    runAsNode: true,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
  },
  // The main process bundle includes every dependency, so no node_modules ship.
  files: ["out/**", "package.json", "!node_modules/**/*"],
  extraResources: [
    { from: "../cli/dist/flint.js", to: "cli/flint.js" },
  ],
  protocols: [{ name: "Mail link", schemes: ["mailto"] }],
  // The update feed: electron-builder writes app-update.yml into the app and latest-mac.yml next to the
  // builds; scripts/release.sh uploads both with the zips to the GitHub release.
  publish: [{ provider: "github", owner: "kaerf15", repo: "flint", releaseType: "release" }],
  mac: {
    category: "public.app-category.productivity",
    icon: "build/icon.png",
    target: [
      { target: "dmg", arch: ["arm64", "x64"] },
      { target: "zip", arch: ["arm64", "x64"] },
    ],
    // Use the detected local or release signing identity; FLINT_SIGN=0 forces unsigned builds.
    identity: sign ? macIdentity : null,
    ...(isDevCert ? { type: "development", timestamp: "none" } : {}),
    hardenedRuntime: isReleaseSign,
    gatekeeperAssess: false,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    notarize,
    artifactName: "Flint-${version}-${arch}-mac.${ext}",
  },
  // scripts/dist.sh --apple notarizes and staples the signed DMG after the build.
  dmg: { artifactName: "Flint-${version}-${arch}.dmg", sign: isReleaseSign },
  // Strip Finder/iCloud extended attributes before codesign (otherwise codesign fails with "detritus not allowed" inside ~/Desktop or iCloud Drive).
  afterPack: async (context) => {
    if (context.electronPlatformName !== "darwin") return;
    const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    try {
      execFileSync("/usr/bin/xattr", ["-cr", appPath], { stdio: "ignore" });
    } catch {}
  },
};
