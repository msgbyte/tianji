import fs from 'node:fs';
import path from 'node:path';

const [sourceRootArg, runtimeRootArg] = process.argv.slice(2);
if (!sourceRootArg || !runtimeRootArg) {
  console.error(
    'Usage: node scripts/prune-docker-runtime.mjs <sourceDir> <runtimeDir>'
  );
  process.exit(1);
}

const sourceRoot = path.resolve(sourceRootArg);
const runtimeRoot = path.resolve(runtimeRootArg);

function assertExists(targetPath, label) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`Expected ${label} to exist at ${targetPath}`);
  }
}

function copyFiltered(src, dest, shouldSkip = () => false) {
  const stat = fs.lstatSync(src);
  if (shouldSkip(src, stat)) {
    return;
  }

  if (stat.isSymbolicLink()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(fs.readlinkSync(src), dest);
    return;
  }

  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyFiltered(path.join(src, entry), path.join(dest, entry), shouldSkip);
    }
    return;
  }

  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, stat.mode);
}

function moveDir(src, dest) {
  assertExists(src, `directory ${src}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err && typeof err === 'object' && err.code === 'EXDEV') {
      copyFiltered(src, dest);
      return;
    }
    throw err;
  }
}

function stageRuntimeFiles() {
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
  fs.mkdirSync(runtimeRoot, { recursive: true });

  const copyEntries = [
    ['package.json', 'package.json'],
    ['geo/GeoLite2-City.mmdb', 'geo/GeoLite2-City.mmdb'],
    ['scripts/start-tianji-container.sh', 'scripts/start-tianji-container.sh'],
    ['scripts/install.sh', 'scripts/install.sh'],
    ['src/server/package.json', 'src/server/package.json'],
    ['src/server/public', 'src/server/public'],
    ['src/server/prisma/schema.prisma', 'src/server/prisma/schema.prisma'],
    ['src/server/prisma/migrations', 'src/server/prisma/migrations'],
    ['src/server/clickhouse/migrations', 'src/server/clickhouse/migrations'],
    ['src/shared/package.json', 'src/shared/package.json'],
  ];

  for (const [relSrc, relDest] of copyEntries) {
    const absSrc = path.join(sourceRoot, relSrc);
    const absDest = path.join(runtimeRoot, relDest);
    assertExists(absSrc, relSrc);
    copyFiltered(absSrc, absDest);
  }

  const serverTestsDistDir = path.join(
    sourceRoot,
    'src/server/dist/src/server/tests'
  );
  copyFiltered(
    path.join(sourceRoot, 'src/server/dist'),
    path.join(runtimeRoot, 'src/server/dist'),
    (absPath) => {
      if (
        absPath === serverTestsDistDir ||
        absPath.startsWith(`${serverTestsDistDir}${path.sep}`)
      ) {
        return true;
      }
      return /\.(map|spec\.js|test\.js|bench\.js)$/.test(absPath);
    }
  );

  copyFiltered(
    path.join(sourceRoot, 'src/shared/dist'),
    path.join(runtimeRoot, 'src/shared/dist'),
    (absPath) => /\.(map|d\.ts|d\.mts|d\.cts)$/.test(absPath)
  );

  moveDir(
    path.join(sourceRoot, 'node_modules'),
    path.join(runtimeRoot, 'node_modules')
  );
  moveDir(
    path.join(sourceRoot, 'src/server/node_modules'),
    path.join(runtimeRoot, 'src/server/node_modules')
  );
  moveDir(
    path.join(sourceRoot, 'src/shared/node_modules'),
    path.join(runtimeRoot, 'src/shared/node_modules')
  );
}

function pruneUnreachablePnpmPackages() {
  const pnpmDir = path.join(runtimeRoot, 'node_modules/.pnpm');
  assertExists(pnpmDir, '.pnpm store directory');

  const allDirs = new Set(
    fs.readdirSync(pnpmDir).filter((name) => name !== 'node_modules')
  );

  const reachable = new Set();
  const queue = [];

  function resolvePnpmEntry(linkPath) {
    let real;
    try {
      real = fs.realpathSync(linkPath);
    } catch {
      return null;
    }
    const rel = path.relative(pnpmDir, real);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return null;
    }
    const topDir = rel.split(path.sep)[0];
    return topDir && topDir !== 'node_modules' ? topDir : null;
  }

  function scanNodeModules(nmDir) {
    if (!fs.existsSync(nmDir)) {
      return;
    }
    for (const entry of fs.readdirSync(nmDir)) {
      if (entry === '.bin' || entry === '.pnpm' || entry.startsWith('.')) {
        continue;
      }
      const full = path.join(nmDir, entry);
      if (entry.startsWith('@')) {
        let stat;
        try {
          stat = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (!stat.isDirectory()) {
          continue;
        }
        for (const sub of fs.readdirSync(full)) {
          const pkg = resolvePnpmEntry(path.join(full, sub));
          if (pkg && !reachable.has(pkg)) {
            reachable.add(pkg);
            queue.push(pkg);
          }
        }
      } else {
        const pkg = resolvePnpmEntry(full);
        if (pkg && !reachable.has(pkg)) {
          reachable.add(pkg);
          queue.push(pkg);
        }
      }
    }
  }

  scanNodeModules(path.join(runtimeRoot, 'src/server/node_modules'));
  scanNodeModules(path.join(runtimeRoot, 'src/shared/node_modules'));
  scanNodeModules(path.join(runtimeRoot, 'node_modules'));

  while (queue.length > 0) {
    const pkg = queue.shift();
    scanNodeModules(path.join(pnpmDir, pkg, 'node_modules'));
  }

  let removedCount = 0;
  for (const dir of allDirs) {
    if (!reachable.has(dir)) {
      fs.rmSync(path.join(pnpmDir, dir), { recursive: true, force: true });
      removedCount++;
    }
  }

  const hoistedDir = path.join(pnpmDir, 'node_modules');
  if (fs.existsSync(hoistedDir)) {
    pruneDanglingSymlinks(hoistedDir);
  }

  console.log(
    `[prune] Kept ${reachable.size} reachable pnpm packages, removed ${removedCount} orphaned packages.`
  );
}

function pruneDanglingSymlinks(dir) {
  for (const entry of fs.readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) {
      if (!fs.existsSync(full)) {
        fs.unlinkSync(full);
      }
    } else if (stat.isDirectory()) {
      pruneDanglingSymlinks(full);
      if (fs.readdirSync(full).length === 0) {
        fs.rmdirSync(full);
      }
    }
  }
}

function findPnpmDirs(prefix) {
  const pnpmDir = path.join(runtimeRoot, 'node_modules/.pnpm');
  return fs
    .readdirSync(pnpmDir)
    .filter((name) => name.startsWith(prefix))
    .map((name) => path.join(pnpmDir, name));
}

function replaceWithRelativeSymlink(targetFile, duplicateFile) {
  const targetStat = fs.lstatSync(targetFile);
  const dupStat = fs.lstatSync(duplicateFile);
  if (
    dupStat.isSymbolicLink() ||
    !targetStat.isFile() ||
    !dupStat.isFile() ||
    targetStat.size !== dupStat.size
  ) {
    return false;
  }

  const relTarget = path.relative(path.dirname(duplicateFile), targetFile);
  fs.unlinkSync(duplicateFile);
  fs.symlinkSync(relTarget, duplicateFile);
  return true;
}

function prunePrisma() {
  const clientPkgDirs = findPnpmDirs('@prisma+client@');
  let canonicalQueryEngine = null;

  for (const dir of clientPkgDirs) {
    const generatedDir = path.join(dir, 'node_modules/.prisma/client');
    if (fs.existsSync(generatedDir)) {
      const engine = fs
        .readdirSync(generatedDir)
        .find(
          (f) => f.startsWith('libquery_engine-') && f.endsWith('.so.node')
        );
      if (engine) {
        canonicalQueryEngine = path.join(generatedDir, engine);
      }
    }

    const runtimeDir = path.join(dir, 'node_modules/@prisma/client/runtime');
    if (fs.existsSync(runtimeDir)) {
      for (const file of fs.readdirSync(runtimeDir)) {
        if (file.startsWith('query_engine_bg.') && file.endsWith('.wasm')) {
          fs.unlinkSync(path.join(runtimeDir, file));
        }
      }
    }
  }

  assertExists(
    canonicalQueryEngine ?? '',
    'generated Prisma libquery_engine binary'
  );

  const engineFilename = path.basename(canonicalQueryEngine);
  let deduped = 0;

  for (const dir of findPnpmDirs('@prisma+engines@')) {
    const dup = path.join(dir, 'node_modules/@prisma/engines', engineFilename);
    if (
      fs.existsSync(dup) &&
      replaceWithRelativeSymlink(canonicalQueryEngine, dup)
    ) {
      deduped++;
    }
  }

  for (const dir of findPnpmDirs('prisma@')) {
    const prismaModDir = path.join(dir, 'node_modules/prisma');
    const dup = path.join(prismaModDir, engineFilename);
    if (
      fs.existsSync(dup) &&
      replaceWithRelativeSymlink(canonicalQueryEngine, dup)
    ) {
      deduped++;
    }
    fs.rmSync(path.join(prismaModDir, 'build/public'), {
      recursive: true,
      force: true,
    });
  }

  console.log(
    `[prune] Prisma query engine deduplicated (${deduped} symlinks), removed unused WASM and Studio UI.`
  );
}

function pruneEsbuild() {
  const platformPkgName = `linux-${process.arch}`;
  const platformDirs = findPnpmDirs(`@esbuild+${platformPkgName}@`);
  if (platformDirs.length === 0) {
    return;
  }

  const canonicalBin = path.join(
    platformDirs[0],
    `node_modules/@esbuild/${platformPkgName}/bin/esbuild`
  );
  if (!fs.existsSync(canonicalBin)) {
    return;
  }

  let deduped = 0;
  for (const dir of findPnpmDirs('esbuild@')) {
    const dup = path.join(dir, 'node_modules/esbuild/bin/esbuild');
    if (fs.existsSync(dup) && replaceWithRelativeSymlink(canonicalBin, dup)) {
      deduped++;
    }
  }

  console.log(`[prune] Deduplicated ${deduped} esbuild binary copy.`);
}

function pruneIsolatedVm() {
  const expectedSubdir = `linux-${process.arch}`;
  const expectedBinary = `isolated-vm.abi${process.versions.modules}.musl.node`;

  for (const dir of findPnpmDirs('isolated-vm@')) {
    const modDir = path.join(dir, 'node_modules/isolated-vm');
    if (!fs.existsSync(modDir)) {
      continue;
    }

    for (const entry of fs.readdirSync(modDir)) {
      if (
        entry.endsWith('.tgz') ||
        entry === 'src' ||
        entry === 'vendor' ||
        entry === 'native-example' ||
        entry === 'binding.gyp' ||
        entry === '.clang-tidy' ||
        entry.startsWith('Dockerfile')
      ) {
        fs.rmSync(path.join(modDir, entry), { recursive: true, force: true });
      }
    }

    const prebuildsDir = path.join(modDir, 'prebuilds');
    const keepPath = path.join(prebuildsDir, expectedSubdir, expectedBinary);
    assertExists(keepPath, `isolated-vm prebuild ${expectedSubdir}/${expectedBinary}`);

    for (const sub of fs.readdirSync(prebuildsDir)) {
      const subPath = path.join(prebuildsDir, sub);
      if (sub !== expectedSubdir) {
        fs.rmSync(subPath, { recursive: true, force: true });
        continue;
      }
      for (const file of fs.readdirSync(subPath)) {
        if (file !== expectedBinary) {
          fs.rmSync(path.join(subPath, file), { recursive: true, force: true });
        }
      }
    }
  }

  console.log(
    `[prune] Kept isolated-vm prebuild ${expectedSubdir}/${expectedBinary}.`
  );
}

function pruneTiktoken() {
  for (const dir of findPnpmDirs('tiktoken@')) {
    const modDir = path.join(dir, 'node_modules/tiktoken');
    if (!fs.existsSync(modDir)) {
      continue;
    }
    assertExists(path.join(modDir, 'tiktoken_bg.wasm'), 'tiktoken_bg.wasm');
    fs.rmSync(path.join(modDir, 'encoders'), { recursive: true, force: true });
    fs.rmSync(path.join(modDir, 'lite'), { recursive: true, force: true });
  }

  console.log('[prune] Removed unused tiktoken/encoders and tiktoken/lite.');
}

function pruneNodeSqlParser() {
  for (const dir of findPnpmDirs('node-sql-parser@')) {
    const modDir = path.join(dir, 'node_modules/node-sql-parser');
    if (!fs.existsSync(modDir)) {
      continue;
    }
    assertExists(path.join(modDir, 'index.js'), 'node-sql-parser/index.js');
    for (const unusedDir of ['umd', 'build', 'lib', 'ast']) {
      fs.rmSync(path.join(modDir, unusedDir), { recursive: true, force: true });
    }
  }

  console.log(
    '[prune] Removed unused node-sql-parser umd/build/lib/ast bundles.'
  );
}

function pruneTypeScript() {
  const dropEntries = new Set([
    '_tsc.js',
    '_tsserver.js',
    '_typingsInstaller.js',
    '_watchGuard.js',
    'tsc.js',
    'tsserver.js',
    'tsserverlibrary.js',
    'typingsInstaller.js',
    'watchGuard.js',
    'typescript.d.ts',
    'tsserverlibrary.d.ts',
    'lib.dom.d.ts',
    'lib.dom.iterable.d.ts',
    'lib.dom.asynciterable.d.ts',
    'lib.webworker.d.ts',
    'lib.webworker.iterable.d.ts',
    'lib.webworker.importscripts.d.ts',
    'lib.scripthost.d.ts',
    'cs',
    'de',
    'es',
    'fr',
    'it',
    'ja',
    'ko',
    'pl',
    'pt-br',
    'ru',
    'tr',
    'zh-cn',
    'zh-tw',
  ]);

  for (const dir of findPnpmDirs('typescript@')) {
    const libDir = path.join(dir, 'node_modules/typescript/lib');
    if (!fs.existsSync(libDir)) {
      continue;
    }
    assertExists(path.join(libDir, 'typescript.js'), 'typescript/lib/typescript.js');
    assertExists(
      path.join(libDir, 'lib.es2022.d.ts'),
      'typescript/lib/lib.es2022.d.ts'
    );

    for (const entry of fs.readdirSync(libDir)) {
      if (dropEntries.has(entry)) {
        fs.rmSync(path.join(libDir, entry), { recursive: true, force: true });
      }
    }
  }

  console.log(
    '[prune] Trimmed unused TypeScript CLI/server/locale files while keeping runtime compiler and ES libs.'
  );
}

function pruneSwaggerUiDist() {
  const dropFiles = [
    'swagger-ui-es-bundle.js',
    'swagger-ui-es-bundle-core.js',
    'swagger-ui.js',
  ];

  for (const dir of findPnpmDirs('swagger-ui-dist@')) {
    const modDir = path.join(dir, 'node_modules/swagger-ui-dist');
    if (!fs.existsSync(modDir)) {
      continue;
    }
    assertExists(
      path.join(modDir, 'swagger-ui-bundle.js'),
      'swagger-ui-bundle.js'
    );
    for (const file of dropFiles) {
      fs.rmSync(path.join(modDir, file), { force: true });
    }
  }
}

function pruneGlobalMetadata() {
  const nmRoot = path.join(runtimeRoot, 'node_modules');
  let removedFiles = 0;

  function isTypeScriptLib(fullPath) {
    return fullPath.includes(
      `${path.sep}typescript${path.sep}lib${path.sep}`
    );
  }

  function walk(dir) {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }

      const lower = entry.toLowerCase();
      const shouldDelete =
        lower.endsWith('.map') ||
        lower.endsWith('.md') ||
        lower.endsWith('.markdown') ||
        (!isTypeScriptLib(full) &&
          (lower.endsWith('.d.ts') ||
            lower.endsWith('.d.mts') ||
            lower.endsWith('.d.cts')));

      if (shouldDelete) {
        fs.unlinkSync(full);
        removedFiles++;
      }
    }
  }

  walk(nmRoot);
  console.log(
    `[prune] Removed ${removedFiles} .map, .d.ts (non-TS-lib), and markdown files from node_modules.`
  );
}

stageRuntimeFiles();
pruneUnreachablePnpmPackages();
prunePrisma();
pruneEsbuild();
pruneIsolatedVm();
pruneTiktoken();
pruneNodeSqlParser();
pruneTypeScript();
pruneSwaggerUiDist();
pruneGlobalMetadata();
