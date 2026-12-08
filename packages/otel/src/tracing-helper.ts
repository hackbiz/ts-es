// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/tracing/TracingHelper.kt
import {
  type Attributes,
  context,
  type Span,
  type SpanKind,
  SpanStatusCode,
  type TracerProvider,
  trace,
} from '@opentelemetry/api';
import { type EventMetadata, either, type Raise } from '@ts-es/core';

/** {@link TracingHelper} のスパンのオプション */
export type SpanOptions = {
  /** 既定は INTERNAL */
  readonly kind?: SpanKind;
  readonly attributes?: Attributes;
};

/** スパンの生成・属性の設定・例外の記録をまとめたユーティリティ */
export type TracingHelper = {
  /**
   * スパンを開始し、そのスパンをアクティブにしてブロックを実行する
   *
   * ブロックの中で開始したスパンはこのスパンの子になる。非同期境界(`await`)をまたいだ伝播は
   * OpenTelemetry のコンテキストマネージャー(Node では `AsyncLocalStorageContextManager`)が行う。
   * 例外はスパンに ERROR として記録してから投げ直す。スパンはブロックの終了時に終える。
   */
  withSpan<T>(name: string, options: SpanOptions, block: (span: Span) => Promise<T>): Promise<T>;
  /**
   * raise しうるブロック用の {@link TracingHelper.withSpan}
   *
   * raise はエラーとして記録せず、スパンに `raised=true` 属性を付けて `raise` に伝える
   * (移植元は Arrow の Raise の内部例外を ERROR にしない)。
   */
  withRaiseSpan<E, T>(
    raise: Raise<E>,
    name: string,
    options: SpanOptions,
    block: (raise: Raise<E>, span: Span) => Promise<T>,
  ): Promise<T>;
  /** メタデータの correlationId / causationId をスパンの属性に記録する(`propagateCorrelationId` が false なら何もしない) */
  linkCorrelationId(metadata: EventMetadata, span: Span): void;
};

/** トレーサーの計装スコープ名 */
const INSTRUMENTATION_NAME = '@ts-es/otel';

/**
 * TracingHelper を作る
 *
 * @param options.propagateCorrelationId correlationId / causationId をスパンの属性に記録するか(既定は true)
 */
export function createTracingHelper(options: {
  readonly tracerProvider: TracerProvider;
  readonly propagateCorrelationId?: boolean;
}): TracingHelper {
  const { propagateCorrelationId = true } = options;
  const tracer = options.tracerProvider.getTracer(INSTRUMENTATION_NAME);

  const withSpan: TracingHelper['withSpan'] = async (name, spanOptions, block) => {
    const span = tracer.startSpan(name, spanOptions);
    try {
      return await context.with(trace.setSpan(context.active(), span), () => block(span));
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
      span.recordException(error instanceof Error ? error : String(error));
      throw error;
    } finally {
      span.end();
    }
  };

  const withRaiseSpan = async <E, T>(
    raise: Raise<E>,
    name: string,
    spanOptions: SpanOptions,
    block: (raise: Raise<E>, span: Span) => Promise<T>,
  ): Promise<T> => {
    const result = await withSpan(name, spanOptions, async (span) => {
      const blockResult = await either<E, T>((inner) => block(inner, span));
      if (!blockResult.ok) span.setAttribute('raised', true);
      return blockResult;
    });
    return result.ok ? result.value : raise(result.error);
  };

  return {
    withSpan,
    withRaiseSpan,
    linkCorrelationId: (metadata, span) => {
      if (!propagateCorrelationId) return;
      if (metadata.correlationId !== undefined) {
        span.setAttribute('correlation_id', metadata.correlationId);
      }
      if (metadata.causationId !== undefined) {
        span.setAttribute('causation_id', metadata.causationId);
      }
    },
  };
}
