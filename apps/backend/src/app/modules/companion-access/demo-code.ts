/**
 * The code that volunteers enter in an unpaid demo workspace. Such a workspace sends nothing, so the page
 * shows this code instead. Anyone with a link can therefore sign in as anyone in that workspace, so this
 * access ends soon, and removing the demo data ends it at once (`removeDemoData` in `demo-seed.ts`).
 */
export const DEMO_VERIFY_CODE = '123456';

/** How long a phone stays signed in after that code. */
export const DEMO_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
