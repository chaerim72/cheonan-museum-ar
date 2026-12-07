// ─────────────────────────────────────────────
//  유물 설정 파일
//  유물을 추가하려면 ARTIFACTS 배열에 항목을 하나 더 넣으면 됩니다.
//  (문구는 자유롭게 고쳐도 됩니다)
// ─────────────────────────────────────────────

// 첫 화면(인트로) 문구 – 특정 유물이 아니라 서비스 전체 안내
export const INTRO = {
  chip: '천안박물관',
  caption: '상설전시실 어딘가에 있어요!',
  hint: '전시실 곳곳에 숨은 유물을 찾아보세요!',
};

export const ARTIFACTS = [
  {
    id: 'galgibi',
    name: '갈기비',
    fullName: '천안 봉선홍경사 갈기비',   // 도감 카드 뒷면에 쓰는 정식 이름
    room: '고려실',                  // 인트로 칩·팝업 위쪽 작은 글씨
    // 인식 모델(Teachable Machine)에서 이 유물에 붙인 클래스 이름과 똑같이 적어야 합니다.
    classLabel: '갈기비',
    // 3D 모델 파일 (docs/models 폴더 안). 파일이 없으면 임시 비석 모양이 나옵니다.
    model: 'models/galgibi.glb',
    // 모델 방향 보정 (도 단위, x·y·z 축 회전). 누워 있거나 뒤를 보고 있으면 여기서 고칩니다.
    rotation: [-90, 0, 0],
    // 3D 모델 표면 색 (STL에는 색 정보가 없어서 여기서 정합니다)
    surfaceColor: '#8a8378',
    // 질감: 'stone' = 돌 (얼룩·알갱이·패인 곳 그늘), 'clay' = 토기 (흙 결·그을린 얼룩)
    //  팀 의견으로 갈기비는 질감 없이 단색 (다시 넣으려면 finish: 'stone')
    // 단면(잘린 면) 색 – 어두운 단색
    sectionColor: '#2a2420',
    // 단면 찾기 게임: 이 방향·깊이로 자른 단면을 찾으면 성공
    target: {
      icon: 'img/target-galgibi.svg',   // 왼쪽 위에 보여줄 목표 단면 실루엣
      // ↓ 목표 단면을 만들 때만 쓰는 값 (이 방향으로 돌리고 이 깊이로 자른 모양이 목표)
      rotation: [0, 90, 0],             // 옆에서 본 모습 (거북 머리가 오른쪽)
      depth: 0.5,                        // 0 = 앞면, 1 = 뒷면 (한가운데)
      // 정답 기준: 지금 단면 모양과 목표 모양이 이만큼 겹치면 정답 (0~1, 클수록 어려움)
      //  화면 속에서 기울어졌거나 좌우가 뒤집혀도 모양이 같으면 인정됩니다.
      //  주소 끝에 ?debug 를 붙이면 화면 왼쪽 아래에 지금 유사도가 보여요.
      similarity: 0.9,
      title: '갈기비의 <em>숨은 단면</em>을<br>찾았어요!',
      text: '옆에서 바라본 갈기비의 속 모습이에요.',
    },
    // 인식 성공 팝업 문구
    foundText: '하지만 미션은 끝나지 않았어요.<br>이 <em>유물의 몸 속</em>을 직접 들여다봐요.',
    // 도감 카드: 사진(실제 사진을 정사각형 가까이 잘라 넣기) / 뒷면 설명
    photo: 'img/photo-galgibi.png',     // 천안 봉선홍경사 갈기비 사진 (배경 투명)
    description: '돌을 다듬어 세운 비석이에요. 거북 모양 받침 위에 비석 몸체를 세우고, 그 위에 머릿돌을 얹었어요.',   // ※ 임시 문구 – 박물관 설명으로 교체해 주세요
  },
  {
    id: 'jar',
    name: '짧은 목 항아리',            // 화면용 짧은 이름
    fullName: '둥근 바닥 짧은 목 항아리', // 도감 카드 뒷면에 쓰는 정식 이름
    room: '선사·고대실',
    classLabel: '항아리',             // 인식 모델에 '항아리' 클래스를 추가할 때 같은 이름으로
    model: 'models/jar.glb',
    rotation: [-90, 0, 0],
    surfaceColor: '#8f8177',          // 실제 사진에 맞춘 회갈색 토기
    finish: 'clay',
    sectionColor: '#2a2018',
    target: {
      icon: 'img/target-jar.svg',
      rotation: [0, 0, 0],              // 정면 (둥근 항아리라 어느 쪽이든 같은 모양)
      depth: 0.5,                        // 한가운데를 세로로 자른 모습
      // 둥근 유물은 모양 비교 대신 '중심축이 자르는 면 안에 있는지'로 판정
      compare: 'axis',
      axis: [0, 1, 0],                   // 항아리의 세로 중심축
      angleTolerance: 12,                // 축 기울기 허용 오차 (도) – 작을수록 어려움
      depthTolerance: 0.08,              // 깊이 허용 오차 – 작을수록 어려움
      title: '짧은 목 항아리의<br><em>숨은 단면</em>을 찾았어요!',
      text: '가운데를 세로로 자른 항아리의 속 모습이에요.<br>얇은 벽으로 빚어진 형태를 확인해 보세요.',
    },
    foundText: '하지만 미션은 끝나지 않았어요.<br>이 <em>유물의 몸 속</em>을 직접 들여다봐요.',
    photo: 'img/photo-jar.png',         // 둥근 바닥 짧은 목 항아리 사진 (배경 투명)
    description: '흙을 빚어 구운 항아리예요. 둥근 바닥과 몸통 위에 짧은 목이 붙어 있고, 겉면에는 격자 무늬가 남아 있어요.',   // ※ 임시 문구
  },
  {
    id: 'dwiju',
    name: '뒤주',
    fullName: '뒤주',
    room: '조선실',
    classLabel: '뒤주',
    model: 'models/dwiju.glb',
    texture: true,                     // GLB 안의 나무 텍스처를 그대로 사용
    proxy: 'models/dwiju-proxy.glb',   // 단면 테두리 계산용 가벼운 모델 (화면에는 안 보임)
    rotation: [0, 180, 0],             // 앞모습이 먼저 보이도록 돌려 놓음
    sectionColor: '#1f1610',
    target: {
      icon: 'img/target-dwiju.svg',
      rotation: [0, 45, 0],              // 모서리 쪽(45°)에서 본 모습 – 다리 단면과 안쪽 모서리가 보임
      depth: 0.5,                        // 한가운데
      // 상자는 네 모서리 어느 쪽에서 봐도 같은 모양 → 네 방향 모두 정답
      compare: 'pose',
      yaws: [45, 135, 225, 315],
      angleTolerance: 12,                // 방향 허용 오차 (도)
      depthTolerance: 0.08,              // 깊이 허용 오차
      title: '뒤주의 <em>숨은 단면</em>을<br>찾았어요!',
      text: '모서리 쪽에서 자른 뒤주의 속 모습이에요.<br>튼튼한 다리와 곡식을 담던<br>빈 공간을 확인해 보세요.',
    },
    foundText: '하지만 미션은 끝나지 않았어요.<br>이 <em>유물의 몸 속</em>을 직접 들여다봐요.',
    photo: 'img/photo-dwiju.png',       // 뒤주 사진 (배경 투명)
    description: '쌀 같은 곡식을 넣어 보관하던 나무 궤예요. 네 다리로 바닥에서 띄워 습기를 막고, 위쪽 뚜껑을 열어 곡식을 넣고 꺼냈어요.',   // ※ 임시 문구
  },
];

// 3D 모델까지 준비된 유물만
export const READY_ARTIFACTS = ARTIFACTS.filter(a => a.ready !== false);

// 인식 설정
export const RECOGNITION = {
  modelUrl: 'tm-model/',     // Teachable Machine에서 내보낸 파일(model.json 등)을 넣는 폴더
  threshold: 0.9,            // 이 확률 이상이면 "찾았다!" (주소 끝에 ?debug 를 붙이면 스캔할 때 확률이 보여요)
  samples: 8,                // 스캔 버튼을 누르면 몇 장을 보고 판단할지
  sampleInterval: 90,        // 각 장 사이 간격(ms)
};
