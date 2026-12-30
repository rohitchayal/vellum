declare const __VELLUM_BUILD_VERSION__: number | undefined;

/**
 * Generated automatically for every build. Source and development keep 67 as the baseline;
 * the built app, server and service worker all use that build's numeric version.
 */
export const APP_VERSION: number =
  typeof __VELLUM_BUILD_VERSION__ !== "undefined" && __VELLUM_BUILD_VERSION__ !== undefined
    ? __VELLUM_BUILD_VERSION__
    : 67;
