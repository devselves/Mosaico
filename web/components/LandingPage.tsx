'use client';

import { useState, useRef, Suspense, useEffect, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import type { RTMClient } from 'agora-rtm';
import type {
  AgoraTokenData,
  ClientStartRequest,
  AgentResponse,
  AgoraRenewalTokens,
} from '../types/conversation';
import { ErrorBoundary } from './ErrorBoundary';
import { LoadingSkeleton } from './LoadingSkeleton';
import { QuickstartPreCallCard } from './QuickstartPreCallCard';
import { CommandCentrePanel } from './CommandCentrePanel';
import { TwinPanel } from './TwinPanel';
import { TeamPanel } from './TeamPanel';

// Dynamically import the ConversationComponent with ssr disabled
const ConversationComponent = dynamic(() => import('./ConversationComponent'), {
  ssr: false,
});

// Dynamically import AgoraRTCProvider (browser-only).
// The AgoraVoiceAI toolkit is initialized inside ConversationComponent after
// the RTC join succeeds, so this wrapper only needs to provide the RTC client.
const AgoraProvider = dynamic(
  async () => {
    const { AgoraRTCProvider, default: AgoraRTC } =
      await import('agora-rtc-react');
    return {
      default: function AgoraProviders({
        children,
      }: {
        children: React.ReactNode;
      }) {
        // useRef persists across StrictMode's simulated unmount/remount, so only
        // one RTC client is ever created per session (useMemo creates two in StrictMode).
        const clientRef = useRef<ReturnType<
          typeof AgoraRTC.createClient
        > | null>(null);
        if (!clientRef.current) {
          clientRef.current = AgoraRTC.createClient({
            mode: 'rtc',
            codec: 'vp8',
          });
        }
        return (
          <AgoraRTCProvider client={clientRef.current}>
            {children}
          </AgoraRTCProvider>
        );
      },
    };
  },
  { ssr: false },
);

export default function LandingPage({ memberName }: { memberName: string }) {
  const router = useRouter();
  const [showConversation, setShowConversation] = useState(false);

  // Preload heavy modules on mount so they're already cached when the user
  // clicks "Try it Now" — eliminates the ~1.8s dynamic-import delay.
  useEffect(() => {
    import('agora-rtc-react').catch(() => {});
    import('agora-rtm').catch(() => {});
  }, []);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agoraData, setAgoraData] = useState<AgoraTokenData | null>(null);
  const [rtmClient, setRtmClient] = useState<RTMClient | null>(null);
  const [agentJoinError, setAgentJoinError] = useState(false);

  const handleStartConversation = async () => {
    setIsLoading(true);
    setError(null);
    setAgentJoinError(false);

    try {
      // 1. Fetch RTC token + channel
      // console.log('Fetching Agora token...');
      const agoraResponse = await fetch('/api/generate-agora-token');
      if (agoraResponse.status === 401) {
        // The session ended; show the sign-in card instead of a failed call.
        router.refresh();
        return;
      }
      const responseData = await agoraResponse.json();
      // console.log('Agora token response: uid =', responseData.uid, 'channel =', responseData.channel);

      if (!agoraResponse.ok) {
        throw new Error(
          `Failed to generate Agora token: ${JSON.stringify(responseData)}`,
        );
      }

      // 2. Run agent invite and RTM setup in parallel — both only need the token response.
      //    RTM must be ready before ConversationComponent mounts so AgoraVoiceAI
      //    can subscribe immediately. Agent invite is non-fatal.
      const [agentData, rtm] = await Promise.all([
        // 2a. Start the AI agent
        fetch('/api/invite-agent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requester_id: responseData.uid,
            channel_name: responseData.channel,
          } as ClientStartRequest),
        })
          .then(async (res) => {
            if (!res.ok) {
              setAgentJoinError(true);
              return null;
            }
            return res.json() as Promise<AgentResponse>;
          })
          .catch((err) => {
            console.error('Failed to start conversation with agent:', err);
            setAgentJoinError(true);
            return null;
          }),

        // 2b. Set up RTM (dynamically imported to keep it client-only)
        (async () => {
          const { default: AgoraRTM } = await import('agora-rtm');
          const rtm: RTMClient = new AgoraRTM.RTM(
            process.env.NEXT_PUBLIC_AGORA_APP_ID!,
            responseData.uid,
          );
          await rtm.login({ token: responseData.token });
          await rtm.subscribe(responseData.channel);
          // console.log('RTM ready, channel:', responseData.channel);
          return rtm;
        })(),
      ]);

      // 3. All dependencies ready — store state and show conversation
      setRtmClient(rtm);
      setAgoraData({ ...responseData, agentId: agentData?.agent_id });
      setShowConversation(true);
    } catch (err) {
      setError('Failed to start conversation. Please try again.');
      console.error('Error starting conversation:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleTokenWillExpire = useCallback(
    async (uid: string): Promise<AgoraRenewalTokens> => {
      try {
        const channel = agoraData?.channel;
        if (!channel) {
          throw new Error('Missing channel for token renewal');
        }

        // RTC and RTM tokens are renewed independently:
        //   - RTC uses the browser client's assigned UID (passed in from ConversationComponent).
        //   - RTM uses the same UID that was used during RTM login (agoraData.uid).
        // Both are fetched in parallel to stay within the token-expiry grace-period window.
        const [rtcResponse, rtmResponse] = await Promise.all([
          fetch(`/api/generate-agora-token?channel=${channel}&uid=${uid}`),
          fetch(`/api/generate-agora-token?channel=${channel}&uid=${agoraData.uid}`),
        ]);
        const [rtcData, rtmData] = await Promise.all([
          rtcResponse.json(),
          rtmResponse.json(),
        ]);

        if (!rtcResponse.ok || !rtmResponse.ok) {
          throw new Error('Failed to generate renewal tokens');
        }

        return {
          rtcToken: rtcData.token,
          rtmToken: rtmData.token,
        };
      } catch (error) {
        console.error('Error renewing token:', error);
        throw error;
      }
    },
    [agoraData],
  );

  const handleEndConversation = async () => {
    // Stop the AI agent
    if (agoraData?.agentId) {
      try {
        // console.log('Stopping agent:', agoraData.agentId);
        const response = await fetch('/api/stop-conversation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ agent_id: agoraData.agentId }),
        });
        if (!response.ok) {
          console.error('Failed to stop agent:', await response.text());
        }
        // else console.log('Agent stopped successfully');
      } catch (error) {
        console.error('Error stopping agent:', error);
      }
    }

    // Tear down RTM — owned here since we created it here
    rtmClient?.logout().catch((err) => console.error('RTM logout error:', err));
    setRtmClient(null);
    setShowConversation(false);
  };

  // End a running call first, so the agent doesn't keep talking to an empty room.
  const handleSignOut = async () => {
    if (showConversation) await handleEndConversation();
    await fetch('/api/auth/signout', { method: 'POST' }).catch(() => {});
    router.refresh();
  };

  return (
    <div className="relative flex h-dvh min-h-screen flex-col overflow-hidden bg-background text-foreground">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-4 md:px-6">
        <span className="text-lg font-semibold tracking-[-0.025em]">
          Mosaico
        </span>
        <span className="truncate text-sm text-muted-foreground">
          Diet and health command centre
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <span className="hidden text-sm text-muted-foreground sm:inline">{memberName}</span>
          <button
            type="button"
            onClick={handleSignOut}
            className="rounded-md border border-border px-3 py-1 text-xs font-medium hover:bg-muted"
          >
            Sign out
          </button>
        </div>
      </header>

      {/* Below lg the page scrolls: voice area first, panels stacked under it. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        {/* Voice area: either shows the pre-call CTA or swaps in the live conversation experience. */}
        <div
          className={`flex min-h-[calc(100dvh-3.5rem)] flex-none flex-col lg:min-h-0 lg:flex-1 ${
            showConversation
              ? 'items-stretch justify-start'
              : 'items-center justify-center'
          }`}
        >
          <div
            className={`z-10 flex min-h-0 flex-1 flex-col ${
              showConversation
                ? 'h-full w-full max-w-none items-stretch gap-0 px-0 text-left'
                : 'w-full max-w-none items-center justify-center px-4 text-center'
            }`}
          >
            {!showConversation ? (
              <QuickstartPreCallCard
                isLoading={isLoading}
                error={error}
                onStartConversation={handleStartConversation}
              />
            ) : agoraData && rtmClient ? (
              <>
                {/* Non-fatal invite warning: the browser session can still render even if agent start failed. */}
                {agentJoinError && (
                  <div className="p-3 bg-destructive/10 rounded-md text-destructive text-sm max-w-sm">
                    Failed to connect with AI agent. The conversation may not work
                    as expected.
                  </div>
                )}
                {/* Browser-only conversation mount: RTC provider, error boundary, and lazy-loaded call UI. */}
                <Suspense fallback={<LoadingSkeleton />}>
                  <ErrorBoundary>
                    <AgoraProvider>
                      <ConversationComponent
                        agoraData={agoraData}
                        rtmClient={rtmClient}
                        onTokenWillExpire={handleTokenWillExpire}
                        onEndConversation={handleEndConversation}
                      />
                    </AgoraProvider>
                  </ErrorBoundary>
                </Suspense>
              </>
            ) : (
              /* Fallback if session bootstrap partially succeeded but required state is missing. */
              <p className="text-sm text-muted-foreground">
                Failed to load conversation data.
              </p>
            )}
          </div>
        </div>

        <aside className="flex shrink-0 flex-col gap-3 border-t border-border p-4 lg:w-80 lg:overflow-y-auto lg:border-l lg:border-t-0">
          {/* Its own boundary: a bad twin state must never take down the page or a live call. */}
          <ErrorBoundary
            fallback={<CommandCentrePanel title="Twin" note="The twin couldn't be shown. Refresh the page to try again." />}
          >
            <TwinPanel />
          </ErrorBoundary>
          <CommandCentrePanel
            title="Diet"
            note="Your kilocalories in against kilocalories burned will show here."
          />
          <CommandCentrePanel
            title="Activity"
            note="Your Strava activity will show here."
          />
          <CommandCentrePanel
            title="Orbit"
            note="The places you keep going to, and what you bought there, will show here."
          />
          <TeamPanel />

          {/* Attribution sits in the panel column so it never covers a panel. */}
          <footer className="mt-auto pt-2">
            <div className="flex items-center justify-end gap-2 text-muted-foreground">
              <span className="text-xs font-medium tracking-wide uppercase">
                Powered by
              </span>
              <a
                href="https://agora.io/en/"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-primary transition-colors"
                aria-label="Visit Agora's website"
              >
                <Image
                  src="/agora-logo-rgb-blue.svg"
                  alt="Agora"
                  width={86}
                  height={24}
                  priority
                  className="h-6 w-auto hover:opacity-80 transition-opacity translate-y-1"
                />
                <span className="sr-only">Agora</span>
              </a>
            </div>
          </footer>
        </aside>
      </div>
    </div>
  );
}
