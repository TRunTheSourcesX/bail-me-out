import { expect, test } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function findExecutable(name: string, envOverride?: string): string | null {
  if (envOverride && fs.existsSync(envOverride)) {
    return envOverride;
  }

  const which = spawnSync('where.exe', [name], { encoding: 'utf-8' });
  if (which.status === 0 && which.stdout.trim()) {
    const first = which.stdout.trim().split(/\r?\n/)[0].trim();
    if (first && fs.existsSync(first)) return first;
  }

  if (name === 'ffmpeg') {
    const pyCheck = spawnSync(
      'python',
      ['-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],
      { encoding: 'utf-8' }
    );
    if (pyCheck.status === 0 && pyCheck.stdout.trim()) {
      const candidate = pyCheck.stdout.trim().split(/\r?\n/)[0].trim();
      if (candidate && fs.existsSync(candidate)) return candidate;
    }
  }

  return null;
}

function getFfmpegOrThrow(): string {
  const ffmpeg = findExecutable('ffmpeg', process.env.FFMPEG_PATH);
  if (!ffmpeg) {
    throw new Error(
      'ffmpeg binary not found on PATH, FFMPEG_PATH, or Python imageio_ffmpeg.'
    );
  }
  return ffmpeg;
}

test.describe('R2: Hackathon Demo Video & Script Deliverables', () => {
  const workspaceRoot = process.cwd();
  const scriptPath = path.resolve(workspaceRoot, 'DEMO_SCRIPT.md');
  const videoPath = path.resolve(workspaceRoot, 'bail-me-out-demo.mp4');

  test('R2.1 DEMO_SCRIPT.md exists and meets structure contract', async () => {
    expect(fs.existsSync(scriptPath)).toBe(true);
    const content = fs.readFileSync(scriptPath, 'utf-8');
    expect(content.trim().length).toBeGreaterThan(300);

    // Must cover early live call hook within 0:00-0:15 and runtime under 3 minutes
    expect(content).toMatch(/0:00|00:00/);
    expect(content).toMatch(/0:(0[0-9]|1[0-5])|\b([1-9]|1[0-5])s\b/i);
    expect(content).toMatch(/Live Browser Test Mode|Browser/i);
    expect(content).toMatch(/SMS|alibi/i);
    expect(content).toMatch(/Derek|Chloe|Vance|Mom/i);

    // Must not contain placeholder markers
    expect(content).not.toMatch(/\b(TODO|TBD|INSERT)\b/);
  });

  test('R2.2 bail-me-out-demo.mp4 has valid video & audio streams and duration < 180s', async () => {
    expect(fs.existsSync(videoPath)).toBe(true);
    const stat = fs.statSync(videoPath);
    expect(stat.size).toBeGreaterThan(100_000);

    const ffprobe = findExecutable('ffprobe', process.env.FFPROBE_PATH);
    if (ffprobe) {
      const out = execFileSync(
        ffprobe,
        ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', videoPath],
        { encoding: 'utf-8' }
      );
      const parsed = JSON.parse(out) as {
        format?: { duration?: string };
        streams?: Array<{
          codec_type?: string;
          width?: number;
          height?: number;
          sample_rate?: string;
          channels?: number;
        }>;
      };

      const streams = parsed.streams ?? [];
      const videoStream = streams.find((s) => s.codec_type === 'video');
      const audioStream = streams.find((s) => s.codec_type === 'audio');
      expect(videoStream).toBeDefined();
      expect(audioStream).toBeDefined();
      expect(Number(videoStream?.width ?? 0)).toBeGreaterThanOrEqual(1280);
      expect(Number(videoStream?.height ?? 0)).toBeGreaterThanOrEqual(720);
      expect(Number(audioStream?.channels ?? 0)).toBeGreaterThanOrEqual(1);

      const duration = Number(parsed.format?.duration ?? 0);
      expect(duration).toBeGreaterThanOrEqual(15);
      expect(duration).toBeLessThan(180);
    } else {
      const ffmpeg = getFfmpegOrThrow();
      const res = spawnSync(ffmpeg, ['-i', videoPath], { encoding: 'utf-8' });
      const info = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;

      const durMatch = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      expect(durMatch).not.toBeNull();
      const duration =
        Number(durMatch![1]) * 3600 +
        Number(durMatch![2]) * 60 +
        Number(durMatch![3]);
      expect(duration).toBeGreaterThanOrEqual(15);
      expect(duration).toBeLessThan(180);

      const videoMatch = info.match(/Video:.*?(\d{3,5})x(\d{3,5})/);
      expect(videoMatch).not.toBeNull();
      expect(Number(videoMatch![1])).toBeGreaterThanOrEqual(1280);
      expect(Number(videoMatch![2])).toBeGreaterThanOrEqual(720);

      const audioMatch = info.match(/Audio:.*?(\d+)\s*Hz/);
      expect(audioMatch).not.toBeNull();
      expect(Number(audioMatch![1])).toBeGreaterThan(0);
    }
  });

  test('R2.3 bail-me-out-demo.mp4 has non-silent audio and no dead air >= 3s', async () => {
    expect(fs.existsSync(videoPath)).toBe(true);
    const ffmpeg = getFfmpegOrThrow();

    const volRes = spawnSync(
      ffmpeg,
      ['-i', videoPath, '-af', 'volumedetect', '-f', 'null', '-'],
      { encoding: 'utf-8' }
    );
    const volOutput = `${volRes.stdout ?? ''}\n${volRes.stderr ?? ''}`;
    const meanMatch = volOutput.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    const maxMatch = volOutput.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    expect(meanMatch).not.toBeNull();
    expect(maxMatch).not.toBeNull();
    expect(Number(maxMatch![1])).toBeGreaterThan(-30);
    expect(Number(meanMatch![1])).toBeGreaterThan(-55);

    const silRes = spawnSync(
      ffmpeg,
      ['-i', videoPath, '-af', 'silencedetect=noise=-45dB:d=3', '-f', 'null', '-'],
      { encoding: 'utf-8' }
    );
    const silOutput = `${silRes.stdout ?? ''}\n${silRes.stderr ?? ''}`;
    const silDurations = Array.from(
      silOutput.matchAll(/silence_duration:\s*(\d+(?:\.\d+)?)/g)
    ).map((m) => Number(m[1]));
    for (const dur of silDurations) {
      expect(dur).toBeLessThan(3.0);
    }
  });

  test('R2.4 Early live-call frames (5s, 10s, 14s) contain active non-blank visual content', async () => {
    expect(fs.existsSync(videoPath)).toBe(true);
    const ffmpeg = getFfmpegOrThrow();
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmo-r2-frames-'));

    try {
      const timestamps = [5, 10, 14];
      const sizes: number[] = [];

      for (const sec of timestamps) {
        const framePath = path.join(probeDir, `frame_${sec}s.png`);
        const extract = spawnSync(
          ffmpeg,
          ['-y', '-ss', String(sec), '-i', videoPath, '-frames:v', '1', framePath],
          { encoding: 'utf-8' }
        );
        expect(extract.status).toBe(0);
        expect(fs.existsSync(framePath)).toBe(true);
        const size = fs.statSync(framePath).size;
        // Solid blank frames compress to tiny PNGs (<5 KB); rich UI/video frames are far larger
        expect(size).toBeGreaterThan(10_000);
        sizes.push(size);
      }

      // Ensure frames across t=5s..14s show visual progression rather than a static frozen screen
      expect(new Set(sizes).size).toBeGreaterThan(1);
    } finally {
      fs.rmSync(probeDir, { recursive: true, force: true });
    }
  });
});
