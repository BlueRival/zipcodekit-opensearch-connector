// The connection, and what its failures mean.

import { Client } from '@opensearch-project/opensearch';
import { z } from 'zod';
import { ConnectorError, type ConnectorErrorCode } from 'zipcodekit';
import { nameOf } from './connection-error.ts';

const DENIED = [
  'denied',
  'OpenSearch refuses the user or the password in ZIPCODEKIT_URL, or the user may not do this.',
] as const;
const UNREACHABLE = [
  'unreachable',
  'No OpenSearch server answers at the address in ZIPCODEKIT_URL.',
] as const;
const NOT_SUPPORTED = [
  'not_supported',
  'The server is not OpenSearch 3, or 2.19 or a later 2. This connector needs one of those; Elasticsearch has a connector of its own.',
] as const;

// By the name of the error, or by the status of the answer.
const MEANINGS: Readonly<
  Record<string, readonly [ConnectorErrorCode, string]>
> = {
  ConnectionError: UNREACHABLE,
  CertificateError: [
    'unreachable',
    'The certificate of the OpenSearch server is not one that this computer trusts. NODE_EXTRA_CA_CERTS can name the file of its certificate authority.',
  ],
  NoLivingConnectionsError: UNREACHABLE,
  TimeoutError: UNREACHABLE,
  401: DENIED,
  403: DENIED,
};

const statusSchema = z.object({ statusCode: z.number() });

// The status of the answer that an error is about, or 0.
const statusOf = (error: Error): number =>
  statusSchema.safeParse(error).data?.statusCode ?? 0;

// Runs a request, and explains its failure in the words of the interface.
async function request<Result>(work: Promise<Result>): Promise<Result> {
  return await work.catch((error: Error) => {
    const meaning = MEANINGS[nameOf(error)] ?? MEANINGS[statusOf(error)];
    throw meaning === undefined ? error : new ConnectorError(...meaning, error);
  });
}

/** An index to make. */
export interface NewIndex {
  readonly index: string;
  readonly aliases?: Readonly<Record<string, object>>;
  readonly mappings: object;
}

/** A document, with its id. */
export interface Entry {
  readonly id: string;
  readonly document: object;
}

/** A script that changes one document. */
export interface Change {
  readonly index: string;
  readonly id: string;
  readonly script: {
    readonly source: string;
    readonly params: Readonly<Record<string, string | number>>;
  };
  readonly orNew?: boolean;
}

/** An alias, the index it goes to, and the indexes it leaves. */
export interface Move {
  readonly alias: string;
  readonly index: string;
  readonly old: readonly string[];
}

/** What the connector asks of the server. */
export interface Server {
  /**
   * The indexes whose name or alias starts with one of these, and those of the tool itself, as
   * the server describes them.
   */
  indexes(names: readonly string[]): Promise<object>;
  create(index: NewIndex): Promise<void>;
  remove(index: string): Promise<void>;
  /** Writes the documents. Fails when the server refuses one of them. */
  write(index: string, entries: readonly Entry[]): Promise<void>;
  /** In one step: points each alias at its index, and at no other. */
  switchTo(moves: readonly Move[]): Promise<void>;
  /**
   * Runs the script on a document. Gives whether it changed: not when the script says so, and
   * not when there is no such document, unless `orNew` lets the script make it.
   */
  change(change: Change): Promise<boolean>;
  close(): Promise<void>;
}

const NOT_FOUND = 404;

// Names of OpenSearch, as it spells them.
const SCRIPTED_UPSERT = 'scripted_upsert';

const bulkSchema = z.object({
  items: z.array(
    z.object({
      index: z.object({
        _id: z.string(),
        error: z.object({ reason: z.string() }).optional(),
      }),
    }),
  ),
});

const operationsOf = (index: string, entries: readonly Entry[]): object[] =>
  entries.flatMap(({ id, document }) => [
    { index: { _index: index, _id: id } },
    document,
  ]);

function refuseFailed(answer: object): void {
  const failed = bulkSchema
    .parse(answer)
    .items.flatMap(({ index: { _id: id, error } }) =>
      error === undefined ? [] : [`${id}: ${error.reason}`],
    );
  if (failed.length > 0) {
    throw new Error(`OpenSearch refuses ${failed.join('\n')}`);
  }
}

const actionsOf = (moves: readonly Move[]): object[] =>
  moves.flatMap(({ alias, index, old }) => [
    { add: { index, alias } },
    ...old.map(left => ({ remove: { index: left, alias } })),
  ]);

const CHANGED = new Set(['created', 'updated', 'deleted']);

const updateOf = ({ index, id, script, orNew = false }: Change) => ({
  index,
  id,
  body: {
    script,
    ...(orNew ? { upsert: {} } : {}),
    [SCRIPTED_UPSERT]: orNew,
  },
});

const answerSchema = z.object({ body: z.looseObject({}) });

// What the server answers. The driver puts it in an object with the details of the request.
const ask = async (work: Promise<object>): Promise<object> =>
  answerSchema.parse(await request(work)).body;

// OpenSearch 3, and 2 from 2.19 on: the lines that its project maintains.
const infoSchema = z.object({
  version: z.object({
    distribution: z.literal('opensearch'),
    number: z.string().regex(/^(?:3|2\.(?:19|[2-9]\d))\./u),
  }),
});

const resultSchema = z.object({ result: z.string().optional() });

async function connectTo(url: string): Promise<Client> {
  const client = new Client({ node: url, requestTimeout: 120_000 });
  if (!infoSchema.safeParse(await ask(client.info())).success) {
    throw new ConnectorError(...NOT_SUPPORTED);
  }
  return client;
}

const patternsOf = (names: readonly string[]): string[] =>
  ['zipcodekit-', ...names].map(name => `${name}*`);

/** Connects to the server at the address. */
export async function openServer(url: string): Promise<Server> {
  const client = await connectTo(url);
  const { indices } = client;
  return {
    indexes: async names =>
      await ask(indices.get({ index: patternsOf(names) })),
    create: async ({ index, ...body }) => {
      await ask(indices.create({ index, body }));
    },
    remove: async index => {
      await ask(indices.delete({ index }));
    },
    write: async (index, entries) => {
      const body = operationsOf(index, entries);
      refuseFailed(await ask(client.bulk({ body })));
    },
    switchTo: async moves => {
      await ask(indices.refresh({ index: moves.map(({ index }) => index) }));
      await ask(indices.updateAliases({ body: { actions: actionsOf(moves) } }));
    },
    change: async change => {
      const work = client.update(updateOf(change), { ignore: [NOT_FOUND] });
      const { result = '' } = resultSchema.parse(await ask(work));
      return CHANGED.has(result);
    },
    close: async () => {
      await client.close();
    },
  };
}
