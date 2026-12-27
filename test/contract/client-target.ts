// What the client tests need to know of OpenSearch. The tests are in the shared repository, the same for
// every database.

import { connect as connectLoader } from '../../src/connector.ts';
import { connect } from '../../src/index.ts';
import type { ClientTarget } from '../shared/client-tests.ts';
import { openTunnel } from '../shared/tunnel.ts';
import { send, target, url } from './target.ts';

const as = (user: string, password: string): string => {
  const address = new URL(url());
  address.username = user;
  address.password = password;
  return address.href;
};

const PASSWORD = 'Reads-0nly-ZIP-codes';

export const clientTarget: ClientTarget = {
  connect,
  url,
  nowhere: 'http://user:secret@127.0.0.1:1',
  lacks: ['database', 'schema'],
  loader: async location => await connectLoader(url(), location),
  reset: async () => {
    await target.reset();
  },
  async addUser(rights) {
    await send(
      'PUT',
      '_plugins/_security/api/roles/reader',
      '{ "index_permissions": [{ "index_patterns": ["zipcodekit-*"], "allowed_actions": ["read", "indices:admin/mappings/get"] }] }',
    );
    const roles = rights === 'read' ? ['reader'] : [];
    await send(
      'PUT',
      '_plugins/_security/api/internalusers/reader',
      `{ "password": "${PASSWORD}", "opendistro_security_roles": ${JSON.stringify(roles)} }`,
    );
    return as('reader', PASSWORD);
  },
  // Without the index, there is nothing to ask.
  async breakPoints() {
    await target.reset();
  },
  async addForeignPoints() {
    await send('PUT', 'zipcodekit-points', '{}');
  },
  tunnel: openTunnel,
};
