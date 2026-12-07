import base from "./playwright.config";
export default { ...base, webServer: undefined, testMatch: /zz-polish/, outputDir: "test-results-polish" };
