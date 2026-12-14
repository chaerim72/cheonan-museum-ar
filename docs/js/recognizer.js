// ─────────────────────────────────────────────
//  유물 인식 (Teachable Machine 이미지 모델)
//  - docs/tm-model/ 폴더에 model.json, metadata.json, weights.bin 이 있으면 실제 인식
//  - 없으면 "데모 모드": 스캔 버튼을 누르면 항상 인식 성공
// ─────────────────────────────────────────────
import { RECOGNITION } from './config.js';

// 인식 라이브러리도 저장소 안(vendor)에 포함 – 외부 서버가 느려도 영향 없음
const TFJS = 'vendor/tf/tf.min.js';
const TMIMAGE = 'vendor/tm/teachablemachine-image.min.js';

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('스크립트 로드 실패: ' + src));
    document.head.appendChild(s);
  });
}

/**
 * 화면의 스캔 네모(frameEl) 안에 보이는 부분만 카메라 영상에서 잘라 224×224 캔버스로
 *  - 카메라는 화면을 꽉 채우게(object-fit: cover) 보이므로, 그 배율을 거꾸로 계산해서 자름
 *  - 사진 수집 모드(?collect)도 같은 함수로 잘라야 학습 사진과 인식 화면이 똑같아짐
 */
const cropCanvas = document.createElement('canvas');
cropCanvas.width = cropCanvas.height = 224;
export function cropToFrame(video, frameEl, out = cropCanvas) {
  const vw = video.videoWidth, vh = video.videoHeight;
  const box = video.getBoundingClientRect(), r = frameEl?.getBoundingClientRect();
  let sx, sy, size;
  if (vw && vh && r && r.width > 0 && box.width > 0) {
    const scale = Math.max(box.width / vw, box.height / vh);        // 화면 1px = 영상 1/scale px
    const ox = box.left + (box.width - vw * scale) / 2, oy = box.top + (box.height - vh * scale) / 2;
    size = Math.min(Math.max(r.width, r.height) / scale, vw, vh);
    sx = (r.left + r.width / 2 - ox) / scale - size / 2;
    sy = (r.top + r.height / 2 - oy) / scale - size / 2;
    sx = Math.max(0, Math.min(vw - size, sx));
    sy = Math.max(0, Math.min(vh - size, sy));
  } else {                                                         // 네모를 못 찾으면 예전처럼 가운데 정사각형
    size = Math.min(vw, vh); sx = (vw - size) / 2; sy = (vh - size) / 2;
  }
  out.getContext('2d').drawImage(video, sx, sy, size, size, 0, 0, out.width, out.height);
  return out;
}

export class Recognizer {
  constructor() {
    this.model = null;
    this.demo = false;
    this.ready = this._init();
  }

  async _init() {
    const base = RECOGNITION.modelUrl;
    const forceDemo = new URLSearchParams(location.search).has('demo');
    let exists = false;
    if (!forceDemo) {
      try { exists = (await fetch(base + 'model.json', { method: 'HEAD', cache: 'no-store' })).ok; } catch { exists = false; }
    }
    if (!exists) {
      this.demo = true;
      console.info('[recognizer] 인식 모델이 없어 데모 모드로 동작합니다.');
      return;
    }
    if (!window.tf) await loadScript(TFJS);
    if (!window.tmImage) await loadScript(TMIMAGE);
    this.model = await window.tmImage.load(base + 'model.json', base + 'metadata.json');
    console.info('[recognizer] 클래스:', this.model.getClassLabels());
  }

  /**
   * 인식 프로그램이 쓰던 그래픽 메모리 비우기
   *  유물을 찾고 3D 화면으로 넘어가기 전에 호출 → 3D 화면이 쓸 메모리 확보 (특히 삼성 휴대폰)
   *  다음 스캔 때 모델을 다시 불러옴 (약 1초)
   */
  release() {
    if (this.demo || !this.model || !window.tf) return;
    try {
      // 모델 무게값·계산용 텍스처를 모두 지움 (그래픽 연결 자체는 다시 쓰도록 남겨 둠)
      this.model.model?.dispose?.();
      tf.disposeVariables();
      tf.engine().reset();
    } catch (e) { console.warn('[recognizer] 메모리 정리 중 오류', e); }
    this.model = null;
    this.ready = null;
    console.info('[recognizer] 그래픽 메모리를 비웠어요.');
  }

  /**
   * 카메라 영상 여러 장을 보고 가장 확률이 높은 클래스를 돌려줌
   * @returns {{label: string|null, prob: number}}
   */
  async scan(video, labels, frameEl) {
    if (!this.ready) this.ready = this._init();   // release() 뒤라면 다시 불러오기
    await this.ready;
    if (this.demo) {
      await sleep(1300);
      const label = this.demoLabel && labels.includes(this.demoLabel) ? this.demoLabel : labels[0];
      return { label, prob: 1, scores: { [label]: 1 } };
    }
    const sums = {};
    for (let i = 0; i < RECOGNITION.samples; i++) {
      const preds = await this.model.predict(cropToFrame(video, frameEl));
      for (const p of preds) sums[p.className] = (sums[p.className] || 0) + p.probability;
      await sleep(RECOGNITION.sampleInterval);
    }
    let best = null, bestP = 0;
    const scores = {};
    for (const [name, total] of Object.entries(sums)) {
      const avg = total / RECOGNITION.samples;
      scores[name] = avg;
      if (avg > bestP) { best = name; bestP = avg; }
    }
    await sleep(300); // 스캔 연출이 너무 짧지 않게
    if (labels.includes(best) && bestP >= RECOGNITION.threshold) return { label: best, prob: bestP, scores };
    return { label: null, prob: bestP, guess: best, scores };
  }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
