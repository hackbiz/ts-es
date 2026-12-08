// 移植元: Exposed の suspendTransaction(reuse-or-create)/ inTopLevelSuspendTransaction
// (framework-jdbc の各ストアが DB アクセスに使うトランザクションの伝播)
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryResultRow } from 'pg';

/** トランザクションの分離レベル */
export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

export type TransactionOptions = {
  /** 分離レベル(既定はサーバーの設定)。進行中のトランザクションに参加する場合は無視する */
  readonly isolationLevel?: IsolationLevel;
  /**
   * true なら進行中のトランザクションに参加せず、常に新しいトランザクションを開始する
   * (Exposed の inTopLevelSuspendTransaction)
   */
  readonly topLevel?: boolean;
};

/** トランザクション内で SQL を実行する */
export interface Transaction {
  /** パラメータ付きの SQL を実行し、結果の行を返す。トランザクションの終了後に呼ぶと例外を投げる */
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<readonly R[]>;
}

/** PostgreSQL のトランザクション境界 */
export interface PostgresDatabase {
  /**
   * トランザクション内でブロックを実行する(reuse-or-create)
   *
   * - 同じ PostgresDatabase のトランザクションが進行中なら、それに参加する(BEGIN / COMMIT しない)。
   *   進行中かどうかは AsyncLocalStorage で非同期の呼び出し文脈に沿って伝播する
   * - なければ接続を取得してトランザクションを開始し、ブロックが正常終了したらコミットする。
   *   ブロックが例外を投げた(raise を含む)ら、ロールバックして例外をそのまま投げ直す
   *
   * 別の PostgresDatabase(同じ Pool から作ったものを含む)のトランザクションには参加しない。
   * アプリケーション全体で 1 つの PostgresDatabase を共有すること。
   */
  transaction<T>(block: (tx: Transaction) => Promise<T>, options?: TransactionOptions): Promise<T>;
}

type ActiveTransaction = Transaction & { active: boolean };

/**
 * Pool から PostgresDatabase を作る
 *
 * ```ts
 * const database = createPostgresDatabase(new Pool({ connectionString }));
 * const eventStore = createPostgresEventStore(database, serializer);
 *
 * // イベントの保存とアプリケーション自身の書き込みを 1 トランザクションにまとめる
 * await database.transaction(async (tx) => {
 *   await eventStore.append(raise, id, 'Counter', envelopes, expectedVersion);
 *   await tx.query('INSERT INTO counter_view …', […]);
 * });
 * ```
 */
export function createPostgresDatabase(pool: Pool): PostgresDatabase {
  const current = new AsyncLocalStorage<ActiveTransaction>();

  const begin = async <T>(
    block: (tx: Transaction) => Promise<T>,
    isolationLevel: IsolationLevel | undefined,
  ): Promise<T> => {
    const client = await pool.connect();
    const tx = activeTransaction(client);
    try {
      await client.query(
        isolationLevel === undefined ? 'BEGIN' : `BEGIN ISOLATION LEVEL ${isolationLevel}`,
      );
    } catch (error) {
      tx.active = false;
      client.release(asError(error));
      throw error;
    }

    let result: T;
    try {
      result = await current.run(tx, () => block(tx));
    } catch (error) {
      // raise のシグナルを含め、どの例外でもロールバックしてそのまま投げ直す
      tx.active = false;
      await rollback(client);
      throw error;
    }

    tx.active = false;
    try {
      await client.query('COMMIT');
    } catch (error) {
      // COMMIT に失敗した接続は状態が分からないため、プールに戻さず破棄する
      client.release(asError(error));
      throw error;
    }
    client.release();
    return result;
  };

  return {
    transaction: (block, options = {}) => {
      const joined = options.topLevel === true ? undefined : current.getStore();
      if (joined?.active === true) return block(joined);
      return begin(block, options.isolationLevel);
    },
  };
}

function activeTransaction(client: PoolClient): ActiveTransaction {
  const tx: ActiveTransaction = {
    active: true,
    query: async <R extends QueryResultRow>(text: string, values: readonly unknown[] = []) => {
      if (!tx.active) {
        throw new Error('終了したトランザクションで query が呼ばれました');
      }
      return (await client.query<R>(text, [...values])).rows;
    },
  };
  return tx;
}

/** ロールバックして接続をプールに戻す。ロールバックに失敗した接続は破棄する */
async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK');
  } catch (error) {
    client.release(asError(error));
    return;
  }
  client.release();
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
