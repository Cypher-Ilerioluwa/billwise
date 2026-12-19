// Single source of truth for the running build. Bump with `npm run release -- 0.3.0` (see scripts/bump-version.mjs),
// which also updates version.json and the service worker so every device can detect and apply the update.
export const APP_BUILD = '0.2.0';
