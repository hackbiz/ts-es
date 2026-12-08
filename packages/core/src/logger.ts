/**
 * 握りつぶす失敗のログの出力先。`console` をそのまま渡せる
 *
 * バックグラウンドの処理(ワーカーのポーリングなど)やスナップショットの読み書きは、失敗しても
 * 処理を続けるため、原因はログでしか分からない。
 */
export type Logger = {
  warn(message: string): void;
  error(message: string): void;
};

/** ログ用に、例外からメッセージを取り出す */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
