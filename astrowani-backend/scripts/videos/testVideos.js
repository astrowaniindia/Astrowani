// Offline checks for GET /api/videos. No database, no network.
//   node astrowani-backend/scripts/videos/testVideos.js

const express = require('express');
const videoRoutes = require('../../src/videoRoutes');
const catalog = require('../../data/videos.json');

let failed = 0;
const check = (name, ok) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
};

const stub = (value, fail) => ({
  from: () => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => {
          if (fail) throw new Error('db down');
          return { data: value === null ? null : { value } };
        },
      }),
    }),
  }),
});

async function call(supabase) {
  const app = express();
  videoRoutes.register(app, supabase);
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/videos`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

(async () => {
  const normal = await call(stub(null));
  check('200 videos are listed', normal.status === 200 && normal.body.data.length === 200);
  check('12 categories, each with a tab', normal.body.categories.length === 12 && normal.body.categories.every((c) => ['story', 'astro'].includes(c.set)));
  check('every video belongs to a listed category', normal.body.data.every((v) => normal.body.categories.some((c) => c.id === v.category)));
  check('ids are unique', new Set(normal.body.data.map((v) => v.id)).size === 200);
  check('every address is https on the video host', normal.body.data.every((v) => [v.video, v.share, v.cover].every((u) => u.startsWith(`${videoRoutes.DEFAULT_BASE_URL}/`))));
  check('every entry has a title', catalog.videos.every((v) => v.title && v.title.trim()));

  const off = await call(stub('{"enabled": false}'));
  check('switched off gives an empty list', off.status === 200 && off.body.data.length === 0);
  const typo = await call(stub('{"enabled": "false"}'));
  check('only a literal false switches it off', typo.body.data.length === 200);
  const broken = await call(stub('{nonsense'));
  check('an unreadable setting leaves it on', broken.body.data.length === 200);
  const down = await call(stub(null, true));
  check('a database error leaves it on', down.status === 200 && down.body.data.length === 200);
  const moved = await call(stub('{"baseUrl": "https://cdn.example.com/"}'));
  check('the files can be moved by setting', moved.body.data[0].video.startsWith('https://cdn.example.com/v/'));
  const unsafe = await call(stub('{"baseUrl": "http://insecure.example.com"}'));
  check('a non-https address is ignored', unsafe.body.data[0].video.startsWith(videoRoutes.DEFAULT_BASE_URL));

  console.log(failed ? `\n${failed} FAILED` : '\nall passed');
  process.exitCode = failed ? 1 : 0;
})();
