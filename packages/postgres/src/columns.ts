// PostgreSQL の値と TypeScript の値の変換

/**
 * BIGINT(pg は文字列で返す)を number に変換する
 *
 * Number の安全な整数範囲を超える値は精度を失うため、黙って丸めずに例外を投げる。
 * NULL(集計対象の行がない MAX など)は 0 とする。
 */
export function bigintColumn(value: string | null, column: string): number {
  if (value === null) return 0;
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new Error(`BIGINT の値が Number の安全な整数範囲を超えています(${column} = ${value})`);
  }
  return result;
}

/**
 * bytea(pg は Buffer で返す)をプレーンな Uint8Array に変換する
 *
 * pg の Buffer は共有のメモリプールを指すことがあるため、コピーして独立させる。
 */
export function byteaColumn(value: Uint8Array): Uint8Array {
  return Uint8Array.from(value);
}

/**
 * TIMESTAMP(タイムゾーンなし)に UTC の時刻として書き込む値
 *
 * ISO-8601 の末尾の `Z` は TIMESTAMP への変換で無視されるため、セッションのタイムゾーンに
 * 関係なく UTC の時刻が保存される。読み出しは `AT TIME ZONE 'UTC'` で timestamptz に戻す。
 */
export function timestampParameter(date: Date): string {
  return date.toISOString();
}
