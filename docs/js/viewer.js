// ─────────────────────────────────────────────
//  3D 유물 뷰어
//  - 한 손가락 드래그: 손가락을 민 방향 그대로 유물이 돌아감 (관성 포함)
//  - 두 손가락 벌리기/오므리기(PC는 마우스 휠): 확대·축소
//  - setMode('outer' | 'inner'): 외부 / 내부(단면) 보기 전환
//  - reset(): 처음 각도·크기로 부드럽게 복귀
// ─────────────────────────────────────────────
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

const lerp = (a, b, t) => a + (b - a) * t;

// 확대·축소 범위 (처음 크기 = 1)
const MAX_ZOOM_OUT = 1.6;   // 이만큼 작아질 수 있음
const MAX_ZOOM_IN = 2.6;    // 이만큼 커질 수 있음
// 손가락 1px당 회전 각도 (라디안)
const ROTATE_SPEED = 0.0085;
// 내부 보기에서 자르는 깊이 (0 = 앞면, 0.5 = 한가운데, 1 = 뒷면)
//  가장 작게 축소했을 때 MIN, 가장 크게 확대했을 때 MAX
const INNER_DEPTH_MIN = 0.08;
const INNER_DEPTH_MAX = 0.85;
// 목표 단면을 맞췄을 때 색
const MATCH_FILL = 0x8a4415;
const MATCH_LINES = [0xb85a18, 0xffa060, 0xffe0c8];
const NORMAL_LINES = [0x7a3000, 0xf06600, 0xffc7a0];
// 자르는 방향 (화면 정면, 수평)
const SLICE_DIR = new THREE.Vector3(0, 0, 1);
// 단면 모양 비교용 격자 크기
const SHAPE_GRID = 40;

export class ArtifactViewer {
  constructor(container, { onMatchChange, onContextRestored, onContextLost } = {}) {
    this.onContextRestored = onContextRestored;
    this.onContextLost = onContextLost;
    this.container = container;
    this.onMatchChange = onMatchChange || (() => {});
    this.target = null;
    this.matched = false;
    this.matchGlow = 0;
    this.mode = 'outer';
    this.cut = 0;                // 0 = 안 자름, 1 = 내부 보기 위치까지 자름 (애니메이션)
    this.zoom = 1;
    this.shownZoom = 1;
    this.velocity = new THREE.Vector2();   // 관성 회전 속도

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));   // 2→1.75: 화질 차이는 거의 없고 그래픽 메모리 절약
    renderer.localClippingEnabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;
    // 다른 앱에 갔다 오는 등으로 그래픽 연결이 끊기면 → 다시 연결되길 기다렸다가 유물을 다시 불러옴
    renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); this.contextLost = true;
      clearTimeout(this._lostTimer);
      // 2초 안에 다시 연결되지 않으면(삼성 휴대폰 등) 화면이 하얗게 멈추지 않도록 알림
      this._lostTimer = setTimeout(() => { if (this.contextLost) this.onContextLost?.(); }, 2000);
    });
    renderer.domElement.addEventListener('webglcontextrestored', () => { this.contextLost = false; clearTimeout(this._lostTimer); this.onContextRestored?.(); });

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.005, 100);

    // 조명: 카메라는 고정이고 유물이 돌아가므로, 조명도 고정 → 돌릴 때 빛이 자연스럽게 바뀜
    this.scene.add(new THREE.HemisphereLight(0xfff1e0, 0x2a2018, 1.1));
    const key = new THREE.DirectionalLight(0xffe2c0, 2.2);
    key.position.set(1.5, 3, 2);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xff9a50, 0.9);
    rim.position.set(-2, 1, -2.5);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(0, 0.3, 1);
    this.scene.add(fill);

    // 단면용 평면 (항상 화면과 나란하게 유물을 자름)
    this.plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);

    this._setupInput(renderer.domElement);

    this._resize = this._resize.bind(this);
    window.addEventListener('resize', this._resize);
    this._resize();

    this._tick = this._tick.bind(this);
    this._last = performance.now();
    this.renderer.setAnimationLoop(this._tick);
    this.paused = false;
    window.__viewer = this; // 디버그용
  }

  // ── 모델 불러오기 ──
  // 실패하면 잠깐 쉬었다가 다시 시도 (최대 3번). 그래도 안 되면 오류를 넘겨서 안내 문구를 띄움
  async load(artifact) {
    const { geometry, material } = await retry(() => loadGeometry(artifact.model, { keepTexture: !!artifact.texture }));
    // 단면 테두리 계산용 가벼운 모델 (있으면)
    const proxy = artifact.proxy ? (await retry(() => loadGeometry(artifact.proxy))).geometry : null;
    this._setGeometry(geometry, artifact, material, proxy);
  }

  _setGeometry(geometry, artifact, texMaterial = null, proxy = null) {
    const geos = proxy ? [geometry, proxy] : [geometry];
    // 방향 보정
    if (artifact.rotation) {
      const [rx, ry, rz] = artifact.rotation.map(THREE.MathUtils.degToRad);
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz));
      geos.forEach(g => g.applyMatrix4(m));
    }
    // 크기 정규화: 가장 긴 변 = 1, 중심 = 원점 (보여주는 모델 기준으로 계산하고, 단면 계산용 모델도 똑같이)
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const s = 1 / Math.max(size.x, size.y, size.z);
    geos.forEach(g => { g.translate(-center.x, -center.y, -center.z); g.scale(s, s, s); });
    if (!geometry.attributes.normal) {
      // 텍스처 모델(뒤주)은 상자 모서리가 뭉개지지 않도록 각진 곳(30° 이상)은 끊어서 음영 계산
      if (texMaterial) geometry = toCreasedNormals(geometry, THREE.MathUtils.degToRad(30));
      else geometry.computeVertexNormals();
    }
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    this.bbox = geometry.boundingBox.clone();
    const sliceGeo = proxy || geometry;
    this.positions = sliceGeo.attributes.position;
    this.index = sliceGeo.index;

    const clip = [this.plane];
    // 겉면: 텍스처가 있는 모델은 원래 재질 그대로, 없는 모델은 돌·토기 질감을 칠해서
    let outer;
    if (texMaterial) {
      outer = texMaterial.clone();
      outer.side = THREE.FrontSide;
      outer.clippingPlanes = clip;
    } else {
      if (artifact.finish) bakeFinish(geometry, artifact.finish, artifact.surfaceColor);
      outer = new THREE.MeshStandardMaterial({
        color: artifact.finish ? 0xffffff : artifact.surfaceColor,
        vertexColors: !!artifact.finish,
        roughness: artifact.finish === 'clay' ? 0.82 : 0.92, metalness: 0.0,
        side: THREE.FrontSide, clippingPlanes: clip,
      });
    }
    // 속면 → 잘렸을 때 틈으로 보이는 부분을 어두운 단색으로 칠함 = 단면처럼 보임
    const inner = new THREE.MeshBasicMaterial({
      color: artifact.sectionColor, side: THREE.BackSide, clippingPlanes: clip,
    });
    this.innerMat = inner;
    this._sectionColor = new THREE.Color(artifact.sectionColor);
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry, outer));
    group.add(new THREE.Mesh(geometry, inner));

    // 단면 테두리 (주황색 빛나는 선) – 반투명 선은 이음매에 점이 생겨서 불투명 3겹으로 빛 번짐 표현
    this.edgeGeo = new LineSegmentsGeometry();
    const glow = new LineSegments2(this.edgeGeo, new LineMaterial({ color: 0x7a3000, linewidth: 13, depthTest: false }));
    const glow2 = new LineSegments2(this.edgeGeo, new LineMaterial({ color: 0xf06600, linewidth: 7, depthTest: false }));
    const core = new LineSegments2(this.edgeGeo, new LineMaterial({ color: 0xffc7a0, linewidth: 2, depthTest: false }));
    this.edgeLines = [glow, glow2, core];
    this.edgeLines.forEach((l, i) => { l.renderOrder = 10 + i; l.visible = false; l.frustumCulled = false; group.add(l); });

    if (this.model) this.scene.remove(this.model);
    this.model = group;
    this.scene.add(group);

    // 카메라는 정면에서 살짝 위에 고정. 화면 높이의 약 75%를 유물이 차지하도록
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    const sz = geometry.boundingBox.getSize(new THREE.Vector3());
    const wide = Math.max(sz.x, sz.z);
    this.homeDist = Math.max(
      (sz.y / 2) / Math.tan(vfov / 2) / 0.75,
      (wide / 2) / Math.tan(hfov / 2) / 0.85,
    ) + wide / 2;
    this.camDir = new THREE.Vector3(0, 0.12, 1).normalize();
    // 확대해도 카메라가 유물 속으로 들어가지 않도록
    this.minDist = geometry.boundingSphere.radius * 1.02;
    this.reset(true);
    this._resizeLines();
  }

  // ── 3D 화면이 안 보일 때는 그리기를 멈춰서 휴대폰 그래픽 부담을 줄임 ──
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.renderer.setAnimationLoop(null);
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    this._last = performance.now();
    this.renderer.setAnimationLoop(this._tick);
  }

  // ── 3D 화면 완전히 없애기 (그래픽 연결이 끊겨 새로 만들어야 할 때) ──
  destroy() {
    try { this.clear(); } catch { /* 이미 끊긴 상태면 무시 */ }
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('resize', this._resize);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ── 지금 보여주는 유물 치우기 (다른 유물을 불러오기 전에) ──
  clear() {
    if (this.model) {
      this.scene.remove(this.model);
      // 메모리 정리: 모양·재질·텍스처(나무 무늬 등)까지 모두 비움 → 여러 번 열어도 휴대폰 메모리가 차지 않음
      this.model.traverse(o => {
        o.geometry?.dispose?.();
        for (const m of [].concat(o.material || [])) {
          for (const v of Object.values(m)) if (v && v.isTexture) v.dispose();
          m.dispose?.();
        }
      });
      this.edgeGeo?.dispose?.();
      this.model = null;
    }
    this.mode = 'outer';
    this.cut = 0;
    this.matched = false;
    this.matchGlow = 0;
    this.target = null;
  }

  // ── 외부 / 내부 보기 ──
  setMode(mode) {
    this.mode = mode;
  }

  // ── 목표 단면 (방향: 도 단위 회전, 깊이: 0~1) ──
  setTarget(target) {
    this.target = target || null;
    this._targetMask = null;
    if (target) this._buildTargetMask();
  }

  // 확대 정도 → 단면 깊이 (축소하면 얕게, 확대하면 깊게)
  _zoomToDepth(z) {
    const zmin = 1 / MAX_ZOOM_OUT, zmax = MAX_ZOOM_IN;
    const t = THREE.MathUtils.clamp(Math.log(z / zmin) / Math.log(zmax / zmin), 0, 1);
    return INNER_DEPTH_MIN + (INNER_DEPTH_MAX - INNER_DEPTH_MIN) * t;
  }

  // ── 초기화 (처음 각도·크기로) ──
  reset(instant = false) {
    this.velocity.set(0, 0);
    if (instant || !this.model) {
      this.zoom = 1;
      this.shownZoom = 1;
      this.camDist = this._zoomToDist(1);
      if (this.model) this.model.quaternion.identity();
      this._placeCamera();
      return;
    }
    const q0 = this.model.quaternion.clone();
    const z0 = this.zoom;
    const t0 = performance.now(), dur = 700;
    this._anim = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      this.model.quaternion.slerpQuaternions(q0, new THREE.Quaternion(), e);
      this.zoom = THREE.MathUtils.lerp(z0, 1, e);
      if (k >= 1) this._anim = null;
    };
  }

  _zoomToDist(z) {
    return Math.max(this.homeDist / z, this.minDist || 0);
  }

  // 지금 돌아간 방향에서 유물 전체가 화면 안(여백 포함)에 들어오는 카메라 거리
  _fitDist() {
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    // 여백 비율 (1에 가까울수록 화면을 꽉 채움)
    //  1보다 크면 화면 밖으로 살짝 걸침 (유물을 더 크게)
    const tanV = Math.tan(vfov / 2) * 1.08, tanH = tanV * this.camera.aspect * 1.16 / 1.08;
    const b = this.bbox, c = new THREE.Vector3(), q = this.model.quaternion;
    // 카메라 기준 축 (살짝 위에서 내려다봄)
    const back = this.camDir.clone(), right = new THREE.Vector3(1, 0, 0), up = new THREE.Vector3().crossVectors(back, right).negate();
    let need = 0;
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyQuaternion(q);
      const z = c.dot(back), x = Math.abs(c.dot(right)), y = Math.abs(c.dot(up));
      need = Math.max(need, z + x / tanH, z + y / tanV);
    }
    return need;
  }

  _placeCamera() {
    this.camera.position.copy(this.camDir).multiplyScalar(this.camDist);
    this.camera.lookAt(0, 0, 0);
  }

  // ── 터치 / 마우스 입력 ──
  _setupInput(el) {
    const pts = new Map();
    let pinchGap = 0, pinchZoom = 1, lastT = 0;
    const clampZoom = (z) => THREE.MathUtils.clamp(z, 1 / MAX_ZOOM_OUT, MAX_ZOOM_IN);
    // 외부·내부 모두 확대·축소. 내부에서는 확대할수록 단면이 깊어짐
    const pinch = (ratio) => { this.zoom = clampZoom(pinchZoom * ratio); };
    const gap = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture?.(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this._anim = null;
      this.velocity.set(0, 0);
      lastT = performance.now();
      if (pts.size === 2) { pinchGap = gap(); pinchZoom = this.zoom; }
    });
    el.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (pts.size === 1) {
        this._rotateBy(dx, dy);
        const now = performance.now(), dt = Math.max(1, now - lastT);
        lastT = now;
        // 손을 뗐을 때 이어서 돌도록 속도 기록 (px/ms)
        this.velocity.lerp(new THREE.Vector2(dx / dt, dy / dt), 0.5);
      } else if (pts.size === 2 && pinchGap > 0) {
        pinch(gap() / pinchGap);
      }
    });
    const up = (e) => {
      pts.delete(e.pointerId);
      // 두 손가락 → 한 손가락이 되면 회전이 튀지 않도록 관성 없음
      if (pts.size > 0) { this.velocity.set(0, 0); pinchGap = 0; }
      if (performance.now() - lastT > 80) this.velocity.set(0, 0); // 멈췄다 뗀 경우
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this._anim = null;
      pinchZoom = this.zoom;
      pinch(Math.exp(-e.deltaY * 0.0012));
    }, { passive: false });
  }

  // 화면에서 민 방향 그대로 회전 (가로로 밀면 세로축, 세로로 밀면 가로축 기준)
  _rotateBy(dx, dy) {
    if (!this.model) return;
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3(1, 0, 0);
    q.setFromAxisAngle(up, dx * ROTATE_SPEED);
    this.model.quaternion.premultiply(q);
    q.setFromAxisAngle(right, dy * ROTATE_SPEED);
    this.model.quaternion.premultiply(q);
  }

  // ── 매 프레임 ──
  _tick(now) {
    const dt = Math.min(50, now - this._last);
    this._last = now;
    if (this.model) {
      if (this._anim) this._anim(now);
      else if (this.velocity.lengthSq() > 1e-6) {
        // 관성: 손을 뗀 뒤 서서히 멈춤
        this._rotateBy(this.velocity.x * dt, this.velocity.y * dt);
        this.velocity.multiplyScalar(Math.pow(0.92, dt / 16.7));
      }
      // 확대·축소는 부드럽게 따라감
      this.shownZoom += (this.zoom - this.shownZoom) * (1 - Math.pow(0.8, dt / 16.7));
      // 내부 모드: 유물 전체가 화면에 들어오는 거리보다 가까이 가지 않음
      //  → 그 뒤로는 손가락을 더 벌려도 크기는 그대로, 단면만 깊어짐
      let want = this._zoomToDist(this.shownZoom);
      this._innerFit = this._innerFit ?? 0;
      this._innerFit += ((this.mode === 'inner' ? 1 : 0) - this._innerFit) * (1 - Math.pow(0.85, dt / 16.7));
      if (this._innerFit > 0.001) want = Math.max(want, lerp(want, this._fitDist(), this._innerFit));
      this.camDist = want;
      this._placeCamera();
      // 외부 ↔ 내부 전환 애니메이션
      const target = this.mode === 'inner' ? 1 : 0;
      this.cut += (target - this.cut) * (1 - Math.pow(0.86, dt / 16.7));
      if (Math.abs(target - this.cut) < 0.002) this.cut = target;
      this._updateSection();
    }
    this.renderer.render(this.scene, this.camera);
  }

  _updateSection() {
    this.model.updateMatrixWorld();
    // 자르는 면은 수평 방향 기준 (카메라가 살짝 위에서 내려다봐도 앞/뒤 단면이 정확히 대칭이 되도록)
    const toCam = SLICE_DIR.clone();
    const dist = this.camera.position.length();

    // 회전된 유물이 카메라 방향으로 얼마나 튀어나와 있는지 (앞면·뒷면 위치)
    let front = -Infinity, back = Infinity;
    const b = this.bbox, c = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
      c.applyMatrix4(this.model.matrixWorld);
      const d = c.dot(toCam);
      front = Math.max(front, d); back = Math.min(back, d);
    }
    const e = this.cut * this.cut * (3 - 2 * this.cut);
    // 카메라가 부드럽게 다가가는 것과 맞추기 위해 실제 거리에서 확대값을 역산
    // (카메라가 유물에 닿을 만큼 가까워져 멈춰도 깊이는 계속 조절되도록 확대값 기준)
    this.depth = this._zoomToDepth(this.shownZoom);
    let s = THREE.MathUtils.lerp(front + 0.01, THREE.MathUtils.lerp(front, back, this.depth), e);
    s = Math.min(s, dist - 0.01);

    // 평면: 카메라 쪽(앞)을 잘라내고 뒤쪽만 남김
    this.plane.setFromNormalAndCoplanarPoint(toCam.clone().negate(), toCam.clone().multiplyScalar(s));

    const active = this.cut > 0.01;
    if (active) this._updateEdges();
    for (const l of this.edgeLines) l.visible = active;
    this._checkTarget(toCam);
  }

  // 목표 단면과 방향·깊이가 비슷하면 "찾았다" 상태
  _checkTarget(toCam) {
    let near = false;
    if (this.target && this.mode === 'inner' && this.cut > 0.95 && !this._anim) {
      if (this.target.compare === 'pose') {
        // 방향 + 깊이로 판정: 유물 기준 '보는 방향'이 목표 방향(또는 대칭 방향)과 가까우면 정답
        //  화면 속 기울기(돌려 보기)는 상관없음
        const cur = SLICE_DIR.clone().applyQuaternion(this.model.quaternion.clone().invert());
        let best = 180;
        for (const yaw of this.target.yaws) {
          const [rx, , rz] = this.target.rotation;
          const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(
            THREE.MathUtils.degToRad(rx), THREE.MathUtils.degToRad(yaw), THREE.MathUtils.degToRad(rz)));
          const want = SLICE_DIR.clone().applyQuaternion(q.invert());
          best = Math.min(best, THREE.MathUtils.radToDeg(cur.angleTo(want)));
        }
        const dd = Math.abs(this.depth - this.target.depth);
        const a = Math.max(0, 1 - best / (this.target.angleTolerance * 3));
        const d = Math.max(0, 1 - dd / (this.target.depthTolerance * 3));
        this.similarity = a * d;
        near = best < this.target.angleTolerance && dd < this.target.depthTolerance;
      } else if (this.target.compare === 'axis') {
        // 둥근 유물: 중심축이 자르는 면 안에 있고(= 옆에서 봄) 한가운데 깊이면 정답
        const axis = new THREE.Vector3(...this.target.axis).applyQuaternion(this.model.quaternion).normalize();
        const tilt = Math.abs(90 - THREE.MathUtils.radToDeg(axis.angleTo(SLICE_DIR)));   // 0이면 축이 면 안에 있음
        const dd = Math.abs(this.depth - this.target.depth);
        const a = Math.max(0, 1 - tilt / (this.target.angleTolerance * 3));
        const d = Math.max(0, 1 - dd / (this.target.depthTolerance * 3));
        this.similarity = a * d;                 // ?debug 표시용 점수
        near = tilt < this.target.angleTolerance && dd < this.target.depthTolerance;
      } else {
        // 단면 모양이 목표와 얼마나 비슷한지 (1초에 약 6번 계산)
        const t = performance.now();
        // 무거운 모양 비교는 목표 깊이 근처일 때만, 0.25초마다
        const nearDepth = Math.abs(this.depth - this.target.depth) < 0.15;
        if (!nearDepth) this.similarity = 0;
        else if (!this._simAt || t - this._simAt > 250) {
          this._simAt = t;
          this.similarity = this._shapeSimilarity();
        }
        near = this.similarity >= this.target.similarity;
      }
    } else this.similarity = 0;
    const now = performance.now();
    if (near) this._nearSince = this._nearSince || now; else this._nearSince = 0;
    const matched = near && now - this._nearSince > 400;   // 0.4초 유지하면 인정
    if (matched !== this.matched) { this.matched = matched; this.onMatchChange(matched); }
    // 색 전환
    this.matchGlow += ((matched ? 1 : 0) - this.matchGlow) * 0.15;
    const g = this.matchGlow;
    this.innerMat.color.copy(this._sectionColor).lerp(new THREE.Color(MATCH_FILL), g);
    this.edgeLines.forEach((l, i) => l.material.color.setHex(NORMAL_LINES[i]).lerp(new THREE.Color(MATCH_LINES[i]), g));
  }

  // 단면 테두리 계산: 모든 삼각형과 평면이 만나는 선분을 구함
  _updateEdges() {
    // 평면을 유물 기준 좌표로 바꿔서 계산 (유물이 돌아가 있으므로)
    const local = this.plane.clone().applyMatrix4(this.model.matrixWorld.clone().invert());
    const key = local.normal.toArray().map(v => v.toFixed(4)).join() + local.constant.toFixed(4);
    if (key === this._edgeKey) return;
    this._edgeKey = key;

    const o = this._slice(local, this._edgeBuf || (this._edgeBuf = new Float32Array(600000)));
    const out = this._edgeBuf;
    this._lastLocalPlane = local;
    this._lastSegCount = o;
    // 선 개수가 바뀌면 GPU 쪽 개수 캐시 때문에 일부가 안 그려지므로 매번 새 지오메트리로 교체
    const geo = new LineSegmentsGeometry();
    geo.setPositions(o ? out.slice(0, o) : new Float32Array(6));
    for (const l of this.edgeLines) l.geometry = geo;
    this.edgeGeo.dispose();
    this.edgeGeo = geo;
  }

  // 평면(유물 기준 좌표)으로 메시를 자른 단면 선분들을 out에 채우고 숫자 개수를 돌려줌
  _slice(local, out) {
    const pos = this.positions.array, idx = this.index ? this.index.array : null;
    const nx = local.normal.x, ny = local.normal.y, nz = local.normal.z, k = local.constant;
    const triCount = idx ? idx.length / 3 : pos.length / 9;
    let o = 0;
    const P = [0, 0, 0], D = [0, 0, 0];
    for (let t = 0; t < triCount; t++) {
      let hits = 0;
      for (let j = 0; j < 3; j++) {
        const vi = idx ? idx[t * 3 + j] : t * 3 + j;
        P[j] = vi * 3;
        D[j] = nx * pos[vi * 3] + ny * pos[vi * 3 + 1] + nz * pos[vi * 3 + 2] + k;
      }
      for (let j = 0; j < 3; j++) {
        const da = D[j], db = D[(j + 1) % 3];
        if ((da > 0) === (db > 0)) continue;
        const f = da / (da - db);
        const pa = P[j], pb = P[(j + 1) % 3];
        if (o + 3 > out.length) break;
        out[o++] = pos[pa] + (pos[pb] - pos[pa]) * f;
        out[o++] = pos[pa + 1] + (pos[pb + 1] - pos[pa + 1]) * f;
        out[o++] = pos[pa + 2] + (pos[pb + 2] - pos[pa + 2]) * f;
        hits++;
      }
      if (hits === 1) o -= 3; // 꼭짓점에 정확히 걸친 경우 버림
    }
    return o - (o % 6); // 선분(점 2개 = 숫자 6개) 단위로
  }

  // ── 단면 모양 비교 ──
  // 단면 선분 → 평면 위 2D 점들 (무게중심 기준, 크기 정규화) – 크기·위치와 무관하게 모양만 비교하기 위함
  _toShape(seg, count, plane) {
    const n = plane.normal;
    const u = new THREE.Vector3(1, 0, 0);
    if (Math.abs(n.dot(u)) > 0.9) u.set(0, 1, 0);
    u.sub(n.clone().multiplyScalar(n.dot(u))).normalize();
    const v = new THREE.Vector3().crossVectors(n, u);
    const m = count / 3, pts = new Float32Array(m * 2);
    let cx = 0, cy = 0, wsum = 0;
    for (let i = 0; i < m; i++) {
      const x = seg[i * 3] * u.x + seg[i * 3 + 1] * u.y + seg[i * 3 + 2] * u.z;
      const y = seg[i * 3] * v.x + seg[i * 3 + 1] * v.y + seg[i * 3 + 2] * v.z;
      pts[i * 2] = x; pts[i * 2 + 1] = y;
    }
    // 무게중심 (선분 길이 가중)
    for (let i = 0; i < m; i += 2) {
      const l = Math.hypot(pts[i * 2 + 2] - pts[i * 2], pts[i * 2 + 3] - pts[i * 2 + 1]);
      cx += (pts[i * 2] + pts[i * 2 + 2]) / 2 * l; cy += (pts[i * 2 + 1] + pts[i * 2 + 3]) / 2 * l; wsum += l;
    }
    if (!wsum) return null;
    cx /= wsum; cy /= wsum;
    let r2 = 0;
    for (let i = 0; i < m; i++) { pts[i * 2] -= cx; pts[i * 2 + 1] -= cy; r2 += pts[i * 2] ** 2 + pts[i * 2 + 1] ** 2; }
    const scale = 0.42 / Math.sqrt(r2 / m);   // 평균 반지름이 격자의 0.42가 되도록
    for (let i = 0; i < pts.length; i++) pts[i] *= scale;
    return pts;
  }

  // 2D 단면(선분들)을 N×N 격자에 채워 그림 (짝수-홀수 규칙). angle 만큼 돌리고, mirror면 좌우 반전
  // fill: 'evenodd' = 잘린 면 그대로 / 'silhouette' = 줄마다 가장 왼쪽~오른쪽을 채움(속이 빈 유물용 바깥 윤곽)
  _rasterize(pts, angle, mirror, fill = 'evenodd', N = SHAPE_GRID) {
    const mask = new Uint8Array(N * N);
    const c = Math.cos(angle), sn = Math.sin(angle), mx = mirror ? -1 : 1;
    const m = pts.length / 2, X = new Float32Array(m), Y = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const x = pts[i * 2] * mx, y = pts[i * 2 + 1];
      X[i] = ((x * c - y * sn) + 1) * N / 2; Y[i] = ((x * sn + y * c) + 1) * N / 2;
    }
    const xs = [];
    for (let row = 0; row < N; row++) {
      const yy = row + 0.5;
      xs.length = 0;
      for (let i = 0; i < m; i += 2) {
        const y0 = Y[i], y1 = Y[i + 1];
        if ((y0 > yy) === (y1 > yy)) continue;
        xs.push(X[i] + (yy - y0) / (y1 - y0) * (X[i + 1] - X[i]));
      }
      xs.sort((a, b) => a - b);
      if (fill === 'silhouette' && xs.length >= 2) { xs.splice(1, xs.length - 2); }
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const from = Math.max(0, Math.ceil(xs[k] - 0.5)), to = Math.min(N - 1, Math.floor(xs[k + 1] - 0.5));
        for (let col = from; col <= to; col++) mask[row * N + col] = 1;
      }
    }
    return mask;
  }

  // 지금 단면과 목표 단면의 유사도 (0~1). 화면 속 회전·좌우 반전과 무관하게 가장 잘 맞는 경우로 계산
  _shapeSimilarity() {
    if (!this._targetMask || !this._lastSegCount) return 0;
    const pts = this._toShape(this._edgeBuf, this._lastSegCount, this._lastLocalPlane);
    if (!pts) return 0;
    const T = this._targetMask;
    let best = 0;
    for (const mirror of [false, true]) {
      for (let deg = 0; deg < 360; deg += 8) {
        const M = this._rasterize(pts, deg * Math.PI / 180, mirror, this.target.compare);
        let inter = 0, uni = 0;
        for (let i = 0; i < M.length; i++) { const a = M[i], b = T[i]; inter += a & b; uni += a | b; }
        if (uni) best = Math.max(best, inter / uni);
      }
    }
    return best;
  }

  // 목표 단면 모양 미리 계산 (목표 방향으로 돌리고 목표 깊이로 잘랐을 때)
  _buildTargetMask() {
    if (!this.target || !this.positions) return;
    const [rx, ry, rz] = this.target.rotation.map(THREE.MathUtils.degToRad);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));
    const dir = SLICE_DIR.clone().applyQuaternion(q.clone().invert());   // 유물 기준 '카메라 쪽' 방향
    let front = -Infinity, back = Infinity;
    const b = this.bbox, c = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
      const d = c.dot(dir); front = Math.max(front, d); back = Math.min(back, d);
    }
    const sDist = THREE.MathUtils.lerp(front, back, this.target.depth);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(dir.clone().negate(), dir.clone().multiplyScalar(sDist));
    const buf = new Float32Array(600000);
    const count = this._slice(plane, buf);
    const pts = this._toShape(buf, count, plane);
    this._targetMask = pts ? this._rasterize(pts, 0, false, this.target.compare) : null;

  }

  _resizeLines() {
    if (!this.edgeLines) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    for (const l of this.edgeLines) l.material.resolution.set(w, h);
  }

  _resize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // 세로 화면에서 유물이 잘리지 않도록 화각 보정
    this.camera.fov = w / h < 0.75 ? 40 : 32;
    this.camera.updateProjectionMatrix();
    this._resizeLines();
  }
}

// ── GLB 로더는 하나만 만들어 계속 재사용 ──
//  (예전에는 유물을 열 때마다 압축 해제용 작업 공간을 새로 만들고 닫지 않아 메모리가 계속 쌓였음)
let _gltfLoader = null;
function sharedGLTFLoader() {
  if (!_gltfLoader) {
    const draco = new DRACOLoader().setDecoderPath('vendor/three/examples/jsm/libs/draco/gltf/');
    draco.setWorkerLimit(1);   // 휴대폰 메모리를 아끼도록 작업 공간 1개만
    _gltfLoader = new GLTFLoader().setDRACOLoader(draco);
  }
  return _gltfLoader;
}

// ── 실패하면 다시 시도 (1초, 2초 쉬고) ──
async function retry(fn, times = 3) {
  let last;
  for (let i = 0; i < times; i++) {
    try { return await fn(); }
    catch (e) { last = e; console.warn(`[viewer] 불러오기 실패 (${i + 1}/${times})`, e); await new Promise(r => setTimeout(r, 1000 * (i + 1))); }
  }
  throw last;
}

// ── 파일 형식별 불러오기 (.glb / .gltf / .stl) ──
async function loadGeometry(url, { keepTexture = false } = {}) {
  const ext = url.split('?')[0].split('.').pop().toLowerCase();
  if (ext === 'stl') {
    const geo = await new STLLoader().loadAsync(url);
    return { geometry: mergeVertices(geo), material: null };
  }
  const gltf = await sharedGLTFLoader().loadAsync(url);
  const geos = [];
  let material = null;
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (o.isMesh) {
      const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
      // 텍스처를 쓰면 uv(텍스처 좌표)도 남김
      const keep = keepTexture ? ['position', 'normal', 'uv'] : ['position', 'normal'];
      for (const name of Object.keys(g.attributes)) if (!keep.includes(name)) g.deleteAttribute(name);
      geos.push(g.index || keepTexture ? g : mergeVertices(g));
      if (keepTexture && !material) material = Array.isArray(o.material) ? o.material[0] : o.material;
    }
  });
  if (!geos.length) throw new Error('메시가 없습니다');
  return { geometry: geos.length === 1 ? geos[0] : mergeGeometries(geos), material };
}

// ── 돌·토기 질감 칠하기 (STL처럼 색 정보가 없는 모델용) ──
//  - 패인 곳(조각, 틈)은 어둡게 → 입체감
//  - 표면에 자연스러운 얼룩과 알갱이
function bakeFinish(geometry, finish, baseHex) {
  geometry.computeVertexNormals();
  const pos = geometry.attributes.position.array, nor = geometry.attributes.normal.array;
  const n = pos.length / 3, idx = geometry.index ? geometry.index.array : null;
  // 이웃 꼭짓점 평균으로 오목함 계산
  const sum = new Float32Array(n * 3), cnt = new Uint16Array(n), edge = new Float32Array(n);
  const tri = idx ? idx.length / 3 : n / 3;
  for (let t = 0; t < tri; t++) {
    const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      for (const [u, v] of [[p, q], [q, p]]) {
        sum[u * 3] += pos[v * 3]; sum[u * 3 + 1] += pos[v * 3 + 1]; sum[u * 3 + 2] += pos[v * 3 + 2]; cnt[u]++;
        edge[u] += Math.hypot(pos[u * 3] - pos[v * 3], pos[u * 3 + 1] - pos[v * 3 + 1], pos[u * 3 + 2] - pos[v * 3 + 2]);
      }
    }
  }
  const cav = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!cnt[i]) continue;
    const lx = sum[i * 3] / cnt[i] - pos[i * 3], ly = sum[i * 3 + 1] / cnt[i] - pos[i * 3 + 1], lz = sum[i * 3 + 2] / cnt[i] - pos[i * 3 + 2];
    const e = edge[i] / cnt[i] || 1e-6;
    cav[i] = (lx * nor[i * 3] + ly * nor[i * 3 + 1] + lz * nor[i * 3 + 2]) / e;   // + 오목 / - 볼록
  }
  const base = new THREE.Color(baseHex), dark = finish === 'clay' ? new THREE.Color('#3b342f') : new THREE.Color('#4a453f');
  const colors = new Float32Array(n * 3), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const k = THREE.MathUtils.clamp(cav[i] * 3.2, -1, 1);
    c.copy(base);
    if (finish === 'stone') {
      c.multiplyScalar(0.86 + 0.24 * fbm(x * 7, y * 7, z * 7));            // 큰 얼룩
      const g = hash3(Math.floor(x * 260), Math.floor(y * 260), Math.floor(z * 260));
      if (g > 0.86) c.multiplyScalar(0.62);                                 // 검은 알갱이
      else if (g < 0.06) c.multiplyScalar(1.18);                            // 밝은 알갱이
      c.lerp(dark, Math.max(0, k) * 0.55);                                  // 패인 곳 어둡게
      c.multiplyScalar(1 + Math.max(0, -k) * 0.12);                         // 튀어나온 곳 살짝 밝게
    } else {
      const burn = THREE.MathUtils.smoothstep(fbm(x * 2.6 + 3.1, y * 2.6, z * 2.6), 0.55, 0.8);
      c.lerp(dark, burn * 0.35);                                            // 불에 그을린 옅은 얼룩
      c.multiplyScalar(0.93 + 0.12 * fbm(x * 30, y * 30, z * 30));          // 고운 흙 결
      c.lerp(dark, Math.max(0, k) * 0.45);
    }
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function hash3(x, y, z) {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}
function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const L = (a, b, t) => a + (b - a) * t;
  const h = (i, j, k) => hash3(xi + i, yi + j, zi + k);
  return L(L(L(h(0, 0, 0), h(1, 0, 0), u), L(h(0, 1, 0), h(1, 1, 0), u), v),
           L(L(h(0, 0, 1), h(1, 0, 1), u), L(h(0, 1, 1), h(1, 1, 1), u), v), w);
}
function fbm(x, y, z) {
  let s = 0, a = 0.5, f = 1;
  for (let o = 0; o < 4; o++) { s += a * noise3(x * f, y * f, z * f); a *= 0.5; f *= 2.03; }
  return s / 0.9375;
}

