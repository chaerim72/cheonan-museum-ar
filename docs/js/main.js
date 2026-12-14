// ─────────────────────────────────────────────
//  화면 흐름: 인트로 → 스캔 → 찾았다! 팝업 → 3D 보기
// ─────────────────────────────────────────────
import { ARTIFACTS, READY_ARTIFACTS, RECOGNITION, INTRO, SECTION_HINT_TIMES } from './config.js';
import { Recognizer } from './recognizer.js';
import { YeoulScan } from './yeoul-scan.js';
import { progress, renderProgress, renderBook, setupProfileEditor, fillCard, setupFlip } from './collection.js';

const $ = (id) => document.getElementById(id);
const VIEW_HINT = document.getElementById('viewToast').innerHTML;
const FRAMED = new URLSearchParams(location.search).has('framed');
const DEBUG = new URLSearchParams(location.search).has('debug');
// 화면 맨 아래 작은 디버그 글씨 (?debug 일 때만)
function showDebug(text) {
  let d = document.getElementById('debugScan');
  if (!d) {
    d = document.createElement('div');
    d.id = 'debugScan';
    d.style.cssText = 'position:fixed;left:8px;right:8px;bottom:calc(env(safe-area-inset-bottom,0px) + 4px);z-index:99;font:600 12px/1.4 monospace;color:#fff;background:rgba(0,0,0,.65);padding:4px 8px;border-radius:6px;pointer-events:none;text-align:center';
    document.body.appendChild(d);
  }
  d.textContent = text;
}
const video = $('camera');
const screens = {
  intro: $('scrIntro'), scan: $('scrScan'), view: $('scrView'),
  progress: $('scrProgress'), book: $('scrBook'), card: $('scrCard'),
};

let recognizer = null;
let viewer = null;
let current = null;        // 인식된 유물
let startedAt = 0;
let scanCount = 0;
let foundSeconds = 0;     // 탐험 시작부터 유물을 찾기까지 걸린 시간

// ── 인트로 문구 채우기 (첫 번째 유물 기준) ──
$('introCaption').textContent = INTRO.caption;
$('introRoom').textContent = INTRO.chip;
$('introHint').textContent = INTRO.hint;

let missToastTimer;
const yeoul = new YeoulScan(document.getElementById('yeoulCanvas'), document.getElementById('frame'), {
  // 오래 기다리면 여울이 스캔 버튼 위에서 통통 – 첫 '통!'에 안내 문구
  onNudge: () => { if (!$('btnScan').disabled) showGuide('nudge'); },
  // 못 찾았을 때 여울이 축 늘어지는 순간에 안내 문구
  onMiss: () => {
    const toast = $('scanToast');
    toast.textContent = '음… 잘 안 보여요. 유물을 네모 칸 안에 가득 담아 주세요.';
    toast.classList.add('show');
    // 글을 다 읽을 정도 시간 뒤에 사라짐
    clearTimeout(missToastTimer);
    missToastTimer = setTimeout(() => toast.classList.remove('show'), 3500);
  },
});

window.__yeoul = yeoul; // 디버그용

function show(name) {
  for (const [k, el] of Object.entries(screens)) el.hidden = k !== name;
  if (name === 'scan') yeoul.start(); else yeoul.stop();
  // 3D는 3D 화면에서만 그림 / 3D 화면에서는 카메라 영상을 멈춰 그래픽 부담을 줄임
  if (name === 'view') { viewer?.resume(); video.pause(); }
  else { viewer?.pause(); stopSectionHints?.(); if (name === 'scan' && video.srcObject) video.play().catch(() => {}); }
  document.body.className = 'mode-' + name;
  const step = { intro: -1, scan: 1, view: 2 }[name];
  [...$('steps').children].forEach((d, i) => d.classList.toggle('on', i === step));
}

// 오류 안내. onRetry를 주면 [다시 시도] [새로고침] 버튼이 함께 나옴
let retryAction = null;
function showError(msg, onRetry) {
  $('errorMsg').innerHTML = msg;
  retryAction = onRetry || null;
  $('errorActions').hidden = !onRetry;
  $('errorBox').hidden = false;
}
$('btnRetry').addEventListener('click', () => { $('errorBox').hidden = true; retryAction?.(); });
// 새로고침: 메모리가 깨끗한 상태로 다시 열고, 보던 유물의 3D 화면으로 바로 돌아옴
$('btnReload').addEventListener('click', () => {
  try { if (current && !screens.view.hidden) sessionStorage.setItem('resumeView', current.id); } catch { /* 저장 불가 시 그냥 새로고침 */ }
  location.reload();
});

// ── 카메라 ──
async function startCamera() {
  if (video.srcObject) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('이 브라우저에서는 카메라를 쓸 수 없어요.<br>Safari 또는 Chrome으로 열어 주세요.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  await video.play().catch(() => {});
}

// ── ① 인트로 → ② 스캔 ──
$('btnStart').addEventListener('click', () => startExplore());

// 탐험 시작 (홈의 '탐험 시작하기', 진행도의 '다음 미션 하기', 도감의 'AR 탐험' 탭)
async function startExplore() {
  $('errorBox').hidden = true;
  try {
    await startCamera();
  } catch (e) {
    // PC 미리보기에서는 카메라가 없어도 그대로 진행
    // PC 미리보기이거나 카메라 장치 자체가 없으면(NotFoundError) 카메라 없이 진행
    if (FRAMED || e.name === 'NotFoundError' || e.name === 'OverconstrainedError') {
      console.warn('[camera] 카메라 없이 진행', e);
    } else {
      const denied = e.name === 'NotAllowedError';
      showError(denied
        ? '카메라 권한이 필요해요.<br>브라우저 설정에서 카메라를 허용한 뒤 다시 시도해 주세요.'
        : (e.message || '카메라를 시작하지 못했어요.'));
      return;
    }
  }
  if (!recognizer) recognizer = new Recognizer();
  // 데모: 아직 못 찾은 첫 유물을 자동으로 골라 둠
  if (DEMO) {
    const next = READY_ARTIFACTS.find(a => !progress.has(a.id));
    const chip = next && document.querySelector(`.demo-chips button[data-label="${next.classLabel}"]`);
    if (chip) chip.click();
  }
  recognizer.demoLabel = demoLabel;
  startedAt = performance.now();
  scanCount = 0;
  resetScanUI();
  show('scan');
  // 3D 모듈은 미리 불러 두기
  loadViewerModule();
}

function resetScanUI() {
  $('frame').classList.remove('scanning', 'found');
  $('btnScan').disabled = false;
  $('scanToast').classList.remove('show');
  showGuide('first');
}

// ── ② 스캔 ──
$('btnScan').addEventListener('click', async () => {
  const btn = $('btnScan'), frame = $('frame'), toast = $('scanToast');
  btn.disabled = true;
  toast.classList.remove('show');
  clearTimeout(missToastTimer);
  hideGuide();
  frame.classList.add('scanning');
  yeoul.scan();                 // 여울이 유물 주위를 한 바퀴
  scanCount++;
  let result;
  try {
    // 안전장치: 인식이 10초 넘게 걸리면 실패로 처리 (무한 로딩 방지)
    result = await Promise.race([
      recognizer.scan(video, READY_ARTIFACTS.map(a => a.classLabel), frame),
      new Promise(res => setTimeout(() => res({ label: null, timeout: true }), 10000)),
    ]);
  } catch (e) {
    console.error(e);
    result = { label: null };
  }

  // ?debug: 클래스별 확률 표시 (인식 기준 조절용)
  if (DEBUG && result.scores) {
    const txt = Object.entries(result.scores).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join(' · ');
    showDebug(`${txt} (기준 ${Math.round(RECOGNITION.threshold * 100)}%)`);
  }

  // 찾은 유물이 '지금 찾을 차례'인지 확인
  let scanned = result.label ? ARTIFACTS.find(a => a.classLabel === result.label) : null;
  const target = currentTarget();
  // 이미 찾은 유물이 1등이어도, 지금 찾을 유물이 네모 안에 같이 보이면(확률 RECOGNITION.second 이상) 그쪽으로 인정
  //  (예: 뒤주를 찍는데 앞에 있는 항아리가 같이 찍힌 경우)
  const guessed = ARTIFACTS.find(a => a.classLabel === (result.label || result.guess));
  if (target && guessed && guessed.id !== target.id && progress.has(guessed.id)
      && (result.scores?.[target.classLabel] || 0) >= RECOGNITION.second) scanned = target;
  const wrong = scanned && target && scanned.id !== target.id;

  // 여울이 한 바퀴를 마치고 착지(찾음) / 멈춤(힌트) / 깜박임(못 찾음)까지 기다림
  await yeoul.finish(wrong ? 'hint' : !!scanned);
  frame.classList.remove('scanning');

  if (wrong) {
    await showHint(scanned, target);
    btn.disabled = false;
  } else if (scanned) {
    current = scanned;
    frame.classList.add('found');
    navigator.vibrate?.(60);
    setTimeout(openFoundPopup, 1300);
  } else {
    btn.disabled = false;   // 안내 문구는 여울이 늘어질 때 이미 나옴 (onMiss)
  }
});

// ── 스캔 순서 · 힌트 ──
// 지금 찾을 차례인 유물 (config의 ARTIFACTS 순서대로, 아직 못 찾은 첫 유물)
function currentTarget() {
  return READY_ARTIFACTS.find(a => !progress.has(a.id)) || null;
}
const hintsUsed = {};   // 유물별로 받은 힌트 수 (찾으면 팝업의 '힌트 N개'에 표시)
const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function showHint(scanned, target) {
  const n = (hintsUsed[target.id] = (hintsUsed[target.id] || 0) + 1);
  const first = progress.has(scanned.id)
    ? '이건 <em>이미 스캔한 유물</em>이야!'
    : '땡! <em>이 유물이 아니야.</em>';   // 다음 유물 이름이 스포일러되지 않도록 이름은 말하지 않음
  const hint = target.hints[Math.min(n, target.hints.length) - 1];   // 1 재료 → 2 생김새 → 3번째부터 정답
  const h1 = $('hint1'), h2 = $('hint2');
  // 여울의 중심이 말풍선 왼쪽 위 둥근 모서리의 테두리(45° 지점) 위에 오도록
  //  (말풍선이 커지는 애니메이션 중이어도 최종 크기 기준으로 계산)
  const perchBy = (el) => {
    const r = el.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
    const left = r.left + r.width / 2 - w / 2, top = r.top + r.height / 2 - h / 2;
    const R = h / 2, k = 1 - Math.SQRT1_2;   // 모서리 반지름, 45° 지점까지 비율
    yeoul.perch(left + R * k, top + R * k);
  };
  h1.innerHTML = first; h2.innerHTML = hint;
  h1.className = 'hint-pill show'; h2.className = 'hint-pill';
  await wait(60); perchBy(h1);
  navigator.vibrate?.([30, 50, 30]);
  await wait(1600);
  h1.classList.add('up');                 // 첫 말풍선은 위로 흐려지고
  h2.classList.add('show');               // 힌트 말풍선이 나타남
  await wait(60); perchBy(h2);
  await wait(3400);
  h1.className = h2.className = 'hint-pill';
  yeoul.idle();
}

// ── 여울 안내 카드 ──
const GUIDE = {
  first: ['여울 안내', '유물을 찾았나요?', '유물을 화면 가운데 두고 스캔하세요.'],
  nudge: ['여울 안내', '스캔해 볼까요?', '유물을 네모 칸에 맞추고 아래 버튼을 눌러 보세요.'],
};
let guideTimer;
function showGuide(kind) {
  const g = $('scanGuide'), [small, strong, span] = GUIDE[kind];
  g.querySelector('small').textContent = small;
  g.querySelector('strong').textContent = strong;
  g.querySelector('span').textContent = span;
  $('scanToast').classList.remove('show');
  g.hidden = false;
  g.classList.add('show');
  clearTimeout(guideTimer);
  guideTimer = setTimeout(hideGuide, 5000);
}
function hideGuide() {
  clearTimeout(guideTimer);
  $('scanGuide').classList.remove('show');
}

// ── ③ 팝업 ──
function openFoundPopup() {
  const sec = Math.round((performance.now() - startedAt) / 1000);
  foundSeconds = sec;
  $('statTime').textContent = sec >= 60 ? `${Math.floor(sec / 60)}분 ${String(sec % 60).padStart(2, '0')}초` : `${sec}초`;
  $('statScan').textContent = String(scanCount).padStart(2, '0') + '회';
  $('statHint').textContent = String(hintsUsed[current.id] || 0).padStart(2, '0') + '개';
  $('popRoom').textContent = current.room;
  $('popName').textContent = current.name;
  $('popText').innerHTML = current.foundText;
  $('popFound').hidden = false;
}

$('btnView').addEventListener('click', () => openViewer());

// 3D 보기 열기 (실패하면 안내 문구 + 다시 시도 / 새로고침)
async function openViewer() {
  $('popFound').hidden = true;
  $('errorBox').hidden = true;
  // 이전 유물과 목표 아이콘이 잠깐 보이지 않도록: 먼저 치우고, 새 유물이 준비될 때까지 3D 화면을 가림
  $('target').hidden = true;
  viewer?.clear();
  document.body.classList.add('model-loading');
  // 인식 프로그램이 쓰던 그래픽 메모리를 비워 3D 화면이 쓸 수 있게
  recognizer?.release();
  show('view');
  document.body.classList.add('model-loading');
  $('loading').hidden = false;
  $('viewToast').innerHTML = VIEW_HINT;
  $('viewToast').classList.add('show');
  try {
    const v = await getViewer();
    // 이전 유물·내부 모드가 남아 보이지 않도록 먼저 비우고 외부 모드로
    v.clear();
    setMode('outer', { silent: true });
    $('target').hidden = true;
    await v.load(current);
    v.reset(true);
    v.setTarget(current.target);
    $('target').hidden = !current.target;
    if (current.target) $('targetImg').src = current.target.icon;
    matchShown = false;
    setMode('outer', { silent: true });
  } catch (e) {
    console.error(e);
    viewerModule = null;   // 다음 시도 때 처음부터 다시 불러오도록
    showError(
      '<strong>3D 유물을 불러오지 못했어요.</strong><br>' +
      '인터넷 연결이 잠시 불안정했을 수 있어요. <b>다시 시도</b>를 눌러 주세요.<br>' +
      '계속 안 되면 <b>새로고침</b>하거나, 1분쯤 뒤에 다시 해 주세요.',
      openViewer,
    );
  }
  $('loading').hidden = true;
  document.body.classList.remove('model-loading');
}

// ── ④ 3D 보기 ──
let viewerModule;
function loadViewerModule() {
  return viewerModule || (viewerModule = import('./viewer.js'));
}
async function getViewer() {
  if (viewer) return viewer;
  const { ArtifactViewer } = await loadViewerModule();
  viewer = new ArtifactViewer($('stage'), {
    // 그래픽 연결이 끊겼다 돌아오면 지금 유물을 다시 불러옴
    onContextRestored() { if (current && !screens.view.hidden) openViewer(); },
    // 끊긴 채 돌아오지 않으면: 3D 화면을 버리고 안내 → 다시 시도하면 새로 만들어서 불러옴
    onContextLost() {
      viewer?.destroy(); viewer = null;
      if (screens.view.hidden) return;
      showError(
        '<strong>3D 화면이 잠시 멈췄어요.</strong><br>' +
        '휴대폰 메모리가 부족하면 생길 수 있어요. <b>다시 시도</b>를 눌러 주세요.<br>' +
        '계속 안 되면 다른 앱을 닫고 <b>새로고침</b>해 주세요.',
        openViewer,
      );
    },
    onMatchChange(matched) {
      document.body.classList.toggle('matched', matched);
      if (matched) stopSectionHints();   // 정답을 찾으면 힌트 그만
      if (matched && !matchShown) {
        matchShown = true;
        navigator.vibrate?.([40, 60, 40]);
        setTimeout(openMatchPopup, 1300);
      }
    },
  });
  // 첫 조작이 시작되면 안내 문구 숨김
  $('stage').addEventListener('pointerdown', () => {
    setTimeout(() => $('viewToast').classList.remove('show'), 2500);
  }, { once: true });
  return viewer;
}

$('btnReset').addEventListener('click', () => viewer?.reset());

// ?debug: 단면 유사도 표시 (정답 기준 조절용)
if (new URLSearchParams(location.search).has('debug')) {
  const d = document.createElement('div');
  d.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99;font:600 12px/1.4 monospace;color:#fff;background:rgba(0,0,0,.6);padding:4px 8px;border-radius:6px;pointer-events:none';
  document.body.appendChild(d);
  setInterval(() => {
    if (!viewer?.target) { d.textContent = ''; return; }
    const goal = viewer.target.similarity ? ` / 기준 ${Math.round(viewer.target.similarity * 100)}%` : (viewer.matched ? ' · 정답' : '');
    d.textContent = `유사도 ${Math.round((viewer.similarity || 0) * 100)}%${goal}`;
  }, 200);
}

// ── ⑤ 단면 찾기 성공 ──
let matchShown = false;
function openMatchPopup() {
  if (!document.body.classList.contains('matched') && !matchShown) return;
  $('matchTitle').innerHTML = current.target.title;
  $('matchText').innerHTML = current.target.text;
  $('popMatch').hidden = false;
}
// 다시 들여다보기: 유물 방향을 처음으로 되돌리고 다시 찾을 수 있게
$('btnMatchAgain').addEventListener('click', () => {
  $('popMatch').hidden = true;
  viewer?.reset();
  matchShown = false;
});

// 확인하기: 기록을 저장하고 미션 진행도로
$('btnMatchOk').addEventListener('click', () => {
  $('popMatch').hidden = true;
  progress.markFound(current.id, foundSeconds);
  renderProgress(current.id);
  show('progress');
});

// ── ⑥ 미션 진행도 ──
$('btnProgressNext').addEventListener('click', () => {
  if (progress.done()) openBook(); else startExplore();
});

// ── ⑦ 도감 ──
function openBook() {
  renderBook(openCard);
  show('book');
}
setupProfileEditor(() => renderBook(openCard));
for (const b of document.querySelectorAll('.tabbar button')) {
  b.addEventListener('click', () => {
    if (b.dataset.tab === 'home') goHome();
    else if (b.dataset.tab === 'scan') startExplore();
  });
}

// ── ⑧ 유물 카드 ──
function openCard(a) {
  fillCard(a);
  show('card');
}
setupFlip();
$('btnCardClose').addEventListener('click', openBook);
$('btnBook').addEventListener('click', () => { $('popFound').hidden = true; openBook(); });

// ── 단면 게임 힌트: 내부 모드에서 오래 걸리면 여울이 단계별로 힌트 ──
//  - 받은 힌트 단계는 유물별로 기억 → 외부를 눌렀다 다시 내부를 눌러도 '다음' 힌트가 나옴
//  - 외부를 누르면 시간만 0초로 돌아감
//  - 3번째까지 다 받은 뒤에는 3번째(거의 정답) 힌트를 다시 보여줌
let sectionTimer = null, sectionStart = 0, sectionHide = null;
const sectionStep = {};   // 유물 id → 지금까지 받은 힌트 수
const hintGap = (k) => SECTION_HINT_TIMES[Math.min(k, SECTION_HINT_TIMES.length - 1)] - (k > 0 ? SECTION_HINT_TIMES[Math.min(k - 1, SECTION_HINT_TIMES.length - 2)] : 0);
function startSectionHints() {
  stopSectionHints();
  if (!current?.sectionHints?.length) return;
  sectionStart = performance.now();
  sectionTimer = setInterval(() => {
    if (screens.view.hidden || !$('popMatch').hidden) return;
    const k = sectionStep[current.id] || 0;
    // 첫 힌트는 SECTION_HINT_TIMES[0]초, 다음 힌트부터는 힌트 사이 간격만큼 (기본 30초씩)
    const need = k === 0 ? SECTION_HINT_TIMES[0] : hintGap(k);
    if ((performance.now() - sectionStart) / 1000 >= need) {
      const text = current.sectionHints[Math.min(k, current.sectionHints.length - 1)];
      sectionStep[current.id] = k + 1;
      sectionStart = performance.now();   // 다음 힌트까지 다시 셈
      showSectionHint(text);
    }
  }, 500);
}
function stopSectionHints() {
  clearInterval(sectionTimer); sectionTimer = null;
  clearTimeout(sectionHide);
  $('viewHint').classList.remove('show');
}
function showSectionHint(html) {
  $('viewToast').classList.remove('show');
  $('viewHintText').innerHTML = html;
  $('viewHint').classList.add('show');
  navigator.vibrate?.([30, 50, 30]);
  clearTimeout(sectionHide);
  sectionHide = setTimeout(() => $('viewHint').classList.remove('show'), 5500);
}

// 외부 / 내부 토글
function setMode(mode, { silent = false } = {}) {
  const seg = $('modeToggle');
  seg.classList.toggle('inner', mode === 'inner');
  for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
  document.body.classList.toggle('inner', mode === 'inner');
  viewer?.setMode(mode);
  // 단면 힌트 타이머: 내부를 누른 순간부터 / 외부를 누르면 초기화
  if (mode === 'inner') startSectionHints(); else stopSectionHints();
  const toast = $('viewToast');
  if (mode === 'inner') {
    toast.innerHTML = '확대하면 <em>더 깊이</em>, 축소하면 얕게 잘려요.<br>왼쪽 위 모양과 같은 단면을 찾아보세요!';
    toast.classList.add('show');
    clearTimeout(setMode.timer);
    setMode.timer = setTimeout(() => toast.classList.remove('show'), 3000);
    navigator.vibrate?.(15);
  } else if (!silent) toast.classList.remove('show');
}
for (const b of $('modeToggle').querySelectorAll('button')) b.addEventListener('click', () => setMode(b.dataset.mode));

// ── 홈 버튼: 처음으로 ──
function goHome() {
  $('popFound').hidden = true;
  $('errorBox').hidden = true;
  $('popMatch').hidden = true;
  show('intro');
}
$('btnHome').addEventListener('click', goHome);

// ── ?demo: 실물 없이 유물을 골라 체험해 볼 수 있는 선택 버튼 ──
const DEMO = new URLSearchParams(location.search).has('demo');
if (DEMO) {
  const pick = document.createElement('div');
  pick.className = 'demo-pick';
  pick.innerHTML = '<small>데모 · 스캔할 유물 선택</small><div class="demo-chips">' +
    ARTIFACTS.map((a, i) => `<button data-label="${a.classLabel}" ${a.ready === false ? 'disabled' : ''} class="${i === 0 ? 'on' : ''}">${a.name}${a.ready === false ? '<i>준비 중</i>' : ''}</button>`).join('') +
    '</div>';
  $('scrScan').appendChild(pick);
  pick.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    pick.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    if (recognizer) recognizer.demoLabel = b.dataset.label;
    demoLabel = b.dataset.label;
  });
}
let demoLabel = READY_ARTIFACTS[0].classLabel;

// ── 첫 화면: 기울어진 입체 링 + 링 위에서 반짝이는 여울 ──
//  링 앞쪽(위쪽 호)은 굵고 진하게, 뒤쪽은 얇고 흐리게 → 입체감
const RING = {
  cx: 0.45, cy: 0.76,      // 링 중심 (화면 너비·높이 비율) – 피그마 시안에 맞춤
  rx: 0.75, ry: 0.12,      // 링 반지름 (rx는 너비 비율, ry는 높이 비율)
  tilt: -40,               // 기울기 (도)
  yeoulAt: -0.264,         // 여울이 앉을 위치 (링 위 각도, π 단위)
};
function drawIntroRing() {
  const cv = $('introRing'), dpr = Math.min(devicePixelRatio || 1, 2);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cx = RING.cx * w, cy = RING.cy * h, rx = RING.rx * w, ry = RING.ry * h, t = RING.tilt * Math.PI / 180;
  const pt = (a) => {
    const x = Math.cos(a) * rx, y = Math.sin(a) * ry;
    return [cx + x * Math.cos(t) - y * Math.sin(t), cy + x * Math.sin(t) + y * Math.cos(t)];
  };
  const N = 160;
  ctx.lineCap = 'round';
  for (let i = 0; i < N; i++) {
    const a0 = (i / N) * Math.PI * 2, a1 = ((i + 1) / N) * Math.PI * 2;
    const front = (1 - Math.sin((a0 + a1) / 2)) / 2;      // 위쪽 호(sin<0)가 앞쪽 → 1
    const [x0, y0] = pt(a0), [x1, y1] = pt(a1);
    ctx.strokeStyle = `rgba(240,102,0,${0.55 + 0.45 * front})`;
    ctx.lineWidth = 0.7 + 1.1 * front * front;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  }
  const [bx, by] = pt(RING.yeoulAt * Math.PI);
  const y = $('introYeoul');
  y.style.left = bx + 'px'; y.style.top = by + 'px';
}
addEventListener('resize', drawIntroRing);

// ?collect: 인식 모델 학습용 사진 수집 모드
if (new URLSearchParams(location.search).has('collect')) {
  import('./collect.js').then(m => m.startCollect());
} else {
  show('intro');
  requestAnimationFrame(drawIntroRing);
  // [새로고침]으로 다시 열었으면 보던 유물의 3D 화면으로 바로
  let resume = null;
  try { resume = sessionStorage.getItem('resumeView'); sessionStorage.removeItem('resumeView'); } catch { /* 무시 */ }
  const a = resume && ARTIFACTS.find(x => x.id === resume);
  if (a) { current = a; openViewer(); }
}

// ── ?debug: 화면 아래에 오류·그래픽 연결 끊김 기록 (버그 원인 확인용) ──
if (DEBUG) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:4px;right:4px;top:calc(env(safe-area-inset-top,0px) + 4px);z-index:98;max-height:30vh;overflow:auto;font:11px/1.35 monospace;color:#0f0;background:rgba(0,0,0,.75);padding:4px 6px;border-radius:6px;pointer-events:none;white-space:pre-wrap';
  document.body.appendChild(box);
  const log = (t) => { const d = new Date(); box.textContent = `${d.toTimeString().slice(0, 8)} ${t}\n` + box.textContent.slice(0, 3000); };
  addEventListener('error', (e) => log('오류: ' + (e.message || e.target?.src || e.target?.href || '?')), true);
  addEventListener('unhandledrejection', (e) => log('오류(비동기): ' + (e.reason?.message || e.reason)));
  const origWarn = console.warn, origErr = console.error;
  console.warn = (...a) => { log('경고: ' + a.map(String).join(' ').slice(0, 200)); origWarn(...a); };
  console.error = (...a) => { log('에러: ' + a.map(x => x?.message || String(x)).join(' ').slice(0, 200)); origErr(...a); };
  document.addEventListener('webglcontextlost', () => log('★ 3D 그래픽 연결 끊김'), true);
  document.addEventListener('webglcontextrestored', () => log('★ 3D 그래픽 연결 복구'), true);
  log('디버그 기록 시작 · ' + navigator.userAgent.slice(0, 80));
}
