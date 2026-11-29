// Finds each reel on this computer: its title, final video and cover picture.
// Shared by the local preview server and the compression script.

const fs = require('fs');
const path = require('path');
const { CATEGORIES } = require('./videoCategories');

const ROOT = process.env.REELS_ROOT || 'D:\\Astrowani Videos\\INSTAGRAM ANIMATIONS';
const SETS = {
  story: 'Reels Story Telling Animations',
  astro: 'Reels Astrology Related Animations',
};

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

/** One entry per reel, in category order. */
function findVideos() {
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

module.exports = { CATEGORIES, findVideos };
