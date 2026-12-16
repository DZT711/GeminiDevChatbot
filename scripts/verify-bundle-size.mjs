import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const INDEX_HTML = path.join(DIST_DIR, 'index.html');
const ASSETS_DIR = path.join(DIST_DIR, 'assets');
const SERVER_BUNDLE = path.join(ROOT_DIR, 'server-build', 'server.cjs');
const SERVER_MAP = path.join(ROOT_DIR, 'server-build', 'server.cjs.map');
const API_INDEX = path.join(ROOT_DIR, 'api', 'index.js');

for (const required of [DIST_DIR, INDEX_HTML, ASSETS_DIR, SERVER_BUNDLE, API_INDEX]) {
  if (!fs.existsSync(required)) {
    console.error(`BUNDLE VERIFICATION ERROR: Missing required build output ${path.relative(ROOT_DIR, required)}`);
    process.exit(1);
  }
}

function measureFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const gz = zlib.gzipSync(buf, { level: 9 });
  return {
    path: path.relative(ROOT_DIR, filePath),
    rawBytes: buf.byteLength,
    gzipBytes: gz.byteLength,
  };
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

const html = fs.readFileSync(INDEX_HTML, 'utf-8');
const assetPathsInHtml = new Set();

const attrRegex = /(?:src|href)=["']\/(assets\/[^"']+)["']/g;
let match;
while ((match = attrRegex.exec(html)) !== null) {
  assetPathsInHtml.add(match[1]);
}

const entryJsFiles = [...assetPathsInHtml].filter((p) => p.endsWith('.js'));
const initialCssFiles = [...assetPathsInHtml].filter((p) => p.endsWith('.css'));

// Traverse static ES module imports from entry JS files so initial startup payload
// captures the full transitive startup JS dependency graph (not only the entry chunk).
const startupJsSet = new Set();
const queue = entryJsFiles.map((rel) => path.join(DIST_DIR, rel));
const staticImportRegex = /(?:^|[;\n])\s*import(?:["'\s]*(?:[\w*{}\n\r\t, ]+from\s*)?["'])([^"']+)["']/g;

while (queue.length > 0) {
  const current = queue.shift();
  if (!current || startupJsSet.has(current) || !fs.existsSync(current)) continue;
  startupJsSet.add(current);

  const code = fs.readFileSync(current, 'utf-8');
  let imp;
  staticImportRegex.lastIndex = 0;
  while ((imp = staticImportRegex.exec(code)) !== null) {
    const spec = imp[1];
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const resolved = path.resolve(path.dirname(current), spec);
      if (resolved.startsWith(ASSETS_DIR) && resolved.endsWith('.js') && !startupJsSet.has(resolved)) {
        queue.push(resolved);
      }
    }
  }
}

const allAssetFiles = fs
  .readdirSync(ASSETS_DIR)
  .map((name) => path.join(ASSETS_DIR, name))
  .filter((p) => fs.statSync(p).isFile());

const allJsStats = allAssetFiles.filter((p) => p.endsWith('.js')).map(measureFile);
const startupJsStats = [...startupJsSet].map(measureFile);
const initialCssStats = initialCssFiles
  .map((rel) => path.join(DIST_DIR, rel))
  .filter((p) => fs.existsSync(p))
  .map(measureFile);

const entryMainStat = entryJsFiles[0]
  ? measureFile(path.join(DIST_DIR, entryJsFiles[0]))
  : { path: 'none', rawBytes: 0, gzipBytes: 0 };

const sumRaw = (arr) => arr.reduce((acc, x) => acc + x.rawBytes, 0);
const sumGzip = (arr) => arr.reduce((acc, x) => acc + x.gzipBytes, 0);

const serverStat = measureFile(SERVER_BUNDLE);
const serverMapStat = fs.existsSync(SERVER_MAP) ? measureFile(SERVER_MAP) : null;
const apiStat = measureFile(API_INDEX);

const reportLines = [
  'DevGenie Bundle & Artifact Size Report (P01-A-01 CI Baseline):',
  `  - Entry JS (${entryMainStat.path}): raw ${formatKb(entryMainStat.rawBytes)} | gzip ${formatKb(entryMainStat.gzipBytes)}`,
  `  - Transitive Initial Startup JS (${startupJsStats.length} files): raw ${formatKb(sumRaw(startupJsStats))} | gzip ${formatKb(sumGzip(startupJsStats))}`,
  `  - Initial CSS (${initialCssStats.length} files): raw ${formatKb(sumRaw(initialCssStats))} | gzip ${formatKb(sumGzip(initialCssStats))}`,
  `  - Total Browser JS Chunks (${allJsStats.length} files): raw ${formatKb(sumRaw(allJsStats))} | gzip ${formatKb(sumGzip(allJsStats))}`,
  `  - Private Node Server (${serverStat.path}): raw ${formatKb(serverStat.rawBytes)} | gzip ${formatKb(serverStat.gzipBytes)}`,
  ...(serverMapStat
    ? [`  - Private Server Source Map (${serverMapStat.path}): raw ${formatKb(serverMapStat.rawBytes)}`]
    : []),
  `  - Vercel Serverless Entry (${apiStat.path}): raw ${formatKb(apiStat.rawBytes)} | gzip ${formatKb(apiStat.gzipBytes)}`,
  '  Note: P01-C-04 <=400 KB gzip usable-chat budget is tracked as baseline telemetry during P01-A-01.',
];

console.log(reportLines.join('\n'));

const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath) {
  const md = [
    '### Bundle Size & Artifact Separation Baseline',
    '| Artifact Group | Count | Raw Size | Gzip Size |',
    '| --- | ---: | ---: | ---: |',
    `| Entry JS (\`${path.basename(entryMainStat.path)}\`) | 1 | ${formatKb(entryMainStat.rawBytes)} | ${formatKb(entryMainStat.gzipBytes)} |`,
    `| Transitive Initial Startup JS | ${startupJsStats.length} | ${formatKb(sumRaw(startupJsStats))} | ${formatKb(sumGzip(startupJsStats))} |`,
    `| Initial CSS | ${initialCssStats.length} | ${formatKb(sumRaw(initialCssStats))} | ${formatKb(sumGzip(initialCssStats))} |`,
    `| All Browser JS Chunks | ${allJsStats.length} | ${formatKb(sumRaw(allJsStats))} | ${formatKb(sumGzip(allJsStats))} |`,
    `| Private Node Bundle (\`${serverStat.path}\`) | 1 | ${formatKb(serverStat.rawBytes)} | ${formatKb(serverStat.gzipBytes)} |`,
    `| Serverless Entry (\`${apiStat.path}\`) | 1 | ${formatKb(apiStat.rawBytes)} | ${formatKb(apiStat.gzipBytes)} |`,
    '',
  ].join('\n');
  fs.appendFileSync(summaryPath, md, 'utf-8');
}
