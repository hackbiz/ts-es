// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/observability/tracing/TracingHelperTest.kt
//
// 移植元のディスパッチャー移動(withContext(Dispatchers.IO))は、タイマーをまたぐ await に置き換えた
import { setTimeout } from 'node:timers/promises';
import { SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { either } from '@ts-es/core';
import { describe, expect, it } from 'vitest';
import { createTracingHelper } from '../src/index.ts';
import { createTestTracing, useContextManager } from './support/otel.ts';

const createHelper = () => {
  const { tracerProvider, finishedSpans } = createTestTracing();
  return { finishedSpans, helper: createTracingHelper({ tracerProvider }) };
};

describe('withSpan', () => {
  useContextManager();

  it('非同期境界(タイマー)を跨いでもスパンがアクティブのまま維持される', async () => {
    const { helper } = createHelper();

    await helper.withSpan('outer', {}, async (span) => {
      await setTimeout(10);
      expect(trace.getActiveSpan()?.spanContext().spanId).toBe(span.spanContext().spanId);
    });
  });

  it('withSpan内で開始した子スパンが親スパンと同一トレースになる', async () => {
    const { finishedSpans, helper } = createHelper();

    await helper.withSpan('parent', {}, async () => {
      await setTimeout(1);
      await helper.withSpan('child', {}, async () => {});
    });

    const spans = await finishedSpans();
    const parent = spans.find((span) => span.name === 'parent');
    const child = spans.find((span) => span.name === 'child');
    expect(child?.spanContext().traceId).toBe(parent?.spanContext().traceId);
    expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
  });

  it('属性とスパンの種類を設定し、終了後はスパンがアクティブでなくなる', async () => {
    const { finishedSpans, helper } = createHelper();

    const result = await helper.withSpan(
      'op',
      { kind: SpanKind.SERVER, attributes: { key: 'value' } },
      async () => 'done',
    );

    expect(result).toBe('done');
    expect(trace.getActiveSpan()).toBeUndefined();
    const span = (await finishedSpans())[0];
    expect(span?.kind).toBe(SpanKind.SERVER);
    expect(span?.attributes.key).toBe('value');
  });

  it('例外はスパンにエラーとして記録して投げ直す', async () => {
    const { finishedSpans, helper } = createHelper();

    await expect(
      helper.withSpan('failing', {}, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    const span = (await finishedSpans())[0];
    expect(span?.status).toEqual({ code: SpanStatusCode.ERROR, message: 'boom' });
    expect(span?.events.map((event) => event.name)).toEqual(['exception']);
  });
});

describe('withRaiseSpan', () => {
  useContextManager();

  it('raise はエラーとして記録せず raised 属性を付けて、外側の raise に伝える', async () => {
    const { finishedSpans, helper } = createHelper();

    const result = await either<{ readonly type: 'Failed' }, string>((raise) =>
      helper.withRaiseSpan(raise, 'raising', {}, async (inner) => inner({ type: 'Failed' })),
    );

    expect(result).toEqual({ ok: false, error: { type: 'Failed' } });
    const span = (await finishedSpans())[0];
    expect(span?.attributes.raised).toBe(true);
    expect(span?.status.code).toBe(SpanStatusCode.UNSET);
    expect(span?.events).toHaveLength(0);
  });

  it('成功時は値を返し、スパンをアクティブにする', async () => {
    const { finishedSpans, helper } = createHelper();

    const result = await either((raise) =>
      helper.withRaiseSpan(raise, 'ok', {}, async (_inner, span) => {
        await setTimeout(1);
        expect(trace.getActiveSpan()?.spanContext().spanId).toBe(span.spanContext().spanId);
        return 42;
      }),
    );

    expect(result).toEqual({ ok: true, value: 42 });
    expect((await finishedSpans())[0]?.attributes.raised).toBeUndefined();
  });

  it('例外はスパンにエラーとして記録して投げ直す', async () => {
    const { finishedSpans, helper } = createHelper();

    await expect(
      either((raise) =>
        helper.withRaiseSpan(raise, 'failing', {}, async () => {
          throw new Error('boom');
        }),
      ),
    ).rejects.toThrow('boom');

    expect((await finishedSpans())[0]?.status.code).toBe(SpanStatusCode.ERROR);
  });
});
