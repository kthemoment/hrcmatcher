import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const wwwDir = path.join(rootDir, 'www');

fs.mkdirSync(wwwDir, { recursive: true });

// 1. Bundle Capacitor native BLE/Filesystem/KeepAwake bridge as an IIFE for Android WebView
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'capacitor-bridge.js')],
  bundle: true,
  format: 'iife',
  target: ['es2020', 'chrome90'],
  outfile: path.join(wwwDir, 'capacitor-bridge.js'),
  minify: false,
  sourcemap: false,
});

// 2. Copy root index.html into www/index.html and inject capacitor-bridge.js before main <script>
const srcHtmlPath = path.join(rootDir, 'index.html');
let html = fs.readFileSync(srcHtmlPath, 'utf8');

const bridgeTag = '<script src="capacitor-bridge.js"></script>\n<script>';
const scriptMarker = '<script>';
const idx = html.indexOf(scriptMarker);
if (idx === -1) {
  throw new Error('Could not find <script> tag in index.html to inject capacitor-bridge.js');
}
html = html.slice(0, idx) + bridgeTag + html.slice(idx + scriptMarker.length);

fs.writeFileSync(path.join(wwwDir, 'index.html'), html, 'utf8');

const srcMobilePath = path.join(rootDir, 'mobile.html');
if (fs.existsSync(srcMobilePath)) {
  fs.copyFileSync(srcMobilePath, path.join(wwwDir, 'mobile.html'));
}
const srcDebugPath = path.join(rootDir, 'debug.html');
if (fs.existsSync(srcDebugPath)) {
  fs.copyFileSync(srcDebugPath, path.join(wwwDir, 'debug.html'));
}
console.log('[prepare-web] Built www/index.html, www/mobile.html, www/debug.html, and www/capacitor-bridge.js');
