export type Locale = 'en' | 'ko';

const DICT = {
  en: {
    brandBadge: 'Swann Browser · Self-Evolving Physical-Sandbox Super-Agentic Browser',
    heroTitle: 'Vibe-code your browser, websites, and Mac hardware live.',
    askAgents: 'Ask agents',
    domPicker: 'Pick Web',
    domPicking: 'Click Element...',
    slotPicker: 'Slots',
    studio: 'Studio',
    urlPlaceholder: 'Search or enter URL... (Cmd+L)',
    askPlaceholder: 'Ask a question to research beyond the consensus...',
    quickEvolveTitle: 'Instant Live Evolution (Zero Restart · Physical iframe Sandbox · Git Time Machine)',
    quickLinksTitle: 'Quick Launch (Lazy-loaded tabs · Right-click any element → AI Evolve)',
    demoTabs: 'Project Vertical Tabs',
    demoBt: 'MacBook Headphones & Bluetooth',
    demoEmergent: 'Emergent: Close YouTube → Disconnect BT',
    demoDarkGlass: 'Tier 2 Obsidian Dark Glass',
    demoRam: 'Live RAM & CPU HUD',
    demoAgent: 'Autonomous Web Agent',
    modeEvolve: 'Evolve Browser / Website (Gene)',
    modeAgent: 'Autonomous Web Agent (+ MCP)',
    applyNow: 'Apply Live',
    evolving: 'Streaming & Hot-Swapping...',
    runNow: 'Run Agent',
    running: 'Agent Running...',
    saveAgentGene: 'Save Agent Gene',
    close: 'Close',
    stop: 'Stop',
    undo: 'Rollback',
    refine: 'Refine',
    findPlaceholder: 'Find in page...',
    evolveHint: 'Supports UI, Web DOM, macOS Hardware, Tier 2 Shell & Delete · Auto Git Snapshot',
    agentHint: 'Sensitive clicks, form submits & MCP writes require Level 2 approval.',
    demoBadge: 'Demo Mode (Connect AI Key)',
    autoLatest: 'Auto Latest',
    modelLabel: 'Model',
    tabsLabel: 'Tabs',
    activeGenesLabel: 'Active Genes',
  },
  ko: {
    brandBadge: '스완 브라우저 · 완전 물리 샌드박스 슈퍼에이전틱 브라우저',
    heroTitle: '브라우저부터 맥북 하드웨어까지, 말로 실시간 진화시키세요.',
    askAgents: '에이전트에게 요청',
    domPicker: '웹 찍기',
    domPicking: '요소 클릭...',
    slotPicker: '슬롯',
    studio: '스튜디오',
    urlPlaceholder: 'URL 입력 또는 검색... (Cmd+L)',
    askPlaceholder: '컨센서스 바깥에서 찾고 싶은 질문이나 아이디어를 입력...',
    quickEvolveTitle: '원클릭 실시간 진화 체험 (재시작 0초 · 물리 iframe 샌드박스 · Git 타임머신)',
    quickLinksTitle: '빠른 웹 이동 (지연 로딩 · 웹사이트에서 웹 찍기 또는 우클릭 → AI 개조)',
    demoTabs: '프로젝트별 수직 탭바',
    demoBt: '맥북 헤드폰 · 블루투스',
    demoEmergent: '창발: 유튜브 닫으면 헤드폰 해제',
    demoDarkGlass: 'Tier 2 다크 리퀴드 글래스',
    demoRam: '실시간 RAM·CPU 모니터',
    demoAgent: '자율 웹 에이전트',
    modeEvolve: '브라우저·웹페이지 진화 (Gene)',
    modeAgent: '자율 웹 조작 에이전트 (+ MCP)',
    applyNow: '지금 적용',
    evolving: '스트리밍 코딩 & 핫스왑 중...',
    runNow: '지금 실행',
    running: '에이전트 실행 중...',
    saveAgentGene: 'Agent Gene 저장',
    close: '닫기',
    stop: '중지',
    undo: '되돌리기',
    refine: '추가 수정',
    findPlaceholder: '페이지 내 찾기...',
    evolveHint: 'UI · 웹 개조 · macOS 제어 · Tier 2 셸 · 삭제 지원 · Git 타임머신 자동 보호',
    agentHint: '민감 클릭·전송·MCP 쓰기는 Level 2 승인 팝업으로 보호됩니다.',
    demoBadge: '내장 데모 (AI 키 연결)',
    autoLatest: '최신 자동',
    modelLabel: '모델',
    tabsLabel: '탭',
    activeGenesLabel: '활성 Gene',
  },
} as const;

export type MessageKey = keyof typeof DICT.en;

export function getInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem('emergent:locale');
    if (saved === 'en' || saved === 'ko') return saved;
  } catch {
    // ignore
  }
  return 'ko';
}

export function t(locale: Locale, key: MessageKey): string {
  return DICT[locale][key];
}
