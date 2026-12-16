import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const cobaltCfgPath = path.join(rootDir, 'capacitor.cobalt.config.json');
const extConfig = JSON.parse(fs.readFileSync(cobaltCfgPath, 'utf8'));
const wwwDir = path.resolve(rootDir, extConfig.webDir);

fs.mkdirSync(wwwDir, { recursive: true });

// 1. Bundle Capacitor native BLE/Filesystem/KeepAwake bridge for Cobalt Android WebView
const bridgeOutPath = path.join(wwwDir, 'capacitor-bridge.js');
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'capacitor-bridge.js')],
  bundle: true,
  format: 'iife',
  target: ['es2020', 'chrome90'],
  outfile: bridgeOutPath,
  minify: false,
  sourcemap: false,
});

// Harmonize native BLE picker modal & Android StatusBar colors to the 4-color Cobalt Slate palette
let bridgeCode = fs.readFileSync(bridgeOutPath, 'utf8');
const bridgePalettePairs = [
  ['#0c1018', '#26282B'],
  ['#121824', '#353941'],
  ['#192233', '#353941'],
  ['#34486b', 'rgba(144,184,248,0.28)'],
  ['#222e45', 'rgba(144,184,248,0.16)'],
  ['#00e5ff', '#90B8F8'],
  ['rgba(0,229,255,0.45)', 'rgba(144,184,248,0.48)'],
  ['rgba(0,229,255,0.16)', 'rgba(95,133,219,0.26)'],
  ['rgba(0,229,255,0.14)', 'rgba(95,133,219,0.26)'],
  ['#00f59b', '#90B8F8'],
  ['#627494', '#8791A3'],
  ['#9eb0ce', '#B4BECE'],
  ['#ecf2fc', '#F2F5FC'],
];
for (const [from, to] of bridgePalettePairs) {
  bridgeCode = bridgeCode.split(from).join(to);
}
fs.writeFileSync(bridgeOutPath, bridgeCode, 'utf8');

// 2. Copy cobalt.html into staging webDir as index.html, hide web-only "./index.html" back-link, and inject capacitor-bridge.js
const srcCobaltHtmlPath = path.join(rootDir, 'cobalt.html');
let html = fs.readFileSync(srcCobaltHtmlPath, 'utf8');

const headCloseIdx = html.indexOf('</head>');
if (headCloseIdx === -1) {
  throw new Error('Could not find </head> in cobalt.html');
}
const nativeStylePatch = '  <style>a[href="./index.html"]{display:none!important;}</style>\n';
html = html.slice(0, headCloseIdx) + nativeStylePatch + html.slice(headCloseIdx);

const scriptMarker = '<script>';
const scriptIdx = html.indexOf(scriptMarker);
if (scriptIdx === -1) {
  throw new Error('Could not find <script> tag in cobalt.html to inject capacitor-bridge.js');
}
html =
  html.slice(0, scriptIdx) +
  '<script src="capacitor-bridge.js"></script>\n<script>' +
  html.slice(scriptIdx + scriptMarker.length);

fs.writeFileSync(path.join(wwwDir, 'index.html'), html, 'utf8');

// Include mobile.html & debug.html convenience entrypoints inside the Cobalt asset bundle
fs.writeFileSync(
  path.join(wwwDir, 'mobile.html'),
  '<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=./index.html?ui=touch"><script>location.replace("./index.html?ui=touch");</script></head><body style="background:#26282B"></body></html>\n',
  'utf8'
);
fs.writeFileSync(
  path.join(wwwDir, 'debug.html'),
  '<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=./index.html?debug=1"><script>location.replace("./index.html?debug=1");</script></head><body style="background:#26282B"></body></html>\n',
  'utf8'
);

// 3. Programmatically run Capacitor sync against android-cobalt using capacitor.cobalt.config.json
//    so the original capacitor.config.json, www/, and android/ remain 100% untouched.
const { loadConfig } = require('@capacitor/cli/dist/config');
const { sync } = require('@capacitor/cli/dist/tasks/sync');

const baseConfig = await loadConfig();
const androidPlatformDir = extConfig.android?.path || 'android-cobalt';
const androidPlatformDirAbs = path.resolve(rootDir, androidPlatformDir);

const cobaltConfig = {
  ...baseConfig,
  app: {
    ...baseConfig.app,
    appId: extConfig.appId,
    appName: extConfig.appName,
    webDir: extConfig.webDir,
    webDirAbs: wwwDir,
    extConfigType: 'json',
    extConfigName: 'capacitor.cobalt.config.json',
    extConfigFilePath: cobaltCfgPath,
    extConfig,
  },
  web: {
    name: 'web',
    platformDir: extConfig.webDir,
    platformDirAbs: wwwDir,
  },
  android: {
    ...baseConfig.android,
    platformDir: androidPlatformDir,
    platformDirAbs: androidPlatformDirAbs,
    appDirAbs: path.resolve(androidPlatformDirAbs, 'app'),
    srcDirAbs: path.resolve(androidPlatformDirAbs, 'app/src'),
    srcMainDirAbs: path.resolve(androidPlatformDirAbs, 'app/src/main'),
    assetsDirAbs: path.resolve(androidPlatformDirAbs, 'app/src/main/assets'),
    webDirAbs: path.resolve(androidPlatformDirAbs, 'app/src/main/assets/public'),
    resDirAbs: path.resolve(androidPlatformDirAbs, 'app/src/main/res'),
    cordovaPluginsDirAbs: path.resolve(androidPlatformDirAbs, 'capacitor-cordova-android-plugins'),
    buildOutputDirAbs: path.resolve(androidPlatformDirAbs, 'app/build/outputs/apk/debug'),
  },
};

await sync(cobaltConfig, 'android', false, false);
console.log('[prepare-cobalt-android] Synced Cobalt web bundle & native plugins into android-cobalt/');
