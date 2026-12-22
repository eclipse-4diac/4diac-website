/*
 * Animated IEC 61499 function block network ("particles", but the particles
 * are function blocks), used twice:
 *
 * 1. Header banner: function blocks drift across the blue header
 *    (<canvas class="fbn-canvas"> inside .featured-jumbotron-4diac, added by
 *    layouts/partials/jumbotron.html). When two blocks are close and one
 *    lies to the right of the other, they are connected like in the 4diac
 *    IDE: an orthogonal event connection and a data connection. The script 
 *    adds "fbn-active" to the header (a hook for styling); without 
 *    JavaScript the header shows just the gradient. Most blocks keep to the 
 *    left and right so the middle stays calmer.
 *
 * 2. Easter egg: pressing the F key (without modifiers, not while typing in
 *    a form field) opens a full screen "screensaver" with the network, the
 *    Eclipse 4diac logo gliding across the screen and the tagline, and a 
 *    pixel art wizard: clicking an empty spot makes him fire a bolt there 
 *    and create a new function block. Esc or F closes it. F11 is left to 
 *    the browser.
 *
 * Both: blocks can be dragged and thrown with a mouse or pen (touch input is
 * left to scrolling). The animation runs at about 30 fps, pauses while off
 * screen or when the tab is hidden; with prefers-reduced-motion still frames 
 * are drawn instead.
 *
 * Loaded on every page from layouts/partials/main_suffix.html.
 */
(function () {
  "use strict";

  var reduceMotion = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  var COLORS = {
    blockStroke: "rgba(234, 240, 248, 0.55)",  // 4diac Blue Tint
    blockFill: "rgba(234, 240, 248, 0.1)",     // 4diac Blue Tint
    event: [99, 179, 31],   // 4diac event
    data: [51, 102, 255]    // 4diac data
  };

  // Block geometry (CSS pixels): event head, narrow neck, data body.
  var W = 44, HEAD = 12, NECK = 5, BODY = 22, NECK_INSET = 7, PIN = 7;
  var H = HEAD + NECK + BODY;
  var SPEED = 0.18;          // cruising speed, px per frame at 60 fps
  var FRICTION = 0.97;       // per frame, while faster than cruising speed
  var MAX_THROW = 14;        // max. throw speed (px per frame)
  var FRAME_MIN = 1000 / 30 - 2;  // min. ms between drawn frames (~30 fps)
  
  var PIN_ALPHA = 0.7;

  function rand(a, b) { return a + Math.random() * (b - a); }

  /* ======================================================================
     Network engine
     ====================================================================== */

  /*
   * Creates a network on `canvas`, sized to `host` (the element that also
   * receives the pointer events). Options:
   *   area, min, max   one block per `area` px², between min and max blocks
   *   linkDist         max. distance for a connection
   *   sides            keep the middle calmer (start positions, push, links)
   *   content          selector of content that keeps its own pointer events
   *   overlay(ctx, w, h, dt)  extra drawing per frame (screensaver logo)
   */
  function createNetwork(canvas, host, opts) {
    var ctx = canvas.getContext("2d");
    var blocks = [], width = 0, height = 0;
    var running = false, visible = true, raf = 0, last = 0;
    var drag = { block: null, dx: 0, dy: 0, vx: 0, vy: 0, px: 0, py: 0, t: 0 };

    // Keep the middle calmer (fractions of the width)
    var SIDE_BAND = 0.35;      // outer band on each side where blocks start
    var SIDE_SHARE = 0.7;      // share of blocks that start in the side bands
    var MIDDLE = [SIDE_BAND, 1 - SIDE_BAND]; // middle band that blocks are pushed out of
    var PUSH = 0.0002;         // gentle push: about 20 % stay in the middle

    function resize() {
      var rect = host.getBoundingClientRect();
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      var target = Math.max(opts.min, Math.min(opts.max, Math.round(width * height / opts.area)));
      while (blocks.length < target) blocks.push(newBlock());
      blocks.length = target;
      blocks.forEach(function (b) {
        b.x = Math.min(Math.max(b.x, PIN), width - W * b.scale - PIN);
        b.y = Math.min(Math.max(b.y, 0), height - H * b.scale);
      });
    }

    function newBlock() {
      var angle = rand(0, Math.PI * 2), speed = rand(0.4, 1) * SPEED, x;
      if (opts.sides && Math.random() < SIDE_SHARE) {
        var band = width * SIDE_BAND;
        x = Math.random() < 0.5 ? rand(0, band - W) : rand(width - band, width - W);
      } else {
        x = rand(0, width - W);
      }
      return {
        x: Math.max(PIN, x),
        y: rand(0, Math.max(1, height - H)),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        scale: rand(0.75, 1.15) * (opts.scale || 1),
        alpha: 1
      };
    }

    /*
     * Drawing is batched to keep the number of GPU draw calls small: all
     * blocks share one path for the outlines and two for the pins, and the
     * connections are grouped into a few opacity levels with one path each.
     */

    // Outline of the IEC 61499 block as a sub-path: head, neck, body
    function outlinePath(b) {
      var s = b.scale, x = b.x, y = b.y;
      var w = W * s, head = HEAD * s, neck = NECK * s, body = BODY * s, inset = NECK_INSET * s;
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + head);
      ctx.lineTo(x + w - inset, y + head);
      ctx.lineTo(x + w - inset, y + head + neck);
      ctx.lineTo(x + w, y + head + neck);
      ctx.lineTo(x + w, y + head + neck + body);
      ctx.lineTo(x, y + head + neck + body);
      ctx.lineTo(x, y + head + neck);
      ctx.lineTo(x + inset, y + head + neck);
      ctx.lineTo(x + inset, y + head);
      ctx.lineTo(x, y + head);
      ctx.closePath();
    }

    // Input and output pin of a block as sub-paths, at height `off` (in
    // unscaled block units from the top)
    function pinPath(b, off) {
      var s = b.scale, w = W * s, pin = PIN * s, py = b.y + off * s;
      ctx.moveTo(b.x - pin, py); ctx.lineTo(b.x, py);
      ctx.moveTo(b.x + w, py); ctx.lineTo(b.x + w + pin, py);
    }

    // Draws `list` with one path each for outlines, event and data pins
    function drawBlockGroup(list, alpha) {
      if (!list.length) return;
      var i;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (i = 0; i < list.length; i++) outlinePath(list[i]);
      ctx.fillStyle = COLORS.blockFill;
      ctx.fill();
      ctx.strokeStyle = COLORS.blockStroke;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Pins: event at the head, data at the body
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = rgba(COLORS.event, PIN_ALPHA);
      ctx.beginPath();
      for (i = 0; i < list.length; i++) pinPath(list[i], HEAD / 2);
      ctx.stroke();
      ctx.strokeStyle = rgba(COLORS.data, PIN_ALPHA);
      ctx.beginPath();
      for (i = 0; i < list.length; i++) pinPath(list[i], HEAD + NECK + BODY / 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Opaque blocks in one batch; the few fading ones one by one
    var solid = [], single = [null];
    function drawBlocks() {
      solid.length = 0;
      for (var i = 0; i < blocks.length; i++) {
        var b = blocks[i];
        if (b.alpha >= 1) { solid.push(b); continue; }
        if (b.alpha <= 0) continue;
        single[0] = b;
        drawBlockGroup(single, b.alpha);
      }
      drawBlockGroup(solid, 1);
    }

    // Connections are grouped into LINK_LEVELS opacity levels; each level
    // holds 8 numbers per link: event out/in pin, data out/in pin (x, y).
    var LINK_LEVELS = 16;
    var linkBuckets = [];
    for (var k = 0; k <= LINK_LEVELS; k++) linkBuckets.push([]);

    // Orthogonal connections like in the 4diac IDE: out -> mid x -> in.
    // `o` is 0 for the event connections, 4 for the data connections.
    function linkPath(list, o) {
      ctx.beginPath();
      for (var i = 0; i < list.length; i += 8) {
        var x1 = list[i + o], y1 = list[i + o + 1], x2 = list[i + o + 2], y2 = list[i + o + 3];
        var mid = (x1 + x2) / 2;
        ctx.moveTo(x1, y1);
        ctx.lineTo(mid, y1);
        ctx.lineTo(mid, y2);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
    }

    function rgba(rgb, alpha) {
      return "rgba(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + "," + alpha + ")";
    }

    // 1 at the sides, down to 0.35 in the middle (only with opts.sides)
    function sideFactor(x) {
      if (!opts.sides) return 1;
      var d = Math.abs(x / width - 0.5) * 2;
      return 0.35 + 0.65 * Math.min(1, d / 0.6);
    }

    function drawLinks() {
      var k;
      for (k = 0; k <= LINK_LEVELS; k++) linkBuckets[k].length = 0;
      for (var i = 0; i < blocks.length; i++) {
        var a = blocks[i], aw = W * a.scale, ah = HEAD * a.scale, an = NECK * a.scale, ab = BODY * a.scale;
        for (var j = 0; j < blocks.length; j++) {
          if (i === j) continue;
          var b = blocks[j];
          var outX = a.x + aw + PIN * a.scale;      // output pins of a
          var inX = b.x - PIN * b.scale;            // input pins of b
          if (inX - outX < 12) continue;            // signal flow left to right
          var dx = (b.x + W * b.scale / 2) - (a.x + aw / 2);
          var dy = (b.y + H * b.scale / 2) - (a.y + H * a.scale / 2);
          var dist = Math.sqrt(dx * dx + dy * dy);
          if (dist > opts.linkDist) continue;
          var alpha = (1 - dist / opts.linkDist) * 0.8 * sideFactor((outX + inX) / 2) *
            Math.min(a.alpha, b.alpha);
          k = Math.round(alpha * LINK_LEVELS);
          if (k <= 0) continue;
          var bh = HEAD * b.scale, bn = NECK * b.scale, bb = BODY * b.scale;
          linkBuckets[Math.min(k, LINK_LEVELS)].push(
            outX, a.y + ah / 2, inX, b.y + bh / 2,                       // event
            outX, a.y + ah + an + ab / 2, inX, b.y + bh + bn + bb / 2);  // data
        }
      }
      ctx.lineWidth = 1.2;
      for (k = 1; k <= LINK_LEVELS; k++) {
        var list = linkBuckets[k];
        if (!list.length) continue;
        var level = k / LINK_LEVELS;
        ctx.strokeStyle = rgba(COLORS.event, level);
        linkPath(list, 0);
        ctx.strokeStyle = rgba(COLORS.data, level * 0.9);
        linkPath(list, 4);
      }
    }

    function step(dt) {
      var left = width * MIDDLE[0], right = width * MIDDLE[1], centre = width / 2;
      blocks.forEach(function (b) {
        if (b.dying) b.alpha = Math.max(0, b.alpha - 0.03 * dt);          // fade out
        else if (b.alpha < 1) b.alpha = Math.min(1, b.alpha + 0.02 * dt); // fade in
        if (b === drag.block) return;            // follows the mouse
        if (opts.sides) {
          var cx = b.x + W * b.scale / 2;
          if (cx > left && cx < right) {
            // nudge towards the nearer side, stronger near the centre
            var depth = 1 - Math.abs(cx - centre) / (centre - left);
            b.vx += (cx < centre ? -1 : 1) * PUSH * (0.4 + depth) * dt;
          }
        }
        // Thrown blocks slow down smoothly to the cruising speed
        var v = Math.sqrt(b.vx * b.vx + b.vy * b.vy), max = SPEED * 1.6;
        if (v > max) {
          var f = Math.max(Math.pow(FRICTION, dt), max / v);
          b.vx *= f; b.vy *= f;
        }
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        var maxX = width - W * b.scale - PIN, maxY = height - H * b.scale;
        if (b.x < PIN) { b.x = PIN; b.vx = Math.abs(b.vx); }
        if (b.x > maxX) { b.x = maxX; b.vx = -Math.abs(b.vx); }
        if (b.y < 0) { b.y = 0; b.vy = Math.abs(b.vy); }
        if (b.y > maxY) { b.y = maxY; b.vy = -Math.abs(b.vy); }
      });
      for (var i = blocks.length - 1; i >= 0; i--) {
        if (blocks[i].dying && blocks[i].alpha <= 0) blocks.splice(i, 1);
      }
    }

    function draw(dt) {
      ctx.clearRect(0, 0, width, height);
      drawLinks();
      drawBlocks();
      if (opts.overlay) opts.overlay(ctx, width, height, dt || 0);
    }

    function frame(t) {
      if (!running) return;
      // Cap at ~30 fps: the motion is slow, and drawing at the display's
      // refresh rate (144 Hz and more) only costs GPU time. The threshold
      // is a bit below 33.3 ms so a 60 Hz display draws every other frame.
      if (last && t - last < FRAME_MIN) {
        raf = window.requestAnimationFrame(frame);
        return;
      }
      var dt = last ? Math.min((t - last) / 16.67, 3) : 1;  // in 60 fps frames
      last = t;
      step(dt);
      draw(dt);
      raf = window.requestAnimationFrame(frame);
    }

    function start() {
      if (running || reduceMotion || !visible || document.hidden) return;
      running = true;
      last = 0;
      raf = window.requestAnimationFrame(frame);
    }

    function stop() {
      running = false;
      window.cancelAnimationFrame(raf);
    }

    /* ---- Drag and throw (mouse and pen only) -------------------------- */

    function pointerPos(e) {
      var rect = host.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    function blockAt(x, y) {
      for (var i = blocks.length - 1; i >= 0; i--) {     // topmost first
        var b = blocks[i], pad = PIN * b.scale + 4;
        if (x >= b.x - pad && x <= b.x + W * b.scale + pad &&
            y >= b.y - 4 && y <= b.y + H * b.scale + 4) return b;
      }
      return null;
    }

    function usable(e) {
      return e.pointerType !== "touch" &&
        !(opts.content && e.target.closest && e.target.closest(opts.content));
    }

    function onDown(e) {
      if (e.button !== 0 || !usable(e)) return;
      var p = pointerPos(e), b = blockAt(p.x, p.y);
      if (!b) return;
      e.preventDefault();
      drag.block = b;
      drag.dx = p.x - b.x; drag.dy = p.y - b.y;
      drag.px = p.x; drag.py = p.y; drag.t = e.timeStamp;
      drag.vx = 0; drag.vy = 0;
      host.setPointerCapture(e.pointerId);
      host.style.cursor = "grabbing";
    }

    function onMove(e) {
      var p = pointerPos(e);
      if (drag.block) {
        var b = drag.block;
        b.x = Math.min(Math.max(p.x - drag.dx, PIN), width - W * b.scale - PIN);
        b.y = Math.min(Math.max(p.y - drag.dy, 0), height - H * b.scale);
        // smoothed pointer velocity in px per 60 fps frame, for the throw
        var dtf = Math.max((e.timeStamp - drag.t) / 16.67, 0.25);
        drag.vx = 0.6 * drag.vx + 0.4 * (p.x - drag.px) / dtf;
        drag.vy = 0.6 * drag.vy + 0.4 * (p.y - drag.py) / dtf;
        drag.px = p.x; drag.py = p.y; drag.t = e.timeStamp;
        if (!running) draw();
        return;
      }
      if (e.pointerType === "touch") return;
      host.style.cursor = usable(e) && blockAt(p.x, p.y) ? "grab" : "";
    }

    function onUp(e) {
      if (!drag.block) return;
      var b = drag.block;
      if (reduceMotion || e.timeStamp - drag.t > 80) {
        // no throw: dropped after holding still (or reduced motion)
        var a = rand(0, Math.PI * 2);
        b.vx = reduceMotion ? 0 : Math.cos(a) * SPEED;
        b.vy = reduceMotion ? 0 : Math.sin(a) * SPEED;
      } else {
        var v = Math.sqrt(drag.vx * drag.vx + drag.vy * drag.vy);
        var k = v > MAX_THROW ? MAX_THROW / v : 1;
        b.vx = drag.vx * k; b.vy = drag.vy * k;
      }
      drag.block = null;
      host.style.cursor = "";
      if (host.hasPointerCapture && host.hasPointerCapture(e.pointerId)) {
        host.releasePointerCapture(e.pointerId);
      }
      if (!running) draw();
    }

    host.addEventListener("pointerdown", onDown);
    host.addEventListener("pointermove", onMove);
    host.addEventListener("pointerup", onUp);
    host.addEventListener("pointercancel", onUp);

    return {
      resize: function () { resize(); draw(); },
      start: start,
      stop: stop,
      setVisible: function (v) { visible = v; if (v) start(); else stop(); },
      isRunning: function () { return running; },
      blocks: blocks,
      dragged: function () { return drag.block; },
      blockAt: blockAt,
      redraw: function () { draw(); },
      // new block centred at (x, y), fading in (at once with reduced motion)
      spawnAt: function (x, y) {
        var b = newBlock();
        b.x = Math.min(Math.max(x - W * b.scale / 2, PIN), width - W * b.scale - PIN);
        b.y = Math.min(Math.max(y - H * b.scale / 2, 0), height - H * b.scale);
        b.alpha = reduceMotion ? 1 : 0;
        blocks.push(b);
        return b;
      },
      // let a random block (not the dragged one) fade out
      fadeOutOne: function () {
        var alive = blocks.filter(function (b) { return !b.dying && b !== drag.block; });
        if (!alive.length) return;
        var b = alive[Math.floor(Math.random() * alive.length)];
        if (reduceMotion) blocks.splice(blocks.indexOf(b), 1); else b.dying = true;
      },
      size: function () { return blocks.filter(function (b) { return !b.dying; }).length; },
      targetSize: function () {
        return Math.max(opts.min, Math.min(opts.max, Math.round(width * height / opts.area)));
      }
    };
  }

  /* ======================================================================
     1. Header banner
     ====================================================================== */

  var banner = null;
  var bannerCanvas = document.querySelector(".featured-jumbotron-4diac .fbn-canvas");
  if (bannerCanvas && bannerCanvas.getContext) {
    var header = bannerCanvas.parentElement;
    banner = createNetwork(bannerCanvas, header, {
      area: 14000, min: 12, max: 64, linkDist: 230, sides: true,
      content: "a, button, input, select, textarea, label, h1, h2, p, " +
        ".product-tile, .featured-story-jumbotron, .custom-jumbotron-end-lead-text"
    });
    banner.resize();
    header.classList.add("fbn-active");

    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        banner.setVisible(entries[0].isIntersecting);
      }).observe(header);
    }
    banner.start();
  }

  /* ======================================================================
     2. Easter egg: "F" key screensaver
     ====================================================================== */

  var LOGO = "/4diac/img/4diac_Logo_2024_white.svg";   // blue parts in white
  var saver = null;            // { el, net, viaApi }
  var KEY = "f";

  // Preload the logo once the page is idle, so it is ready when F is pressed
  var logoImage = new Image();
  window.addEventListener("load", function () { logoImage.src = LOGO; });


  /* ---- The 4diac wizard (pixel art) -----------------------------------
     An original pixel art wizard in the 4diac colours with glasses and a
     long white beard: pointy hat with stars, robe with belt, staff with a
     glowing orb. He only acts when the visitor clicks an empty spot: he
     fires a magic bolt there and a new function block materialises at that
     spot. If the network grows beyond 1.5 x its normal size, a random block
     quietly fades out. */
  var WIZARD = [
    "............H...........",
    "...........HH...........",
    "...........HhH..........",
    "..........HHhH......LL..",
    "..........HSHHH....LSSL.",
    ".........HHHHhH....LSSL.",
    ".........HHHSHHH....LL..",
    "........HHHHHHhHH...W...",
    "......OOOOOOOOOOOO..W...",
    ".....HHHHHHHHHHHHHH.W...",
    "......KbbbKKbbbKK...W...",
    "......KGGGKKGGGK....W...",
    "......GgggGGgggG....W...",
    "......KGGGKKGGGK....W...",
    "......KKKKKkKKKK....W...",
    "......BKKKKKKKKB....W...",
    "......BBBkkkkBBB....W...",
    "......BBBBBBBBBB....W...",
    "......BBBBBBBBBB....W...",
    ".....RBBBBBBBBBBR...W...",
    "....RRRBBBBBBBBRRRKKW...",
    "....RRRBBBBBBbBRRRKKW...",
    "....RRRRBBBBBBRR....W...",
    "....OOOOBBBBbBOO....W...",
    "....RRRRRBBBBRRR....W...",
    "...RRRRRRBBbBRRRR...W...",
    "...RRRRRRRBBRRRRR...W...",
    "..RRRRRRRRbRRRRRRR..W...",
    "..RRRRRRRrRRRRRRRR..W...",
    "..rRRRRRRrRRRRRRRr..W...",
    "..DDDD........DDDD..W..."
  ];
  var WIZARD_COLORS = {
    H: "#5a78aa", h: "#99a6c3", S: "#ff950e", O: "#ff950e",
    K: "#f1c27d", k: "#d9a066", G: "#1a1a1a", g: "#c4cfe3",
    B: "#f4f4f4", b: "#c9cdd6", R: "#334e87", r: "#1f3566",
    W: "#8a5a2b", L: "#ffb85a", D: "#1a1a1a"
  };
  var ORB = { col: 20.5, row: 4.5 };        // staff tip in sprite cells

  // Renders the sprite once into a small canvas (1 px per cell)
  function wizardSprite() {
    var c = document.createElement("canvas");
    c.width = 24; c.height = WIZARD.length;
    var g = c.getContext("2d");
    WIZARD.forEach(function (row, y) {
      for (var x = 0; x < row.length; x++) {
        var col = WIZARD_COLORS[row[x]];
        if (col) { g.fillStyle = col; g.fillRect(x, y, 1, 1); }
      }
    });
    return c;
  }

  function createWizard(getNet) {
    var sprite = wizardSprite();
    var bolts = [], sparks = [];
    var cast = 0, tip = { x: 0, y: 0 };

    function place(w, h) {
      var px = Math.max(3, Math.round(h / 160));         // size of one pixel
      return { px: px, x: 32, y: h - WIZARD.length * px - 28 };
    }

    function burst(x, y) {
      var colors = ["#ff950e", "#ffb85a", "#c4cfe3", "#ffffff"];
      for (var i = 0; i < 18; i++) {
        var a = rand(0, Math.PI * 2), v = rand(1.5, 5);
        sparks.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
          life: rand(30, 55), max: 55, size: rand(3, 6), color: colors[i % colors.length] });
      }
    }

    // A new block at (x, y); keep the network below 1.5 x its normal size
    function create(x, y) {
      var net = getNet();
      if (!net) return;
      net.spawnAt(x, y);
      if (net.size() > Math.round(net.targetSize() * 1.5)) net.fadeOutOne();
    }

    // Click on an empty spot: fire a bolt there (or create at once with
    // reduced motion)
    function shootAt(x, y) {
      if (reduceMotion) {
        create(x, y);
        var net = getNet();
        if (net) net.redraw();
        return;
      }
      bolts.push({ x: tip.x, y: tip.y, tx: x, ty: y, trail: [] });
      cast = 14;
    }

    function update(dt) {
      if (cast > 0) cast -= dt;
      bolts = bolts.filter(function (bolt) {
        var dx = bolt.tx - bolt.x, dy = bolt.ty - bolt.y, d = Math.sqrt(dx * dx + dy * dy);
        var v = 11 * dt;
        bolt.trail.push({ x: bolt.x, y: bolt.y, life: 14 });
        if (d <= v) {
          burst(bolt.tx, bolt.ty);
          create(bolt.tx, bolt.ty);
          return false;
        }
        bolt.x += dx / d * v; bolt.y += dy / d * v;
        return true;
      });
      sparks = sparks.filter(function (p) {
        p.x += p.vx * dt; p.y += p.vy * dt;
        var slow = Math.pow(0.94, dt);           // frame-rate independent
        p.vx *= slow; p.vy = p.vy * slow + 0.05 * dt;
        p.life -= dt;
        return p.life > 0;
      });
    }

    function draw(ctx, w, h, dt) {
      var pos = place(w, h), px = pos.px;
      var lift = cast > 0 ? px : 0;                       // raise the staff
      tip = { x: pos.x + ORB.col * px, y: pos.y + ORB.row * px - lift };
      if (!reduceMotion) update(dt);

      // Sparkle trails and bolts
      bolts.forEach(function (bolt) {
        bolt.trail = bolt.trail.filter(function (t) {
          t.life -= dt;
          ctx.fillStyle = "rgba(255, 184, 90," + Math.max(0, t.life / 14) * 0.7 + ")";
          ctx.fillRect(t.x - 2, t.y - 2, 4, 4);
          return t.life > 0;
        });
        ctx.save();
        ctx.shadowColor = "#ff950e";
        ctx.shadowBlur = 18;
        ctx.fillStyle = "#fff6ec";
        ctx.fillRect(bolt.x - 4, bolt.y - 4, 8, 8);
        ctx.restore();
      });
      sparks.forEach(function (p) {
        ctx.globalAlpha = Math.max(0, p.life / p.max);
        ctx.fillStyle = p.color;
        ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
      });
      ctx.globalAlpha = 1;

      // Glow of the orb, stronger while casting
      ctx.save();
      var glow = ctx.createRadialGradient(tip.x, tip.y, 0, tip.x, tip.y, px * (cast > 0 ? 7 : 4));
      glow.addColorStop(0, "rgba(255, 149, 14, 0.75)");
      glow.addColorStop(1, "rgba(255, 149, 14, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(tip.x - px * 8, tip.y - px * 8, px * 16, px * 16);
      ctx.restore();

      // The wizard, crisp pixels
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.shadowColor = "rgba(0, 26, 63, 0.8)";
      ctx.shadowBlur = 20;
      ctx.drawImage(sprite, pos.x, pos.y - lift, 24 * px, WIZARD.length * px);
      ctx.restore();
    }

    return { draw: draw, shootAt: shootAt };
  }

  function buildSaver() {
    var el = document.createElement("div");
    el.className = "fbn-screensaver";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Eclipse 4diac screensaver");
    el.innerHTML =
      '<canvas class="fbn-screensaver-canvas" aria-hidden="true"></canvas>' +
      '<p class="fbn-screensaver-hint">Esc or F to exit</p>';
    document.body.appendChild(el);

    // Logo and tagline, gliding across the screen and bouncing off the edges
    if (!logoImage.src) logoImage.src = LOGO;     // not preloaded yet
    var logo = logoImage;
    var L = { x: 0, y: 0, vx: 0.55, vy: 0.38, w: 0, h: 0, placed: false };

    var wizard = createWizard(function () { return net; });

    function overlay(ctx, w, h, dt) {
      wizard.draw(ctx, w, h, dt);
      if (!logo.complete || !logo.naturalWidth) return;
      L.w = Math.min(420, w * 0.32);
      L.h = L.w * logo.naturalHeight / logo.naturalWidth;
      var boxH = L.h + 46;                    // logo plus tagline
      if (!L.placed) {
        L.x = (w - L.w) / 2; L.y = (h - boxH) / 2; L.placed = true;
      }
      if (!reduceMotion) {
        L.x += L.vx * dt; L.y += L.vy * dt;
        if (L.x < 24) { L.x = 24; L.vx = Math.abs(L.vx); }
        if (L.x > w - L.w - 24) { L.x = w - L.w - 24; L.vx = -Math.abs(L.vx); }
        if (L.y < 24) { L.y = 24; L.vy = Math.abs(L.vy); }
        if (L.y > h - boxH - 24) { L.y = h - boxH - 24; L.vy = -Math.abs(L.vy); }
      }
      ctx.save();
      ctx.shadowColor = "rgba(0, 26, 63, 0.9)";
      ctx.shadowBlur = 30;
      ctx.drawImage(logo, L.x, L.y, L.w, L.h);
      // Tagline: "design once use everywhere" in the 4diac colours
      ctx.shadowBlur = 16;
      ctx.font = "600 " + Math.round(L.w / 14) + "px Inter, sans-serif";
      ctx.textBaseline = "top";
      var parts = [["design ", "#ff950e"], ["once ", "#ffffff"], ["use ", "#ff950e"], ["everywhere", "#ffffff"]];
      var total = parts.reduce(function (s, p) { return s + ctx.measureText(p[0]).width; }, 0);
      var tx = L.x + (L.w - total) / 2, ty = L.y + L.h + 14;
      parts.forEach(function (p) {
        ctx.fillStyle = p[1];
        ctx.fillText(p[0], tx, ty);
        tx += ctx.measureText(p[0]).width;
      });
      ctx.restore();
    }

    var net = createNetwork(el.querySelector("canvas"), el, {
      area: 24000, min: 24, max: 90, linkDist: 210, sides: false, scale: 1.25,
      overlay: overlay
    });

    // Click (mouse or pen) on an empty spot: the wizard creates a block there.
    // A press on a block is a drag (handled by the network).
    el.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || e.pointerType === "touch") return;
      var rect = el.getBoundingClientRect();
      var x = e.clientX - rect.left, y = e.clientY - rect.top;
      if (net.blockAt(x, y)) return;
      wizard.shootAt(x, y);
    });

    // Show the exit hint and the cursor on mouse movement, hide them again
    var idle = 0;
    el.addEventListener("pointermove", function () {
      el.classList.add("is-awake");
      window.clearTimeout(idle);
      idle = window.setTimeout(function () { el.classList.remove("is-awake"); }, 2500);
    });

    return { el: el, net: net };
  }

  function openSaver(useApi) {
    if (saver) return;
    saver = buildSaver();
    saver.viaApi = false;
    document.documentElement.classList.add("fbn-screensaver-open");
    saver.net.resize();
    saver.net.start();
    if (banner) banner.setVisible(false);
    saver.el.classList.add("is-awake");
    window.setTimeout(function () { if (saver) saver.el.classList.remove("is-awake"); }, 3000);

    if (useApi && saver.el.requestFullscreen) {
      saver.el.requestFullscreen().then(function () {
        if (saver) { saver.viaApi = true; saver.net.resize(); }
      }).catch(function () { /* stays as a full window overlay */ });
    }
  }

  function closeSaver() {
    if (!saver) return;
    var s = saver;
    saver = null;
    s.net.stop();
    if (document.fullscreenElement === s.el && document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
    s.el.remove();
    document.documentElement.classList.remove("fbn-screensaver-open");
    if (banner) {
      var rect = bannerCanvas.parentElement.getBoundingClientRect();
      banner.setVisible(rect.bottom > 0 && rect.top < window.innerHeight);
    }
  }

  // Not while typing: form fields, editable content
  function typing(e) {
    var t = e.target;
    return t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName));
  }

  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && saver) {
      closeSaver();
      return;
    }
    if (e.key.toLowerCase() !== KEY || e.ctrlKey || e.metaKey || e.altKey ||
        e.repeat || typing(e)) return;
    e.preventDefault();
    if (saver) closeSaver(); else openSaver(true);
  });

  // Leaving full screen (Esc, browser UI) closes the screensaver
  document.addEventListener("fullscreenchange", function () {
    if (saver && saver.viaApi && !document.fullscreenElement) closeSaver();
  });

  var resizeTimer = 0;
  window.addEventListener("resize", function () {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(function () {
      if (banner) banner.resize();
      if (saver) saver.net.resize();
    }, 150);
  });

  document.addEventListener("visibilitychange", function () {
    var net = saver ? saver.net : banner;
    if (!net) return;
    if (document.hidden) net.stop(); else net.start();
  });
})();
