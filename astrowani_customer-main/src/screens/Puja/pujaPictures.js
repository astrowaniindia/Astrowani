// Every puja's photos in one map, { cover, photos }, whatever their source:
//   - the 14 original pujas: bundled files (pujaImages.js), so they show offline;
//   - the further pujas: storage URLs (pujaPhotosRemote.js), loaded like the app's other
//     images (owner, 2026-12-15) rather than adding ~140 MB of photos to the app.
// Each value is an image source that both <Image> and <FastImage> accept, so a screen
// never needs to know which kind it has.
import PUJA_IMAGES from './pujaImages';
import PUJA_PHOTOS_REMOTE from './pujaPhotosRemote';

const PUJA_PICTURES = { ...PUJA_IMAGES };
for (const [slug, r] of Object.entries(PUJA_PHOTOS_REMOTE)) {
  if (PUJA_PICTURES[slug]) continue;
  PUJA_PICTURES[slug] = { cover: { uri: r.cover }, photos: r.photos.map((uri) => ({ uri })) };
}

export default PUJA_PICTURES;
