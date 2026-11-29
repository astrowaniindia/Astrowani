// Uploads the prepared videos and covers to the public R2 bucket, then checks
// that each one can be read back from the public address.
//
//   node astrowani-backend/scripts/videos/uploadVideos.js <credentials file>
//
// The credentials file holds an R2 token limited to the videos bucket: a line
// "Access Key ID" followed by its value, a line "Secret Access Key" followed by
// its value, and the S3 endpoint (https://<account>.r2.cloudflarestorage.com).
// It stays outside the repo. Safe to re-run: files already uploaded are skipped.

const fs = require('fs');
const path = require('path');
const { AwsClient } = require('aws4fetch');
const { DEFAULT_BASE_URL } = require('../../src/videoRoutes');
const catalog = require('../../data/videos.json');

const OUT = process.env.VIDEOS_OUT || 'D:\\Astrowani-Releases\\videos-web';
const BUCKET = process.env.VIDEOS_BUCKET || 'astrowani-videos';
const PARALLEL = 4;
const TYPES = { '.mp4': 'video/mp4', '.jpg': 'image/jpeg' };

function credentials(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/).map((l) => l.trim().replace(/^["']|["']$/g, ''));
  const after = (label) => {
    const at = lines.findIndex((l) => l.toLowerCase().startsWith(label.toLowerCase()));
    const value = at >= 0 && lines.slice(at + 1).map((l) => l.replace(/^["']|["']$/g, '')).find(Boolean);
    if (!value || /^PASTE-/.test(value)) throw new Error(`"${label}" not found in the credentials file`);
    return value;
  };
  const endpoint = text.match(/https:\/\/[a-z0-9]+\.r2\.cloudflarestorage\.com/i)?.[0] || process.env.R2_ENDPOINT;
  if (!endpoint) throw new Error('no R2 endpoint in the credentials file');
  return { endpoint, accessKeyId: after('Access Key ID'), secretAccessKey: after('Secret Access Key') };
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('give the credentials file');
  const { endpoint, accessKeyId, secretAccessKey } = credentials(file);
  const client = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' });

  const keys = catalog.videos.flatMap((v) => [v.file, v.cover]);
  const failed = [];
  let next = 0;
  let done = 0;
  let uploaded = 0;

  const worker = async () => {
    while (next < keys.length) {
      const key = keys[next++];
      try {
        const local = path.join(OUT, key);
        const size = fs.statSync(local).size;
        const url = `${endpoint}/${BUCKET}/${key}`;
        const head = await client.fetch(url, { method: 'HEAD' });
        if (!(head.ok && Number(head.headers.get('content-length')) === size)) {
          const res = await client.fetch(url, {
            method: 'PUT',
            body: fs.readFileSync(local),
            headers: {
              'Content-Type': TYPES[path.extname(key)],
              // Names carry a hash of the content, so they never change.
              'Cache-Control': 'public, max-age=31536000, immutable',
            },
          });
          if (!res.ok) throw new Error(`upload ${res.status}`);
          uploaded += 1;
        }
        // Read it back the way a phone will.
        const seen = await fetch(`${DEFAULT_BASE_URL}/${key}`, { method: 'HEAD' });
        if (!seen.ok) throw new Error(`public read ${seen.status}`);
        const length = Number(seen.headers.get('content-length'));
        if (length && length !== size) throw new Error(`public size ${length}, expected ${size}`);
      } catch (error) {
        failed.push(`${key}: ${error.message}`);
      }
      done += 1;
      if (done % 25 === 0 || done === keys.length) console.log(`${done}/${keys.length}, ${failed.length} failed`);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));

  console.log(`uploaded ${uploaded}, already there ${keys.length - uploaded - failed.length}, failed ${failed.length}`);
  if (failed.length) {
    console.log(failed.slice(0, 10).join('\n'));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
