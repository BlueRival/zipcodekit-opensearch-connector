// Starts OpenSearch in a container for the tests, and removes it afterwards.
// ZIPCODEKIT_TEST_URL names a server that is already running: its data is deleted.

import { execFileSync } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';

// ZIPCODEKIT_TEST_IMAGE names another version to test.
const IMAGE =
  process.env['ZIPCODEKIT_TEST_IMAGE'] ?? 'opensearchproject/opensearch:3.10.1';
// OpenSearch refuses to start with a weak one.
const PASSWORD = 'Zipcode-Kit-0';
const TRIES = 240;

const docker = (...args: readonly string[]): string =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim();

const answers = async (address: string): Promise<boolean> =>
  await fetch(address, {
    headers: { authorization: `Basic ${btoa(`admin:${PASSWORD}`)}` },
  }).then(
    response => response.ok,
    () => false,
  );

async function waitFor(address: string): Promise<void> {
  for (let attempt = 0; attempt < TRIES; attempt += 1) {
    if (await answers(address)) {
      return;
    }
    await setTimeout(500);
  }
  throw new Error('The database of the tests does not answer.');
}

export default async function setup(): Promise<() => void> {
  if (process.env['ZIPCODEKIT_TEST_URL'] !== undefined) {
    return () => {};
  }
  const id = docker(
    'run',
    '--detach',
    '--rm',
    '--env=discovery.type=single-node',
    '--env=plugins.security.ssl.http.enabled=false',
    `--env=OPENSEARCH_INITIAL_ADMIN_PASSWORD=${PASSWORD}`,
    '--env=OPENSEARCH_JAVA_OPTS=-Xms1g -Xmx1g',
    '--publish=127.0.0.1::9200',
    IMAGE,
  );
  const host = docker('port', id, '9200');
  await waitFor(`http://${host}/_plugins/_security/authinfo`);
  process.env['ZIPCODEKIT_TEST_URL'] = `http://admin:${PASSWORD}@${host}`;
  return () => {
    docker('stop', id);
  };
}
