// ─────────────────────────────────────────────
//  스캔 화면의 여울 연출
//  대기  : 네모 칸 바깥 오른쪽 위에서 둥둥 → 시간이 지나면 왼쪽 아래로 이동해 둥둥
//          → 더 오래 기다리면 스캔 버튼 위에서 드리블하듯 통통 두 번 (첫 '통!'에 onNudge 호출)
//  스캔  : 유물(네모 칸) 주위를 한 바퀴 돌고 네모 칸 안쪽 위에 멈춤
//          찾았으면 → 그 자리에서 빛이 퍼짐
//          못 찾았으면 → 깜박 → 불이 꺼지며 축 늘어짐 → 잠깐 꺼짐 → 지지직 켜지며 다시 떠오름
// ─────────────────────────────────────────────

// 시간 설정 (초)
const MOVE_TO_LOWER = 7;     // 대기 시작 후 이 시간이 지나면 왼쪽 아래로 이동
const NUDGE_AFTER = 15;      // 대기 시작 후 이 시간이 지나면 스캔 버튼 위에서 통통
const LOOP_TIME = 1.25;      // 스캔할 때 한 바퀴 도는 시간
const TILT = -22 * Math.PI / 180;   // 스캔 궤도 기울기
// 드리블하듯 통통: 버튼 위에서 같은 높이로 두 번 튀기
const DRIBBLE_H = 30;        // 튀는 높이(px) – 꼭대기에서 버튼 윗면까지
const DRIBBLE_T = 0.44;      // 한 번 튀는 데 걸리는 시간(초) – 꼭대기 → 버튼 → 꼭대기
const DRIBBLES = 2;          // 튀는 횟수

const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const easeOut = (k) => 1 - Math.pow(1 - k, 3);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

export class YeoulScan {
  constructor(canvas, frameEl, { onNudge, onBounce, onMiss } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.frameEl = frameEl;
    this.onNudge = onNudge || (() => {});
    this.onBounce = onBounce || (() => {});
    this.onMiss = onMiss || (() => {});   // 못 찾았을 때 여울이 축 늘어지기 시작하는 순간
    this.pos = null;        // 계산된 목표 위치
    this.shown = null;      // 실제로 그려지는 위치 (목표를 부드럽게 따라감 → 끊김 없음)
    this.light = 1;
    this.scale = 1;
    this.burst = 0;
    this.orbitAlpha = 0;
    this._tick = this._tick.bind(this);
  }

  start() {
    if (this.raf) return;
    this._last = performance.now();
    this.idle();
    this.raf = requestAnimationFrame(this._tick);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = null;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  // ── 대기 ──
  idle() {
    this.mode = 'idle';
    this.idleSince = performance.now();
    this.phase = null;
    this._hits = -1;
  }

  // ── 화면의 한 점으로 날아가 앉기 (힌트 말풍선 옆) ──
  perch(x, y) {
    this.mode = 'perch';
    this._perch = { from: { ...(this.shown || { x, y }) }, to: { x, y }, t0: performance.now() };
  }

  // ── 스캔 시작 ──
  scan() {
    // 이전 스캔이 아직 안 끝났으면 정리
    if (this._scan?.done) { const d = this._scan.done; this._scan.done = null; d(); }
    this.mode = 'scan';
    const g = this._geo(), from = this.shown || g.upper;
    const a0 = Math.atan2((from.y - g.cy) / g.ry, (from.x - g.cx) / g.rx);
    // 궤도 위치는 스캔 시작 순간에 고정 (도중에 화면 높이가 바뀌어도 원이 따라 움직이지 않게)
    const geo = { cx: g.cx, cy: g.cy, rx: g.rx, ry: g.ry };
    this._scan = { a0, geo, t0: performance.now(), from: { ...from }, result: null, done: null };
  }

  // ── 스캔 결과 전달. 착지 / 꺼졌다 켜지기 연출이 끝나면 resolve ──
  // result: true(찾음) / false(못 찾음) / 'hint'(다른 유물 – 그 자리에 멈추고 힌트로 이어짐)
  finish(result) {
    return new Promise((resolve) => {
      const s = this._scan;
      if (!s || this.mode !== 'scan') return resolve();
      s.result = result === 'hint' ? 'hint' : result ? 'found' : 'miss';
      s.done = resolve;
      // 안전장치: 애니메이션이 어떤 이유로 멈춰도 몇 초 뒤엔 반드시 다음으로
      setTimeout(() => {
        if (s.done) {
          const d = s.done; s.done = null;
          if (s.result === 'miss') { this.light = 1; this.idle(); }
          d();
        }
      }, 5000);
    });
  }

  // ── 기하 정보: 대기 위치는 네모 칸과 안내 카드·버튼을 피해서 ──
  _geo() {
    const w = innerWidth, h = innerHeight;
    let r = this.frameEl.getBoundingClientRect();
    // 안전장치: 네모 칸 크기를 제대로 못 읽으면(디자인 파일이 덜 받아졌을 때 등) 화면 가운데 240px 칸으로 가정
    if (!(r.width > 120 && r.height > 120 && r.width < w * 1.2)) {
      const s = Math.min(240, w * 0.62), cx = w / 2, cy = h * 0.48;
      r = { left: cx - s / 2, right: cx + s / 2, top: cy - s / 2, bottom: cy + s / 2, width: s, height: s };
    }
    const card = document.getElementById('scanGuide')?.getBoundingClientRect();
    const btn = document.getElementById('btnScan')?.getBoundingClientRect();
    const upperY = Math.max(r.top - 60, 70);   // 안내 카드에 가려져도 괜찮음
    const lowerY = Math.min(r.bottom + 42, (btn ? btn.top : h) - 34);
    return {
      r, w, h, btn,
      cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      rx: Math.max(r.width * 0.78, w * 0.46), ry: r.height * 0.38,
      upper: { x: Math.min(r.right + 24, w - 26), y: upperY },   // 네모 칸 오른쪽 위 바깥
      lower: { x: Math.max(r.left - 20, 26), y: lowerY },         // 네모 칸 왼쪽 아래 바깥
    };
  }

  _orbit(a, g) {
    const x = Math.cos(a) * g.rx, y = Math.sin(a) * g.ry;
    return {
      x: g.cx + x * Math.cos(TILT) - y * Math.sin(TILT),
      y: g.cy + x * Math.sin(TILT) + y * Math.cos(TILT),
      z: Math.sin(a),
    };
  }

  // 그림판 크기는 브라우저가 알려주는 창 크기(innerWidth)가 아니라 '실제로 보이는 크기'로 맞춤
  //  (삼성 인터넷 등에서 주소창이 들어가고 나올 때 둘이 어긋나면 그림이 작아지며 왼쪽 위로 쏠렸음)
  //  위치는 화면 기준 좌표(getBoundingClientRect)를 그대로 쓰도록 그림판 위치만큼 보정
  _resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const cr = this.canvas.getBoundingClientRect();
    const w = Math.max(1, cr.width), h = Math.max(1, cr.height);
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) { this.canvas.width = bw; this.canvas.height = bh; }
    const sx = bw / w, sy = bh / h;
    this.ctx.setTransform(sx, 0, 0, sy, -cr.left * sx, -cr.top * sy);
    this.view = { left: cr.left, top: cr.top, w, h };
  }

  // 시간 기준점들을 한꺼번에 뒤로 미룸 (일시정지 효과)
  _shiftTime(ms) {
    this._last += ms;
    if (this.idleSince) this.idleSince += ms;
    if (this.phaseT0) this.phaseT0 += ms;
    if (this._scan) { this._scan.t0 += ms; if (this._scan.endT0) this._scan.endT0 += ms; }
    if (this._perch) this._perch.t0 += ms;
    if (this.history) this.history.forEach(h => { h.t += ms; });
  }

  // 대기 중 한 장면에서 다른 장면으로: 시작 위치를 기억해 곡선으로 이동
  _phase(name, now) {
    if (this.phase === name) return;
    this.phase = name;
    this.phaseT0 = now;
    this.phaseFrom = { ...(this.shown || { x: 0, y: 0 }) };
  }

  _tick(now) {
    this.raf = requestAnimationFrame(this._tick);
    // 화면이 잠깐 멈췄다 풀리면(렉, 다른 앱 갔다 오기) 그동안을 '일시정지'로 처리 → 위치가 툭 튀지 않음
    const gap = now - this._last;
    if (gap > 200) this._shiftTime(gap - 16);
    const dt = Math.min(0.05, (now - this._last) / 1000);
    this._last = now;
    this._resize();
    const g = this._geo(), ctx = this.ctx, vw = this.view;
    ctx.clearRect(vw.left - 2, vw.top - 2, vw.w + 4, vw.h + 4);
    if (!this.shown) this.shown = { ...g.upper };

    let x, y, scale = 1, follow = 14;   // follow: 따라가는 빠르기 (클수록 즉각)
    this.squash = { sx: 1, sy: 1 };
    const bob = { x: Math.sin(now / 1400) * 4, y: Math.sin(now / 900) * 6 };

    // ───── 대기 ─────
    if (this.mode === 'idle') {
      const t = (now - this.idleSince) / 1000;
      const name = t < MOVE_TO_LOWER ? 'upper' : t < NUDGE_AFTER ? 'lower' : 'nudge';
      this._phase(name, now);
      const pt = (now - this.phaseT0) / 1000;

      if (name === 'nudge' && g.btn) {
        // 스캔 버튼 위로 날아가서 공처럼 통통
        const ground = { x: g.btn.left + g.btn.width / 2, y: g.btn.top - 6 };   // 버튼 윗면에 닿는 위치
        const apex = { x: ground.x, y: ground.y - DRIBBLE_H };
        const fly = 0.85;
        const total = fly + DRIBBLE_T * DRIBBLES + 0.5;
        let hit = -1, sx = 1, sy = 1;
        x = apex.x;
        if (pt < fly) {
          // 버튼 위 꼭대기 위치로 날아오기
          const k = ease(pt / fly);
          x = lerp(this.phaseFrom.x, apex.x, k);
          y = lerp(this.phaseFrom.y, apex.y, k) - Math.sin(k * Math.PI) * 20;
        } else if (pt < fly + DRIBBLE_T * DRIBBLES) {
          // 중력 곡선: 꼭대기에서 천천히 → 떨어질수록 빨라짐 → 버튼에 닿고 → 다시 느려지며 꼭대기로
          const tt = pt - fly, n = Math.floor(tt / DRIBBLE_T), u = (tt % DRIBBLE_T) / DRIBBLE_T;
          const v = 2 * u - 1;                     // -1(꼭대기) → 0(버튼) → 1(꼭대기)
          y = ground.y - DRIBBLE_H * v * v;
          hit = u >= 0.5 ? n : n - 1;
          // 늘어남·찌그러짐: 빠를수록 세로로 길쭉, 닿는 순간 옆으로 납작
          const speed = 1 - Math.abs(v);           // 버튼 가까울수록 1
          sy = 1 + 0.22 * speed; sx = 1 - 0.12 * speed;
          const c = Math.abs(u - 0.5);
          if (c < 0.06) { const q = 1 - c / 0.06; sx = 1 + 0.35 * q; sy = 1 - 0.32 * q; }
        } else {
          // 마지막엔 꼭대기에서 살짝 떠올랐다가 돌아감
          const k = easeOut(clamp01((pt - fly - DRIBBLE_T * DRIBBLES) / 0.5));
          y = apex.y - 8 * k;
        }
        this.squash = { sx, sy };
        if (hit > this._hits && hit < DRIBBLES) {
          this._hits = hit;
          this.onBounce(hit);
          if (hit === 0) this.onNudge();        // 첫 번째 '통!'에 안내 문구
        }
        follow = 60;
        if (pt > total) { this.idleSince = now; this.phase = null; this._hits = -1; }
      } else {
        const spot = g[name] || g.upper;
        const dur = name === 'lower' ? 2.4 : 1.4;
        const k = ease(clamp01(pt / dur));
        const arc = Math.sin(k * Math.PI) * 30;
        x = lerp(this.phaseFrom.x, spot.x, k) + arc * 0.3 + bob.x * k;
        y = lerp(this.phaseFrom.y, spot.y, k) - arc + bob.y * k;
      }
      this.orbitAlpha = Math.max(0, this.orbitAlpha - dt * 2);
      this.light += (1 - this.light) * Math.min(1, dt * 6);
    }

    // ───── 힌트 말풍선 옆에 앉기 ─────
    if (this.mode === 'perch') {
      const pr = this._perch, k = ease(clamp01((now - pr.t0) / 450));
      const arc = Math.sin(k * Math.PI) * 18;
      // 테두리 위에 딱 머물도록 둥둥 움직임은 아주 작게, 빛도 조금 작게 (글자를 가리지 않게)
      x = lerp(pr.from.x, pr.to.x, k) + bob.x * 0.08 * k;
      y = lerp(pr.from.y, pr.to.y, k) - arc + bob.y * 0.08 * k;
      scale = 0.8;
      follow = 30;
      this.orbitAlpha = Math.max(0, this.orbitAlpha - dt * 2);
    }

    // ───── 스캔 ─────
    if (this.mode === 'scan') {
      const s = this._scan, t = (now - s.t0) / 1000;
      // 일정한 속도로 돌다가, 결과가 나오면 정해진 자리까지 감속하며 도착
      //  찾음·못 찾음 모두 궤도 위쪽(네모 칸 안쪽 위)에 멈춤
      const w = Math.PI * 2 / LOOP_TIME;
      if (s.result && s.A1 === undefined) {
        const A1 = s.a0 + w * t;
        let end = Math.PI * 1.5;
        const minEnd = Math.max(A1 + 0.8, s.a0 + Math.PI * 2 * 0.9);   // 적어도 한 바퀴
        while (end < minEnd) end += Math.PI * 2;
        s.A1 = A1; s.t1 = t; s.endA = end; s.dur = 2 * (end - A1) / w;
      }
      let angle, arrived = false;
      if (s.A1 === undefined) angle = s.a0 + w * t;
      else {
        const k = clamp01((t - s.t1) / s.dur);
        angle = s.A1 + (s.endA - s.A1) * (1 - (1 - k) * (1 - k));
        arrived = k >= 1;
      }
      this.trailAngle = angle;
      this.orbitAlpha += ((arrived ? 0 : 0.9) - this.orbitAlpha) * Math.min(1, dt * 5);
      const p = this._orbit(angle, { ...g, ...s.geo });
      const join = ease(clamp01(t / 0.3));
      x = lerp(s.from.x, p.x, join);
      y = lerp(s.from.y, p.y, join);
      scale = 0.75 + 0.25 * (p.z + 1) / 2;
      follow = 30;

      if (arrived) {
        if (!s.endT0) s.endT0 = now;
        const et = (now - s.endT0) / 1000;
        if (s.result === 'found' || s.result === 'hint') {
          // 그 자리에 멈춰 (찾았으면 빛이 퍼지고) 천천히 둥둥으로 이어짐
          const k = ease(clamp01(et / 0.6));
          x = p.x + bob.x * k;
          y = p.y + bob.y * k;
          scale = lerp(scale, 1.15, ease(clamp01(et / 0.3)));
          if (s.result === 'found' && !s.burstDone) { s.burstDone = true; this.burst = 1; }
          if (s.done) { const d = s.done; s.done = null; d(); }
        } else {
          // 깜박 → 꺼지며 축 늘어짐 → 잠깐 꺼짐 → 지지직 켜지며 다시 떠오름
          const sag = 34;
          x = p.x; y = p.y; follow = 40;
          if (et >= 0.5 && !s.missFired) { s.missFired = true; this.onMiss(); }   // 축 늘어질 때 안내 문구
          if (et < 0.5) {
            this.light = Math.sin(et * Math.PI * 12) > 0 ? 1 : 0.2;
          } else if (et < 1.0) {
            const k = easeOut((et - 0.5) / 0.5);
            this.light = 1 - k;
            y = p.y + sag * k * k;              // 힘이 빠지듯 아래로 처짐
            x = p.x - 4 * k;
            scale = 1 - 0.3 * k;
          } else if (et < 1.6) {
            this.light = 0;
            y = p.y + sag + Math.sin((et - 1.0) * 6) * 1.5;   // 꺼진 채 살짝 흔들
            x = p.x - 4;
            scale = 0.7;
          } else if (et < 2.0) {
            const k = (et - 1.6) / 0.4;
            this.light = [1, 0.1, 1, 0.3, 1][Math.min(4, Math.floor(k * 5))];   // 지지직
            y = p.y + sag * (1 - easeOut(k));
            x = p.x - 4 * (1 - k);
            scale = 0.7 + 0.3 * easeOut(k);
          } else {
            this.light = 1;
            const d = s.done; s.done = null;
            this.idle();
            d && d();
          }
        }
      }
    }

    // 실제 위치는 목표를 부드럽게 따라감 (장면이 바뀔 때 툭 끊기지 않게)
    if (x !== undefined) {
      this.pos = { x, y };
      const k = 1 - Math.exp(-follow * dt);
      this.shown.x += (x - this.shown.x) * k;
      this.shown.y += (y - this.shown.y) * k;
    }
    this.scale += (scale - this.scale) * (1 - Math.exp(-20 * dt));
    const P = this.shown;
    // 꼬리: 여울이 '실제로' 지나간 자리를 기록 (스캔 중에만) → 여울과 항상 붙어 있음
    this.history = this.history || [];
    if (this.mode === 'scan' && this.orbitAlpha > 0.05) this.history.push({ x: P.x, y: P.y, t: now });
    while (this.history.length && now - this.history[0].t > 380) this.history.shift();

    // 여울이 지나간 자리만 잠깐 남는 궤적 (꼬리로 갈수록 가늘고 흐려짐)
    const H = this.history;
    if (H.length > 1) {
      ctx.lineCap = 'round';
      const fade = Math.max(this.orbitAlpha, 0.0);
      for (let i = 1; i < H.length; i++) {
        const f = 1 - (now - H[i].t) / 380;       // 최근일수록 1
        if (f <= 0) continue;
        ctx.strokeStyle = `rgba(255,${130 + 70 * f | 0},${60 + 90 * f | 0},${0.9 * f * f * Math.max(fade, f * 0.6)})`;
        ctx.lineWidth = 0.6 + 2.6 * f;
        ctx.beginPath(); ctx.moveTo(H[i - 1].x, H[i - 1].y); ctx.lineTo(H[i].x, H[i].y); ctx.stroke();
      }
    }

    // 여울
    const L = this.light;
    // 찌그러짐·늘어남도 부드럽게 (아주 빠르게 따라감)
    this.sx = (this.sx ?? 1) + (this.squash.sx - (this.sx ?? 1)) * (1 - Math.exp(-40 * dt));
    this.sy = (this.sy ?? 1) + (this.squash.sy - (this.sy ?? 1)) * (1 - Math.exp(-40 * dt));
    ctx.save();
    ctx.translate(P.x, P.y);
    ctx.scale(this.sx, this.sy);
    ctx.translate(-P.x, -P.y);
    if (L > 0.02) {
      const R = 28 * this.scale * (1 + Math.sin(now / 420) * 0.1);
      const glow = ctx.createRadialGradient(P.x, P.y, 0, P.x, P.y, R);
      glow.addColorStop(0, `rgba(255,255,255,${L})`);
      glow.addColorStop(0.16, `rgba(255,236,218,${0.95 * L})`);
      glow.addColorStop(0.34, `rgba(255,141,80,${0.55 * L})`);
      glow.addColorStop(1, 'rgba(240,102,0,0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(P.x, P.y, R, 0, Math.PI * 2); ctx.fill();
    }
    if (L < 0.6) {
      // 꺼졌을 때 보이는 어두운 몸체
      ctx.fillStyle = `rgba(150,120,100,${0.55 * (1 - L)})`;
      ctx.beginPath(); ctx.arc(P.x, P.y, 4.5 * this.scale, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    // 찾았다! 빛 퍼짐
    if (this.burst > 0) {
      const k = 1 - this.burst;
      ctx.strokeStyle = `rgba(255,180,120,${this.burst * 0.9})`;
      ctx.lineWidth = 3 * this.burst;
      ctx.beginPath(); ctx.arc(P.x, P.y, 10 + k * 80, 0, Math.PI * 2); ctx.stroke();
      this.burst = Math.max(0, this.burst - dt * 1.8);
    }
  }
}
