// Makes the phone-sized copy of every reel and writes the catalog the backend serves.
//
//   node astrowani-backend/scripts/videos/prepareVideos.js
//
// Output:  D:\Astrowani-Releases\videos-web\{v,c}\...   (upload these)
//          astrowani-backend/data/videos.json            (commit this)
//
// Safe to re-run: finished files are kept. File names carry a hash of the source,
// so a re-edited reel gets a new name and can be cached forever.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { CATEGORIES, findVideos } = require('./videoSources');

const BIN = process.env.FFMPEG_BIN || 'D:\\Astrowani Videos\\BACKUP-TOOLS\\runtime\\ffmpeg\\bin';
const OUT = process.env.VIDEOS_OUT || 'D:\\Astrowani-Releases\\videos-web';
const CATALOG = path.join(__dirname, '..', '..', 'data', 'videos.json');
const PARALLEL = 3;

const run = (exe, args) =>
  new Promise((resolve, reject) => {
    execFile(path.join(BIN, exe), args, { maxBuffer: 1 << 20 }, (error, stdout, stderr) =>
      error ? reject(new Error(stderr || error.message)) : resolve(stdout),
    );
  });

async function probe(file) {
  const json = JSON.parse(await run('ffprobe.exe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', file]));
  return {
    seconds: Number(json.format.duration),
    audio: json.streams.some((s) => s.codec_type === 'audio'),
    video: json.streams.find((s) => s.codec_type === 'video'),
  };
}

const hashOf = (file) => {
  const { size, mtimeMs } = fs.statSync(file);
  return crypto.createHash('sha1').update(`${size}:${Math.round(mtimeMs)}`).digest('hex').slice(0, 8);
};

async function produce(out, args) {
  if (fs.existsSync(out)) return;
  const partial = out.replace(/(\.\w+)$/, '.partial$1');
  await run('ffmpeg.exe', ['-y', '-loglevel', 'error', ...args, partial]);
  fs.renameSync(partial, out);
}

async function prepare(video) {
  const stem = `${video.id}-${hashOf(video.file)}`;
  const file = `v/${stem}.mp4`;
  const cover = `c/${stem}.jpg`;

  await produce(path.join(OUT, file), [
    '-i', video.file,
    '-map', '0:v:0', '-map', '0:a:0',
    '-vf', 'scale=720:-2',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '26', '-maxrate', '1500k', '-bufsize', '3000k',
    '-pix_fmt', 'yuv420p', '-profile:v', 'main', '-threads', '4',
    '-c:a', 'aac', '-b:a', '96k',
    // Puts the index first, so playback starts before the whole file has arrived.
    '-movflags', '+faststart',
  ]);
  const from = video.cover ? ['-i', video.cover] : ['-ss', '2', '-i', video.file];
  await produce(path.join(OUT, cover), [...from, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4']);

  const source = await probe(video.file);
  const made = await probe(path.join(OUT, file));
  const problems = [];
  if (!made.audio) problems.push('no sound');
  if (made.video.width !== 720) problems.push(`width ${made.video.width}`);
  if (Math.abs(made.seconds - source.seconds) > 0.7) problems.push(`length ${made.seconds} vs ${source.seconds}`);
  if (problems.length) throw new Error(problems.join(', '));

  return {
    id: video.id,
    category: video.category,
    title: video.title,
    file,
    cover,
    seconds: Math.round(made.seconds),
    bytes: fs.statSync(path.join(OUT, file)).size,
  };
}

async function main() {
  fs.mkdirSync(path.join(OUT, 'v'), { recursive: true });
  fs.mkdirSync(path.join(OUT, 'c'), { recursive: true });

  const videos = findVideos();
  const done = new Array(videos.length);
  const failed = [];
  let next = 0;
  let finished = 0;

  const worker = async () => {
    while (next < videos.length) {
      const at = next++;
      try {
        done[at] = await prepare(videos[at]);
      } catch (error) {
        failed.push(`${videos[at].id}: ${error.message.slice(0, 200)}`);
      }
      finished += 1;
      console.log(`${finished}/${videos.length} ${videos[at].id}`);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  const ready = done.filter(Boolean);
  const total = ready.reduce((sum, v) => sum + v.bytes, 0);
  console.log(`\nready ${ready.length} of ${videos.length}, ${(total / 1e9).toFixed(2)} GB`);
  if (failed.length) {
    console.log('FAILED:\n' + failed.join('\n'));
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(path.dirname(CATALOG), { recursive: true });
  fs.writeFileSync(
    CATALOG,
    JSON.stringify(
      {
        categories: CATEGORIES.map(({ id, set, en, hi }) => ({ id, set, en, hi })),
        videos: ready.map(({ bytes, ...v }) => v),
      },
      null,
      1,
    ) + '\n',
  );
  console.log('catalog written:', CATALOG);
}

main();
