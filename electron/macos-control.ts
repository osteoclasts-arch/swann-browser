import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { McpToolInfo } from '../shared/types';

const execFileAsync = promisify(execFile);

export interface BluetoothDeviceInfo {
  name: string;
  address: string;
  connected: boolean;
  battery?: string;
  minorType?: string;
}

export interface MacAudioStatus {
  outputVolume: number;
  outputMuted: boolean;
}

async function runCmd(cmd: string, args: string[], timeout = 8000): Promise<string> {
  const { stdout } = await execFileAsync(cmd, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

async function findBlueutil(): Promise<string | null> {
  for (const p of ['/opt/homebrew/bin/blueutil', '/usr/local/bin/blueutil']) {
    try {
      await runCmd(p, ['--version'], 2000);
      return p;
    } catch {
      // try next
    }
  }
  return null;
}

// List paired & connected Bluetooth devices (blueutil -> IOBluetooth JXA -> system_profiler fallback)
export async function listBluetoothDevices(): Promise<{
  devices: BluetoothDeviceInfo[];
  source: string;
  hint?: string;
}> {
  if (process.platform !== 'darwin') {
    return { devices: [], source: 'unsupported', hint: 'macOS 전용 기능입니다.' };
  }

  // 1) blueutil if user has it installed (fastest & most reliable)
  const blueutil = await findBlueutil();
  if (blueutil) {
    try {
      const raw = await runCmd(blueutil, ['--paired', '--format', 'json']);
      const parsed = JSON.parse(raw) as Array<{
        name?: string;
        address?: string;
        connected?: boolean;
      }>;
      return {
        source: 'blueutil',
        devices: parsed.map((d) => ({
          name: d.name || d.address || 'Unknown Device',
          address: d.address || '',
          connected: Boolean(d.connected),
        })),
      };
    } catch {
      // fallback
    }
  }

  // 2) Native macOS IOBluetooth via JXA (zero external dependencies)
  try {
    const jxa = `
      ObjC.import('IOBluetooth');
      const list = $.IOBluetoothDevice.pairedDevices;
      const out = [];
      if (list) {
        const count = list.count;
        for (let i = 0; i < count; i++) {
          const d = list.objectAtIndex(i);
          out.push({
            name: ObjC.unwrap(d.name) || ObjC.unwrap(d.addressString) || 'Unknown',
            address: ObjC.unwrap(d.addressString) || '',
            connected: Boolean(d.isConnected),
          });
        }
      }
      JSON.stringify(out);
    `;
    const raw = await runCmd('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa]);
    const devices = JSON.parse(raw || '[]') as BluetoothDeviceInfo[];
    if (devices.length > 0) {
      return { source: 'IOBluetooth', devices };
    }
  } catch {
    // fallback to system_profiler
  }

  // 3) system_profiler SPBluetoothDataType (works even before IOBluetooth TCC grant)
  try {
    const raw = await runCmd('/usr/sbin/system_profiler', ['SPBluetoothDataType', '-json'], 10_000);
    const json = JSON.parse(raw) as {
      SPBluetoothDataType?: Array<{
        device_connected?: Array<Record<string, Record<string, string>>>;
        device_not_connected?: Array<Record<string, Record<string, string>>>;
      }>;
    };
    const root = json.SPBluetoothDataType?.[0];
    const devices: BluetoothDeviceInfo[] = [];

    const ingest = (arr: Array<Record<string, Record<string, string>>> | undefined, connected: boolean) => {
      if (!arr) return;
      for (const entry of arr) {
        for (const [name, meta] of Object.entries(entry)) {
          devices.push({
            name,
            address: meta?.device_address || '',
            connected,
            battery:
              meta?.device_batteryLevelMain ||
              meta?.device_batteryLevelLeft ||
              meta?.device_batteryLevelCase,
            minorType: meta?.device_minorType,
          });
        }
      }
    };

    ingest(root?.device_connected, true);
    ingest(root?.device_not_connected, false);
    return {
      source: 'system_profiler',
      devices,
      hint:
        devices.length === 0
          ? 'macOS 시스템 설정 → 개인정보 보호 및 보안 → 블루투스에서 앱 권한을 허용해 주세요.'
          : undefined,
    };
  } catch (err) {
    return {
      devices: [],
      source: 'error',
      hint: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function toggleBluetoothDeviceConnection(
  nameOrAddress: string,
  action: 'connect' | 'disconnect'
): Promise<{ ok: boolean; device?: string; message: string }> {
  if (process.platform !== 'darwin') {
    return { ok: false, message: 'macOS 전용 기능입니다.' };
  }
  const rawInput = nameOrAddress.trim();
  const needle = rawInput.toLowerCase();
  if (!needle || rawInput.startsWith('-')) return { ok: false, message: '기기 이름 또는 주소를 지정해 주세요.' };

  const blueutil = await findBlueutil();
  if (blueutil) {
    const { devices } = await listBluetoothDevices();
    const match = devices.find(
      (d) =>
        d.address.toLowerCase() === needle ||
        d.name.toLowerCase().includes(needle)
    );
    const targetAddr = (match?.address || rawInput).trim();
    const isBtMac = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$|^[0-9a-f]{12}$/i.test(targetAddr);
    if (!targetAddr || targetAddr.startsWith('-') || (!match && !isBtMac)) {
      return { ok: false, message: '유효하지 않은 블루투스 기기 이름 또는 MAC 주소입니다.' };
    }
    try {
      await runCmd(blueutil, [action === 'disconnect' ? '--disconnect' : '--connect', targetAddr]);
      return {
        ok: true,
        device: match?.name || targetAddr,
        message: `${match?.name || targetAddr} ${action === 'disconnect' ? '연결을 해제했습니다.' : '연결을 시도했습니다.'}`,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  // Native macOS IOBluetooth via JXA
  try {
    const jxa = `
      ObjC.import('IOBluetooth');
      const needle = ${JSON.stringify(needle)};
      const list = $.IOBluetoothDevice.pairedDevices;
      let matched = null;
      if (list) {
        const count = list.count;
        for (let i = 0; i < count; i++) {
          const d = list.objectAtIndex(i);
          const name = (ObjC.unwrap(d.name) || '').toLowerCase();
          const addr = (ObjC.unwrap(d.addressString) || '').toLowerCase();
          if (addr === needle || name.includes(needle)) {
            matched = d;
            break;
          }
        }
      }
      if (!matched) {
        JSON.stringify({ ok: false, message: '일치하는 페어링 기기를 찾지 못했습니다. (시스템 설정 → 블루투스 권한 확인 또는 brew install blueutil 권장)' });
      } else {
        const status = ${action === 'disconnect' ? 'matched.closeConnection' : 'matched.openConnection'};
        JSON.stringify({
          ok: status === 0,
          device: ObjC.unwrap(matched.name) || needle,
          message: status === 0
            ? (ObjC.unwrap(matched.name) + (${JSON.stringify(action === 'disconnect' ? ' 연결 해제 완료' : ' 연결 완료')}))
            : ('IOBluetooth 상태 코드: ' + status + ' (블루투스 권한을 확인하거나 brew install blueutil을 설치해 주세요)')
        });
      }
    `;
    const raw = await runCmd('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa]);
    return JSON.parse(raw) as { ok: boolean; device?: string; message: string };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function controlBluetoothPower(
  state: 'on' | 'off' | 'status'
): Promise<{ ok: boolean; power?: boolean; message: string }> {
  if (process.platform !== 'darwin') {
    return { ok: false, message: 'macOS 전용 기능입니다.' };
  }
  const blueutil = await findBlueutil();
  if (blueutil) {
    try {
      if (state === 'status') {
        const out = await runCmd(blueutil, ['--power']);
        const on = out.trim() === '1';
        return { ok: true, power: on, message: `블루투스 상태: ${on ? '켜짐' : '꺼짐'}` };
      }
      await runCmd(blueutil, ['--power', state === 'on' ? '1' : '0']);
      return {
        ok: true,
        power: state === 'on',
        message: `맥북 블루투스를 ${state === 'on' ? '켰습니다.' : '껐습니다.'}`,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  return {
    ok: false,
    message:
      'macOS 블루투스 전체 전원 토글은 Homebrew의 blueutil이 필요합니다 (터미널에서 `brew install blueutil` 실행 시 자동 연동). 개별 헤드폰 연결 해제는 바로 동작합니다.',
  };
}

export async function getMacAudioStatus(): Promise<MacAudioStatus> {
  if (process.platform !== 'darwin') return { outputVolume: 50, outputMuted: false };
  try {
    const raw = await runCmd('/usr/bin/osascript', ['-e', 'get volume settings']);
    const volMatch = raw.match(/output volume:(\d+)/i);
    const muteMatch = raw.match(/output muted:(true|false)/i);
    return {
      outputVolume: volMatch ? parseInt(volMatch[1], 10) : 50,
      outputMuted: muteMatch ? muteMatch[1].toLowerCase() === 'true' : false,
    };
  } catch {
    return { outputVolume: 50, outputMuted: false };
  }
}

export async function setMacAudio(opts: {
  volume?: number;
  muted?: boolean;
}): Promise<{ ok: boolean; status: MacAudioStatus }> {
  if (process.platform !== 'darwin') {
    return { ok: false, status: { outputVolume: 50, outputMuted: false } };
  }
  const parts: string[] = [];
  if (typeof opts.volume === 'number') {
    const clamped = Math.max(0, Math.min(100, Math.round(opts.volume)));
    parts.push(`set volume output volume ${clamped}`);
  }
  if (typeof opts.muted === 'boolean') {
    parts.push(`set volume output muted ${opts.muted ? 'true' : 'false'}`);
  }
  if (parts.length > 0) {
    await runCmd('/usr/bin/osascript', ['-e', parts.join('\n')]);
  }
  return { ok: true, status: await getMacAudioStatus() };
}

export async function runMacShortcut(name: string): Promise<{ ok: boolean; output?: string; error?: string }> {
  if (process.platform !== 'darwin') return { ok: false, error: 'macOS 전용 기능입니다.' };
  const cleanName = name.trim();
  if (!cleanName || cleanName.startsWith('-')) {
    return { ok: false, error: '유효하지 않은 단축어 이름입니다.' };
  }
  try {
    const output = await runCmd('/usr/bin/shortcuts', ['run', '--', cleanName], 20_000);
    return { ok: true, output: output || `"${cleanName}" 단축어 실행 완료` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export const MACOS_MCP_SERVER_ID = 'emergent-macos';
export const MACOS_MCP_SERVER_NAME = 'macOS Hardware & Audio (내장)';

export const MACOS_MCP_TOOLS: McpToolInfo[] = [
  {
    serverId: MACOS_MCP_SERVER_ID,
    serverName: MACOS_MCP_SERVER_NAME,
    name: 'bt_list_devices',
    description: '맥북에 페어링·연결된 블루투스 기기(에어팟, 헤드폰 등) 목록을 조회합니다.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    serverId: MACOS_MCP_SERVER_ID,
    serverName: MACOS_MCP_SERVER_NAME,
    name: 'bt_disconnect',
    description: '지정한 블루투스 헤드폰/기기의 연결을 즉시 해제합니다.',
    inputSchema: {
      type: 'object',
      properties: { device: { type: 'string', description: '기기 이름(예: AirPods, Sony) 또는 MAC 주소' } },
      required: ['device'],
    },
  },
  {
    serverId: MACOS_MCP_SERVER_ID,
    serverName: MACOS_MCP_SERVER_NAME,
    name: 'bt_connect',
    description: '지정한 블루투스 헤드폰/기기를 연결합니다.',
    inputSchema: {
      type: 'object',
      properties: { device: { type: 'string', description: '기기 이름 또는 MAC 주소' } },
      required: ['device'],
    },
  },
  {
    serverId: MACOS_MCP_SERVER_ID,
    serverName: MACOS_MCP_SERVER_NAME,
    name: 'bt_power',
    description: '맥북 블루투스 전원을 켜거나 끕니다 (on / off / status).',
    inputSchema: {
      type: 'object',
      properties: { state: { type: 'string', enum: ['on', 'off', 'status'] } },
      required: ['state'],
    },
  },
  {
    serverId: MACOS_MCP_SERVER_ID,
    serverName: MACOS_MCP_SERVER_NAME,
    name: 'audio_get',
    description: '현재 맥북 출력 볼륨(%)과 음소거 상태를 조회합니다.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    serverId: MACOS_MCP_SERVER_ID,
    serverName: MACOS_MCP_SERVER_NAME,
    name: 'audio_set',
    description: '맥북 출력 볼륨(0~100) 또는 음소거(muted: true/false)를 제어합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        volume: { type: 'number' },
        muted: { type: 'boolean' },
      },
    },
  },
  {
    serverId: MACOS_MCP_SERVER_ID,
    serverName: MACOS_MCP_SERVER_NAME,
    name: 'run_shortcut',
    description: 'macOS 단축어(Shortcuts) 앱의 지정된 단축어를 실행합니다.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
    },
  },
];

export async function callMacosTool(
  toolName: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  if (toolName === 'bt_list_devices') {
    return { ok: true, content: await listBluetoothDevices() };
  }
  if (toolName === 'bt_disconnect') {
    const res = await toggleBluetoothDeviceConnection(String(args.device || ''), 'disconnect');
    return res.ok ? { ok: true, content: res } : { ok: false, error: res.message };
  }
  if (toolName === 'bt_connect') {
    const res = await toggleBluetoothDeviceConnection(String(args.device || ''), 'connect');
    return res.ok ? { ok: true, content: res } : { ok: false, error: res.message };
  }
  if (toolName === 'bt_power') {
    const st = (args.state as 'on' | 'off' | 'status') || 'status';
    const res = await controlBluetoothPower(st);
    return res.ok ? { ok: true, content: res } : { ok: false, error: res.message };
  }
  if (toolName === 'audio_get') {
    return { ok: true, content: await getMacAudioStatus() };
  }
  if (toolName === 'audio_set') {
    const res = await setMacAudio({
      volume: typeof args.volume === 'number' ? args.volume : undefined,
      muted: typeof args.muted === 'boolean' ? args.muted : undefined,
    });
    return { ok: res.ok, content: res.status };
  }
  if (toolName === 'run_shortcut') {
    const res = await runMacShortcut(String(args.name || ''));
    return res.ok ? { ok: true, content: res.output } : { ok: false, error: res.error };
  }
  return { ok: false, error: `알 수 없는 macOS 도구: ${toolName}` };
}
