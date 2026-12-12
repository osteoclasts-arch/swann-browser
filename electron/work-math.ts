import type { SiteTool } from './site-tools';

function integer(v: unknown, min: number, max = 1e9) {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max)
    throw Error('누락되거나 유효하지 않은 숫자를 확인하세요.');
  return v;
}
function minute(v: unknown) {
  if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))
    throw Error('같은 날짜의 HH:MM 시각이 필요합니다.');
  return Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
}
const clock = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
export const workMath: SiteTool[] = [
  {
    name: 'schedule_gaps',
    description: '하루 중 일정과 이동·휴식을 제외하고 마감 전에 연속 작업을 할 수 있는 구간 계산',
    risk: 'low',
    args: {
      from: 'HH:MM',
      until: '마감 HH:MM',
      minutes: '필요 시간(분)',
      busy: '[[시작 HH:MM, 종료 HH:MM], ...] 같은 시간대, 이동과 휴식도 포함',
    },
    run: async (a) => {
      let cursor = minute(a.from);
      const end = minute(a.until),
        duration = integer(a.minutes, 1, 1440);
      if (!Array.isArray(a.busy) || a.busy.length > 200 || end <= cursor)
        throw Error('일정과 마감일을 확인하세요.');
      const blocked = a.busy
        .map((pair) => {
          if (!Array.isArray(pair) || pair.length !== 2) throw Error('시작과 끝을 입력하세요.');
          const start = minute(pair[0]),
            stop = minute(pair[1]);
          if (stop <= start) throw Error('날짜를 넘는 일정은 날짜별로 나누세요.');
          return [start, stop];
        })
        .sort((a, b) => a[0] - b[0]);
      const gaps = [];
      for (const [start, stop] of [...blocked, [end, end]]) {
        const until = Math.min(start, end);
        if (until - cursor >= duration)
          gaps.push({ from: clock(cursor), until: clock(until), minutes: until - cursor });
        cursor = Math.max(cursor, stop);
        if (cursor >= end) break;
      }
      return JSON.stringify(gaps);
    },
  },
  {
    name: 'compare_quotes',
    description:
      '스터디 장소나 SaaS 요금의 동일 기간·통화 총액 계산. 필수 조건 미확인 시 추천 제외. 실제 예약·구매 없음.',
    risk: 'low',
    args: {
      budget: '전체 예산 정수 또는 null',
      options:
        '[{name,price,units,fee,eligible}] price는 동일 통화 최소 단위 정수, units는 유료 좌석×개월 또는 대관 시간 등 양의 정수, fee 추가비, eligible은 공석·인원·장비·기능 모두 확인 시에만 true',
    },
    run: async (a) => {
      const budget = a.budget === null ? Infinity : integer(a.budget, 0, Number.MAX_SAFE_INTEGER);
      if (!Array.isArray(a.options) || a.options.length < 1 || a.options.length > 20)
        throw Error('비교할 후보 1~20개가 필요합니다.');
      const rows = a.options.map(({ name, price, units, fee, eligible }) => {
        if (typeof name !== 'string' || !name.trim() || name.length > 70)
          throw Error('후보 이름을 확인하세요.');
        const total = integer(
          integer(price, 0) * integer(units, 1) + integer(fee, 0),
          0,
          Number.MAX_SAFE_INTEGER,
        );
        return {
          name,
          total,
          withinBudget: total <= budget,
          recommendable: eligible === true && total <= budget,
        };
      });
      return JSON.stringify(
        rows.sort((a, b) => Number(b.recommendable) - Number(a.recommendable) || a.total - b.total),
      );
    },
  },
];
