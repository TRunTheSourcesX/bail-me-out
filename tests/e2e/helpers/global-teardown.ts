import fs from 'node:fs';
import path from 'node:path';
import { SNAPSHOT_FILE } from './global-setup';

export default async function globalTeardown() {
  const dataDir = path.resolve(process.cwd(), 'data');
  const memoryFile = path.join(dataDir, 'memory.json');

  if (!fs.existsSync(SNAPSHOT_FILE)) {
    return;
  }

  try {
    const raw = fs.readFileSync(SNAPSHOT_FILE, 'utf-8');
    const snapshot = JSON.parse(raw) as {
      dataDirExisted: boolean;
      memoryExisted: boolean;
      memoryContent: string | null;
    };

    if (snapshot.memoryExisted && snapshot.memoryContent !== null) {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(memoryFile, snapshot.memoryContent, 'utf-8');
    } else {
      if (fs.existsSync(memoryFile)) {
        fs.unlinkSync(memoryFile);
      }
      if (!snapshot.dataDirExisted && fs.existsSync(dataDir)) {
        const remaining = fs.readdirSync(dataDir);
        if (remaining.length === 0) {
          fs.rmdirSync(dataDir);
        }
      }
    }
  } finally {
    if (fs.existsSync(SNAPSHOT_FILE)) {
      fs.unlinkSync(SNAPSHOT_FILE);
    }
  }
}
