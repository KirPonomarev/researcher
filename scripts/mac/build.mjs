import { distributeLibrary } from '../distribute-library.mjs';
import { readLibrary } from '../../research-core/workspace/case-library.mjs';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { sha } from '../../research-core/storage/primitives.mjs';

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Сборка требует macOS на Apple Silicon.');
const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const run = (binary, ...args) => execFileSync(binary, args, { stdio:'inherit' });
const build = join(root,'.researcher/build');
mkdirSync(build,{recursive:true});
const runtime = 'node-v24.24.0-darwin-arm64';
const archive = join(build, runtime + '.tar.gz');
const digest = 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14';
if (!existsSync(archive)) run('/usr/bin/curl','-fsSL','https://nodejs.org/dist/v24.24.0/' + runtime + '.tar.gz','-o',archive);
if (sha(readFileSync(archive)) !== digest) throw new Error('Не совпал SHA-256 дистрибутива Node.js.');
const stage = mkdtempSync(join(build,'mac-'));
const app = join(stage,'Ресерчер.app');
const contents = join(app,'Contents');
const res = join(contents,'Resources');
const mac = join(contents,'MacOS');
const { version, macBuild } = JSON.parse(readFileSync('package.json'));
if (!Number.isSafeInteger(macBuild) || macBuild < 1) throw new Error('Проверьте macBuild в package.json.');
const dest = join(root,'.researcher/exports/Researcher-' + version + '-mac-arm64.zip');
try {
  for (const dir of [mac, res, join(stage,'Researcher.iconset'), join(root,'.researcher/exports')]) mkdirSync(dir,{recursive:true});
  writeFileSync(join(contents,'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Ресерчер</string>
  <key>CFBundleExecutable</key><string>Researcher</string>
  <key>CFBundleIconFile</key><string>Researcher.icns</string>
  <key>CFBundleIdentifier</key><string>com.kirponomarev.researcher</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${macBuild}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>`);
  run('/usr/bin/swiftc','-target','arm64-apple-macosx14.0','-O','scripts/mac/Launcher.swift','-o',join(mac,'Researcher'));
  run('/usr/bin/swift','scripts/mac/Icon.swift',join(stage,'Researcher.iconset'));
  run('/usr/bin/iconutil','-c','icns',join(stage,'Researcher.iconset'),'-o',join(res,'Researcher.icns'));
  run('/usr/bin/tar','-xzf',archive,'--strip-components','1','-C',res,runtime+'/bin/node',runtime+'/LICENSE');
  distributeLibrary(readLibrary(), join(res,'data'), { native:true });
  for (const name of ['dist','research-core','src','package.json','node_modules/@napi-rs/canvas',
    'node_modules/@napi-rs/canvas-darwin-arm64','node_modules/pdfjs-dist/legacy/build/pdf.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs','node_modules/pdfjs-dist/package.json','node_modules/pdfjs-dist/LICENSE',
    'scripts/serve.mjs','scripts/research-api.mjs']) {
    cpSync(name, join(res,name),{recursive:true});
  }
  for (const path of ['bin/node','node_modules/@napi-rs/canvas-darwin-arm64/skia.darwin-arm64.node']) {
    run('/usr/bin/codesign','--force','--sign','-',join(res,path));
  }
  run('/usr/bin/codesign','--force','--sign','-',app);
  run('/usr/bin/codesign','--verify','--deep','--strict',app);
  run('/usr/bin/ditto','-c','-k','--norsrc','--noextattr','--keepParent',app,join(stage,'app.zip'));
  renameSync(join(stage,'app.zip'),dest);
  console.log(dest,sha(readFileSync(dest)));
} finally {
  rmSync(stage,{recursive:true,force:true});
}
