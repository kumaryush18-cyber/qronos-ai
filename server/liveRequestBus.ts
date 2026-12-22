/** In-process fan-out of newly recorded usage events to admin SSE subscribers. */
export type LiveRequestEvent = {
  requestId: string;
  userId: number;
  apiKeyId?: number;
  modelId: string;
  status: "success" | "rejected" | "provider_error" | "cancelled";
  source: "api" | "playground";
  /** Which client sent the request: the editor extension, the terminal CLI, or an unknown API caller. */
  client?: "code" | "cli" | "api";
  stream: boolean;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  chargeNanos: number;
  sourceIpHash?: string;
  latencyMs?: number;
  errorMessage?: string;
  rawErrorMessage?: string;
  provider?: string;
  credentialSlot?: number;
  outcome?: "success" | "truncated" | "client_disconnected" | "upstream_error" | "rejected";
  stopReason?: string | null;
  ttftMs?: number | null;
  durationMs?: number | null;
  createdAt: Date;
  userName?: string | null;
  reasoningReturned?: boolean;
  partnerId?: number | null;
  partnerEndUserId?: string | null;
  partnerApiKeyId?: number | null;
  partnerName?: string | null;
  partnerKeyLabel?: string | null;
  partnerBillingKeyGroup?: string | null;
};

type Listener = (event: LiveRequestEvent) => void;

const listeners = new Set<Listener>();

export function subscribeLiveRequests(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function publishLiveRequest(event: LiveRequestEvent) {
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch {
      // A slow or failed subscriber must not block usage recording.
    }
  }
}

export function liveRequestSubscriberCount() {
  return listeners.size;
}
