import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SiteTool } from './site-tools';

function text(value: unknown, limit: number) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    Array.from(value).length > limit ||
    /[\x00-\x1f]/.test(value)
  )
    throw Error('한 줄에 1~' + limit + '자까지 입력하세요.');
  return value.trim().replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
async function save(kind: string, body: string) {
  const dir = path.join(os.homedir(), 'Downloads', 'Swann');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, kind + '-' + randomUUID().slice(0, 8) + '.svg');
  await writeFile(
    file,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350" width="1080" height="1350" font-family="Helvetica Neue, Apple SD Gothic Neo, sans-serif">' +
      body +
      '</svg>',
    { flag: 'wx', mode: 0o600 },
  );
  return '편집 가능한 SVG 시안 저장 완료 ' + file;
}

export const drafts: SiteTool[] = [
  {
    name: 'poster_draft',
    description: '4:5 행사 포스터 SVG 시안을 다운로드/Swann에 새 파일로 저장. 기존 파일 변경이나 게시 없음.',
    args: {
      title: '행사명 12자 이내',
      subtitle: '부제 25자 이내',
      when: '일시 28자 이내',
      where: '장소 28자 이내',
      tone: 'ink 또는 paper',
    },
    risk: 'high',
    run: async (a) => {
      const ink = a.tone === 'ink';
      const lines = Array.from(
        { length: 36 },
        (_, i) =>
          `<path d="M-30 ${425 + i * 11} C310 ${1020 - i * 12} 680 ${184 + i * 5} 1110 ${626 + i * 10}"/>`,
      ).join('');
      return save(
        'poster',
        `<rect width="1080" height="1350" fill="${ink ? '#1b1b20' : '#f5f1ea'}"/>
 <g fill="${ink ? '#f1efe9' : '#201f22'}">
 <text x="68" y="158" font-size="76" letter-spacing="-3" font-weight="600">${text(a.title, 12)}</text>
 <text x="72" y="227" font-size="34">${text(a.subtitle, 25)}</text>
 <g fill="none" stroke="${ink ? '#d4bb93' : '#384b7a'}" stroke-width="2">${lines}</g>
 <rect x="72" y="1092" width="936" height="2"/>
 <text x="72" y="1173" font-size="32">${text(a.when, 28)}</text>
 <text x="72" y="1230" font-size="32">${text(a.where, 28)}</text></g>`,
      );
    },
  },
  {
    name: 'room_draft',
    description:
      '사진이나 설명에 근거한 비축척 공간 배치 초안 SVG를 다운로드/Swann에 새 파일로 저장. 미확인 공간은 비워 두세요.',
    args: {
      rooms:
        '1~12개 배열 [{name:방 이름 8자 이내,x:0~100,y:0~100,w:너비,h:높이}] 좌상단 원점, 100×100 범위, 겹치지 않게',
      note: '가정과 미확인 사항 35자 이내',
    },
    risk: 'high',
    run: async (a) => {
      if (!Array.isArray(a.rooms) || !a.rooms.length || a.rooms.length > 12)
        throw Error('공간은 1~12개로 지정하세요.');
      const rects: { x: number; y: number; w: number; h: number }[] = [];
      const rooms = a.rooms
        .map(({ x, y, w, h, name }) => {
          if (
            ![x, y, w, h].every(Number.isFinite) ||
            x < 0 ||
            y < 0 ||
            w < 8 ||
            h < 8 ||
            x + w > 100 ||
            y + h > 100 ||
            rects.some((r) => x < r.x + r.w && x + w > r.x && y < r.y + r.h && y + h > r.y)
          )
            throw Error('공간 좌표와 겹침을 확인하세요.');
          rects.push({ x, y, w, h });
          const label = text(name, 8);
          return `<rect x="${x * 9}" y="${y * 9}" width="${w * 9}" height="${h * 9}" stroke="#252525" stroke-width="3" fill="#eeece7"/><text x="${(x + w / 2) * 9}" y="${(y + h / 2) * 9}" text-anchor="middle" dominant-baseline="middle" font-size="${Math.min(27, (w * 8) / Array.from(name).length)}">${label}</text>`;
        })
        .join('');
      return save(
        'rooms',
        `<rect width="1080" height="1350" fill="white"/><text x="90" y="110" font-size="42">공간 배치 초안</text><text x="90" y="168" font-size="26">비축척 추정도 · 현장 실측 필요 · 시공용으로 사용할 수 없음</text><g transform="translate(90 245)">${rooms}</g><text x="90" y="1244" font-size="24">${text(a.note, 35)}</text>`,
      );
    },
  },
];
