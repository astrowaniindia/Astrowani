#!/usr/bin/env node
/**
 * Photos of the 167 further pujas (aw/puja-more.js), loaded from storage like every
 * other image in the app (owner, 2026-12-15: "how other things are loaded in the app
 * other images same way"), NOT bundled into the website repo or the app. The 14 original
 * pujas keep their files from aw/make-puja-photos.js.
 *
 *   node aw/upload-puja-photos.js            resize, upload what is missing, write the manifests
 *   node aw/upload-puja-photos.js --dry      resize and write the manifests, upload nothing
 *   node aw/upload-puja-photos.js --check    exit 1 if a manifest would change (no upload)
 *
 * Same pick as make-puja-photos.js: the main photo, the second main photo when there is
 * one, then the three step photos (or, where a folder has none, its next three photos).
 * Only "New Images" (the Old Images are other sites').
 *
 * Each photo is resized ONCE, here, into three files, so nothing is transformed per
 * request (the Supabase render endpoint is a metered feature; CLAUDE.md ES):
 *   pujas/<slug>/<n>-1200-<hash>.webp   the whole photo, longest side 1200, the website gallery and the app's
 *   pujas/<slug>/<n>-640-<hash>.webp    the whole photo, longest side 640, small screens and the website cards
 *   pujas/<slug>/cover-<hash>.webp      400x400, the tile in the app's puja list
 * in the public `app-images` bucket. The name carries a hash of the bytes, so a file is
 * never overwritten and can be cached for a year (UPLOAD_CACHE_CONTROL, CLAUDE.md ES2);
 * a changed photo gets a new name. Never write `max-age=` into the value below.
 *
 * Writes:
 *   aw/puja-photos-remote.json                                 read by aw/puja-pages.js
 *   ../astrowani_customer-main/src/screens/Puja/pujaPhotosRemote.js   read by the app
 * Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (from ../astrowani-backend/.env, or
 * the environment) only to upload.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let sharp;
for (const p of ['../../astrowani-backend/node_modules/sharp', 'D:/Projects/Astrowani/astrowani-backend/node_modules/sharp', 'sharp']) {
  try { sharp = require(p); break; } catch (_) { /* next */ }
}
if (!sharp) { console.error('sharp not found (astrowani-backend/node_modules/sharp).'); process.exit(1); }

const SRC = process.env.PUJA_PHOTO_SRC || 'D:/Projects/Astrowani/Puja Booking Website Details/All Poojas';
const WEB = path.join(__dirname, '..');
const APP = path.join(WEB, '..', 'astrowani_customer-main');
const BUCKET = 'app-images';
const CACHE = '31536000, immutable';
const check = process.argv.includes('--check');
const dry = check || process.argv.includes('--dry');

// Folders whose name does not slugify to the puja's slug.
const FOLDER_OF = { 'uttara-phalguni-nakshatra-shanti-homa': 'Uttara Phalguni Nakshatra Homa' };
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function env() {
  const out = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY };
  for (const f of [path.join(WEB, '..', 'astrowani-backend', '.env'), 'D:/Projects/Astrowani/astrowani-backend/.env']) {
    if (out.url && out.key) break;
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(SUPABASE_URL|SUPABASE_SERVICE_ROLE_KEY)\s*=\s*"?([^"\s]+)"?/);
      if (m && m[1] === 'SUPABASE_URL' && !out.url) out.url = m[2];
      if (m && m[1] === 'SUPABASE_SERVICE_ROLE_KEY' && !out.key) out.key = m[2];
    }
  }
  return out;
}

// Photos the image generator made as several pictures stitched into one file. They are
// left out of the gallery until a single-scene photo replaces them.
const COLLAGES = new Set(['astrowani-process-3-angarak-dosh-puja.png']);

function pick(folder) {
  const dir = path.join(SRC, folder, 'New Images');
  const files = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
  const mains = files.filter((f) => /^astrowani-0\d/i.test(f)).sort();
  const steps = [1, 2, 3].map((n) => files.find((f) => new RegExp(`process-${n}(-|\\.)`, 'i').test(f)));
  if (!mains.length) throw new Error(`${folder}: no main photo`);
  // About a third of the folders have no process-1..3 photos; there, astrowani-02..04
  // are the steps (sankalp, ahuti, purnahuti), in order.
  const list = steps.every(Boolean)
    ? [[mains[0], 'main'], ...(mains[1] ? [[mains[1], 'main']] : []), [steps[0], 'start'], [steps[1], 'ritual'], [steps[2], 'end']]
    : [[mains[0], 'main'], ...mains.slice(1, 4).map((f, i) => [f, ['start', 'ritual', 'end'][i]])];
  return list.filter(([f]) => !COLLAGES.has(f)).map(([f, kind]) => ({ file: path.join(dir, f), kind }));
}

const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);

async function main() {
  const { RAW } = require('./puja-more.js');
  const { url, key } = env();
  if (!dry && (!url || !key)) { console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not found.'); process.exit(1); }
  const base = (url || 'https://example.supabase.co').replace(/\/$/, '');
  const publicUrl = (p) => `${base}/storage/v1/object/public/${BUCKET}/${p}`;

  const jobs = []; // [storagePath, buffer]
  const manifest = {};
  for (const r of RAW) {
    const folder = FOLDER_OF[r.s] || fs.readdirSync(SRC).find((f) => slugify(f) === r.s);
    if (!folder) throw new Error(`no photo folder for ${r.s}`);
    const photos = pick(folder);
    const entry = { photos: [] };
    for (let i = 0; i < photos.length; i++) {
      const src = photos[i].file;
      const big = await sharp(src).rotate().resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).webp({ quality: 70 }).toBuffer();
      const small = await sharp(src).rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).webp({ quality: 68 }).toBuffer();
      const pb = `pujas/${r.s}/${i + 1}-1200-${hash(big)}.webp`;
      const ps = `pujas/${r.s}/${i + 1}-640-${hash(small)}.webp`;
      jobs.push([pb, big], [ps, small]);
      const { width: w, height: h } = await sharp(big).metadata();
      entry.photos.push({ kind: photos[i].kind, big: publicUrl(pb), small: publicUrl(ps), w, h });
    }
    const cover = await sharp(photos[0].file).rotate().resize({ width: 400, height: 400, fit: 'cover', position: 'attention' }).webp({ quality: 70 }).toBuffer();
    const pc = `pujas/${r.s}/cover-${hash(cover)}.webp`;
    jobs.push([pc, cover]);
    entry.cover = publicUrl(pc);
    manifest[r.s] = entry;
    process.stdout.write('.');
  }
  console.log(`\n${RAW.length} pujas, ${jobs.length} files, ${(jobs.reduce((s, [, b]) => s + b.length, 0) / 1048576).toFixed(1)} MB`);

  if (!dry) {
    // What is already there, per puja folder, so a re-run uploads only what is new.
    const have = new Set();
    for (const r of RAW) {
      const res = await fetch(`${base}/storage/v1/object/list/${BUCKET}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix: `pujas/${r.s}/`, limit: 100 }),
      });
      if (!res.ok) throw new Error(`list ${r.s}: ${res.status} ${await res.text()}`);
      for (const o of await res.json()) have.add(`pujas/${r.s}/${o.name}`);
    }
    const todo = jobs.filter(([p]) => !have.has(p));
    console.log(`${jobs.length - todo.length} already uploaded, ${todo.length} to upload`);
    let done = 0;
    const worker = async () => {
      for (let j = todo.shift(); j; j = todo.shift()) {
        const [p, buf] = j;
        for (let attempt = 1; ; attempt++) {
          const res = await fetch(`${base}/storage/v1/object/${BUCKET}/${p}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'image/webp', 'cache-control': `max-age=${CACHE}`, 'x-upsert': 'false' },
            body: buf,
          });
          if (res.ok) break;
          const t = await res.text();
          if (/already exists|Duplicate/i.test(t)) break;
          if (attempt >= 3) throw new Error(`upload ${p}: ${res.status} ${t}`);
          await new Promise((s) => setTimeout(s, 1000 * attempt));
        }
        if (++done % 50 === 0) console.log(`  ${done} uploaded`);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    console.log(`uploaded ${done}`);

    // Files a previous run made that the manifest no longer names (an older crop, a photo
    // since dropped): nothing links to them any more, so they only take up space.
    const wanted = new Set(jobs.map(([p]) => p));
    const stale = [...have].filter((p) => !wanted.has(p));
    for (let i = 0; i < stale.length; i += 100) {
      const res = await fetch(`${base}/storage/v1/object/${BUCKET}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${key}`, apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: stale.slice(i, i + 100) }),
      });
      if (!res.ok) throw new Error(`delete: ${res.status} ${await res.text()}`);
    }
    console.log(`removed ${stale.length} superseded file(s)`);
  }

  let changed = 0;
  const write = (file, text) => {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
    changed++;
    console.log(`${check ? 'would write' : 'wrote'} ${path.relative(WEB, file)}`);
    if (!check) fs.writeFileSync(file, text);
  };
  write(path.join(__dirname, 'puja-photos-remote.json'), JSON.stringify(manifest, null, 1) + '\n');
  if (fs.existsSync(path.join(APP, 'src', 'screens', 'Puja'))) {
    const app = Object.fromEntries(Object.entries(manifest).map(([s, e]) => [s, { cover: e.cover, photos: e.photos.map((p) => p.big) }]));
    write(path.join(APP, 'src', 'screens', 'Puja', 'pujaPhotosRemote.js'), `// GENERATED by astrowani-website/aw/upload-puja-photos.js: do not edit.
// Photos of the further pujas, loaded from storage like the app's other images (not
// bundled). The 14 original pujas use pujaImages.js. cover: 400x400 for the list tile;
// photos: the whole photo (longest side 1200), the main photo(s) then the start, the main ritual and the end.
const PUJA_PHOTOS_REMOTE = ${JSON.stringify(app, null, 1)};

export default PUJA_PHOTOS_REMOTE;
`);
  }
  if (check && changed) process.exit(1);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
