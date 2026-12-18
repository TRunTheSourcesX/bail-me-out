import fs from 'node:fs';
import path from 'node:path';

export const SNAPSHOT_FILE = path.resolve(
  process.cwd(),
  'tests',
  'e2e',
  '.memory-snapshot.json'
);

export default async function globalSetup() {
  const dataDir = path.resolve(process.cwd(), 'data');
  const memoryFile = path.join(dataDir, 'memory.json');

  const snapshot = {
    dataDirExisted: fs.existsSync(dataDir),
    memoryExisted: fs.existsSync(memoryFile),
    memoryContent: fs.existsSync(memoryFile)
      ? fs.readFileSync(memoryFile, 'utf-8')
      : null,
  };

  fs.mkdirSync(path.dirname(SNAPSHOT_FILE), { recursive: true });
  fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(snapshot), 'utf-8');
}
