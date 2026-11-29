// The video player drawn inside the WebView, with our own controls in place of the
// browser's. Plain HTML, CSS and JS, so a change here ships without a new build.
//
// One page serves every video: the app calls loadVideo() to change it, which keeps
// full screen open from one video to the next.
//
// Messages sent to the app: 'next', 'play:<id>', 'ask', 'fullscreen:on', 'fullscreen:off'.

const icon = path => `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>`;

const ICONS = {
  play: icon('M8 5v14l11-7z'),
  pause: icon('M6 5h4v14H6zM14 5h4v14h-4z'),
  replay: icon('M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z'),
  sound: icon('M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z'),
  muted: icon('M3 9v6h4l5 5V4L7 9H3zm18.6 0.4L20.2 8 18 10.2 15.8 8l-1.4 1.4 2.2 2.2-2.2 2.2 1.4 1.4 2.2-2.2 2.2 2.2 1.4-1.4-2.2-2.2z'),
  expand: icon('M5 5h5v2H7v3H5zM14 5h5v5h-2V7h-3zM5 14h2v3h3v2H5zM17 14h2v5h-5v-2h3z'),
  shrink: icon('M8 5h2v5H5V8h3zM14 5h2v3h3v2h-5zM5 14h5v5H8v-3H5zM14 14h5v2h-3v3h-2z'),
  loop: icon('M7 7h10v3l4-4-4-4v3H5v6h2zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2z'),
  down: icon('M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z'),
};

const COUNTDOWN_SECONDS = 6;
const SPEEDS = [1, 1.25, 1.5];

const CSS = `
*{margin:0;padding:0;box-sizing:border-box;-webkit-tap-highlight-color:transparent;user-select:none}
html,body,#stage{height:100%;width:100%;overflow:hidden;background:#1c0d07;font-family:sans-serif}
#stage{position:relative}
/* A drag on the picture opens the video list, so the page must not use it. */
video,#backdrop,#centre{touch-action:none}
/* A soft copy of the cover fills the sides instead of black bars. */
#backdrop{position:absolute;inset:-30px;background-size:cover;background-position:center;filter:blur(22px) brightness(.4)}
video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
svg{fill:currentColor;display:block}
button{font-family:inherit;border:0}
#centre{position:absolute;left:50%;top:50%;width:66px;height:66px;margin:-33px 0 0 -33px;border-radius:50%;
  background:#ffd700;color:#592a19;display:flex;align-items:center;justify-content:center;
  box-shadow:0 4px 18px rgba(0,0,0,.45);transition:opacity .25s,transform .25s}
#centre svg{width:34px;height:34px}
#bar{position:absolute;left:0;right:0;bottom:0;padding:34px 14px 6px;
  background:linear-gradient(transparent,rgba(0,0,0,.8));transition:opacity .25s}
#row{display:flex;align-items:center;justify-content:space-between;color:#fff;font-size:13px;font-weight:bold}
#buttons{display:flex;gap:8px}
#buttons button{width:36px;height:36px;border-radius:50%;background:rgba(89,42,25,.85);color:#ffd700;
  display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:bold}
#buttons svg{width:20px;height:20px}
#buttons button.on{background:#ffd700;color:#592a19}
/* In full screen, keep the controls clear of the phone's gesture area. */
:fullscreen #bar{padding-bottom:24px}
/* Tall touch area around a thin track, so it is easy to drag. */
#seek{position:relative;height:26px;touch-action:none}
#track{position:absolute;left:0;right:0;top:11px;height:4px;border-radius:2px;background:rgba(255,255,255,.3);overflow:hidden}
#buffered,#played{position:absolute;left:0;top:0;bottom:0;width:0}
#buffered{background:rgba(255,255,255,.35)}
#played{background:#ffd700}
#knob{position:absolute;top:6px;left:0;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:#ffd700}
/* While playing untouched, only a hairline of progress stays over the subtitles. */
.idle #centre{opacity:0;transform:scale(.8);pointer-events:none}
.idle #bar{opacity:0;pointer-events:none}
#hairline{position:absolute;left:0;bottom:0;height:3px;width:0;background:#ffd700;opacity:0}
.idle #hairline{opacity:1}
#spinner{position:absolute;left:50%;top:50%;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;
  border:4px solid rgba(255,255,255,.25);border-top-color:#ffd700;animation:spin .8s linear infinite;display:none}
.loading #spinner{display:block}
.loading #centre{opacity:0;pointer-events:none}
@keyframes spin{to{transform:rotate(360deg)}}

#hint{position:absolute;left:50%;top:14px;transform:translateX(-50%);white-space:nowrap;padding:7px 14px;
  border-radius:20px;background:rgba(0,0,0,.65);color:#fff;font-size:12px;opacity:0;transition:opacity .5s;pointer-events:none}
#hint.on{opacity:1}

/* The flash after a double tap. */
.skip{position:absolute;top:50%;margin-top:-34px;width:68px;height:68px;border-radius:50%;background:rgba(0,0,0,.6);
  color:#fff;font-size:13px;font-weight:bold;display:flex;align-items:center;justify-content:center;
  opacity:0;transition:opacity .2s;pointer-events:none}
#skipBack{left:14%}
#skipOn{right:14%}
.skip.on{opacity:1}

/* Other videos, pulled up over the one that is playing. */
#more{position:absolute;inset:0;display:flex;flex-direction:column;transform:translateY(102%);transition:transform .28s;
  background:linear-gradient(rgba(10,4,2,.35),rgba(10,4,2,.94) 22%)}
.browsing #more{transform:translateY(0)}
.browsing #centre,.browsing #bar,.browsing #hairline,.browsing #hint{display:none}
#closeMore{align-self:center;flex:none;margin:12px 0 4px;width:38px;height:38px;border-radius:50%;
  background:rgba(255,255,255,.18);color:#fff;display:flex;align-items:center;justify-content:center}
#closeMore svg{width:24px;height:24px}
#moreTitle{flex:none;color:#fff;font-size:14px;font-weight:bold;padding:4px 12px 8px}
#grid{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;display:grid;
  grid-template-columns:repeat(3,1fr);align-content:start;gap:10px;padding:0 12px 20px}
.card{color:#fff;font-size:11px;line-height:15px;font-weight:bold}
.card img{width:100%;aspect-ratio:9/16;object-fit:cover;border-radius:10px;display:block;margin-bottom:5px}
.card span{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}

/* Shown when a video finishes. */
#end{position:absolute;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;
  gap:14px;padding:20px;background:rgba(28,13,7,.92);color:#fff;text-align:center}
.over #end{display:flex}
.over #centre,.over #bar,.over #hairline{display:none}
#ask{display:none;background:#ffd700;color:#592a19;font-size:16px;font-weight:bold;padding:13px 26px;border-radius:30px}
.astro #ask{display:block}
#count{font-size:13px;color:#f4d8bc}
#nextCover{width:96px;height:170px;border-radius:12px;border:2px solid #ffd700;object-fit:cover;display:block}
#nextTitle{max-width:280px;font-size:14px;font-weight:bold;line-height:20px}
#choices{display:flex;gap:10px}
#choices button,#again{font-size:13px;font-weight:bold;padding:10px 20px;border-radius:24px}
#cancel{background:rgba(255,255,255,.18);color:#fff}
#now{background:#fff;color:#592a19}
#again{display:flex;align-items:center;gap:6px;background:transparent;color:#f4d8bc}
#again svg{width:18px;height:18px}
`;

const SCRIPT = `
var $ = function (id) { return document.getElementById(id); };
var video = $('video'), stage = $('stage'), centre = $('centre'), mute = $('mute'), full = $('full');
var seek = $('seek'), played = $('played'), buffered = $('buffered'), knob = $('knob'), hairline = $('hairline');
var time = $('time'), hint = $('hint'), grid = $('grid'), speed = $('speed'), loop = $('loop');
var timer = null, ticking = null, dragging = false, hasNext = false;
var rate = 0, tapTimer = null, lastTap = null;

function send(message) {
  if (window.ReactNativeWebView) { window.ReactNativeWebView.postMessage(message); }
}
function clock(s) {
  if (!isFinite(s)) { return '0:00'; }
  var sec = Math.floor(s % 60);
  return Math.floor(s / 60) + ':' + (sec < 10 ? '0' : '') + sec;
}
function show() {
  clearTimeout(timer);
  stage.classList.remove('idle');
  if (!video.paused && !dragging) {
    timer = setTimeout(function () { stage.classList.add('idle'); }, 2500);
  }
}
function face() {
  centre.innerHTML = video.ended ? ICONS.replay : video.paused ? ICONS.play : ICONS.pause;
}
function draw() {
  var part = video.duration ? (video.currentTime / video.duration) * 100 : 0;
  played.style.width = part + '%';
  knob.style.left = part + '%';
  hairline.style.width = part + '%';
  time.textContent = clock(video.currentTime) + ' / ' + clock(video.duration);
  if (video.buffered.length && video.duration) {
    buffered.style.width = (video.buffered.end(video.buffered.length - 1) / video.duration) * 100 + '%';
  }
}
function toggle() {
  if (video.paused || video.ended) { video.play(); } else { video.pause(); }
}

/* ---- the end of a video ---- */
function stopCountdown() {
  clearInterval(ticking);
  ticking = null;
}
function closeEnd() {
  stopCountdown();
  stage.classList.remove('over');
}
function openEnd() {
  stage.classList.add('over');
  stopCountdown();
  $('upNext').style.display = hasNext ? 'contents' : 'none';
  if (!hasNext) { return; }
  var left = COUNTDOWN;
  $('count').textContent = WORDS.next + ' ' + left;
  ticking = setInterval(function () {
    left -= 1;
    if (left <= 0) { stopCountdown(); send('next'); return; }
    $('count').textContent = WORDS.next + ' ' + left;
  }, 1000);
}
$('cancel').addEventListener('click', function () { closeEnd(); show(); });
$('now').addEventListener('click', function () { stopCountdown(); send('next'); });
$('again').addEventListener('click', function () { closeEnd(); video.currentTime = 0; video.play(); });
$('ask').addEventListener('click', function () { stopCountdown(); send('ask'); });

/* ---- the list of other videos ---- */
function openMore() {
  if (!grid.children.length) { return; }
  if (ticking) { stopCountdown(); $('upNext').style.display = 'none'; }
  grid.scrollTop = 0;
  stage.classList.add('browsing');
}
function closeMore() { stage.classList.remove('browsing'); show(); }
$('closeMore').addEventListener('click', closeMore);
function fillGrid(list) {
  grid.textContent = '';
  list.forEach(function (other) {
    var card = document.createElement('div');
    var cover = document.createElement('img');
    var name = document.createElement('span');
    card.className = 'card';
    cover.loading = 'lazy';
    cover.src = other.poster;
    name.textContent = other.title;
    card.appendChild(cover);
    card.appendChild(name);
    card.addEventListener('click', function () { send('play:' + other.id); });
    grid.appendChild(card);
  });
}

/* ---- speed and loop ---- */
function setSpeed() {
  video.defaultPlaybackRate = SPEEDS[rate];
  video.playbackRate = SPEEDS[rate];
  speed.textContent = SPEEDS[rate] + 'x';
  speed.classList.toggle('on', rate > 0);
}
function setLoop(on) {
  video.loop = on;
  loop.classList.toggle('on', on);
}
speed.addEventListener('click', function () { rate = (rate + 1) % SPEEDS.length; setSpeed(); show(); });
loop.addEventListener('click', function () { setLoop(!video.loop); show(); });

/* Called by the app for the first video and for every change after it. */
window.loadVideo = function (item) {
  closeEnd();
  stage.classList.remove('browsing');
  fillGrid(item.more || []);
  setLoop(false);
  hasNext = !!item.nextTitle;
  stage.classList.toggle('astro', !!item.astro);
  $('backdrop').style.backgroundImage = 'url("' + item.poster + '")';
  $('nextTitle').textContent = item.nextTitle || '';
  if (item.nextPoster) { $('nextCover').src = item.nextPoster; }
  video.poster = item.poster;
  video.src = item.src;
  setSpeed();
  stage.classList.add('loading');
  stage.classList.remove('idle');
  draw();
  var started = video.play();
  if (started) { started.catch(function () { stage.classList.remove('loading'); face(); }); }
};
/* Called by the app when the screen is left or a share starts. */
window.stopVideo = function () {
  // On the end screen the countdown goes, rather than freezing on a number.
  if (stage.classList.contains('over')) {
    stopCountdown();
    $('upNext').style.display = 'none';
  }
  video.pause();
};
document.addEventListener('visibilitychange', function () { if (document.hidden) { window.stopVideo(); } });

/* ---- swipe up for other videos, down to put them away ---- */
var start = null, swiped = false;
stage.addEventListener('touchstart', function (e) {
  swiped = false;
  // A drag on the list only closes it when the list is already at its top.
  var busy = e.target.closest('#bar') || e.touches.length > 1 ||
    (e.target.closest('#grid') && grid.scrollTop > 0);
  start = busy ? null : { x: e.touches[0].clientX, y: e.touches[0].clientY };
}, { passive: true });
stage.addEventListener('touchend', function (e) {
  if (!start) { return; }
  var dx = e.changedTouches[0].clientX - start.x;
  var dy = e.changedTouches[0].clientY - start.y;
  start = null;
  if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5) {
    swiped = true;
    if (dy < 0) { openMore(); } else if (stage.classList.contains('browsing')) { closeMore(); }
  }
}, { passive: true });

/* ---- taps: one shows the controls, two on a side jump 10 seconds ---- */
function oneTap() {
  if (stage.classList.contains('idle') || video.paused) { show(); } else { stage.classList.add('idle'); }
}
function jump(seconds) {
  if (!video.duration) { return; }
  video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + seconds));
  draw();
  var flash = $(seconds < 0 ? 'skipBack' : 'skipOn');
  flash.classList.add('on');
  clearTimeout(flash.hide);
  flash.hide = setTimeout(function () { flash.classList.remove('on'); }, 500);
}

centre.addEventListener('click', function (e) { e.stopPropagation(); toggle(); });
stage.addEventListener('click', function (e) {
  if (swiped || e.target.closest('#end,#more')) { return; }
  if (e.target.closest('#bar')) { show(); return; }
  var at = e.clientX / stage.clientWidth;
  var side = at < 0.35 ? -10 : at > 0.65 ? 10 : 0;
  if (!side) { lastTap = null; oneTap(); return; }
  var now = Date.now();
  var again = lastTap && lastTap.side === side && now - lastTap.at < 350;
  lastTap = { side: side, at: now };
  clearTimeout(tapTimer);
  if (again) { jump(side); return; }
  // Wait to see whether a second tap is coming.
  tapTimer = setTimeout(oneTap, 350);
});
mute.addEventListener('click', function () {
  video.muted = !video.muted;
  mute.innerHTML = video.muted ? ICONS.muted : ICONS.sound;
  show();
});
full.addEventListener('click', function () {
  if (document.fullscreenElement) { document.exitFullscreen(); } else { stage.requestFullscreen(); }
});
// The app is told, so the phone's back button can leave full screen first.
document.addEventListener('fullscreenchange', function () {
  var on = !!document.fullscreenElement;
  full.innerHTML = on ? ICONS.shrink : ICONS.expand;
  send(on ? 'fullscreen:on' : 'fullscreen:off');
  show();
});

function seekTo(x) {
  var box = seek.getBoundingClientRect();
  var part = Math.min(1, Math.max(0, (x - box.left) / box.width));
  if (video.duration) { video.currentTime = part * video.duration; draw(); }
}
seek.addEventListener('pointerdown', function (e) {
  dragging = true;
  seek.setPointerCapture(e.pointerId);
  seekTo(e.clientX);
  show();
});
seek.addEventListener('pointermove', function (e) { if (dragging) { seekTo(e.clientX); } });
['pointerup', 'pointercancel'].forEach(function (name) {
  seek.addEventListener(name, function () { dragging = false; show(); });
});

video.addEventListener('timeupdate', draw);
video.addEventListener('progress', draw);
video.addEventListener('loadedmetadata', draw);
video.addEventListener('play', function () { closeEnd(); face(); show(); });
video.addEventListener('pause', function () { face(); show(); });
video.addEventListener('ended', function () {
  face();
  // Someone choosing from the list should not be moved on underneath it.
  if (!stage.classList.contains('browsing')) { openEnd(); }
});
video.addEventListener('waiting', function () { stage.classList.add('loading'); });
['playing', 'canplay', 'pause', 'error'].forEach(function (name) {
  video.addEventListener(name, function () { stage.classList.remove('loading'); });
});

face();
mute.innerHTML = ICONS.sound;
full.innerHTML = ICONS.expand;
$('againIcon').innerHTML = ICONS.replay;
$('ask').textContent = WORDS.ask;
$('cancel').textContent = WORDS.cancel;
$('now').textContent = WORDS.playNow;
$('againText').textContent = WORDS.replay;
hint.textContent = WORDS.swipe;
$('moreTitle').textContent = WORDS.more;
$('closeMore').innerHTML = ICONS.down;
loop.innerHTML = ICONS.loop;
speed.textContent = '1x';
hint.className = 'on';
setTimeout(function () { hint.className = ''; }, 4000);
`;

/** The script that hands a video to the page. */
export const loadScript = item => `window.loadVideo(${JSON.stringify(item)}); true;`;

/** The player page, starting on `item`. `words` are the labels in the app's language. */
export const playerHtml = (item, words) => `<!DOCTYPE html><html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>${CSS}</style></head><body>
<div id="stage" class="loading">
  <div id="backdrop"></div>
  <video id="video" autoplay playsinline preload="auto"></video>
  <div id="spinner"></div>
  <div id="hint"></div>
  <button id="centre" aria-label="Play or pause"></button>
  <div id="bar">
    <div id="row"><span id="time">0:00 / 0:00</span><div id="buttons"><button id="speed" aria-label="Playback speed"></button><button id="loop" aria-label="Repeat this video"></button><button id="mute" aria-label="Sound on or off"></button><button id="full" aria-label="Full screen"></button></div></div>
    <div id="seek"><div id="track"><div id="buffered"></div><div id="played"></div></div><div id="knob"></div></div>
  </div>
  <div id="hairline"></div>
  <div class="skip" id="skipBack">&#171; 10s</div>
  <div class="skip" id="skipOn">10s &#187;</div>
  <div id="end">
    <button id="ask"></button>
    <div id="upNext">
      <div id="count"></div>
      <img id="nextCover" alt="">
      <div id="nextTitle"></div>
      <div id="choices"><button id="cancel"></button><button id="now"></button></div>
    </div>
    <button id="again"><span id="againIcon"></span><span id="againText"></span></button>
  </div>
  <div id="more">
    <button id="closeMore" aria-label="Close"></button>
    <div id="moreTitle"></div>
    <div id="grid"></div>
  </div>
</div>
<script>
var ICONS = ${JSON.stringify(ICONS)};
var WORDS = ${JSON.stringify(words)};
var COUNTDOWN = ${COUNTDOWN_SECONDS};
var SPEEDS = ${JSON.stringify(SPEEDS)};
${SCRIPT}
window.loadVideo(${JSON.stringify(item)});
</script>
</body></html>`;

/** Run inside the page to stop the sound and any countdown. */
export const PAUSE_SCRIPT = 'if (window.stopVideo) { window.stopVideo(); } true;';

export const EXIT_FULLSCREEN_SCRIPT = 'if (document.fullscreenElement) { document.exitFullscreen(); } true;';
