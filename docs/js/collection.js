// ─────────────────────────────────────────────
//  미션 진행도 · 도감(마이페이지) · 유물 카드
//  - 찾은 유물 기록과 이름·메일은 이 휴대폰 브라우저에 저장 (localStorage)
//  - 주소 끝에 ?reset 을 붙이면 기록을 지우고 처음부터 (전시 준비용)
// ─────────────────────────────────────────────
import { READY_ARTIFACTS, DATA_VERSION } from './config.js';

// 기록 이름에 버전을 붙임 → config.js의 DATA_VERSION을 바꾸면 모두 새 기록으로 시작
const KEY = 'cheonan-ar-progress-v' + DATA_VERSION;
const PROFILE_KEY = 'cheonan-ar-profile-v' + DATA_VERSION;
// 예전 버전 기록은 지워서 정리
try {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (/^cheonan-ar-(progress|profile)-v/.test(k) && k !== KEY && k !== PROFILE_KEY) localStorage.removeItem(k);
  }
} catch { /* 저장소를 못 쓰는 브라우저면 무시 */ }
const $ = (id) => document.getElementById(id);

// ── 저장소 (저장이 막힌 브라우저에서도 화면은 동작하도록 try/catch) ──
let memory = {};          // 저장이 안 될 때 대신 쓰는 임시 기록
function read(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch { return memory[key] ?? fallback; }
}
function write(key, value) {
  memory[key] = value;
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 사파리 개인정보 보호 모드 등 */ }
}

export const progress = {
  all() { return read(KEY, {}); },
  has(id) { return !!this.all()[id]; },
  count() { return READY_ARTIFACTS.filter(a => this.has(a.id)).length; },
  done() { return this.count() === READY_ARTIFACTS.length; },
  // 처음 찾았을 때만 기록 (다시 찾아도 첫 기록 유지)
  markFound(id, seconds) {
    const all = this.all();
    if (!all[id]) { all[id] = { date: Date.now(), seconds, unseen: true }; write(KEY, all); }
  },
  markSeen() {
    const all = this.all();
    for (const v of Object.values(all)) v.unseen = false;
    write(KEY, all);
  },
  reset() { write(KEY, {}); },
};

export const profile = {
  get() { return read(PROFILE_KEY, { name: '', mail: '' }); },
  set(p) { write(PROFILE_KEY, p); },
};

if (new URLSearchParams(location.search).has('reset')) { progress.reset(); profile.set({ name: '', mail: '' }); }

// ── ⑥ 미션 진행도 ──
export function renderProgress(justFoundId) {
  const left = READY_ARTIFACTS.length - progress.count();
  $('progressTitle').innerHTML = left > 0
    ? `미션 완수까지<br><em>${left}개</em> 남았어요!`
    : `모든 미션을<br><em>완수</em>했어요!`;
  $('progressList').innerHTML = READY_ARTIFACTS.map(a => {
    const found = progress.has(a.id);
    const label = found ? (a.id === justFoundId ? '방금 찾았어요!' : '발견 완료') : (left === 1 ? '마지막 유물' : '아직 못 찾은 유물');
    return `<div class="mission ${found ? 'found' : ''} ${a.id === justFoundId ? 'just' : ''}">
      <div class="mission-thumb">${found ? `<img src="${a.photo}" alt="" ${a.id === 'galgibi' ? 'class="tall"' : ''}>` : '<svg class="lock-ico" viewBox="26 25 74 80" aria-hidden="true"><use href="#icoArtifact" width="126" height="126"/></svg>'}</div>
      <div><small>${label}</small><strong>${a.room.replace('·', '')}</strong></div>
    </div>`;
  }).join('');
  $('btnProgressNext').textContent = left > 0 ? '다음 미션 하기' : '도감 보기';
}

// ── ⑦ 도감 ──
export function renderBook(onOpen) {
  const p = profile.get();
  $('profileName').textContent = p.name || '이름을 입력해 주세요';
  $('profileName').classList.toggle('empty', !p.name);
  $('profileMail').textContent = p.mail || '메일을 입력해 주세요';
  $('profileBadge').hidden = !Object.values(progress.all()).some(v => v.unseen);
  $('bookGrid').innerHTML = READY_ARTIFACTS.map(a => progress.has(a.id)
    ? `<button class="book-item" data-id="${a.id}"><img src="${a.photo}" alt=""><span>「${a.name}」</span></button>`
    : `<div class="book-item locked"><svg class="lock-ico" viewBox="26 25 74 80" aria-hidden="true"><use href="#icoArtifact" width="126" height="126"/></svg><span>아직 못 찾았어요</span></div>`).join('');
  $('bookGrid').querySelectorAll('button.book-item').forEach(b =>
    b.addEventListener('click', () => onOpen(READY_ARTIFACTS.find(a => a.id === b.dataset.id))));
  progress.markSeen();
}

// 이름·메일 수정
export function setupProfileEditor(onSaved) {
  $('btnProfileEdit').addEventListener('click', () => {
    const p = profile.get();
    $('inName').value = p.name; $('inMail').value = p.mail;
    $('popProfile').hidden = false;
    setTimeout(() => $('inName').focus(), 50);
  });
  $('btnProfileCancel').addEventListener('click', () => { $('popProfile').hidden = true; });
  $('profileForm').addEventListener('submit', (e) => {
    e.preventDefault();
    profile.set({ name: $('inName').value.trim(), mail: $('inMail').value.trim() });
    $('popProfile').hidden = true;
    onSaved();
  });
}

// ── ⑧ 유물 카드: 오른쪽 → 왼쪽으로 밀면 손가락을 따라 뒤집힘 ──
export function fillCard(a) {
  const rec = progress.all()[a.id] || {};
  const d = new Date(rec.date || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  $('cardDate').textContent = `${d.getFullYear()} . ${pad(d.getMonth() + 1)} . ${pad(d.getDate())}`;
  const s = rec.seconds || 0;
  $('cardTime').textContent = s >= 60 ? `${pad(Math.floor(s / 60))}분` : `${s}초`;
  $('cardRoom').textContent = a.room;
  const full = a.fullName || a.name;
  $('cardName').textContent = `「${full}」`;
  $('cardName').classList.toggle('long', full.length > 9);
  $('cardDesc').innerHTML = a.description || '';
  $('cardPhoto').src = a.photo;
  $('cardTarget').src = a.target?.icon || '';
  $('cardTarget').parentElement.hidden = !a.target;
  flip.set(0, false);
  $('flipHint').classList.remove('gone');
}

const flip = {
  angle: 0,          // 180의 짝수배 = 앞면, 홀수배 = 뒷면 (양쪽 방향 모두 가능)
  set(deg, animate) {
    this.angle = deg;
    const el = $('flipInner');
    el.style.transition = animate ? 'transform .45s cubic-bezier(.2,.8,.3,1)' : 'none';
    el.style.transform = `rotateY(${deg}deg)`;
  },
  isBack() { return Math.round(this.angle / 180) % 2 !== 0; },
};

export function setupFlip() {
  const box = $('flip');
  let startX = 0, startAngle = 0, dragging = false, lastX = 0, lastT = 0, v = 0;
  box.addEventListener('pointerdown', (e) => {
    dragging = true; startX = lastX = e.clientX; lastT = performance.now(); v = 0;
    // 각도가 너무 커지지 않도록 앞면=0 / 뒷면=180 으로 맞춰 두고 시작
    flip.set(flip.isBack() ? 180 : 0, false);
    startAngle = flip.angle;
    box.setPointerCapture?.(e.pointerId);
  });
  box.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    // 카드 너비만큼 밀면 반 바퀴(180°) – 왼쪽·오른쪽 어느 방향으로 밀어도 뒤집힘
    const deg = Math.max(startAngle - 180, Math.min(startAngle + 180, startAngle + dx / box.clientWidth * 180));
    flip.set(deg, false);
    const now = performance.now();
    v = (e.clientX - lastX) / Math.max(1, now - lastT); lastX = e.clientX; lastT = now;
  });
  const end = () => {
    if (!dragging) return;
    dragging = false;
    // 반 이상 밀었거나 빠르게 튕기면 그 방향으로 뒤집고, 아니면 제자리로
    const moved = flip.angle - startAngle;
    let target = startAngle;
    if (moved <= -90 || v < -0.4) target = startAngle - 180;
    else if (moved >= 90 || v > 0.4) target = startAngle + 180;
    flip.set(target, true);
    if (flip.isBack()) $('flipHint').classList.add('gone');
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}
