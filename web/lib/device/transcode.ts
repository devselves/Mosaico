import { spawn } from 'child_process';

// The Mosaico's audio player plays MP3 fetched over HTTP, but not WAV (checked on
// the board on 2026-11-28: a 16-bit mono 16 kHz WAV stops after about a second,
// the same speech as MP3 plays). So the agent's reply is converted with ffmpeg on
// the Mac before the device fetches it.

export type Transcode = (wav: Uint8Array) => Promise<Uint8Array | null>;

/** WAV in, MP3 out (mono, 16 kHz, 48 kbit/s); null if ffmpeg is missing, fails or takes over 10 s. */
export const wavToMp3: Transcode = (wav) =>
  new Promise((resolve) => {
    let done = false;
    const out: Buffer[] = [];
    const finish = (value: Uint8Array | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const ffmpeg = spawn(
      process.env.FFMPEG_PATH?.trim() || 'ffmpeg',
      ['-v', 'error', '-f', 'wav', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-b:a', '48k', '-f', 'mp3', 'pipe:1'],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const timer = setTimeout(() => {
      ffmpeg.kill('SIGKILL');
      finish(null);
    }, 10_000);
    ffmpeg.on('error', () => finish(null));
    ffmpeg.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    ffmpeg.on('close', (code) => finish(code === 0 && out.length > 0 ? new Uint8Array(Buffer.concat(out)) : null));
    ffmpeg.stdin.on('error', () => finish(null));
    ffmpeg.stdin.end(Buffer.from(wav));
  });
