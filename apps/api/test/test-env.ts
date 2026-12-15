/* Preloaded by `npm run test` (tsx --import). The API treats an unset NODE_ENV as
   production (src/env.ts); unit tests run under "development" unless told otherwise.
   Not "test": the sign-in tests read the on-screen login code (devCode), and since
   VULN-008 that is shown only when NODE_ENV is exactly "development". */
process.env.NODE_ENV ||= "development";
/* Payments are OFF in the suite unless a test turns them on itself. A developer's
   .env may say PAYMENTS_ENABLED=1 (the ClicToPay sandbox); dotenv never overwrites
   a key that is already present, so this blank wins over it. */
process.env.PAYMENTS_ENABLED ??= "";
