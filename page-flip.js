/* =====================================================================
   PageFlip — 从 sketchbook 里抽出来的"翻页"组件（无依赖、无构建）。

   翻动的叶子不是铰链上的一块平板，而是一串嵌套细条（.pf-strip）：
   它们的切线扫过一段弧，于是纸面沿宽度方向真正弯起来，像纸那样弯，
   而不是像门那样转。每条 strip 带正反两面（backface-visibility 负责翻面），
   外加一层随叶子角度变化的 shading 渐变与一道 specular 高光。

   用法：
     const book = new PageFlip(container, {
       pages: ['a.png','b.png', ...],   // 必填，每项=一整张跨页图
       // 可选增强（默认全关）：
       parallax: false,                 // 指针倾斜 + 经 API 缩放
       loupe: false,                    // 放大镜
       intro: false,                    // 开场翻页 riffle
     });
     book.next(); book.prev(); book.goTo(3); book.destroy();

   完整选项见 README.md。
   ===================================================================== */

(function (global) {
  'use strict';

  const SVGNS = 'http://www.w3.org/2000/svg';
  let _uid = 0;

  const DEFAULTS = {
    pages: null,
    aspectRatio: 1760 / 1240,     // 跨页 宽/高
    strips: 18, span: 0.449, beta: 0.60, padding: 0.218,
    startPage: 0, loop: true,
    draggable: true, keyboard: false, arrows: true,
    reducedMotion: 'auto',        // 'auto' | true | false
    parallax: false, loupe: false, intro: false,
    introLand: null, hint: null, captions: null,   // captions: true | string[] | null
    onChange: null, onTurn: null,
  };

  const TILT_X = 4.5, TILT_Y = 7;            // 度——刻意收敛
  const ZOOM_MIN = 0.9, ZOOM_MAX = 1.5;
  const MAG = 2.3;                           // 放大镜倍率

  class PageFlip {
    constructor(container, opts = {}) {
      if (!container) throw new Error('PageFlip: container element is required');
      const o = Object.assign({}, DEFAULTS, opts);
      const raw = o.pages != null ? o.pages : opts.pages;
      if (!Array.isArray(raw) || raw.length === 0)
        throw new Error('PageFlip: options.pages (non-empty array) is required');
      this.opts = o;
      this.pages = raw.map(p => (typeof p === 'string' ? { src: p } : p));
      this.M = this.pages.length;

      // 标题：true → 用 page.title；数组 → 直接用；否则不渲染
      if (o.captions === true) this.captions = this.pages.map(p => p.title || '');
      else if (Array.isArray(o.captions)) this.captions = o.captions;
      else this.captions = null;

      // 弯页几何
      this.N = o.strips; this.SPAN = o.span; this.BETA = o.beta;

      // 减少动效
      this.reduced = o.reducedMotion === 'auto'
        ? matchMedia('(prefers-reduced-motion: reduce)').matches
        : !!o.reducedMotion;

      this.introLand = o.introLand != null ? o.introLand : Math.min(6, Math.max(0, this.M - 1));

      // 状态
      this.idx = ((o.startPage || 0) % this.M + this.M) % this.M;
      this.turn = null; this.drag = null; this.spring = null; this.raf = null;
      this.strips = []; this._lastReported = -1;

      // 视图（视差/缩放）
      this.view = { rx: 0, ry: 0, z: 1, trx: 0, try_: 0, tz: 1 };
      this.viewActive = false; this.parallaxOn = false; this.lastZ = 1;

      // 放大镜状态
      this.loupeOn = false; this._lx = null; this._ly = null;
      this._lgrab = null; this._lTarget = null;

      // 开场翻页状态
      this.introOn = false; this.riffle = null; this.riffleAt = 0;

      this.container = container;
      this._buildDOM();
      this._bindCore();
      if (o.parallax) this.enableParallax(true);
      if (o.loupe) this.enableLoupe(true);

      this.ready = new Promise(res => { this._resolveReady = res; });
      this._boot();
    }

    /* -------------------------------------------------- DOM 构建 */
    _el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }

    _buildDOM() {
      const o = this.opts;
      this._root = this._el('div', 'pf-wrap');
      this._root.style.setProperty('--pf-ar', String(o.aspectRatio));
      this._root.style.setProperty('--pf-pg', (o.padding * 100).toFixed(3) + '%');

      this._stage = this._el('div', 'pf-stage');
      if (o.keyboard) this._stage.tabIndex = 0;

      if (o.arrows) {
        this._arrowL = this._mkArrow('prev');
        this._arrowR = this._mkArrow('next');
      }

      this._3d = this._el('div', 'pf-3d');
      this._tilt = this._el('div', 'pf-tilt');
      for (const k of ['ambient', 'contact', 'hair']) {
        const c = this._el('div', 'pf-cast ' + k); c.setAttribute('aria-hidden', 'true');
        this._tilt.appendChild(c);
      }
      this._book = this._el('div', 'pf-book');
      this._tilt.appendChild(this._book);
      this._3d.appendChild(this._tilt);

      const stageKids = [];
      if (o.arrows) stageKids.push(this._arrowL);
      stageKids.push(this._3d);
      if (o.arrows) stageKids.push(this._arrowR);
      this._stage.append(...stageKids);
      this._root.appendChild(this._stage);

      if (this.captions) { this.capBox = this._el('div', 'pf-captions'); this._root.appendChild(this.capBox); }
      if (o.hint) { this._hint = this._el('p', 'pf-hint'); this._hint.textContent = o.hint; this._root.appendChild(this._hint); }

      this.container.appendChild(this._root);
    }

    _mkArrow(dir) {
      const b = this._el('button', 'pf-arrow ' + dir);
      b.setAttribute('aria-label', dir === 'prev' ? 'previous page' : 'next page');
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('viewBox', '0 0 14 44'); svg.setAttribute('width', '14'); svg.setAttribute('height', '44');
      svg.setAttribute('fill', 'none'); svg.setAttribute('aria-hidden', 'true');
      const poly = document.createElementNS(SVGNS, 'polyline');
      poly.setAttribute('points', dir === 'prev' ? '11,3 3,22 11,41' : '3,3 11,22 3,41');
      poly.setAttribute('stroke', 'currentColor'); poly.setAttribute('stroke-width', '1.1');
      poly.setAttribute('stroke-linecap', 'round'); poly.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(poly); b.appendChild(svg);
      b.addEventListener('click', () => this._step(dir));
      return b;
    }

    _hideHint() { if (this._hint) this._hint.classList.add('gone'); }

    /* -------------------------------------------------- 翻动的叶子 */
    _img(i, side) {
      const im = new Image();
      im.className = 'pf-half-img ' + side;
      im.draggable = false; im.alt = ''; im.src = this.pages[i].src;
      return im;
    }
    _half(pos, i) {
      const d = this._el('div', 'pf-half ' + pos);
      d.appendChild(this._img(i, pos));
      d.appendChild(this._el('div', 'pf-gutter ' + pos));
      return d;
    }
    /* 每次翻页重建一次 strip 链；背景偏移是纯几何，动画期间无需再动 */
    _buildCurl(dir, from, to) {
      this.strips = [];
      const c = this._el('div', 'pf-curl ' + dir);
      c.style.setProperty('--pf-n', this.N);
      c.style.setProperty('--pf-span', this.SPAN);
      let host = c;
      for (let i = 0; i < this.N; i++) {
        const s = this._el('div', 'pf-strip');
        const gut = 'calc(var(--pf-bw) * 0.5)';
        const sw = 'calc(var(--pf-bw) * ' + this.SPAN + ' / ' + this.N + ')';
        const A = 'calc(-1 * (' + gut + ' + ' + i + ' * ' + sw + '))';      // 朝向 from 页 */
        const B = 'calc(' + (i + 1) + ' * ' + sw + ' - ' + gut + ')';       // 朝向 to 页   */
        const f = this._el('div', 'pf-face front'), b = this._el('div', 'pf-face back');
        const dress = (e, url, px) => { e.style.backgroundImage = 'url(' + url + ')'; e.style.backgroundPositionX = px; };
        dress(f, this.pages[from].src, dir === 'next' ? A : B);
        dress(b, this.pages[to].src, dir === 'next' ? B : A);
        f.appendChild(this._el('div', 'pf-sh')); f.appendChild(this._el('div', 'pf-gl'));
        b.appendChild(this._el('div', 'pf-sh')); b.appendChild(this._el('div', 'pf-gl'));
        s.appendChild(f); s.appendChild(b);
        if (i === this.N - 1) s.classList.add('edge');
        host.appendChild(s); host = s;
        this.strips.push(s);
      }
      return c;
    }
    _applyTurn(t) {
      const th = Math.PI * t;                       // 叶子已摆过的角度 */
      const beta = this.BETA * Math.sin(Math.PI * t); // 两端都是平的    */
      const D = 180 / Math.PI;
      const tt = th + beta, td = 2 * beta / this.N;
      this._3d.style.setProperty('--pf-tt', (tt * D).toFixed(2) + 'deg');
      this._3d.style.setProperty('--pf-td', (td * D).toFixed(3) + 'deg');
      this._3d.style.setProperty('--pf-shade', Math.sin(Math.PI * t).toFixed(3));
      this._fadeCaption(t);
      if (this.opts.onTurn) this.opts.onTurn(t, this.turn && this.turn.from, this.turn && this.turn.to, this.turn && this.turn.dir);
      for (let i = 0; i < this.strips.length; i++) {
        const l1 = Math.abs(Math.cos(tt - i * td));        // 该 strip 近边朝向   */
        const l2 = Math.abs(Math.cos(tt - (i + 1) * td));  // …远边朝向          */
        const st = this.strips[i].style;
        st.setProperty('--pf-lit', l1.toFixed(3));
        st.setProperty('--pf-a1', ((1 - l1) * .62).toFixed(3));
        st.setProperty('--pf-a2', ((1 - l2) * .62).toFixed(3));
      }
    }

    /* -------------------------------------------------- 绘制书页 */
    _paint() {
      const book = this._book;
      book.textContent = '';
      if (!this.turn) {
        const f = this._el('div', 'pf-full');
        const im = new Image();
        im.src = this.pages[this.idx].src;
        im.alt = this.pages[this.idx].title || '';
        im.draggable = false;
        f.appendChild(im); book.appendChild(f);
        this._3d.style.setProperty('--pf-shade', '0');
      } else {
        const next = this.turn.dir === 'next';
        book.appendChild(this._half('left', next ? this.turn.from : this.turn.to));
        book.appendChild(this._half('right', next ? this.turn.to : this.turn.from));
        book.appendChild(this._buildCurl(this.turn.dir, this.turn.from, this.turn.to));
        this._applyTurn(this.turn.t);
      }
      if (this.opts.draggable) {
        const a = this._el('button', 'pf-zone prev'), b = this._el('button', 'pf-zone next');
        a.setAttribute('aria-label', 'previous page'); b.setAttribute('aria-label', 'next page');
        book.appendChild(a); book.appendChild(b);
      }
      this._layout();
      this._caption();
      this._syncArrows();
      if (this.loupeOn) { this._syncZoomLayer(); this._placeLoupe(); }
      // 静止在新页时，触发一次 onChange
      if (!this.turn && this.idx !== this._lastReported) {
        this._lastReported = this.idx;
        if (this.opts.onChange) this.opts.onChange(this.idx, this.pages[this.idx]);
      }
    }

    _capText(i) { return this.captions ? (this.captions[i] != null ? this.captions[i] : '') : ''; }
    _caption() {
      if (!this.capBox) return;
      this.capBox.textContent = '';
      this.capOut = this.capIn = null;
      if (this.turn) {
        this.capOut = this._el('p', 'pf-caption live'); this.capOut.textContent = this._capText(this.turn.from); this.capBox.appendChild(this.capOut);
        this.capIn = this._el('p', 'pf-caption live'); this.capIn.textContent = this._capText(this.turn.to); this.capBox.appendChild(this.capIn);
        this._fadeCaption(this.turn.t);
      } else {
        const p = this._el('p', 'pf-caption'); p.textContent = this._capText(this.idx); this.capBox.appendChild(p);
      }
    }
    _fadeCaption(t) {
      if (!this.capOut || !this.capIn) return;
      // 旧标题在新标题到来前就消失，二者不会在拖动中途叠在一起 */
      const out = 1 - Math.max(0, Math.min(1, (t - 0.10) / 0.28));
      const inn = Math.max(0, Math.min(1, (t - 0.56) / 0.30));
      this.capOut.style.opacity = out.toFixed(3);
      this.capIn.style.opacity = inn.toFixed(3);
    }

    _layout() {
      this._3d.style.setProperty('--pf-bw', this._book.clientWidth + 'px');
      if (this.loupeOn) {
        if (this._lx == null) this._restLoupe(); else this._placeLoupe();
      }
    }

    _syncArrows() {
      if (!this.opts.arrows || this.opts.loop) return;
      this._arrowL.disabled = this.idx <= 0;
      this._arrowR.disabled = this.idx >= this.M - 1;
    }

    /* -------------------------------------------------- 动画循环 */
    _kick() { if (this.raf == null) { this._last = performance.now(); this.raf = requestAnimationFrame(this._tick); } }
    _tick = (now) => {
      this.raf = null;
      const dt = Math.min(0.032, (now - this._last) / 1000 || 0.016); this._last = now;
      if (this.spring && this.turn) {
        const s = this.spring;
        if (s.kind === 'tween') {
          s.e += dt;
          const k = Math.min(1, s.e / s.dur);
          this.turn.t = s.from + (s.target - s.from) * k;
          this._applyTurn(this.turn.t);
          if (k >= 1) { this.spring = null; const d = s.done; d && d(); }
        } else {
          const x = this.turn.t - s.target;
          s.v += (-s.k * x - s.c * s.v) * dt;
          this.turn.t += s.v * dt;
          if (Math.abs(this.turn.t - s.target) < 0.002 && Math.abs(s.v) < 0.02) {
            this.turn.t = s.target; this.spring = null;
            this._applyTurn(this.turn.t);
            const d = s.done; d && d();
          } else this._applyTurn(this.turn.t);
        }
      }
      this._viewSpring();
      const lmoved = this._loupeEase();
      // done 回调里可能已经排了下一帧 */
      if ((this.spring || this.viewActive || lmoved) && this.raf === null) this.raf = requestAnimationFrame(this._tick);
    };
    _animateTo(target, onDone, stiff, damp) {
      this.spring = { kind: 'spring', v: 0, target, done: onDone, k: stiff || 150, c: damp || 22 };
      this._kick();
    }
    /* riffle 要固定节拍，而不是弹簧的收敛时间 */
    _tweenTo(target, dur, onDone) {
      this.spring = { kind: 'tween', from: this.turn ? this.turn.t : 0, target, dur, e: 0, done: onDone };
      this._kick();
    }

    /* -------------------------------------------------- 视图：倾斜 + 缩放 */
    _applyView() {
      this._3d.style.setProperty('--pf-rx', this.view.rx.toFixed(2) + 'deg');
      this._3d.style.setProperty('--pf-ry', this.view.ry.toFixed(2) + 'deg');
      this._3d.style.setProperty('--pf-zoom', this.view.z.toFixed(3));
      if (this.view.z !== this.lastZ) { this.lastZ = this.view.z; if (this.loupeOn) this._placeLoupe(); }
    }
    _viewSpring() {
      const e = 0.14; let moved = false;
      for (const [k, t] of [['rx', 'trx'], ['ry', 'try_'], ['z', 'tz']]) {
        const d = this.view[t] - this.view[k];
        if (Math.abs(d) > 0.0006) { this.view[k] += d * e; moved = true; }
        else this.view[k] = this.view[t];
      }
      if (moved) this._applyView();
      this.viewActive = moved;
      return moved;
    }
    _setView(rx, ry, z) {
      this.view.trx = Math.max(-TILT_X, Math.min(TILT_X, rx));
      this.view.try_ = Math.max(-TILT_Y, Math.min(TILT_Y, ry));
      this.view.tz = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
      this.viewActive = true; this._kick();
    }
    // 书朝光标倾斜——不拖动，幅度也不大 */
    _tiltTo(cx, cy) {
      if (this.drag) return;
      const r = this._book.getBoundingClientRect();
      if (!r.width) return;
      const nx = Math.max(-1, Math.min(1, (cx - (r.left + r.width / 2)) / (r.width * 0.62)));
      const ny = Math.max(-1, Math.min(1, (cy - (r.top + r.height / 2)) / (r.height * 0.9)));
      this._setView(-ny * TILT_X, nx * TILT_Y, this.view.tz);
    }

    /* -------------------------------------------------- 翻页控制 */
    _canTurn(dir) {
      if (this.opts.loop) return true;
      return dir === 'next' ? this.idx < this.M - 1 : this.idx > 0;
    }
    _startTurn(dir, t) {
      this.spring = null;
      if (this.turn) { this.idx = this.turn.to; this.turn = null; }     // 先结算在途的翻页
      if (this.loupeOn) this._shoveLoupe(dir);
      const from = this.idx;
      const to = this.opts.loop
        ? (dir === 'next' ? (from + 1) % this.M : (from - 1 + this.M) % this.M)
        : (dir === 'next' ? Math.min(from + 1, this.M - 1) : Math.max(from - 1, 0));
      this.turn = { dir, from, to, t: t || 0 };
      this._paint();
    }
    _commit() {
      if (!this.turn) return;
      if (this.reduced) { this.idx = this.turn.to; this.turn = null; this._paint(); return; }
      this._animateTo(1, () => { this.idx = this.turn.to; this.turn = null; this._paint(); }, 170, 26);
      this._kick();
    }
    _cancel() {
      if (!this.turn) return;
      if (this.reduced) { this.turn = null; this._paint(); return; }
      this._animateTo(0, () => { this.turn = null; this._paint(); }, 150, 24);
      this._kick();
    }
    _step(dir) {
      if (this.introOn) this._endIntro();
      if (this.turn) { this.idx = this.turn.to; this.turn = null; }
      if (!this._canTurn(dir)) return;
      this._startTurn(dir, 0); this._commit();
    }

    /* -------------------------------------------------- 指针（拖拽 / 点击） */
    _onPointerDown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const onBook = e.target.closest('.pf-zone');
      this._stage.setPointerCapture(e.pointerId);
      this._hideHint();
      if (!onBook || this.introOn) return;
      const r = this._book.getBoundingClientRect();
      const dir = (e.clientX - r.left) / r.width > 0.5 ? 'next' : 'prev';
      if (!this._canTurn(dir)) return;
      this._startTurn(dir, 0);
      this.drag = { dir, x0: e.clientX, w: r.width, moved: 0, vel: 0, tPrev: performance.now() };
    };
    _onPointerMove = (e) => {
      if (!this.drag) return;
      const dx = e.clientX - this.drag.x0;
      this.drag.moved = Math.max(this.drag.moved, Math.abs(dx));
      const raw = (this.drag.dir === 'next' ? -dx : dx) / (this.drag.w * 0.62);
      const t = Math.max(0, Math.min(1, raw));
      const now = performance.now();
      this.drag.vel = (t - (this.turn ? this.turn.t : 0)) / Math.max(0.001, (now - this.drag.tPrev) / 1000);
      this.drag.tPrev = now;
      if (this.turn) { this.turn.t = t; this._applyTurn(t); }
    };
    _endDrag = () => {
      if (!this.drag) return;
      const d = this.drag; this.drag = null;
      if (!this.turn) return;
      if (d.moved < 6) { this._commit(); return; }      // 是点击，不是拖动 */
      const go = this.turn.t > 0.42 || d.vel > 1.1;
      if (go) this._commit(); else this._cancel();
    };
    _onKey = (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault(); this._hideHint();
      this._step(e.key === 'ArrowRight' ? 'next' : 'prev');
    };

    _bindCore() {
      this._ro = new ResizeObserver(() => this._layout());
      this._ro.observe(this.container);
      if (this.opts.draggable) {
        this._stage.addEventListener('pointerdown', this._onPointerDown);
        this._stage.addEventListener('pointermove', this._onPointerMove);
        this._stage.addEventListener('pointerup', this._endDrag);
        this._stage.addEventListener('pointercancel', this._endDrag);
        this._stage.addEventListener('dragstart', e => e.preventDefault());
        this._stage.addEventListener('selectstart', e => e.preventDefault());
      }
      if (this.opts.keyboard) this._stage.addEventListener('keydown', this._onKey);
    }

    /* -------------------------------------------------- 视差（可选） */
    _onParallaxMove = (e) => { if (e.pointerType === 'touch') return; this._tiltTo(e.clientX, e.clientY); };
    _onParallaxLeave = () => this._setView(0, 0, this.view.tz);
    _onDblClick = () => this._setView(this.view.trx, this.view.try_, 1);
    enableParallax(on) {
      this.parallaxOn = !!on;
      if (on) {
        this._stage.addEventListener('pointermove', this._onParallaxMove, { passive: true });
        this._stage.addEventListener('pointerleave', this._onParallaxLeave);
        this._stage.addEventListener('dblclick', this._onDblClick);
      } else {
        this._stage.removeEventListener('pointermove', this._onParallaxMove);
        this._stage.removeEventListener('pointerleave', this._onParallaxLeave);
        this._stage.removeEventListener('dblclick', this._onDblClick);
        this._setView(0, 0, 1);
      }
    }
    setZoom(z) { this._setView(this.view.trx, this.view.try_, z); }
    zoomIn() { this.setZoom(this.view.tz * 1.16); }
    zoomOut() { this.setZoom(this.view.tz / 1.16); }
    getZoom() { return this.view.tz; }

    /* -------------------------------------------------- 放大镜（可选） */
    _loupeSize() { return Math.round(Math.max(165, Math.min(262, this._book.clientWidth * 0.235))); }
    _bookBox() { return { x: 0, y: 0, w: this._book.clientWidth, h: this._book.clientHeight }; }
    // 停在桌面右下角，一半压在书外 */
    _restLoupe() { const b = this._bookBox(); this._lx = b.x + b.w * 0.88; this._ly = b.y + b.h * 0.855; this._placeLoupe(); }
    _syncZoomLayer() {
      if (!this._zoomInner) return;
      this._zoomInner.textContent = '';
      for (const c of this._book.children) {
        if (c.classList.contains('pf-zone')) continue;     // 命中区无需复制 */
        this._zoomInner.appendChild(c.cloneNode(true));
      }
    }
    _placeLoupe() {
      if (this._lx == null || !this._loupe) return;
      const B = this._bookBox(), bw = B.w, bh = B.h;
      if (!bw) return;
      const R = this._loupeSize() / 2, bez = R * 2 * 0.058;
      this._loupe.style.setProperty('--pf-lr', R * 2 + 'px');
      this._loupe.style.transform = 'translate3d(' + (this._lx - R).toFixed(1) + 'px,' + (this._ly - R).toFixed(1) + 'px,0)';
      if (this.loupeOn) this._loupe.classList.add('on');

      // 书缩放后，纸边实际落在哪 */
      const z = this.view.z, cx = bw / 2, cy = bh / 2;
      const x0 = cx + (bw * .051 - cx) * z, x1 = cx + (bw * .949 - cx) * z;
      const y0 = cy + (bh * .218 - cy) * z, y1 = cy + (bh * .782 - cy) * z;
      const nx = Math.max(x0, Math.min(this._lx, x1));
      const ny = Math.max(y0, Math.min(this._ly, y1));
      // 玻璃中心在纸内的深度；越界则按距离取负，让放大的拷贝淡出 */
      const inside = (this._lx > x0 && this._lx < x1 && this._ly > y0 && this._ly < y1)
        ? Math.min(this._lx - x0, x1 - this._lx, this._ly - y0, y1 - this._ly)
        : -Math.hypot(this._lx - nx, this._ly - ny);
      const k = Math.max(0, Math.min(1, (inside + R * 0.30) / (R * 0.55)));

      this._zoomWrap.style.opacity = (this.loupeOn ? k : 0).toFixed(3);
      if (k <= 0.002) return;
      const r = (R - bez).toFixed(1);
      const mask = 'radial-gradient(circle ' + r + 'px at ' + this._lx.toFixed(1) + 'px ' + this._ly.toFixed(1) + 'px,#000 calc(100% - 1px),transparent 100%)';
      this._zoomWrap.style.webkitMaskImage = mask;
      this._zoomWrap.style.maskImage = mask;
      // 玻璃下方的页点，以同一点为中心放大，使镜头始终展示 MAG 倍的当前内容 */
      const px = cx + (this._lx - cx) / z, py = cy + (this._ly - cy) / z, s = MAG * z;
      this._zoomInner.style.transform = 'translate(' + (this._lx - px * s).toFixed(1) + 'px,' + (this._ly - py * s).toFixed(1) + 'px) scale(' + s.toFixed(4) + ')';
    }
    // 翻动的叶子扫过时把玻璃推开 */
    _shoveLoupe(dir) {
      if (!this.loupeOn || this._lx == null || this._lgrab) return;
      const b = this._bookBox();
      const nx = (b.w / 2 + (this._lx - b.x - b.w / 2) / this.view.z) / b.w;
      const ny = (b.h / 2 + (this._ly - b.y - b.h / 2) / this.view.z) / b.h;
      if (nx < 0.02 || nx > 0.98 || ny < 0.17 || ny > 0.83) return;     // 已离开书页 */
      this._lTarget = { x: b.x + b.w * (dir === 'next' ? 0.12 : 0.88), y: b.y + b.h * 0.855 };
      this._kick();
    }
    _loupeEase() {
      if (!this._lTarget) return false;
      if (this._lgrab) { this._lTarget = null; return false; }
      const dx = this._lTarget.x - this._lx, dy = this._lTarget.y - this._ly;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) { this._lx = this._lTarget.x; this._ly = this._lTarget.y; this._lTarget = null; this._placeLoupe(); return false; }
      this._lx += dx * 0.17; this._ly += dy * 0.17; this._placeLoupe();
      return true;
    }
    _onLoupeDown = (e) => {
      if (!this.loupeOn || e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();          // 绝不触发翻页 */
      this._lTarget = null;
      this._lgrab = { cx: e.clientX, cy: e.clientY, lx0: this._lx, ly0: this._ly };
      this._loupe.classList.add('held');
      this._loupe.setPointerCapture(e.pointerId);
      this._hideHint();
    };
    _onLoupeMove = (e) => {
      if (!this._lgrab) return;
      const b = this._bookBox(), R = this._loupeSize() / 2;
      // 玻璃不承担书的变换，所以光标 1:1 映射 */
      this._lx = Math.max(b.x - R * 0.7, Math.min(b.x + b.w + R * 0.7, this._lgrab.lx0 + (e.clientX - this._lgrab.cx)));
      this._ly = Math.max(b.y - R * 0.7, Math.min(b.y + b.h + R * 1.0, this._lgrab.ly0 + (e.clientY - this._lgrab.cy)));
      this._placeLoupe();
    };
    _dropLoupe = () => { this._lgrab = null; if (this._loupe) this._loupe.classList.remove('held'); };

    _mountLoupe() {
      if (this._loupe) return;
      this._zoomWrap = this._el('div', 'pf-zoomwrap'); this._zoomWrap.setAttribute('aria-hidden', 'true');
      this._zoomInner = this._el('div', 'pf-zoominner');
      this._zoomWrap.appendChild(this._zoomInner);
      this._loupe = this._el('div', 'pf-loupe');
      this._loupe.innerHTML =
        '<span class="pf-grip"></span><span class="pf-ring"><span class="pf-lens"><span class="pf-mag"></span></span></span>';
      this._3d.appendChild(this._zoomWrap);
      this._3d.appendChild(this._loupe);
      this._loupe.addEventListener('pointerdown', this._onLoupeDown);
      this._loupe.addEventListener('pointermove', this._onLoupeMove);
      this._loupe.addEventListener('pointerup', this._dropLoupe);
      this._loupe.addEventListener('pointercancel', this._dropLoupe);
      this._syncZoomLayer();
      this._restLoupe();
    }
    enableLoupe(on) {
      this.loupeOn = !!on;
      if (on) this._mountLoupe();
      if (this._loupe) this._loupe.classList.toggle('on', this.loupeOn);
      if (on) { this._syncZoomLayer(); if (this._lx == null) this._restLoupe(); else this._placeLoupe(); }
      else if (this._zoomWrap) this._zoomWrap.style.opacity = '0';
    }

    /* -------------------------------------------------- 开场翻页（可选） */
    _injectBlurFilters() {
      if (this._blurSvg) return;
      const uid = 'pf' + (++_uid);
      const id1 = uid + '-mb1', id2 = uid + '-mb2';
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
      svg.setAttribute('style', 'position:absolute'); svg.setAttribute('aria-hidden', 'true');
      svg.innerHTML =
        '<filter id="' + id1 + '"><feGaussianBlur stdDeviation="5 0"/></filter>' +
        '<filter id="' + id2 + '"><feGaussianBlur stdDeviation="14 0"/></filter>';
      this._root.appendChild(svg);
      this._blurSvg = svg;
      this._root.style.setProperty('--pf-mblur-1', 'url(#' + id1 + ')');
      this._root.style.setProperty('--pf-mblur-2', 'url(#' + id2 + ')');
    }
    _riffleStep() {
      const s = this.riffle[this.riffleAt];
      this._root.classList.toggle('b2', s.bell > 0.55);
      this._startTurn('next', 0);
      this._tweenTo(1, s.dur, () => {
        this.idx = this.turn.to; this.turn = null;
        this.riffleAt++;
        if (this.introOn && this.riffleAt < this.riffle.length) { this._paint(); this._riffleStep(); }
        else { this._endIntro(); this._paint(); }
      });
    }
    _startIntro(force) {
      const coarse = matchMedia('(max-width: 640px), (pointer: coarse)').matches;
      if (coarse || this.reduced) { this.idx = this.introLand; this._paint(); return; }   // 直接落到落地页
      this._injectBlurFilters();
      const steps = this.M + this.introLand;
      this.riffle = [];
      for (let r = 0; r < steps; r++) {
        const bell = Math.sin(Math.PI * (r / (steps - 1)));
        this.riffle.push({ bell, dur: 0.26 - 0.19 * bell });
      }
      this.riffleAt = 0; this.introOn = true; this._root.classList.add('intro');
      this._riffleStep();
    }
    _endIntro() { this.introOn = false; this._root.classList.remove('intro', 'b2'); }
    playIntro() { this._startIntro(true); }

    /* -------------------------------------------------- 公共 API */
    next() { this._step('next'); }
    prev() { this._step('prev'); }
    goTo(i) {
      if (i < 0 || i >= this.M) return;
      if (this.introOn) this._endIntro();
      if (this.turn) { this.idx = this.turn.to; this.turn = null; }
      if (i === this.idx) { this._paint(); return; }
      const fwd = (i - this.idx + this.M) % this.M, back = (this.idx - i + this.M) % this.M;
      // 只在"确实允许的相邻一步"时动画，否则瞬切 */
      if (Math.min(fwd, back) === 1 && this._canTurn(fwd === 1 ? 'next' : 'prev')) {
        this._step(fwd === 1 ? 'next' : 'prev'); return;
      }
      this.idx = i; this._paint();
    }
    getIndex() { return this.idx; }
    getPage() { return this.pages[this.idx]; }

    destroy() {
      if (this.raf != null) cancelAnimationFrame(this.raf);
      this.raf = null; this.spring = null; this.turn = null; this.drag = null;
      if (this._ro) this._ro.disconnect();
      if (this._stage) {
        this._stage.removeEventListener('pointerdown', this._onPointerDown);
        this._stage.removeEventListener('pointermove', this._onPointerMove);
        this._stage.removeEventListener('pointerup', this._endDrag);
        this._stage.removeEventListener('pointercancel', this._endDrag);
        this._stage.removeEventListener('keydown', this._onKey);
      }
      this.enableParallax(false);
      if (this._loupe) {
        this._loupe.removeEventListener('pointerdown', this._onLoupeDown);
        this._loupe.removeEventListener('pointermove', this._onLoupeMove);
        this._loupe.removeEventListener('pointerup', this._dropLoupe);
        this._loupe.removeEventListener('pointercancel', this._dropLoupe);
      }
      if (this._root && this._root.parentNode) this._root.parentNode.removeChild(this._root);
    }

    /* -------------------------------------------------- 启动 */
    async _boot() {
      this._paint();
      this._applyView();
      await Promise.all(this.pages.map(p => {
        const im = new Image(); im.src = p.src;
        return im.decode ? im.decode().catch(() => {}) : new Promise(r => { im.onload = im.onerror = r; });
      }));
      if (this.loupeOn) this._restLoupe();
      this._booted = true;
      if (this._resolveReady) this._resolveReady(this);
      if (this.opts.intro) setTimeout(() => this._startIntro(false), 220);
    }
  }

  global.PageFlip = PageFlip;
})(typeof window !== 'undefined' ? window : this);
