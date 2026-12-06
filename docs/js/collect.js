// ─────────────────────────────────────────────
//  사진 수집 모드 (주소 끝에 ?collect)
//  - 클래스 버튼을 누르고 있는 동안 카메라 영상에서 1초에 약 5장씩 저장
//  - 실제 인식과 똑같이 화면 가운데 정사각형을 224×224로 잘라 저장
//  - [다운로드]를 누르면 클래스별 폴더로 묶인 zip 파일이 저장됨 → Teachable Machine에 업로드
//    (폴더 이름: 유물 id(예: galgibi), 없음 = none)
// ─────────────────────────────────────────────
import { READY_ARTIFACTS as ARTIFACTS } from './config.js';

const JSZIP = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
const SIZE = 224;          // Teachable Machine 이미지 모델 입력 크기
const INTERVAL = 200;      // 사진 간격 (ms) → 1초에 5장

export async function startCollect() {
  document.body.className = 'mode-collect';
  document.querySelectorAll('.screen, .top, .dim').forEach(el => el.hidden = true);

  const classes = [...ARTIFACTS.map(a => a.classLabel), '없음'];
  // zip 안 폴더·파일 이름은 영어로 (Windows에서 한글 이름이 깨지는 경우가 있어서)
  const folder = Object.fromEntries([...ARTIFACTS.map(a => [a.classLabel, a.id]), ['없음', 'none']]);
  const shots = Object.fromEntries(classes.map(c => [c, []]));

  const ui = document.createElement('div');
  ui.className = 'collect';
  ui.innerHTML = `
    <div class="collect-head">
      <strong>사진 수집 모드</strong>
      <span>버튼을 <em>누르고 있는 동안</em> 사진이 찍혀요. 모형을 천천히 돌리고, 거리와 각도도 바꿔 보세요.</span>
    </div>
    <div class="collect-frame"><i></i></div>
    <div class="collect-flash"></div>
    <div class="collect-bottom">
      <div class="collect-btns">
        ${classes.map(c => `<button class="collect-btn" data-cls="${c}"><b>${c}</b><span data-count="${c}">0장</span></button>`).join('')}
      </div>
      <div class="collect-actions">
        <button class="collect-undo" id="collectUndo">마지막 1초 지우기</button>
        <button class="collect-dl" id="collectDl">다운로드 (zip)</button>
      </div>
    </div>`;
  document.body.appendChild(ui);

  // 카메라
  const video = document.getElementById('camera');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    video.srcObject = stream;
    await video.play().catch(() => {});
  } catch (e) {
    ui.querySelector('.collect-head span').textContent = '카메라를 켤 수 없어요: ' + (e.message || e.name);
    return;
  }

  // 가운데 정사각형 잘라서 224×224 JPEG로
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  const grab = () => new Promise((res) => {
    const w = video.videoWidth, h = video.videoHeight, s = Math.min(w, h);
    ctx.drawImage(video, (w - s) / 2, (h - s) / 2, s, s, 0, 0, SIZE, SIZE);
    canvas.toBlob(res, 'image/jpeg', 0.9);
  });

  const flash = ui.querySelector('.collect-flash');
  const update = () => classes.forEach(c => { ui.querySelector(`[data-count="${c}"]`).textContent = shots[c].length + '장'; });
  let timer = null, lastCls = null;

  const start = (cls, btn) => {
    stop();
    lastCls = cls;
    btn.classList.add('on');
    const tick = async () => {
      const blob = await grab();
      if (blob) shots[cls].push(blob);
      flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go');
      update();
    };
    tick();
    timer = setInterval(tick, INTERVAL);
  };
  function stop() {
    clearInterval(timer); timer = null;
    ui.querySelectorAll('.collect-btn.on').forEach(b => b.classList.remove('on'));
  }

  ui.querySelectorAll('.collect-btn').forEach(btn => {
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); btn.setPointerCapture?.(e.pointerId); start(btn.dataset.cls, btn); });
    btn.addEventListener('pointerup', stop);
    btn.addEventListener('pointercancel', stop);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  });

  ui.querySelector('#collectUndo').addEventListener('click', () => {
    if (lastCls) { shots[lastCls].splice(-5); update(); }
  });

  ui.querySelector('#collectDl').addEventListener('click', async () => {
    const total = classes.reduce((n, c) => n + shots[c].length, 0);
    if (!total) return alert('아직 찍은 사진이 없어요.');
    const dl = ui.querySelector('#collectDl');
    dl.disabled = true; dl.textContent = '묶는 중…';
    if (!window.JSZip) await new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = JSZIP; s.onload = res; s.onerror = rej; document.head.appendChild(s);
    });
    const zip = new window.JSZip();
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    for (const c of classes) shots[c].forEach((b, i) => zip.file(`${folder[c]}/${folder[c]}_${stamp}_${String(i + 1).padStart(3, '0')}.jpg`, b));
    const blob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `photos_${stamp}.zip`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    dl.disabled = false; dl.textContent = '다운로드 (zip)';
  });
}
