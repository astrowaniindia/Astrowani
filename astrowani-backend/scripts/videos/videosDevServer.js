// LOCAL PREVIEW ONLY: serves the reels on this computer to the emulator.
//
// Run:  node astrowani-backend/scripts/videos/videosDevServer.js
// Then: adb reverse tcp:4620 tcp:4620
//
// It reads the reel folders, never writes to them, and touches no database. It is
// a stand-in for the real API so the app screens can be seen before anything is
// uploaded. It must not be deployed.

const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { CATEGORIES } = require('./videoCategories');

const PORT = Number(process.env.PORT || 4620);
const ROOT = process.env.REELS_ROOT || 'D:\\Astrowani Videos\\INSTAGRAM ANIMATIONS';
const FFMPEG = process.env.FFMPEG || 'D:\\Astrowani Videos\\BACKUP-TOOLS\\runtime\\ffmpeg\\bin\\ffmpeg.exe';
const CACHE = path.join(os.tmpdir(), 'astrowani-videos-preview');
const SETS = {
  story: 'Reels Story Telling Animations',
  astro: 'Reels Astrology Related Animations',
};

fs.mkdirSync(CACHE, { recursive: true });

const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

/** Title = the script file's name, which is the Hindi title. */
function titleOf(dir, fallback) {
  for (const d of list(dir).filter((x) => /script/i.test(x))) {
    const file = list(path.join(dir, d)).find((f) => /\.(md|txt)$/i.test(f));
    if (file) return file.replace(/\.(md|txt)$/i, '').replace(/-/g, ' ');
  }
  return fallback;
}

/** The newest mp4 in videos/ is taken as the final cut. */
function videoOf(dir) {
  const v = path.join(dir, 'videos');
  return list(v)
    .filter((f) => f.toLowerCase().endsWith('.mp4'))
    .map((f) => path.join(v, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

function coverOf(dir) {
  for (const sub of ['videos', 'covers']) {
    const d = path.join(dir, sub);
    const hit = list(d)
      .filter((f) => /(cover|poster).*\.(jpe?g|png)$/i.test(f))
      .sort()
      .pop();
    if (hit) return path.join(d, hit);
  }
  return null;
}

function buildCatalog() {
  const videos = [];
  for (const category of CATEGORIES) {
    for (const n of category.numbers) {
      const dir = path.join(ROOT, SETS[category.set], String(n));
      const file = videoOf(dir);
      if (!file) continue;
      videos.push({
        id: `${category.set}-${n}`,
        number: n,
        category: category.id,
        title: titleOf(dir, `${category.en} ${n}`),
        file,
        cover: coverOf(dir),
      });
    }
  }
  return videos;
}

const videos = buildCatalog();
const byId = new Map(videos.map((v) => [v.id, v]));

// One ffmpeg job per output file, however many requests ask for it at once.
const jobs = new Map();
function produce(out, args) {
  if (fs.existsSync(out)) return Promise.resolve(out);
  if (!jobs.has(out)) {
    const partial = out.replace(/(\.\w+)$/, '.partial$1');
    const job = new Promise((resolve, reject) => {
      execFile(FFMPEG, ['-y', '-loglevel', 'error', ...args, partial], (error) => {
        if (error) return reject(error);
        fs.renameSync(partial, out);
        resolve(out);
      });
    }).finally(() => jobs.delete(out));
    jobs.set(out, job);
  }
  return jobs.get(out);
}

const app = express();
app.use((req, _res, next) => {
  console.log(`${req.method} ${req.path}`);
  next();
});

app.get('/api/videos', (_req, res) => {
  res.json({
    success: true,
    categories: CATEGORIES.map(({ id, set, en, hi }) => ({ id, set, en, hi })),
    data: videos.map((v) => ({
      id: v.id,
      category: v.category,
      title: v.title,
      cover: `/videos/${v.id}/cover`,
      video: `/videos/${v.id}/stream`,
      share: `/videos/${v.id}/share`,
    })),
  });
});

const find = (req, res) => {
  const v = byId.get(req.params.id);
  if (!v) res.status(404).end();
  return v;
};

const fail = (res) => (error) => {
  console.log('ffmpeg failed:', error.message);
  res.status(500).end();
};

app.get('/videos/:id/cover', (req, res) => {
  const v = find(req, res);
  if (!v) return;
  const input = v.cover ? ['-i', v.cover] : ['-ss', '2', '-i', v.file];
  produce(path.join(CACHE, `${v.id}.jpg`), [...input, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4'])
    .then((out) => res.sendFile(out))
    .catch(fail(res));
});

// sendFile answers Range requests, which is what lets the player seek.
app.get('/videos/:id/stream', (req, res) => {
  const v = find(req, res);
  if (v) res.sendFile(v.file);
});

// The phone-sized copy that gets shared: 720p, a few MB, plays anywhere.
app.get('/videos/:id/share', (req, res) => {
  const v = find(req, res);
  if (!v) return;
  produce(path.join(CACHE, `${v.id}-720.mp4`), [
    '-i', v.file,
    '-vf', 'scale=720:-2',
    '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '1200k', '-maxrate', '1500k', '-bufsize', '3000k',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k',
    '-movflags', '+faststart',
  ])
    .then((out) => res.sendFile(out))
    .catch(fail(res));
});

app.listen(PORT, () => {
  const total = CATEGORIES.reduce((sum, c) => sum + c.numbers.length, 0);
  console.log(`videos preview on http://localhost:${PORT}: ${videos.length} of ${total} videos`);
});
