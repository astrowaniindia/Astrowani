// The Katha & Gyan video library: GET /api/videos.
//
// The list is a file in the repo (data/videos.json, written by
// scripts/videos/prepareVideos.js). The video files live in public object
// storage, so this server never carries video traffic.
//
// Switch, without a deploy: app_settings.videos_config =
//   {"enabled": false}                          hides the section in the app
//   {"baseUrl": "https://other.example.com"}    moves the files
// Only a literal false switches it off; an unreadable setting leaves it on.

// A missing or broken list must never stop the server from starting.
let catalog = { categories: [], videos: [] };
try {
  catalog = require('../data/videos.json');
} catch (error) {
  console.error('[videos] catalog not loaded:', error.message);
}

const DEFAULT_BASE_URL = 'https://videos.astrowani.com';
const CONFIG_TTL_MS = 60 * 1000;

function parseConfig(value) {
  try {
    const parsed = JSON.parse(value);
    const baseUrl = /^https:\/\/[^\s]+$/.test(parsed?.baseUrl || '') ? parsed.baseUrl : DEFAULT_BASE_URL;
    return { enabled: parsed?.enabled !== false, baseUrl: baseUrl.replace(/\/+$/, '') };
  } catch (_) {
    return { enabled: true, baseUrl: DEFAULT_BASE_URL };
  }
}

function buildResponse({ enabled, baseUrl }, source = catalog) {
  if (!enabled) return { success: true, categories: [], data: [] };
  return {
    success: true,
    categories: source.categories,
    data: source.videos.map((v) => ({
      id: v.id,
      category: v.category,
      title: v.title,
      cover: `${baseUrl}/${v.cover}`,
      video: `${baseUrl}/${v.file}`,
      // The same file is what gets shared: it is already phone-sized.
      share: `${baseUrl}/${v.file}`,
    })),
  };
}

function register(app, supabase) {
  let cached = null;
  let readAt = 0;

  const config = async () => {
    if (cached && Date.now() - readAt < CONFIG_TTL_MS) return cached;
    let value = null;
    try {
      const { data } = await supabase.from('app_settings').select('value').eq('key', 'videos_config').maybeSingle();
      value = data?.value || null;
    } catch (_) {}
    cached = parseConfig(value);
    readAt = Date.now();
    return cached;
  };

  app.get('/api/videos', async (_req, res) => {
    try {
      res.set('Cache-Control', 'public, max-age=300');
      res.json(buildResponse(await config()));
    } catch (error) {
      console.error('[videos]', error.message);
      res.status(500).json({ success: false, message: 'Could not load videos' });
    }
  });
}

module.exports = { register, parseConfig, buildResponse, DEFAULT_BASE_URL };
