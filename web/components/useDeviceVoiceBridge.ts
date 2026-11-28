'use client';

import { useEffect, useRef } from 'react';
import AgoraRTC, { type IAgoraRTCClient, type IMicrophoneAudioTrack, type IRemoteAudioTrack } from 'agora-rtc-react';
import { encodeWav, newVoiceEvents, type VoiceCursor } from '@/lib/device/voice';

// Push-to-talk on the Mosaico (#44): while a call runs, the device's voice
// clips go into the call as the person's audio, and the agent's spoken reply
// goes back to the device's speaker.

const POLL_MS = 1000;
const WAIT_FOR_REPLY_MS = 15_000;
const MAX_REPLY_MS = 30_000;
// The agent can drop out of 'speaking' between sentences; only this much quiet ends the reply.
const END_OF_REPLY_MS = 700;
const PING_RETRY_MS = 5000;

type Props = {
  client: IAgoraRTCClient;
  /** True once the call is joined. */
  active: boolean;
  agentAudio: IRemoteAudioTrack | undefined;
  agentState: string | null;
  micTrack: IMicrophoneAudioTrack | null;
  micEnabled: boolean;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useDeviceVoiceBridge({ client, active, agentAudio, agentState, micTrack, micEnabled }: Props) {
  // The latest values, read from the running loop without restarting it.
  const live = useRef({ agentAudio, agentState, micTrack, micEnabled });
  live.current = { agentAudio, agentState, micTrack, micEnabled };

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor: VoiceCursor | null = null;
    const queue: string[] = [];
    let busy = false;

    async function waitFor(check: () => boolean, ms: number) {
      const until = Date.now() + ms;
      while (!stopped && !check() && Date.now() < until) await sleep(100);
      return !stopped && check();
    }

    /** Publish one clip into the call as the person's audio, with the browser mic paused. */
    async function playClip(path: string) {
      const res = await fetch(`/api/device${path}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`clip ${res.status}`);
      const ctx = new AudioContext();
      const audio = await ctx.decodeAudioData(await res.arrayBuffer());
      await ctx.close();

      const mic = live.current.micTrack;
      const micWasOn = live.current.micEnabled;
      const track = await AgoraRTC.createBufferSourceAudioTrack({ source: audio });
      try {
        await mic?.setEnabled(false);
        await client.publish(track);
        const done = new Promise<void>((resolve) => {
          track.on('source-state-change', (state) => state === 'stopped' && resolve());
        });
        track.startProcessAudioBuffer({ loop: false });
        await Promise.race([done, sleep(audio.duration * 1000 + 2000)]);
      } finally {
        await client.unpublish(track).catch(() => {});
        track.close();
        if (micWasOn) await mic?.setEnabled(true).catch(() => {});
      }
    }

    /** Record the agent's next spoken reply as 16 kHz mono WAV, or null if it doesn't speak. */
    async function recordReply(): Promise<Uint8Array | null> {
      const speaking = () => live.current.agentState === 'speaking';
      if (!(await waitFor(speaking, WAIT_FOR_REPLY_MS))) return null;
      const remote = live.current.agentAudio;
      if (!remote) return null;

      const ctx = new AudioContext();
      // Created outside a click, a context can start suspended; the call's start was the user's gesture.
      await ctx.resume().catch(() => {});
      const source = ctx.createMediaStreamSource(new MediaStream([remote.getMediaStreamTrack()]));
      // ponytail: ScriptProcessorNode is deprecated but needs no worklet file; move to an AudioWorklet if it's ever removed.
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const chunks: Float32Array[] = [];
      node.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      source.connect(node);
      node.connect(ctx.destination);
      try {
        let quietSince: number | null = null;
        await waitFor(() => {
          if (speaking()) quietSince = null;
          else quietSince ??= Date.now();
          return quietSince !== null && Date.now() - quietSince >= END_OF_REPLY_MS;
        }, MAX_REPLY_MS);
      } finally {
        source.disconnect();
        node.disconnect();
        await ctx.close();
      }
      return chunks.length ? encodeWav(chunks, ctx.sampleRate) : null;
    }

    async function handle(path: string) {
      await playClip(path);
      const wav = await recordReply();
      if (!wav || stopped) return;
      const res = await fetch('/api/device/audio', {
        method: 'POST',
        headers: { 'content-type': 'audio/wav' },
        body: wav as BodyInit,
      });
      if (!res.ok) throw new Error(`reply upload ${res.status}`);
      const { sent } = (await res.json()) as { sent?: boolean };
      if (!sent) console.warn('Device voice bridge: reply stored but not sent to the device (check MOSAICO_LAN_URL)');
    }

    async function drain() {
      if (busy) return;
      busy = true;
      while (!stopped && queue.length) {
        const path = queue.shift() as string;
        try {
          await handle(path);
        } catch (error) {
          console.warn('Device voice bridge:', error instanceof Error ? error.message : error);
        }
      }
      busy = false;
    }

    async function poll() {
      try {
        const res = await fetch(`/api/device/state${cursor ? `?since=${cursor.seq}` : ''}`, { cache: 'no-store' });
        if (res.ok) {
          const next = newVoiceEvents(await res.json(), cursor);
          cursor = next.cursor;
          queue.push(...next.clips);
          void drain();
        }
      } catch {
        // The device may be off the network for a moment; try again next tick.
      } finally {
        if (!stopped) timer = setTimeout(poll, POLL_MS);
      }
    }

    // Only bridge when a real device answers. Mock mode (or no device set up)
    // reports `mock: true` and stops here; a device that is briefly unreachable
    // is asked again, so it can join a call already running.
    async function ping() {
      try {
        const res = await fetch('/api/device/ping', { cache: 'no-store' });
        if (res.ok) {
          const body = (await res.json()) as { mock?: boolean };
          if (body.mock) return;
          if (!stopped) void poll();
          return;
        }
      } catch {
        // Unreachable for now.
      }
      if (!stopped) timer = setTimeout(ping, PING_RETRY_MS);
    }
    void ping();

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, client]);
}
