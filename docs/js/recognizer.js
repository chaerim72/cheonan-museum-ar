// ─────────────────────────────────────────────
//  유물 인식 (Teachable Machine 이미지 모델)
//  - docs/tm-model/ 폴더에 model.json, metadata.json, weights.bin 이 있으면 실제 인식
//  - 없으면 "데모 모드": 스캔 버튼을 누르면 항상 인식 성공
// ─────────────────────────────────────────────
import { RECOGNITION } from './config.js';

const TFJS = 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@1.3.1/dist/tf.min.js';
const TMIMAGE = 'https://cdn.jsdelivr.net/npm/@teachablemachine/image@0.8.5/dist/teachablemachine-image.min.js';

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('스크립트 로드 실패: ' + src));
    document.head.appendChild(s);
  });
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
    await loadScript(TFJS);
    await loadScript(TMIMAGE);
    this.model = await window.tmImage.load(base + 'model.json', base + 'metadata.json');
    console.info('[recognizer] 클래스:', this.model.getClassLabels());
  }

  /**
   * 카메라 영상 여러 장을 보고 가장 확률이 높은 클래스를 돌려줌
   * @returns {{label: string|null, prob: number}}
   */
  async scan(video, labels) {
    await this.ready;
    if (this.demo) {
      await sleep(1300);
      const label = this.demoLabel && labels.includes(this.demoLabel) ? this.demoLabel : labels[0];
      return { label, prob: 1, scores: { [label]: 1 } };
    }
    const sums = {};
    for (let i = 0; i < RECOGNITION.samples; i++) {
      const preds = await this.model.predict(video);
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
