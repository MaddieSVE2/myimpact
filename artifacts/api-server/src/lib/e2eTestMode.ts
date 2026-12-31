/**
 * E2E_TEST_MODE=1 is for the end-to-end tests. It mounts routes that hand out
 * sign-in tokens for any account and delete users, switches off rate limits
 * and stops emails being sent. It must never take effect on the live site.
 *
 * A live deployment is recognised by REPLIT_DEPLOYMENT=1, which Replit sets
 * there and nowhere else (the backup jobs rely on the same signal).
 */
type Env = Record<string, string | undefined>;

export const isLiveDeployment = (env: Env = process.env): boolean => env.REPLIT_DEPLOYMENT === "1";

/** True only where the test-only routes may answer. */
export const testOnlyRoutesEnabled = (env: Env = process.env): boolean =>
  env.E2E_TEST_MODE === "1" && !isLiveDeployment(env);

/**
 * Call first thing at start-up, before anything reads the flag. If the flag
 * is set in a live deployment it is removed, so every check of it across the
 * code sees it as off, and the mistake is logged. Returns true when it had
 * to do that.
 */
export function dropE2eTestModeWhenLive(env: Env = process.env): boolean {
  if (env.E2E_TEST_MODE === undefined || !isLiveDeployment(env)) return false;
  delete env.E2E_TEST_MODE;
  console.error(
    "[SECURITY] E2E_TEST_MODE is set in a live deployment and has been ignored. " +
      "Remove it from the deployment's settings: it is for the end-to-end tests only.",
  );
  return true;
}
