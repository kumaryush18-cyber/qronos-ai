import { recordModelFailureLog } from "./db";
import { PARTICLE_MODEL_ID, redactParticleErrorText, type ParticleFailureKind } from "./particleErrors";

export type ParticleFailureLogInput = {
  sourceId?: string;
  sourceLabel?: string;
  credentialSlot?: number;
  httpStatus?: number;
  failureKind: ParticleFailureKind;
  retryable?: boolean;
  message: string;
  secrets?: string[];
};

/** Writes a credential-redacted raw Agentastic diagnostic for the Particle admin tab. */
export async function recordParticleFailure(input: ParticleFailureLogInput): Promise<void> {
  const callerMessage = redactParticleErrorText(input.message, input.secrets);
  await recordModelFailureLog(PARTICLE_MODEL_ID, {
    sourceType: "provider",
    sourceId: (input.sourceId || "agentastic").slice(0, 96),
    sourceLabel: (input.sourceLabel || "Particle 1 (Agentastic)").slice(0, 128),
    credentialSlot: input.credentialSlot,
    httpStatus: input.httpStatus,
    failureKind: input.failureKind,
    retryable: input.retryable !== false,
    callerMessage,
  }).catch(() => undefined);
}
