// 사이트 채팅 work 모드의 첨부: 에이전트(DeepSeek Flash)는 이미지를 못 보므로 글자로 바꿔 넘긴다.
//  - 텍스트·코드 파일은 그대로 읽고, 사진은 맥 내장 OCR(Vision), PDF는 PDFKit으로 글자를 뽑는다.
//  - 한글 문서(hwp·docx 등)와 글자가 없는 사진·스캔 PDF는 읽지 못한다고 알려 준다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface AttachmentInfo {
  name: string;
  kind: 'text' | 'image' | 'pdf' | 'unsupported';
  text: string;
  note: string;   // 사용자에게 보일 한 줄(잘렸다, 읽지 못했다 등)
}

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_CHARS = 20_000;
const TEXT_EXT = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'log', 'yaml', 'yml', 'js', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'cpp', 'h', 'swift', 'go', 'rs', 'sql', 'sh', 'css']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'heic', 'webp', 'gif', 'bmp', 'tiff']);

const OCR_JS = `ObjC.import('Vision'); ObjC.import('Foundation');
function run(argv) {
  const url = $.NSURL.fileURLWithPath(argv[0]);
  const handler = $.VNImageRequestHandler.alloc.initWithURLOptions(url, $.NSDictionary.dictionary);
  const req = $.VNRecognizeTextRequest.alloc.init;
  req.recognitionLanguages = $(['ko-KR', 'en-US']);
  req.recognitionLevel = 0;
  if (!handler.performRequestsError($.NSArray.arrayWithObject(req), null)) return '';
  const rs = req.results, out = [];
  for (let i = 0; i < rs.count; i++) out.push(ObjC.unwrap(rs.objectAtIndex(i).topCandidates(1).objectAtIndex(0).string));
  return out.join('\\n');
}`;

const PDF_JS = `ObjC.import('PDFKit'); ObjC.import('Foundation');
function run(argv) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  return doc ? (ObjC.unwrap(doc.string) || '') : '';
}`;

const jxa = async (script: string, file: string) =>
  (await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, file], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

export async function extractAttachment(name: string, base64: string): Promise<AttachmentInfo> {
  const safe = path.basename(String(name || 'file')).replace(/[^\w.\-가-힣]/g, '_').slice(0, 80) || 'file';
  const ext = safe.split('.').pop()?.toLowerCase() || '';
  const bytes = Buffer.from(String(base64 || ''), 'base64');
  if (bytes.length === 0) return { name: safe, kind: 'unsupported', text: '', note: '빈 파일이에요' };
  if (bytes.length > MAX_BYTES) return { name: safe, kind: 'unsupported', text: '', note: '15MB보다 커서 읽지 못했어요' };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swann-attach-'));
  const file = path.join(dir, safe);
  try {
    fs.writeFileSync(file, bytes);
    const done = (kind: AttachmentInfo['kind'], raw: string, empty: string): AttachmentInfo => {
      const text = raw.trim();
      if (!text) return { name: safe, kind, text: '', note: empty };
      return { name: safe, kind, text: text.length > MAX_CHARS ? text.slice(0, MAX_CHARS-3000) + '\n[중간 생략]\n' + text.slice(-2900) : text, note: text.length > MAX_CHARS ? '앞뒤 발췌 · 중간 생략' : '' };
    };
    if (TEXT_EXT.has(ext)) return done('text', bytes.toString('utf8'), '내용이 비어 있어요');
    if (IMAGE_EXT.has(ext)) return done('image', await jxa(OCR_JS, file), '사진에서 글자를 찾지 못했어요. 공간이나 사물은 사진 분석을 눌러 확인하세요');
    if (ext === 'pdf') return done('pdf', await jxa(PDF_JS, file), '글자를 읽지 못했어요(스캔한 PDF일 수 있어요). 사진으로 찍어 첨부하면 글자를 인식해요');
    return { name: safe, kind: 'unsupported', text: '', note: `.${ext || '?'} 형식은 아직 읽지 못해요(텍스트·사진·PDF만)` };
  } catch (err) {
    return { name: safe, kind: 'unsupported', text: '', note: `읽는 중 오류: ${err instanceof Error ? err.message.slice(0, 80) : String(err)}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
