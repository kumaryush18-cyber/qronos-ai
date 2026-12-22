import { AsyncLocalStorage } from "node:async_hooks";

export type PartnerRequestContext = {
  partnerId?: number;
  partnerApiKeyId?: number | null;
  partnerEndUserId?: string | null;
  partnerWalletGroup?: "payg" | "token_plan" | null;
  partnerName?: string | null;
  partnerBillingKeyGroup?: string | null;
};

const partnerRequestStorage = new AsyncLocalStorage<PartnerRequestContext>();

/** Wrap each request so partner identity can be read by recordUsage without threading it through every call. */
export function partnerRequestContextMiddleware(_req: unknown, _res: unknown, next: () => void) {
  partnerRequestStorage.run({}, () => next());
}

export function setPartnerRequestContext(context: PartnerRequestContext) {
  const store = partnerRequestStorage.getStore();
  if (store) Object.assign(store, context);
}

export function getPartnerRequestContext(): PartnerRequestContext {
  return partnerRequestStorage.getStore() ?? {};
}
