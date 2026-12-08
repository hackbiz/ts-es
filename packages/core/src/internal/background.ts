// 移植元の CoroutineScope + Job によるワーカーのライフサイクル管理(start / stop / scope の注入)を
// AbortSignal で置き換える共通部品

/** バックグラウンドで動く処理。`signal` が中断されたら、処理中の作業を終えてから解決する */
export type BackgroundTask = (signal: AbortSignal) => Promise<void>;

/** バックグラウンドの処理の開始と停止 */
export type Background = {
  /**
   * 処理を開始する
   *
   * 呼び出し側は事前に {@link Background.isRunning} で二重起動を確認すること。外部の signal が
   * 中断済みなら何もしない(移植元で、キャンセル済みの scope に launch しても何も動かないのと同じ)。
   */
  start(tasks: readonly BackgroundTask[]): void;
  /** 処理を中断し、処理中の作業の完了を待つ。外部の signal は中断しない */
  stop(): Promise<void>;
  /** 処理中かどうか。中断された後や、処理が自ら終了した後は false */
  readonly isRunning: boolean;
};

/**
 * バックグラウンドの処理を制御するオブジェクトを作る
 *
 * @param external 外部の signal(移植元で注入する CoroutineScope に当たる)。中断されると処理も止まる
 */
export function createBackground(external: AbortSignal | undefined): Background {
  let current:
    | {
        readonly controller: AbortController;
        readonly signal: AbortSignal;
        readonly done: Promise<unknown>;
        finished: boolean;
      }
    | undefined;

  const isRunning = () => current !== undefined && !current.finished && !current.signal.aborted;

  return {
    start: (tasks) => {
      if (external?.aborted === true) return;
      const controller = new AbortController();
      const signal =
        external === undefined ? controller.signal : AbortSignal.any([external, controller.signal]);
      const run = {
        controller,
        signal,
        done: Promise.all(tasks.map((task) => task(signal))).finally(() => {
          run.finished = true;
        }),
        finished: false,
      };
      current = run;
    },
    stop: async () => {
      if (current === undefined) return;
      const { controller, done } = current;
      current = undefined;
      controller.abort();
      await done;
    },
    get isRunning() {
      return isRunning();
    },
  };
}

/** 指定時間待つ。待ち切れば true、中断されたら(すでに中断済みなら即座に)false を返す */
export function sleep(milliseconds: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 中断されるまで、`interval` ごとに `task` を繰り返す
 *
 * 最初の実行は `interval` の後。`options.immediately` が true なら最初に一度すぐ実行する(ポーリング)。
 * `task` の失敗は `onError` に渡して続ける。呼び出し元がいないため、失敗で止めない。
 */
export async function repeatEvery(
  interval: number,
  signal: AbortSignal,
  task: () => Promise<unknown>,
  onError: (error: unknown) => void,
  options: { readonly immediately?: boolean } = {},
): Promise<void> {
  let proceed = options.immediately === true || (await sleep(interval, signal));
  while (proceed) {
    try {
      await task();
    } catch (error) {
      onError(error);
    }
    proceed = await sleep(interval, signal);
  }
}
