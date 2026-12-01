#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const DEFAULT_REGISTER_URL = 'https://release-admin.uniclipboard.app/api/releases/register';
const DEFAULT_MAX_TESTFLIGHT_ATTEMPTS = 20;
const DEFAULT_TESTFLIGHT_RETRY_DELAY_MS = 30_000;
const DEFAULT_MAX_TRANSIENT_ATTEMPTS = 4;
const DEFAULT_TRANSIENT_RETRY_BASE_DELAY_MS = 5_000;
const MAX_TRANSIENT_RETRY_DELAY_MS = 30_000;

const TESTFLIGHT_NOT_CONFIGURED_RE = /TestFlight integration is not configured/i;
const TESTFLIGHT_NOT_VISIBLE_RE = /Expected exactly one TestFlight build[\s\S]*found 0/i;

function fail(message) {
  console.error(`register-flare-release failed: ${message}`);
  process.exit(1);
}

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value) fail(`${name} requires a value`);
  return value;
}

function parsePositiveInt(raw, name) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    fail(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function parseNonNegativeInt(raw, name) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(`${name} must be a non-negative integer, got "${raw}"`);
  }
  return value;
}

function defaultSleep(ms) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });
}

function summarizeBody(body) {
  const compact = String(body ?? '').trim().replace(/\s+/g, ' ');
  return compact.length > 400 ? `${compact.slice(0, 400)}...` : compact;
}

export function classifyRegistrationFailure(status, body) {
  const text = String(body ?? '');
  if (TESTFLIGHT_NOT_CONFIGURED_RE.test(text)) {
    return { retryable: false, reason: 'config' };
  }
  if (status === 401 || status === 403) {
    return { retryable: false, reason: 'auth' };
  }
  if (TESTFLIGHT_NOT_VISIBLE_RE.test(text)) {
    return { retryable: true, reason: 'testflight-not-visible' };
  }
  if (status === 429 || (status >= 500 && status < 600)) {
    return { retryable: true, reason: 'server' };
  }
  return { retryable: false, reason: 'client' };
}

export async function registerRelease({
  payload,
  url = DEFAULT_REGISTER_URL,
  accessClientId,
  accessClientSecret,
  maxTestFlightAttempts = DEFAULT_MAX_TESTFLIGHT_ATTEMPTS,
  testFlightRetryDelayMs = DEFAULT_TESTFLIGHT_RETRY_DELAY_MS,
  maxTransientAttempts = DEFAULT_MAX_TRANSIENT_ATTEMPTS,
  transientRetryBaseDelayMs = DEFAULT_TRANSIENT_RETRY_BASE_DELAY_MS,
  fetchImpl = globalThis.fetch,
  sleepImpl = defaultSleep,
  logger = console.error,
}) {
  if (!accessClientId) {
    throw new Error('FLARE_RELEASE_ACCESS_CLIENT_ID is required');
  }
  if (!accessClientSecret) {
    throw new Error('FLARE_RELEASE_ACCESS_CLIENT_SECRET is required');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch implementation is unavailable');
  }

  const bodyText = typeof payload === 'string' ? payload : JSON.stringify(payload);
  let testFlightMisses = 0;
  let transientFailures = 0;
  let attempt = 0;

  while (true) {
    attempt += 1;
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'CF-Access-Client-Id': accessClientId,
          'CF-Access-Client-Secret': accessClientSecret,
          'Content-Type': 'application/json',
        },
        body: bodyText,
      });
    } catch (error) {
      transientFailures += 1;
      const detail = error instanceof Error ? error.message : String(error);
      if (transientFailures >= maxTransientAttempts) {
        throw new Error(
          `FlareRelease registration network error after ${attempt} attempt(s): ${detail}`
        );
      }
      const delayMs = Math.min(
        transientRetryBaseDelayMs * 2 ** (transientFailures - 1),
        MAX_TRANSIENT_RETRY_DELAY_MS
      );
      logger(
        `Attempt ${attempt} failed with network error (${detail}); retrying in ${delayMs}ms (${transientFailures}/${maxTransientAttempts})...`
      );
      await sleepImpl(delayMs);
      continue;
    }

    const responseText = await response.text();
    if (response.ok) {
      let parsed;
      try {
        parsed = JSON.parse(responseText);
      } catch {
        throw new Error(
          `FlareRelease returned HTTP ${response.status} with non-JSON body: ${summarizeBody(responseText)}`
        );
      }
      if (parsed?.data?.status !== 'ready') {
        throw new Error(
          `FlareRelease returned unexpected release status: ${summarizeBody(responseText)}`
        );
      }
      return parsed;
    }

    const classification = classifyRegistrationFailure(response.status, responseText);
    const summary = summarizeBody(responseText);

    if (!classification.retryable) {
      throw new Error(
        `FlareRelease registration failed (${classification.reason}, HTTP ${response.status}): ${summary}`
      );
    }

    if (classification.reason === 'testflight-not-visible') {
      testFlightMisses += 1;
      if (testFlightMisses >= maxTestFlightAttempts) {
        throw new Error(
          `TestFlight build was still not visible to FlareRelease after ${testFlightMisses} attempt(s) (HTTP ${response.status}): ${summary}`
        );
      }
      logger(
        `TestFlight build not yet visible to FlareRelease (attempt ${testFlightMisses}/${maxTestFlightAttempts}, HTTP ${response.status}); retrying in ${testFlightRetryDelayMs}ms...`
      );
      await sleepImpl(testFlightRetryDelayMs);
      continue;
    }

    transientFailures += 1;
    if (transientFailures >= maxTransientAttempts) {
      throw new Error(
        `FlareRelease registration failed after ${transientFailures} transient error(s) (HTTP ${response.status}): ${summary}`
      );
    }
    const delayMs = Math.min(
      transientRetryBaseDelayMs * 2 ** (transientFailures - 1),
      MAX_TRANSIENT_RETRY_DELAY_MS
    );
    logger(
      `FlareRelease returned transient HTTP ${response.status} (${summary}); retrying in ${delayMs}ms (${transientFailures}/${maxTransientAttempts})...`
    );
    await sleepImpl(delayMs);
  }
}

async function main() {
  const inputPath = argValue('--input');
  const url = argValue('--url', DEFAULT_REGISTER_URL);
  const outputPath = argValue('--output', '');
  const maxTestFlightAttempts = parsePositiveInt(
    argValue('--max-testflight-attempts', String(DEFAULT_MAX_TESTFLIGHT_ATTEMPTS)),
    '--max-testflight-attempts'
  );
  const testFlightRetryDelayMs = parseNonNegativeInt(
    argValue('--testflight-retry-delay-ms', String(DEFAULT_TESTFLIGHT_RETRY_DELAY_MS)),
    '--testflight-retry-delay-ms'
  );
  const maxTransientAttempts = parsePositiveInt(
    argValue('--max-transient-attempts', String(DEFAULT_MAX_TRANSIENT_ATTEMPTS)),
    '--max-transient-attempts'
  );
  const transientRetryBaseDelayMs = parseNonNegativeInt(
    argValue('--transient-retry-base-delay-ms', String(DEFAULT_TRANSIENT_RETRY_BASE_DELAY_MS)),
    '--transient-retry-base-delay-ms'
  );

  if (!inputPath) fail('--input is required');

  const payload = readFileSync(resolve(inputPath), 'utf8');
  const response = await registerRelease({
    payload,
    url,
    accessClientId: process.env.FLARE_RELEASE_ACCESS_CLIENT_ID,
    accessClientSecret: process.env.FLARE_RELEASE_ACCESS_CLIENT_SECRET,
    maxTestFlightAttempts,
    testFlightRetryDelayMs,
    maxTransientAttempts,
    transientRetryBaseDelayMs,
  });

  if (outputPath) {
    const resolvedOutput = resolve(outputPath);
    mkdirSync(dirname(resolvedOutput), { recursive: true });
    writeFileSync(resolvedOutput, `${JSON.stringify(response, null, 2)}\n`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    fail(error instanceof Error ? error.message : String(error));
  });
}
