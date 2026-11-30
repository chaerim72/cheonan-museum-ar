// ─────────────────────────────────────────────
//  스캔 화면의 반디 연출
//  대기  : 네모 칸 바깥 오른쪽 위에서 둥둥 → 시간이 지나면 왼쪽 아래로 이동해 둥둥
//          → 더 오래 기다리면 스캔 버튼 위에서 공처럼 통통 (첫 '통!'에 onNudge 호출)
//  스캔  : 유물(네모 칸) 주위를 한 바퀴 돌고
//          찾았으면 → "찾았다!" 왼쪽 끝에 내려앉으며 빛이 퍼짐
//          못 찾았으면 → 깜박 → 불이 꺼지며 축 늘어짐 → 잠깐 꺼짐 → 지지직 켜지며 다시 떠오름
// ─────────────────────────────────────────────

// 시간 설정 (초)
const MOVE_TO_LOWER = 7;     // 대기 시작 후 이 시간이 지나면 왼쪽 아래로 이동
const NUDGE_AFTER = 15;      // 대기 시작 후 이 시간이 지나면 스캔 버튼 위에서 통통
const LOOP_TIME = 1.25;      // 스캔할 때 한 바퀴 도는 시간
const TILT = -22 * Math.PI / 180;   // 스캔 궤도 기울기
// 통통 튀기: 각 튀김의 높이(px)와 시간(초)
const BOUNCES = [[46, 0.42], [30, 0.34], [16, 0.26], [6, 0.18]];

const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const easeOut = (k) => 1 - Math.pow(1 - k, 3);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

export class BandiScan {
  constructor(canvas, frameEl, { onNudge, onBounce } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.frameEl = frameEl;
    this.onNudge = onNudge || (() => {});
    this.onBounce = onBounce || (() => {});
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

  // ── 스캔 시작 ──
  scan() {
    this.mode = 'scan';
    const g = this._geo(), from = this.shown || g.upper;
    const a0 = Math.atan2((from.y - g.cy) / g.ry, (from.x - g.cx) / g.rx);
    this._scan = { a0, t0: performance.now(), from: { ...from }, result: null, done: null };
  }

  // ── 스캔 결과 전달. 착지 / 꺼졌다 켜지기 연출이 끝나면 resolve ──
  finish(found) {
    return new Promise((resolve) => {
      if (!this._scan) return resolve();
      this._scan.result = found ? 'found' : 'miss';
      this._scan.done = resolve;
    });
  }

  // ── 기하 정보: 대기 위치는 네모 칸과 안내 카드·버튼을 피해서 ──
  _geo() {
    const r = this.frameEl.getBoundingClientRect();
    const card = document.getElementById('scanGuide')?.getBoundingClientRect();
    const btn = document.getElementById('btnScan')?.getBoundingClientRect();
    const w = innerWidth, h = innerHeight;
    const upperY = Math.max(r.top - 34, (card ? card.bottom : 0) + 22);
    const lowerY = Math.min(r.bottom + 42, (btn ? btn.top : h) - 34);
    return {
      r, w, h, btn,
      cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      rx: Math.max(r.width * 0.78, w * 0.46), ry: r.height * 0.38,
      upper: { x: Math.min(r.right + 24, w - 26), y: upperY },   // 네모 칸 오른쪽 위 바깥
      lower: { x: Math.max(r.left - 20, 26), y: lowerY },         // 네모 칸 왼쪽 아래 바깥
      land: { x: r.left + 6, y: r.top + r.height / 2 },   // "찾았다!" 왼쪽 끝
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

  _resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = innerWidth, h = innerHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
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
    const dt = Math.min(0.05, (now - this._last) / 1000);
    this._last = now;
    this._resize();
    const g = this._geo(), ctx = this.ctx;
    ctx.clearRect(0, 0, g.w, g.h);
    if (!this.shown) this.shown = { ...g.upper };

    let x, y, scale = 1, follow = 14;   // follow: 따라가는 빠르기 (클수록 즉각)
    const bob = { x: Math.sin(now / 1400) * 4, y: Math.sin(now / 900) * 6 };

    // ───── 대기 ─────
    if (this.mode === 'idle') {
      const t = (now - this.idleSince) / 1000;
      const name = t < MOVE_TO_LOWER ? 'upper' : t < NUDGE_AFTER ? 'lower' : 'nudge';
      this._phase(name, now);
      const pt = (now - this.phaseT0) / 1000;

      if (name === 'nudge' && g.btn) {
        // 스캔 버튼 위로 날아가서 공처럼 통통
        const ground = { x: g.btn.left + g.btn.width / 2, y: g.btn.top - 12 };
        const fly = 0.9, fall = BOUNCES[0][1] / 2;
        if (pt < fly) {
          const k = ease(pt / fly);
          x = lerp(this.phaseFrom.x, ground.x, k);
          y = lerp(this.phaseFrom.y, ground.y - BOUNCES[0][0], k) - Math.sin(k * Math.PI) * 40;
        } else {
          // 높은 곳에서 떨어져 바닥(버튼)에 닿을 때마다 '통!'
          let tt = pt - fly, hit = -1;
          x = ground.x;
          if (tt < fall) {
            y = ground.y - BOUNCES[0][0] * (1 - Math.pow(tt / fall, 2));
          } else {
            tt -= fall; hit = 0;
            let i = 0;
            while (i < BOUNCES.length && tt > BOUNCES[i][1]) { tt -= BOUNCES[i][1]; i++; hit++; }
            if (i < BOUNCES.length) {
              const [hgt, dur] = BOUNCES[i], k = tt / dur;
              y = ground.y - hgt * 4 * k * (1 - k);     // 포물선
            } else y = ground.y;
          }
          if (hit > this._hits && hit < BOUNCES.length) {
            this._hits = hit;
            this.onBounce(hit);                   // 버튼 눌림
            if (hit === 0) this.onNudge();        // 첫 번째 '통!'에 안내 문구
          }
          // 닿을 때 살짝 납작하게
          scale = 1 - clamp01(1 - (ground.y - y) / 10) * 0.12;
          follow = 40;
          const total = fly + fall + BOUNCES.reduce((s, b) => s + b[1], 0) + 0.6;
          if (pt > total) { this.idleSince = now; this.phase = null; this._hits = -1; }
        }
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

    // ───── 스캔 ─────
    if (this.mode === 'scan') {
      const s = this._scan, t = (now - s.t0) / 1000;
      this.orbitAlpha = Math.min(0.55, this.orbitAlpha + dt * 2);
      // 첫 바퀴는 출발각 → 왼쪽 끝(찾았다! 쪽)까지, 결과가 늦으면 한 바퀴씩 더 돎
      const laps = t / LOOP_TIME;
      let first = Math.PI - s.a0;
      while (first < Math.PI * 2 * 0.95) first += Math.PI * 2;
      if (!s.endLaps && s.result) s.endLaps = Math.max(1, Math.ceil(laps));
      const L = s.endLaps ? Math.min(laps, s.endLaps) : laps;
      const angle = s.a0 + first * Math.min(L, 1) + Math.PI * 2 * Math.max(0, L - 1);
      const p = this._orbit(angle, g);
      const join = ease(clamp01(t / 0.3));
      x = lerp(s.from.x, p.x, join);
      y = lerp(s.from.y, p.y, join);
      scale = 0.75 + 0.25 * (p.z + 1) / 2;
      follow = 30;

      if (s.endLaps && L >= s.endLaps) {
        if (!s.endT0) s.endT0 = now;
        const et = (now - s.endT0) / 1000;
        if (s.result === 'found') {
          // 찾았다! 왼쪽 끝에 내려앉기
          const k = ease(clamp01(et / 0.35));
          x = lerp(p.x, g.land.x, k) + bob.x * 0.3 * k;
          y = lerp(p.y, g.land.y, k) + bob.y * 0.3 * k;
          scale = lerp(scale, 1.15, k);
          if (et > 0.35 && !s.burstDone) { s.burstDone = true; this.burst = 1; }
          if (et > 0.35 && s.done) { const d = s.done; s.done = null; d(); }
        } else {
          // 깜박 → 꺼지며 축 늘어짐 → 잠깐 꺼짐 → 지지직 켜지며 다시 떠오름
          const sag = 34;
          x = p.x; y = p.y; follow = 40;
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

    // 스캔 궤도 선 (스캔 중에만 은은하게)
    if (this.orbitAlpha > 0.01) {
      ctx.lineWidth = 1.3;
      for (let i = 0; i < 72; i++) {
        const p0 = this._orbit((i / 72) * Math.PI * 2, g), p1 = this._orbit(((i + 1) / 72) * Math.PI * 2, g);
        ctx.strokeStyle = `rgba(240,102,0,${this.orbitAlpha * (p0.z > 0 ? 1 : 0.4)})`;
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
      }
    }

    // 반디
    const L = this.light;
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
