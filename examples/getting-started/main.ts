import {
  type Aggregate,
  type AggregateId,
  type AggregateNotFound,
  type Awe,
  type Command,
  type CommandHandler,
  createCommand,
  createEventSerializer,
  createEventSourcedRepository,
  type DomainError,
  defineAggregate,
  defineAggregateId,
  defineEvent,
  type EventOf,
  either,
  ensure,
  ensureNotNull,
  type Raise,
} from '@ts-es/core';
import { createEventSourcingFramework, createPostgresDatabase } from '@ts-es/postgres';
import { Pool } from 'pg';
import { z } from 'zod';

// 1. 集約ID とイベント(イベントの type は判別子であり、永続化識別子でもある)
const AccountId = defineAggregateId('AccountId');
type AccountId = AggregateId<'AccountId'>;
const accountId = z.string().transform(AccountId.unsafeFrom);

const AccountOpened = defineEvent({
  type: 'AccountOpened',
  schema: z.object({ accountId, owner: z.string() }),
});
type AccountOpened = EventOf<typeof AccountOpened>;
const MoneyDeposited = defineEvent({
  type: 'MoneyDeposited',
  schema: z.object({ accountId, amount: z.number() }),
});
type MoneyDeposited = EventOf<typeof MoneyDeposited>;
type AccountEvent = AccountOpened | MoneyDeposited;

// 2. 集約: 初期化イベントから状態を作り、以降のイベントを適用する(version はフレームワークが管理する)
type AccountState = { readonly id: AccountId; readonly owner: string; readonly balance: number };
const Account = defineAggregate({
  type: 'Account',
  initial: {
    event: 'AccountOpened',
    create: (event: AccountOpened): AccountState => ({
      id: event.accountId,
      owner: event.owner,
      balance: 0,
    }),
  },
  evolve: (state: AccountState, event: MoneyDeposited): AccountState => ({
    ...state,
    balance: state.balance + event.amount,
  }),
});
type Account = Aggregate<AccountState>;

// 3. ドメインの振る舞い: 失敗は例外ではなく raise で返す
type InvalidAmount = { readonly type: 'InvalidAmount'; readonly amount: number };
const deposit = (
  raise: Raise<InvalidAmount>,
  account: Account,
  amount: number,
): Awe<Account, AccountEvent> => {
  ensure(raise, amount > 0, () => ({ type: 'InvalidAmount', amount }));
  return Account.emit(account, { type: 'MoneyDeposited', accountId: account.id, amount });
};

// 4. 配線: PostgreSQL のイベントストアとコマンドバス
const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres',
});
const framework = createEventSourcingFramework({
  database: createPostgresDatabase(pool),
  eventSerializer: createEventSerializer([AccountOpened, MoneyDeposited]),
});
const accounts = createEventSourcedRepository({
  eventStore: framework.eventStore,
  serializer: framework.eventSerializer,
  aggregate: Account,
});

// 5. コマンドとハンドラー。ハンドラーが返したイベントはコマンドバスが保存する
type OpenAccount = Command<'OpenAccount', Awe<Account, AccountEvent>> & {
  readonly owner: string;
};
type Deposit = Command<'Deposit', Awe<Account, AccountEvent>> & {
  readonly accountId: AccountId;
  readonly amount: number;
};

const openAccount: CommandHandler<OpenAccount> = (_raise, command) =>
  Account.create({ type: 'AccountOpened', accountId: AccountId.generate(), owner: command.owner });

const depositMoney: CommandHandler<Deposit> = async (raise, command) => {
  const account = ensureNotNull(
    raise,
    await accounts.findById(raise, command.accountId),
    (): AggregateNotFound => ({
      type: 'AggregateNotFound',
      aggregateId: command.accountId,
      aggregateType: Account.type,
    }),
  );
  return deposit(raise, account, command.amount);
};

const commandBus = framework.commandBus((builder) =>
  builder.register('OpenAccount', openAccount).register('Deposit', depositMoney),
);

// 6. 実行: either が Result({ ok: true, value } | { ok: false, error })を返す
const opened = await either((raise: Raise<DomainError>) =>
  commandBus.dispatch(raise, createCommand<OpenAccount>({ type: 'OpenAccount', owner: 'Alice' })),
);
if (opened.ok) {
  const id = opened.value.aggregate.id;
  const deposited = await either(async (raise: Raise<DomainError>) => {
    await commandBus.dispatch(
      raise,
      createCommand<Deposit>({ type: 'Deposit', accountId: id, amount: 100 }),
    );
    return accounts.findById(raise, id);
  });
  console.log(deposited);
  // => { ok: true, value: { id: '…', owner: 'Alice', balance: 100, version: 2 } }

  const rejected = await either((raise: Raise<DomainError>) =>
    commandBus.dispatch(
      raise,
      createCommand<Deposit>({ type: 'Deposit', accountId: id, amount: -1 }),
    ),
  );
  console.log(rejected);
  // => { ok: false, error: { type: 'InvalidAmount', amount: -1 } }
}

await pool.end();
