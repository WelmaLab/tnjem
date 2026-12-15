/* SERVER-ONLY, RECETTE ONLY. The calls the student UI can never make, for the
   ClicToPay « Cahier des recettes » (CTP-06: register.do with a parameter
   missing). Used by tools/clictopay-recette/ and nothing else.

   Refuses unless the adapter runs against the TEST sandbox: a malformed order
   never reaches production. It still goes through the adapter, so the call is
   logged in our own recette log like every other one (ClicToPay rejects results
   made with Postman or similar tools). */

import { ClicToPayProvider, clicToPayFromEnv, type CallResult, type Registered } from "./clictopay";

export async function registerRaw(
  params: Record<string, string>,
  opts: { provider?: ClicToPayProvider; ctpCase?: string } = {},
): Promise<CallResult<Registered>> {
  const provider = opts.provider ?? clicToPayFromEnv();
  if (provider.env !== "test") throw new Error("[Tnajem] registerRaw runs only with CLICTOPAY_ENV=test");
  return provider.registerUnchecked(params, { ctpCase: opts.ctpCase });
}
