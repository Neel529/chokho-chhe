/*
  Copied verbatim from ckc_shopify_build/assets/ckc-jar-sequence.js (2026-12-06).
  Logic unchanged. Markup lives in index.html (hero); the shopify:section
  listeners at the bottom are harmless outside Shopify.

  CKC jar — scroll-driven image sequence (plain JS, no libraries).

  A pre-rendered frame set is drawn on a <canvas> inside a sticky stage.
  Scroll progress through the section maps to a frame index; the shown
  frame eases toward that target every animation frame (exponential
  lerp), so fast flicks still glide.

  Frame URL = base + prefix + 4-digit number + "." + ext
    e.g. <assets>/ckc-jar-m-f0001.webp (portrait set)
         <assets>/ckc-jar-d-f0001.webp (landscape set, optional)

  Behaviour (see sections/ckc-jar-sequence.liquid for the settings):
  - Frame 1 is an <img> in the markup (so it paints as the entry curtain
    lifts) and is drawn first. Then every other frame loads, then the gaps,
    in the background (a few at a time, low priority). Nothing blocks.
  - Until the user scrolls, the jar has a subtle hanging sway/bob.
  - The loop sleeps when the section is off-screen or nothing is moving.
  - prefers-reduced-motion: a single still frame, no loop, no sway.
  - Set swap by orientation: portrait set vs landscape set. If no landscape
    set is configured the portrait set is used everywhere.

  Edited 2026-12-10 (only additions): data-holds -> data-hold + ckc:jar-hold,
  and ckc:jar-landed fired alongside ckc:jar-complete.

  Hooks for the later story video: the root gets class `is-complete` while
  progress is at the last frame, and fires `ckc:jar-complete` /
  `ckc:jar-reverse` events; `--ckc-jar-p` (0–1) is set on the root.
*/
(function () {
  'use strict';

  var REDUCED_MQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  var PORTRAIT_MQ = window.matchMedia('(orientation: portrait)');
  var MAX_DPR = 2;          // 2x is crisp; higher only costs memory/GPU
  var CONCURRENCY = 5;      // background downloads in flight
  var WARM_AHEAD = 6;       // frames pre-decoded ahead of travel
  var IDLE_FADE_END = 0.03; // sway fades out over the first 3% of progress

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function pad(n, d) { var s = String(n); while (s.length < d) s = '0' + s; return s; }
  function noop() {}
  function onMQ(mq, fn) { if (mq.addEventListener) mq.addEventListener('change', fn); else mq.addListener(fn); }
  function offMQ(mq, fn) { if (mq.removeEventListener) mq.removeEventListener('change', fn); else mq.removeListener(fn); }

  function JarSequence(root) {
    var self = this;
    this.root = root;
    this.stage = root.querySelector('.ckc-jar__stage');
    this.canvas = root.querySelector('.ckc-jar__canvas');
    this.ctx = this.canvas.getContext('2d');

    var d = root.dataset;
    this.N = Math.max(2, parseInt(d.frameCount, 10) || 240);
    this.ext = d.ext || 'webp';
    this.fit = d.fit === 'contain' ? 'contain' : 'cover';
    // From this frame on (0-based), ease from 'cover' to 'contain' over `storyRamp` frames,
    // so the story's full 9:16 picture is never cropped by the phone's screen or header.
    this.storyFrom = parseInt(d.storyFitFrom, 10) || 0;
    this.storyRamp = Math.max(1, parseInt(d.storyFitRamp, 10) || 24);
    this.storyPad = parseFloat(d.storyFitPad) || 0; // extra top space in CSS px (header)
    this.idleOn = d.idle !== 'false';
    this.glide = clamp(parseFloat(d.glide) || 9, 2, 30);
    // Start offset: nudge the jar sideways at progress 0 (percent of stage width,
    // + = right), easing back to centre by `shiftEnd` (0-1 of the scroll).
    this.shiftStart = clamp(parseFloat(d.startShift) || 0, -30, 30);
    this.shiftEnd = clamp(parseFloat(d.shiftEnd) || 0.25, 0.02, 1);
    this.shiftNow = null;
    // Optional per-frame scroll weights (in viewport heights), so holds can get a
    // little scroll and fast motion a lot. Format: "1.04x240,0.5,1.25,..." where
    // "WxN" = weight W repeated N times. Without it, scroll maps linearly to frames.
    this.parseWeights(d.weights);
    // Optional hold frames (1-based, e.g. "240,276,312"): while scroll sits inside
    // one of these frames' hold and the jar has reached it, the root gets
    // data-hold="<frame>" and fires `ckc:jar-hold` (detail.frame, 0 = none).
    // Used by the chapter cards (index.html / css/home.css). 2026-12-10.
    this.holds = (d.holds || '').split(',').map(function (x) { return parseInt(x, 10) - 1; })
      .filter(function (x) { return x >= 0; });
    this.holdNow = 0;
    // Optional second folder for the frames from `splitFrom` on (e.g. an alternate story).
    this.splitFrom = parseInt(d.splitFrom, 10) || 0;
    this.splitBase = d.splitBase || '';
    if (this.splitBase && this.splitBase.charAt(this.splitBase.length - 1) !== '/') this.splitBase += '/';
    // Extra pinned scroll (in viewport heights) AFTER the last frame, so the story
    // video can play while the stage stays on screen.
    this.tail = Math.max(0, parseFloat(d.tail) || 0);
    this.stillIndex = clamp((parseInt(d.still, 10) || 1) - 1, 0, this.N - 1);
    var base = d.base || '';
    if (base && base.charAt(base.length - 1) !== '/') base += '/';
    this.sets = {
      portrait: { base: base, prefix: d.portraitPrefix || '' },
      landscape: { base: base, prefix: d.landscapePrefix || '' }
    };
    this.reduced = REDUCED_MQ.matches;
    this.saveData = !!(navigator.connection && navigator.connection.saveData);

    this.frames = [];
    this.pending = {};
    this.failed = {};
    this.gen = 0;
    this.setKey = '';
    this.current = this.reduced ? this.stillIndex : 0;
    this.lastImg = null;
    this.lastIdx = -1;
    this.dir = 1;
    this.visible = true;
    this.running = false;
    this.raf = 0;
    this.lastT = 0;
    this.complete = false;
    this.dpr = 1;

    this.tick = this.tick.bind(this);
    this.wake = this.wake.bind(this);
    this.onResize = function () { self.resize(); self.wake(); };
    this.onOrientation = function () { self.switchSet(false); };
    this.onReduced = function () { self.destroy(); root.__ckcJar = new JarSequence(root); };
    this.onVis = function () { if (!document.hidden) self.wake(); };

    root.classList.toggle('is-still', this.reduced);
    this.resize();
    this.switchSet(true);

    if (!this.reduced) {
      window.addEventListener('scroll', this.wake, { passive: true });
      document.addEventListener('visibilitychange', this.onVis);
      if ('IntersectionObserver' in window) {
        this.io = new IntersectionObserver(function (entries) {
          self.visible = entries[entries.length - 1].isIntersecting;
          if (self.visible) self.wake();
        });
        this.io.observe(root);
      }
    }
    if ('ResizeObserver' in window) {
      this.ro = new ResizeObserver(this.onResize);
      this.ro.observe(this.stage);
    } else {
      window.addEventListener('resize', this.onResize);
    }
    onMQ(PORTRAIT_MQ, this.onOrientation);
    onMQ(REDUCED_MQ, this.onReduced);
    this.wake();
  }

  JarSequence.prototype.destroy = function () {
    this.gen++; // cancels any loading in flight
    cancelAnimationFrame(this.raf);
    this.running = false;
    window.removeEventListener('scroll', this.wake);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVis);
    if (this.io) this.io.disconnect();
    if (this.ro) this.ro.disconnect();
    offMQ(PORTRAIT_MQ, this.onOrientation);
    offMQ(REDUCED_MQ, this.onReduced);
    this.frames = [];
  };

  /* ---------- frame sets & loading ---------- */

  JarSequence.prototype.activeKey = function () {
    if (PORTRAIT_MQ.matches || !this.sets.landscape.prefix) return 'portrait';
    return 'landscape';
  };

  JarSequence.prototype.url = function (i) {
    var s = this.sets[this.setKey];
    var base = (this.splitFrom && this.splitBase && i >= this.splitFrom) ? this.splitBase : s.base;
    return base + s.prefix + pad(i + 1, 4) + '.' + this.ext;
  };

  JarSequence.prototype.switchSet = function (initial) {
    var key = this.activeKey();
    if (!initial && key === this.setKey) return;
    this.setKey = key;
    this.gen++;
    var gen = this.gen, self = this;
    this.frames = new Array(this.N);
    this.tries = {};
    this.failed = {};
    this.pending = {};
    var first = this.reduced ? this.stillIndex : Math.round(this.current);
    this.parity = first % 2;
    // Anything already on the canvas stays put until a new-set frame is ready.
    this.load(first, 'high').then(function () {
      if (gen !== self.gen) return;
      self.lastImg = null;
      self.draw();
      if (self.reduced) return; // still mode: one frame is all we need
      self.whenIdle(function () {
        if (gen !== self.gen) return;
        self.inflight = 0;
        self.pump(gen);
      });
    });
  };

  // Next frame to download: every other frame first, then the gaps; within a
  // pass, whatever is nearest the user's current position (ahead of travel
  // counts as closer) goes first. If they scroll before everything has
  // downloaded, the frames they are about to need are fetched first.
  JarSequence.prototype.nextToLoad = function () {
    var N = this.N, cur = Math.round(this.current), dir = this.dir, pass, i;
    for (pass = 0; pass < 2; pass++) {
      if (pass === 1 && this.saveData) return -1; // data-saver: skip the gap-filling pass
      var best = -1, bestScore = 1e9;
      for (i = 0; i < N; i++) {
        if (this.frames[i] || this.pending[i] || this.failed[i]) continue;
        if (((i % 2) === this.parity) !== (pass === 0)) continue;
        var dist = (i - cur) * dir;
        var score = dist >= 0 ? dist : -dist * 2;
        if (score < bestScore) { bestScore = score; best = i; }
      }
      if (best >= 0) return best;
    }
    return -1;
  };

  JarSequence.prototype.whenIdle = function (fn) {
    var run = function () {
      if (window.requestIdleCallback) window.requestIdleCallback(fn, { timeout: 1500 });
      else setTimeout(fn, 200);
    };
    if (document.readyState === 'complete') run();
    else window.addEventListener('load', run, { once: true });
  };

  JarSequence.prototype.load = function (i, priority) {
    var self = this, gen = this.gen;
    return new Promise(function (resolve) {
      if (self.frames[i]) return resolve(self.frames[i]);
      var img = new Image();
      img.decoding = 'async';
      if ('fetchPriority' in img) img.fetchPriority = priority;
      img.onload = function () {
        if (gen === self.gen) self.frames[i] = img;
        resolve(img);
      };
      img.onerror = function () {
        // one retry, then give up on this frame (the nearest loaded one is shown)
        if (gen !== self.gen) return resolve(null);
        if (self.tries[i]) { self.failed[i] = 1; return resolve(null); }
        self.tries[i] = 1;
        setTimeout(function () {
          if (gen !== self.gen) return resolve(null);
          self.load(i, priority).then(resolve);
        }, 800);
      };
      img.src = self.url(i);
    });
  };

  JarSequence.prototype.pump = function (gen) {
    var self = this;
    while (gen === this.gen && this.inflight < CONCURRENCY) {
      var i = this.nextToLoad();
      if (i < 0) break;
      this.inflight++;
      this.pending[i] = 1;
      this.load(i, 'low').then((function (idx) {
        return function () {
          if (gen !== self.gen) return;
          self.inflight--;
          delete self.pending[idx];
          self.pump(gen);
          self.wake(); // a better frame may now be available for the current position
        };
      })(i));
    }
  };

  JarSequence.prototype.pick = function (idx) {
    var f = this.frames, N = this.N;
    if (f[idx]) return f[idx];
    for (var d = 1; d < N; d++) {
      var a = idx - d, b = idx + d;
      var first = this.dir >= 0 ? a : b, second = this.dir >= 0 ? b : a;
      if (first >= 0 && first < N && f[first]) return f[first];
      if (second >= 0 && second < N && f[second]) return f[second];
    }
    return null;
  };

  /* ---------- drawing ---------- */

  JarSequence.prototype.resize = function () {
    var dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    var w = Math.max(1, Math.round(this.stage.clientWidth * dpr));
    var h = Math.max(1, Math.round(this.stage.clientHeight * dpr));
    if (w === this.canvas.width && h === this.canvas.height && dpr === this.dpr) return;
    this.dpr = dpr;
    this.canvas.width = w;   // resizing clears the canvas
    this.canvas.height = h;
    this.lastImg = null;
    this.draw();
  };

  JarSequence.prototype.draw = function () {
    var idx = clamp(Math.round(this.current), 0, this.N - 1);
    var img = this.pick(idx);
    if (!img || !img.naturalWidth) return;
    if (img === this.lastImg) return;
    var cw = this.canvas.width, ch = this.canvas.height;
    var iw = img.naturalWidth, ih = img.naturalHeight;
    var sCover = Math.max(cw / iw, ch / ih), sFit = Math.min(cw / iw, ch / ih);
    var t = 0;
    if (this.storyFrom && idx >= this.storyFrom) {
      t = clamp((idx - this.storyFrom) / this.storyRamp, 0, 1); t = t * t * (3 - 2 * t);
    }
    var pad = Math.round(this.storyPad * this.dpr * t);
    if (pad) sFit = Math.min(cw / iw, (ch - pad) / ih);
    var s = this.fit === 'cover' ? sCover + (sFit - sCover) * t : sFit;
    var dw = Math.round(iw * s), dh = Math.round(ih * s);
    var ctx = this.ctx;
    ctx.clearRect(0, 0, cw, ch);
    var dx = Math.round((cw - dw) / 2), dy = Math.round((ch - pad - dh) / 2) + pad;
    if (t > 0 && (dy > 0 || dx > 0)) {
      // paint the bars with the picture's own edge colours so they melt into it
      var sm = this.sampler || (this.sampler = document.createElement('canvas').getContext('2d', { willReadFrequently: true }));
      sm.canvas.width = 1; sm.canvas.height = 2;
      sm.drawImage(img, 0, 0, iw, ih / 8, 0, 0, 1, 1);
      sm.drawImage(img, 0, ih * 7 / 8, iw, ih / 8, 0, 1, 1, 1);
      var a = sm.getImageData(0, 0, 1, 2).data;
      if (a[3] < 250 || a[7] < 250) { dy = Math.max(dy, 0); a = null; }
      if (a) {
      ctx.fillStyle = 'rgb(' + a[0] + ',' + a[1] + ',' + a[2] + ')'; ctx.fillRect(0, 0, cw, Math.max(dy, 0) + 1);
      ctx.fillStyle = 'rgb(' + a[4] + ',' + a[5] + ',' + a[6] + ')'; ctx.fillRect(0, dy + dh - 1, cw, ch);
      ctx.fillStyle = 'rgb(' + a[0] + ',' + a[1] + ',' + a[2] + ')';
      ctx.fillRect(0, 0, Math.max(dx, 0) + 1, ch); ctx.fillRect(dx + dw - 1, 0, cw, ch);
      }
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, dx, dy, dw, dh);
    this.lastImg = img;
    this.lastIdx = idx;
    this.root.dataset.frame = idx + 1;
    if (!this.root.classList.contains('is-ready')) this.root.classList.add('is-ready');
    this.warm(idx);
  };

  // Ask the browser to decode the frames we're about to need, so drawing
  // them mid-scroll doesn't stall on a big WebP decode.
  JarSequence.prototype.warm = function (idx) {
    var now = performance.now();
    for (var k = 1; k <= WARM_AHEAD; k++) {
      var img = this.frames[idx + this.dir * k];
      if (img && img.decode && (!img.__w || now - img.__w > 3000)) {
        img.__w = now;
        img.decode().catch(noop);
      }
    }
  };

  /* ---------- loop ---------- */

  JarSequence.prototype.parseWeights = function (str) {
    this.weights = null;
    if (!str) return;
    var w = [], parts = str.split(',');
    for (var i = 0; i < parts.length; i++) {
      var t = parts[i].trim(); if (!t) continue;
      var m = t.split('x'), val = parseFloat(m[0]), n = m.length > 1 ? parseInt(m[1], 10) : 1;
      for (var k = 0; k < n; k++) w.push(val);
    }
    if (w.length !== this.N) { return; } // mismatch: fall back to linear scroll
    var cum = [], sum = 0;
    for (var j = 0; j < w.length; j++) { cum.push(sum); sum += w[j]; }
    this.weights = w; this.cum = cum; this.totalW = sum;
  };

  // progress (0-1) -> frame position. With weights, frames that get little scroll
  // glide smoothly; frames with a lot (holds) stay put for the whole stretch.
  JarSequence.prototype.targetFor = function (p) {
    var last = this.N - 1;
    if (!this.weights) return p * last;
    var u = p * this.totalW, lo = 0, hi = last;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (this.cum[mid] <= u) lo = mid; else hi = mid - 1; }
    var w = this.weights[lo];
    var frac = w <= 3 ? clamp((u - this.cum[lo]) / w, 0, 1) : 0;
    return Math.min(last, lo + frac);
  };

  JarSequence.prototype.progress = function () {
    var rect = this.root.getBoundingClientRect();
    var total = rect.height - this.stage.offsetHeight * (1 + this.tail / 100);
    return total > 1 ? clamp(-rect.top / total, 0, 1) : 0;
  };

  JarSequence.prototype.wake = function () {
    if (this.running || !this.visible || document.hidden) return;
    this.running = true;
    this.lastT = 0;
    this.raf = requestAnimationFrame(this.tick);
  };

  JarSequence.prototype.tick = function (t) {
    this.raf = 0;
    if (!this.visible || document.hidden) { this.running = false; return; }
    var dt = this.lastT ? Math.min((t - this.lastT) / 1000, 0.1) : 1 / 60;
    this.lastT = t;

    var last = this.N - 1;
    var p, target;
    if (this.reduced) { p = 0; target = this.stillIndex; }
    else { p = this.progress(); target = this.targetFor(p); }

    var diff = target - this.current;
    if (Math.abs(diff) < 0.005) {
      this.current = target;
      diff = 0;
    } else {
      this.dir = diff > 0 ? 1 : -1;
      this.current += diff * (1 - Math.exp(-dt * this.glide)); // frame-rate independent ease
    }
    this.draw();
    this.root.style.setProperty('--ckc-jar-p', p.toFixed(4));
    var shift = this.shiftStart * (1 - smooth(0, this.shiftEnd, this.current / last));
    var shiftStr = shift.toFixed(3) + '%';
    if (shiftStr !== this.shiftNow) {
      this.shiftNow = shiftStr;
      this.root.style.setProperty('--ckc-jar-shift', shiftStr);
    }

    // hanging sway: fades out as soon as the user starts scrolling
    var amp = (this.idleOn && !this.reduced) ? 1 - smooth(0, IDLE_FADE_END, this.current / last) : 0;
    if (amp > 0.001) {
      var sec = t / 1000;
      var scale = clamp(this.stage.clientWidth / 390, 0.8, 1.6);
      var y = Math.sin(sec * 1.1) * 5 * scale * amp;
      var r = Math.sin(sec * 0.7 + 0.8) * 0.35 * amp;
      this.canvas.style.transform = 'translate3d(var(--ckc-jar-shift,0%),' + y.toFixed(2) + 'px,0) rotate(' + r.toFixed(3) + 'deg)';
      this.swaying = true;
    } else if (this.swaying) {
      this.canvas.style.transform = '';
      this.swaying = false;
    }

    // which hold (if any) is active: scroll inside its stretch + jar arrived
    if (this.holds.length && this.weights) {
      var hold = 0, u = p * this.totalW;
      for (var h = 0; h < this.holds.length; h++) {
        var k = this.holds[h];
        if (k < this.N && u >= this.cum[k] && u < this.cum[k] + this.weights[k] &&
            Math.abs(this.current - k) < 1) { hold = k + 1; break; }
      }
      if (hold !== this.holdNow) {
        this.holdNow = hold;
        if (hold) this.root.dataset.hold = hold; else delete this.root.dataset.hold;
        this.root.dispatchEvent(new CustomEvent('ckc:jar-hold', { bubbles: true, detail: { frame: hold } }));
      }
    }

    // hysteresis: reaching the end needs the last frame; leaving needs a real scroll back
    var done = !this.reduced && (this.complete ? p >= 0.96 : (p >= 0.999 && Math.abs(target - this.current) < 0.5));
    if (done !== this.complete) {
      this.complete = done;
      this.root.classList.toggle('is-complete', done);
      this.root.dispatchEvent(new CustomEvent(done ? 'ckc:jar-complete' : 'ckc:jar-reverse', { bubbles: true }));
      // 2026-12-10: same moment, the name the end buttons / site listen for
      if (done) this.root.dispatchEvent(new CustomEvent('ckc:jar-landed', { bubbles: true }));
    }

    if (diff !== 0 || amp > 0.001) {
      this.raf = requestAnimationFrame(this.tick);
    } else {
      this.running = false; // nothing moving: sleep until scroll/resize/new frame wakes us
    }
  };

  /* ---------- boot (also works inside the Shopify theme editor) ---------- */

  function init(scope) {
    var roots = (scope || document).querySelectorAll('[data-ckc-jar]');
    for (var i = 0; i < roots.length; i++) {
      if (!roots[i].__ckcJar) roots[i].__ckcJar = new JarSequence(roots[i]);
    }
  }
  function teardown(scope) {
    var roots = (scope || document).querySelectorAll('[data-ckc-jar]');
    for (var i = 0; i < roots.length; i++) {
      if (roots[i].__ckcJar) { roots[i].__ckcJar.destroy(); roots[i].__ckcJar = null; }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { init(); });
  else init();
  document.addEventListener('shopify:section:load', function (e) { init(e.target); });
  document.addEventListener('shopify:section:unload', function (e) { teardown(e.target); });
})();
