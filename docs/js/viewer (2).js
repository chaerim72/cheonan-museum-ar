// ─────────────────────────────────────────────
//  3D 유물 뷰어
//  - 한 손가락 드래그: 회전 / 두 손가락: 확대·축소
//  - 많이 확대하면 화면 쪽에서부터 유물이 잘리며 단면이 보임
//  - reset(): 처음 각도·크기로 부드럽게 복귀
// ─────────────────────────────────────────────
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

// 확대 단계 (처음 거리 = 1 기준)
//  MAX_ZOOM_OUT ~ SECTION_START : 일반 확대·축소
//  SECTION_START ~ MIN_ZOOM     : 카메라는 거의 멈추고, 벌릴수록 단면이 깊어짐
const MAX_ZOOM_OUT = 1.8;
const SECTION_START = 0.62;
const MIN_ZOOM = 0.22;
// 가장 깊이 잘랐을 때 위치 (0 = 앞면, 0.5 = 가운데, 1 = 뒷면)
const MAX_DEPTH = 0.8;

export class ArtifactViewer {
  constructor(container, { onSectionChange } = {}) {
    this.container = container;
    this.onSectionChange = onSectionChange || (() => {});
    this.sectionT = 0;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.localClippingEnabled = true;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.005, 100);

    // 조명: 박물관 진열장 느낌 (위쪽 따뜻한 키라이트 + 은은한 주변광)
    this.scene.add(new THREE.HemisphereLight(0xfff1e0, 0x2a2018, 1.1));
    const key = new THREE.DirectionalLight(0xffe2c0, 2.2);
    key.position.set(1.5, 3, 2);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xff9a50, 0.9);
    rim.position.set(-2, 1, -2.5);
    this.scene.add(rim);
    // 카메라를 따라다니는 약한 조명 (어느 각도에서도 너무 어둡지 않게)
    const head = new THREE.DirectionalLight(0xffffff, 0.5);
    this.camera.add(head);
    this.scene.add(this.camera);

    const controls = new OrbitControls(this.camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.enableZoom = false;          // 확대/축소는 아래에서 직접 처리
    controls.rotateSpeed = 0.9;
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls = controls;
    this._setupZoom(renderer.domElement);

    // 단면용 평면 (카메라를 바라보는 방향으로 유물을 자름)
    this.plane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);

    this._resize = this._resize.bind(this);
    window.addEventListener('resize', this._resize);
    this._resize();

    this._tick = this._tick.bind(this);
    this.renderer.setAnimationLoop(this._tick);
    window.__viewer = this; // 디버그용
    this.running = true;
  }

  // ── 모델 불러오기 ──
  async load(artifact) {
    let geometry;
    try {
      geometry = await loadGeometry(artifact.model);
    } catch (e) {
      console.warn('[viewer] 모델 파일을 불러오지 못해 임시 비석 모양을 사용합니다:', e.message);
      geometry = makePlaceholderStele();
      artifact = { ...artifact, rotation: null };
    }
    this._setGeometry(geometry, artifact);
  }

  _setGeometry(geometry, artifact) {
    // 방향 보정
    if (artifact.rotation) {
      const [rx, ry, rz] = artifact.rotation.map(THREE.MathUtils.degToRad);
      geometry.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
    }
    // 크기 정규화: 가장 긴 변 = 1, 중심 = 원점
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const s = 1 / Math.max(size.x, size.y, size.z);
    geometry.translate(-center.x, -center.y, -center.z);
    geometry.scale(s, s, s);
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    this.bbox = geometry.boundingBox.clone();
    this.positions = geometry.attributes.position;
    this.index = geometry.index;

    const clip = [this.plane];
    // 겉면
    const outer = new THREE.MeshStandardMaterial({
      color: artifact.surfaceColor, roughness: 0.88, metalness: 0.02,
      side: THREE.FrontSide, clippingPlanes: clip,
    });
    // 속면 → 잘렸을 때 틈으로 보이는 부분을 어두운 단색으로 칠함 = 단면처럼 보임
    const inner = new THREE.MeshBasicMaterial({
      color: artifact.sectionColor, side: THREE.BackSide, clippingPlanes: clip,
    });
    const group = new THREE.Group();
    group.add(new THREE.Mesh(geometry, outer));
    group.add(new THREE.Mesh(geometry, inner));

    // 단면 테두리 (주황색 빛나는 선: 넓은 번짐 + 가는 심선)
    this.edgeGeo = new LineSegmentsGeometry();
    // (반투명 선은 이음매에 점이 생겨서 불투명 3겹으로 빛 번짐을 표현)
    const glow = new LineSegments2(this.edgeGeo, new LineMaterial({
      color: 0x7a3000, linewidth: 13, depthTest: false,
    }));
    const glow2 = new LineSegments2(this.edgeGeo, new LineMaterial({
      color: 0xf06600, linewidth: 7, depthTest: false,
    }));
    const core = new LineSegments2(this.edgeGeo, new LineMaterial({
      color: 0xffc7a0, linewidth: 2, depthTest: false,
    }));
    this.edgeLines = [glow, glow2, core];
    this.edgeLines.forEach((l, i) => { l.renderOrder = 10 + i; l.visible = false; l.frustumCulled = false; group.add(l); });

    if (this.model) this.scene.remove(this.model);
    this.model = group;
    this.scene.add(group);

    // 처음 카메라 위치: 정면에서 약간 위
    // 세로·가로 화각 중 좁은 쪽에 맞춰 유물 전체가 들어오게
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * this.camera.aspect);
    // 화면 높이의 약 75%를 유물이 차지하도록 (가로가 좁으면 가로 기준)
    const sz = geometry.boundingBox.getSize(new THREE.Vector3());
    const wide = Math.max(sz.x, sz.z);
    const fitDist = Math.max(
      (sz.y / 2) / Math.tan(vfov / 2) / 0.75,
      (wide / 2) / Math.tan(hfov / 2) / 0.85,
    ) + wide / 2;
    this.homeDist = fitDist;
    this.homeDir = new THREE.Vector3(0.18, 0.12, 1).normalize();
    this.reset(true);
    this._resizeLines();
  }

  // ── 초기화 (처음 각도·크기로) ──
  reset(instant = false) {
    const target = new THREE.Vector3(0, 0, 0);
    const endPos = this.homeDir.clone().multiplyScalar(this.homeDist);
    this.zoom = 1;
    if (instant) {
      this.camDist = this.homeDist;
      this.controls.target.copy(target);
      this.camera.position.copy(endPos);
      this.controls.update();
      return;
    }
    // 방향과 거리를 따로 보간 → 유물을 뚫고 지나가지 않고 부드럽게 돌아옴
    const startDir = this.camera.position.clone().sub(this.controls.target);
    const startDist = startDir.length();
    startDir.normalize();
    const startTarget = this.controls.target.clone();
    const q = new THREE.Quaternion().setFromUnitVectors(startDir, this.homeDir);
    const qi = new THREE.Quaternion();
    const t0 = performance.now(), dur = 700;
    this.controls.enabled = false;
    this._anim = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      qi.identity().slerp(q, e);
      const dir = startDir.clone().applyQuaternion(qi);
      const dist = THREE.MathUtils.lerp(startDist, this.homeDist, e);
      this.controls.target.lerpVectors(startTarget, target, e);
      this.camera.position.copy(this.controls.target).addScaledVector(dir, dist);
      this.camera.lookAt(this.controls.target);
      this.camDist = dist;
      if (k >= 1) { this._anim = null; this.controls.enabled = true; this.controls.update(); }
    };
  }

  // ── 매 프레임 ──
  // ── 확대·축소 직접 처리 (마우스 휠 + 두 손가락 벌리기) ──
  _setupZoom(el) {
    this.zoom = 1;
    const clampZoom = (z) => THREE.MathUtils.clamp(z, MIN_ZOOM, MAX_ZOOM_OUT);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (this._anim) return;
      this.zoom = clampZoom(this.zoom * Math.exp(e.deltaY * 0.0012));
    }, { passive: false });
    const pts = new Map();
    let startGap = 0, startZoom = 1;
    const gap = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) { startGap = gap(); startZoom = this.zoom; }
    });
    el.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && startGap > 0 && !this._anim) this.zoom = clampZoom(startZoom * startGap / gap());
    });
    const up = (e) => { pts.delete(e.pointerId); startGap = 0; };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  // 확대값 → 실제 카메라 거리 (단면 구간에서는 아주 조금만 다가감)
  _zoomToDist(z) {
    if (z >= SECTION_START) return z * this.homeDist;
    const t = (SECTION_START - z) / (SECTION_START - MIN_ZOOM);
    return (SECTION_START - t * 0.08) * this.homeDist;
  }

  _tick(now) {
    if (this._anim) this._anim(now);
    else if (this.model) {
      // 손가락 움직임을 부드럽게 따라가도록 거리 보간
      const want = this._zoomToDist(this.zoom);
      this.camDist += (want - this.camDist) * 0.2;
      const dir = this.camera.position.clone().sub(this.controls.target).normalize();
      this.camera.position.copy(this.controls.target).addScaledVector(dir, this.camDist);
      this.controls.update();
    }
    if (this.model) this._updateSection();
    this.renderer.render(this.scene, this.camera);
  }

  _updateSection() {
    const target = this.controls.target;
    const toCam = this.camera.position.clone().sub(target);
    const dist = toCam.length();
    toCam.normalize();

    // 확대 정도 → 0(단면 없음) ~ 1(가장 깊이 잘림)
    const t = THREE.MathUtils.clamp((SECTION_START - this.zoom) / (SECTION_START - MIN_ZOOM), 0, 1);

    // 유물이 카메라 방향으로 얼마나 튀어나와 있는지 (앞면·뒷면 위치)
    let front = -Infinity, back = Infinity;
    const b = this.bbox, c = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
      const d = c.sub(target).dot(toCam);
      front = Math.max(front, d); back = Math.min(back, d);
    }
    const deep = THREE.MathUtils.lerp(front, back, MAX_DEPTH);
    const e = t; // 손가락 벌린 만큼 일정하게 깊어짐
    let s = THREE.MathUtils.lerp(front + 0.002, deep, e);
    s = Math.min(s, dist - 0.01);  // 카메라 뒤로는 자르지 않음

    // 평면: 카메라 쪽(앞)을 잘라내고 뒤쪽만 남김
    const normal = toCam.clone().negate();
    const point = target.clone().addScaledVector(toCam, s);
    this.plane.setFromNormalAndCoplanarPoint(normal, point);

    const active = t > 0.001;
    if (active) this._updateEdges();
    for (const l of this.edgeLines) l.visible = active;
    if (active !== this._wasActive || Math.abs(t - this.sectionT) > 0.01) {
      this._wasActive = active;
      this.sectionT = t;
      this.onSectionChange(active, t);
    }
  }

  // 단면 테두리 계산: 모든 삼각형과 평면이 만나는 선분을 구함
  _updateEdges() {
    const key = this.plane.normal.toArray().map(v => v.toFixed(4)).join() + this.plane.constant.toFixed(4);
    if (key === this._edgeKey) return;
    this._edgeKey = key;

    const pos = this.positions.array, idx = this.index ? this.index.array : null;
    const n = this.plane.normal, k = this.plane.constant;
    const nx = n.x, ny = n.y, nz = n.z;
    const triCount = idx ? idx.length / 3 : pos.length / 9;
    const out = this._edgeBuf || (this._edgeBuf = new Float32Array(600000));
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
        const a = j, bb = (j + 1) % 3;
        const da = D[a], db = D[bb];
        if ((da > 0) === (db > 0)) continue;
        const f = da / (da - db);
        const pa = P[a], pb = P[bb];
        if (o + 3 > out.length) break;
        out[o++] = pos[pa] + (pos[pb] - pos[pa]) * f;
        out[o++] = pos[pa + 1] + (pos[pb + 1] - pos[pa + 1]) * f;
        out[o++] = pos[pa + 2] + (pos[pb + 2] - pos[pa + 2]) * f;
        hits++;
      }
      if (hits === 1) o -= 3; // 꼭짓점에 정확히 걸친 경우 버림
    }
    // 선분 개수가 짝수가 되도록
    o -= o % 6;
    // 선 개수가 바뀌면 GPU 쪽 개수 캐시 때문에 일부가 안 그려지므로 매번 새 지오메트리로 교체
    const geo = new LineSegmentsGeometry();
    geo.setPositions(o ? out.slice(0, o) : new Float32Array(6));
    for (const l of this.edgeLines) l.geometry = geo;
    this.edgeGeo.dispose();
    this.edgeGeo = geo;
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

// ── 파일 형식별 불러오기 (.glb / .gltf / .stl) ──
async function loadGeometry(url) {
  const ext = url.split('?')[0].split('.').pop().toLowerCase();
  if (ext === 'stl') {
    const geo = await new STLLoader().loadAsync(url);
    return mergeVertices(geo);
  }
  const draco = new DRACOLoader().setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/');
  const gltf = await new GLTFLoader().setDRACOLoader(draco).loadAsync(url);
  const geos = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(o => {
    if (o.isMesh) {
      const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
      for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
      geos.push(g.index ? g : mergeVertices(g));
    }
  });
  if (!geos.length) throw new Error('메시가 없습니다');
  return geos.length === 1 ? geos[0] : mergeGeometries(geos);
}

// ── 임시 모델: 둥근 머리의 작은 비석 + 받침 ──
function makePlaceholderStele() {
  const w = 0.42, h = 0.62, depth = 0.16;
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, 0);
  shape.lineTo(w / 2, 0);
  shape.lineTo(w / 2, h);
  shape.absarc(0, h, w / 2, 0, Math.PI, false);
  shape.lineTo(-w / 2, 0);
  const body = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 3, curveSegments: 40,
  });
  body.translate(0, 0.1, -depth / 2);
  const base = new THREE.BoxGeometry(0.62, 0.12, 0.3, 4, 2, 2).toNonIndexed();
  base.translate(0, 0.04, 0);
  for (const g of [body, base]) { g.deleteAttribute('uv'); }
  const merged = mergeGeometries([body.index ? body.toNonIndexed() : body, base]);
  return mergeVertices(merged);
}
