#!/usr/bin/env node
/**
 * Photos of every bookable puja, for the website AND the customer app, from one pick.
 *
 *   node aw/make-puja-photos.js            # write both
 *   node aw/make-puja-photos.js --check    # say what would change, write nothing
 *
 * Source: the owner's own photos, "<puja folder>/New Images" under PUJA_PHOTO_SRC
 * (default below, outside the repo). Only New Images: the Old Images folders belong to
 * other websites and must never be used (owner, 2026-12-13).
 *
 * The pick per puja, same for both: its main photo, its second main photo when there is
 * one, then the three step photos (start, main ritual, end). Owner, 2026-12-15: "add
 * both to the app and website properly same way".
 *
 * Writes:
 *   website  assets/pujas/<slug>/<n>.webp (1200x800) and <n>-640.webp (640x427)
 *            aw/puja-photos.js            the kind of each photo, read by puja-pages.js
 *   app      src/assets/puja/pujas/<slug>/<n>.jpg (800x534) + cover.jpg (400x400)
 *            src/screens/Puja/pujaImages.js
 * The app half is skipped when ../astrowani_customer-main is not beside this folder.
 */
const fs = require('fs');
const path = require('path');

let sharp;
for (const p of ['../../astrowani-backend/node_modules/sharp', 'D:/Projects/Astrowani/astrowani-backend/node_modules/sharp', 'sharp']) {
  try { sharp = require(p); break; } catch (_) { /* next */ }
}
if (!sharp) { console.error('sharp not found (astrowani-backend/node_modules/sharp).'); process.exit(1); }

const SRC = process.env.PUJA_PHOTO_SRC || 'D:/Projects/Astrowani/Puja Booking Website Details/All Poojas';
const WEB = path.join(__dirname, '..');
const APP = path.join(WEB, '..', 'astrowani_customer-main');
const check = process.argv.includes('--check');

// Catalog slug -> the owner's folder of that puja.
const FOLDERS = {
  'griha-pravesh-puja': 'Griha Pravesh Puja',
  'satyanarayan-puja': 'Satyanarayan Puja',
  'rudrabhishek-puja': 'Rudrabhishek Puja',
  'sunderkand-path': 'Sunderkand Path',
  'mahamrityunjay-jaap': 'Maha Mrityunjaya Jaap',
  'navgrah-shanti-puja': 'Navagraha Shanti Puja',
  'kaal-sarp-dosh-puja': 'Kaal Sarp Dosh Puja',
  'mangal-dosh-puja': 'Mangal Dosh Nivaran Puja',
  'vivah-puja': 'Marriage Puja',
  'mundan-sanskar': 'Mundan Sanskar',
  'namkaran-sanskar': 'Namkaran Puja',
  'ganesh-puja': 'Ganesh Puja',
  'lakshmi-puja': 'Mahalakshmi Puja',
  'vastu-shanti-puja': 'Vastu Shanti Puja',
};

function pick(folder) {
  const dir = path.join(SRC, folder, 'New Images');
  const files = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
  const mains = files.filter((f) => /^astrowani-0\d/i.test(f)).sort();
  const steps = [1, 2, 3].map((n) => files.find((f) => new RegExp(`process-${n}-`, 'i').test(f)));
  if (!mains.length || steps.some((s) => !s)) throw new Error(`${folder}: needs a main photo and process-1..3`);
  const list = [[mains[0], 'main'], ...(mains[1] ? [[mains[1], 'main']] : []), [steps[0], 'start'], [steps[1], 'ritual'], [steps[2], 'end']];
  return list.map(([f, kind]) => ({ file: path.join(dir, f), kind }));
}

let changed = 0;
async function out(file, make) {
  if (check) { if (!fs.existsSync(file)) changed++; return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buf = await make();
  if (!fs.existsSync(file) || !fs.readFileSync(file).equals(buf)) { fs.writeFileSync(file, buf); changed++; }
}
function clean(dir, keep) {
  if (check || !fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) if (!keep.has(f)) { fs.unlinkSync(path.join(dir, f)); changed++; }
}
function writeText(file, text) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
  changed++;
  if (!check) fs.writeFileSync(file, text);
}

(async () => {
  const kinds = {};
  const appLines = [];
  const hasApp = fs.existsSync(path.join(APP, 'src', 'screens', 'Puja'));
  for (const [slug, folder] of Object.entries(FOLDERS)) {
    const photos = pick(folder);
    kinds[slug] = photos.map((p) => p.kind);

    // Website
    const wdir = path.join(WEB, 'assets', 'pujas', slug);
    const keep = new Set();
    for (let i = 0; i < photos.length; i++) {
      const src = photos[i].file;
      const n = i + 1;
      keep.add(`${n}.webp`); keep.add(`${n}-640.webp`);
      await out(path.join(wdir, `${n}.webp`), () => sharp(src).rotate().resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).webp({ quality: 70 }).toBuffer());
      await out(path.join(wdir, `${n}-640.webp`), () => sharp(src).rotate().resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).webp({ quality: 68 }).toBuffer());
    }
    clean(wdir, keep);

    // App
    if (hasApp) {
      const adir = path.join(APP, 'src', 'assets', 'puja', 'pujas', slug);
      const akeep = new Set(['cover.jpg']);
      const req = [];
      for (let i = 0; i < photos.length; i++) {
        const n = i + 1;
        akeep.add(`${n}.jpg`);
        await out(path.join(adir, `${n}.jpg`), () => sharp(photos[i].file).rotate().resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 52, mozjpeg: true }).toBuffer());
        req.push(`require('../../assets/puja/pujas/${slug}/${n}.jpg')`);
      }
      await out(path.join(adir, 'cover.jpg'), () => sharp(photos[0].file).rotate().resize({ width: 400, height: 400, fit: 'cover', position: 'attention' }).jpeg({ quality: 70, mozjpeg: true }).toBuffer());
      clean(adir, akeep);
      appLines.push(`  '${slug}': { cover: require('../../assets/puja/pujas/${slug}/cover.jpg'), photos: [${req.join(', ')}] },`);
    }
  }

  writeText(path.join(__dirname, 'puja-photos.js'), `// GENERATED by aw/make-puja-photos.js: do not edit. The photos of each puja, in
// order, at assets/pujas/<slug>/<n>.webp (and <n>-640.webp). "main" is the puja itself;
// "start", "ritual" and "end" are its three steps.
module.exports = ${JSON.stringify(kinds, null, 2)};
`);
  if (hasApp) {
    writeText(path.join(APP, 'src', 'screens', 'Puja', 'pujaImages.js'), `// GENERATED by astrowani-website/aw/make-puja-photos.js: do not edit. Photos of each
// puja, made by Astrowani (the "New Images" set), the same pick as the website: its main
// photo(s), then the start, the main ritual and the end. Bundled so they show offline:
// the whole photo (longest side 800) for the gallery on a puja's page, 400x400 for the
// tile in the puja list.
const PUJA_IMAGES = {
${appLines.join('\n')}
};

export default PUJA_IMAGES;
`);
  }
  console.log(`${check ? 'would change' : 'changed'}: ${changed} file(s)${hasApp ? '' : ' (app not found, website only)'}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
