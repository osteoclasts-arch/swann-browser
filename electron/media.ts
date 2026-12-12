import type { WebContents } from 'electron';

export function silenceAgent(wc: WebContents) {
  wc.setAudioMuted(true);
  wc.on('did-start-navigation', () => wc.setAudioMuted(true));
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
}

// Never toggle playback, captions, or transcript panels in the user's tab.
async function captions(background: boolean) {
  const youtube = /(^|\.)youtube\.com$/.test(location.hostname);
  const wait = () => new Promise(resolve => setTimeout(resolve, 250));
  let opened = false;
  for (let i = 0; i < (background ? 20 : 1); i++) {
    for (const video of document.querySelectorAll('video')) {
      for (const track of Array.from(video.textTracks)) {
        if (!['subtitles', 'captions'].includes(track.kind)) continue;
        if (background && track.mode === 'disabled') track.mode = 'hidden';
        if (track.cues?.length) {
          return Array.from(track.cues, cue => '[' + Math.floor(cue.startTime) + 's] ' + (cue as VTTCue).text).join('\n');
        }
      }
    }
    if (youtube) {
      const lines = document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model');
      if (lines.length) return Array.from(lines, row => row.textContent?.trim()).join('\n').trim();
      if (background && !opened) {
        if (i === 2) document.querySelector<HTMLElement>('ytd-watch-metadata #description-inline-expander #expand')?.click();
        const button = document.querySelector<HTMLButtonElement>('ytd-video-description-transcript-section-renderer button, button[aria-label="Show transcript"], button[aria-label="스크립트 표시"]');
        if (button) { button.click(); opened = true; }
      }
    }
    if (background) await wait();
  }
  return '';
}

export async function readCaptions(wc: WebContents, background: boolean) {
  const url = wc.getURL();
  const text = await wc.executeJavaScriptInIsolatedWorld(321, [
    {code: '(' + captions.toString() + ')(' + background + ').then(t=>t.slice(0,24001))'}
  ]).catch(() => '');
  return !wc.isDestroyed() && wc.getURL() === url ? text as string : '';
}
