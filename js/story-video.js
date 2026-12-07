/*
  CKC story video — plays after the jar sequence.

  The video's first frame is the jar's last frame, so it fades in over the
  canvas (class `is-story` on .ckc-jar) the moment the jar reaches its end
  (event `ckc:jar-complete`, fired by jar-sequence.js) and fades back out if
  the user scrolls back up (`ckc:jar-reverse`).

  - Autoplays muted, once per arrival, from the start. If the browser blocks
    autoplay (e.g. iOS Low Power Mode) the play glyph shows and a tap starts it.
  - Tap anywhere on the video: pause / resume; when it has ended, replay.
  - Pauses while off-screen, resumes when back (unless the user paused it).
  - Starts downloading only once the jar is mostly done, so it never competes
    with the jar's frames.
  - Reduced motion: the jar is a still and the video is not auto-played.
*/
(function () {
  'use strict';

  function Story(root) {
    var self = this;
    this.root = root;
    this.video = root.querySelector('.ckc-jar__story');
    this.btn = root.querySelector('.ckc-jar__story-toggle');
    if (!this.video || !this.btn) return;
    this.active = false;       // jar is at its end and the story is showing
    this.userPaused = false;
    this.visible = true;
    this.loading = false;

    this.onComplete = function () { self.enter(); };
    this.onReverse = function () { self.leave(); };
    root.addEventListener('ckc:jar-complete', this.onComplete);
    root.addEventListener('ckc:jar-reverse', this.onReverse);

    this.btn.addEventListener('click', function () { self.toggle(); });
    this.video.addEventListener('ended', function () {
      root.classList.add('is-story-ended');
      root.classList.add('is-story-paused');
    });
    this.video.addEventListener('play', function () {
      root.classList.remove('is-story-paused', 'is-story-ended');
    });
    this.video.addEventListener('pause', function () {
      if (self.active && !self.video.ended) root.classList.add('is-story-paused');
    });

    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (entries) {
        self.visible = entries[entries.length - 1].isIntersecting;
        if (!self.active) return;
        if (!self.visible) self.video.pause();
        else if (!self.userPaused && !self.video.ended) self.play();
      }).observe(this.video);
    }

    // Begin downloading once the jar is past halfway (or its frames are in).
    this.timer = setInterval(function () {
      var jar = root.__ckcJar;
      var p = parseFloat(root.style.getPropertyValue('--ckc-jar-p')) || 0;
      var loaded = jar ? jar.frames.filter(Boolean).length : 0;
      if (p > 0.5 || (jar && loaded >= jar.N * 0.95)) self.preload();
    }, 700);
  }

  Story.prototype.preload = function () {
    if (this.loading) return;
    this.loading = true;
    clearInterval(this.timer);
    this.video.preload = 'auto';
    this.video.load();
  };

  Story.prototype.play = function () {
    var self = this;
    var p = this.video.play();
    if (p && p.catch) p.catch(function () { self.root.classList.add('is-story-paused'); });
  };

  Story.prototype.enter = function () {
    this.preload();
    this.active = true;
    this.userPaused = false;
    this.root.classList.add('is-story');
    this.video.currentTime = 0;
    if (this.visible) this.play();
  };

  Story.prototype.leave = function () {
    this.active = false;
    this.root.classList.remove('is-story', 'is-story-paused', 'is-story-ended');
    this.video.pause();
    try { this.video.currentTime = 0; } catch (e) {}
  };

  Story.prototype.toggle = function () {
    if (this.video.ended) {
      this.userPaused = false;
      this.video.currentTime = 0;
      this.play();
    } else if (this.video.paused) {
      this.userPaused = false;
      this.play();
    } else {
      this.userPaused = true;
      this.video.pause();
    }
  };

  function init() {
    var roots = document.querySelectorAll('[data-ckc-jar]');
    for (var i = 0; i < roots.length; i++) {
      if (!roots[i].__ckcStory) roots[i].__ckcStory = new Story(roots[i]);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
