import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from 'node:console';
import { argv } from 'node:process';

const basePath = argv[2];
const outputDirectory = argv[3] ?? 'dist';
if (!basePath || !basePath.startsWith('/') || !basePath.endsWith('/')) {
  throw new Error('Expected a base path beginning and ending with a slash.');
}

const html = readFileSync(join(outputDirectory, 'index.html'), 'utf8');
const references = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
const localAssetReferences = references.filter((reference) => reference?.includes('/assets/'));

if (localAssetReferences.length === 0) {
  throw new Error(
    `No built JavaScript or stylesheet assets were found in ${outputDirectory}/index.html.`,
  );
}

for (const reference of localAssetReferences) {
  if (!reference?.startsWith(basePath)) {
    throw new Error(`Built asset does not use base path ${basePath}: ${reference}`);
  }

  const relativePath = decodeURIComponent(reference.slice(basePath.length));
  if (!relativePath.startsWith('assets/') || !existsSync(join(outputDirectory, relativePath))) {
    throw new Error(`Built asset is missing from dist: ${reference}`);
  }
}

if (!references.includes(`${basePath}brand/favicon.svg`)) {
  throw new Error(`The favicon does not use base path ${basePath}.`);
}
if (
  !existsSync(join(outputDirectory, 'brand/favicon.svg')) ||
  !existsSync(join(outputDirectory, 'brand/logo.svg'))
) {
  throw new Error(`Brand assets are missing from ${outputDirectory}/brand/.`);
}

const applicationBundle = localAssetReferences
  .filter((reference) => reference?.endsWith('.js'))
  .map((reference) =>
    readFileSync(
      join(outputDirectory, decodeURIComponent(reference.slice(basePath.length))),
      'utf8',
    ),
  )
  .join('\n');
if (!applicationBundle.includes(`${basePath}brand/logo.svg`)) {
  throw new Error(`The runtime logo URL does not use base path ${basePath}.`);
}

log(
  `Verified ${localAssetReferences.length} built assets under ${basePath} in ${outputDirectory}/.`,
);
