#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const SEMVER_THREE_PART = /^\d+\.\d+\.\d+$/;
const CANONICAL_BUILD_NUMBER = /^[1-9][0-9]{0,8}$/;
const ISO_8601_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function fail(message) {
  console.error(`build-flare-release-registration failed: ${message}`);
  process.exit(1);
}

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value) fail(`${name} requires a value`);
  return value;
}

function readLocalizedNotes(changelogDir, tagName, platform, lang) {
  const path = resolve(changelogDir, `${tagName}.${platform}.${lang}.md`);
  if (!existsSync(path)) return '';
  return readFileSync(path, 'utf8').trim();
}

export function buildRegistration({ manifest, apkDir, publicBaseUrl, source }) {
  const artifacts = manifest.assets.map((asset) => {
    const filePath = resolve(apkDir, asset.name);
    if (!existsSync(filePath)) throw new Error(`APK does not exist: ${filePath}`);
    return {
      platform: 'android',
      architecture: asset.name.includes('arm64-v8a') ? 'arm64-v8a' : undefined,
      format: 'apk',
      filename: asset.name,
      r2Key: `android/artifacts/${manifest.tagName}/${asset.name}`,
      downloadUrl: `${publicBaseUrl}/android/artifacts/${manifest.tagName}/${asset.name}`,
      size: statSync(filePath).size,
      sha256: asset.sha256,
    };
  });

  if (artifacts.length === 0) throw new Error('Registration requires at least one APK');

  return {
    product: 'android',
    version: manifest.version,
    tagName: manifest.tagName,
    prerelease: manifest.prerelease,
    publishedAt: manifest.pub_date,
    source,
    notes: manifest.notes,
    artifacts,
  };
}

export function buildIosRegistration({
  version,
  buildNumber,
  tagName,
  prerelease,
  publishedAt,
  source,
  notes,
}) {
  if (typeof version !== 'string' || !SEMVER_THREE_PART.test(version)) {
    throw new Error(`iOS version must match MAJOR.MINOR.PATCH, got "${version}"`);
  }
  if (typeof buildNumber !== 'string' || !CANONICAL_BUILD_NUMBER.test(buildNumber)) {
    throw new Error(`iOS buildNumber must be a canonical positive integer string, got "${buildNumber}"`);
  }
  if (typeof tagName !== 'string' || tagName.trim() === '') {
    throw new Error('iOS tagName must be a non-empty string');
  }
  if (typeof prerelease !== 'boolean') {
    throw new Error('iOS prerelease must be a boolean');
  }
  if (
    typeof publishedAt !== 'string' ||
    !ISO_8601_WITH_OFFSET.test(publishedAt) ||
    Number.isNaN(Date.parse(publishedAt))
  ) {
    throw new Error(`iOS publishedAt must be an ISO-8601 datetime with offset, got "${publishedAt}"`);
  }
  if (typeof source !== 'string' || source.trim() === '') {
    throw new Error('iOS source must be a non-empty string');
  }
  if (
    typeof notes !== 'object' ||
    notes === null ||
    typeof notes.en !== 'string' ||
    typeof notes.zh !== 'string'
  ) {
    throw new Error('iOS notes must contain string "en" and "zh" fields');
  }

  return {
    product: 'ios',
    version,
    buildNumber,
    tagName: tagName.trim(),
    prerelease,
    publishedAt,
    source: source.trim(),
    notes: {
      en: notes.en,
      zh: notes.zh,
    },
  };
}

function parseBooleanArg(value, name) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  fail(`${name} must be "true" or "false", got "${value}"`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const product = argValue('--product', 'android');
  const source = argValue('--source', 'github-actions');
  const output = argValue('--output');

  if (!output) fail('--output is required');

  try {
    let registration;
    if (product === 'android') {
      const manifestPath = argValue('--manifest');
      const apkDir = resolve(argValue('--apk-dir', 'apk'));
      const publicBaseUrl = argValue('--public-base-url', 'https://release.uniclipboard.app');
      if (!manifestPath) fail('--manifest is required');
      const manifest = JSON.parse(readFileSync(resolve(manifestPath), 'utf8'));
      registration = buildRegistration({ manifest, apkDir, publicBaseUrl, source });
    } else if (product === 'ios') {
      const version = argValue('--version');
      const buildNumber = argValue('--build-number');
      const tagName = argValue('--tag');
      const prereleaseRaw = argValue('--prerelease', 'false');
      const changelogDir = resolve(argValue('--changelog-dir', 'changelogs'));
      const publishedAt = argValue('--published-at', new Date().toISOString());

      if (!version) fail('--version is required for --product ios');
      if (!buildNumber) fail('--build-number is required for --product ios');
      if (!tagName) fail('--tag is required for --product ios');

      const prerelease = parseBooleanArg(prereleaseRaw, '--prerelease');
      const notes = {
        en: readLocalizedNotes(changelogDir, tagName, 'ios', 'en'),
        zh: readLocalizedNotes(changelogDir, tagName, 'ios', 'zh'),
      };
      registration = buildIosRegistration({
        version,
        buildNumber,
        tagName,
        prerelease,
        publishedAt,
        source,
        notes,
      });
    } else {
      fail(`unsupported --product "${product}" (expected "android" or "ios")`);
    }

    const outputPath = resolve(output);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(registration, null, 2)}\n`);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
