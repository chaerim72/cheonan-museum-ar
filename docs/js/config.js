// ─────────────────────────────────────────────
//  유물 설정 파일
//  유물을 추가하려면 ARTIFACTS 배열에 항목을 하나 더 넣으면 됩니다.
//  (문구는 자유롭게 고쳐도 됩니다)
// ─────────────────────────────────────────────

export const ARTIFACTS = [
  {
    id: 'galgibi',
    name: '갈기비',
    room: '고려실',                  // 인트로 칩·팝업 위쪽 작은 글씨
    // 인식 모델(Teachable Machine)에서 이 유물에 붙인 클래스 이름과 똑같이 적어야 합니다.
    classLabel: '갈기비',
    // 3D 모델 파일 (docs/models 폴더 안). 파일이 없으면 임시 비석 모양이 나옵니다.
    model: 'models/galgibi.glb',
    // 모델 방향 보정 (도 단위, x·y·z 축 회전). 누워 있거나 뒤를 보고 있으면 여기서 고칩니다.
    rotation: [-90, 0, 0],
    // 3D 모델 표면 색 (STL에는 색 정보가 없어서 여기서 정합니다)
    surfaceColor: '#8a8378',
    // 단면(잘린 면) 색 – 어두운 단색
    sectionColor: '#2a2420',
    // 인트로 화면 문구
    introCaption: '고려실 어딘가에 있어요!',
    introHint: '돌을 깎아 만든 유물을 찾아보세요!',
    // 단면 찾기 게임: 이 방향·깊이로 자른 단면을 찾으면 성공
    target: {
      icon: 'img/target-galgibi.svg',   // 왼쪽 위에 보여줄 목표 단면 실루엣
      rotation: [0, 180, 0],            // 목표 방향 (뒤쪽에서 본 모습)
      depth: 0.45,                       // 목표 깊이 (0 = 앞면, 1 = 뒷면)
      acceptOpposite: true,              // 앞쪽에서 본 같은 단면도 정답으로 인정
      angleTolerance: 10,                // 방향·기울기 허용 오차 (도) – 작을수록 어려움
      depthTolerance: 0.05,              // 깊이 허용 오차 – 작을수록 어려움
      title: '갈기비의 <em>숨은 단면</em>을<br>찾았어요!',
      text: '뒤에서 바라본 갈기비의 속 모습이에요.',
    },
    // 인식 성공 팝업 문구
    foundText: '하지만 미션은 끝나지 않았어요.<br>이 <em>유물의 몸 속</em>을 직접 들여다봐요.',
  },
];

// 인식 설정
export const RECOGNITION = {
  modelUrl: 'tm-model/',     // Teachable Machine에서 내보낸 파일(model.json 등)을 넣는 폴더
  threshold: 0.85,           // 이 확률 이상이면 "찾았다!"
  samples: 8,                // 스캔 버튼을 누르면 몇 장을 보고 판단할지
  sampleInterval: 90,        // 각 장 사이 간격(ms)
};
