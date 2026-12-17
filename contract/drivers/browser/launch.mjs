// Starts Chromium for a contract driver.
//
// CI uses the Chromium of `npx playwright install chromium`. On a machine
// without it, set PW_CHANNEL (for example chrome) or PW_EXECUTABLE_PATH
// (for example /usr/bin/chromium). With no variable, the driver tries the
// Playwright Chromium, then the chrome channel, then /usr/bin/chromium.
import { chromium } from "playwright";

export async function launch() {
  const choices = process.env.PW_EXECUTABLE_PATH
    ? [{ executablePath: process.env.PW_EXECUTABLE_PATH }]
    : process.env.PW_CHANNEL
      ? [{ channel: process.env.PW_CHANNEL }]
      : [{}, { channel: "chrome" }, { executablePath: "/usr/bin/chromium" }];
  let last;
  for (const choice of choices) {
    try {
      return await chromium.launch({ headless: true, ...choice });
    } catch (error) {
      last = error;
    }
  }
  throw last;
}
