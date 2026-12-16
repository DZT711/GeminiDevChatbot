import fs from 'node:fs';
import path from 'node:path';

export function cleanBuildOutputs(rootDir = process.cwd()) {
  const targets = ['dist', 'server-build'];
  for (const rel of targets) {
    const targetPath = path.join(rootDir, rel);
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

cleanBuildOutputs();
