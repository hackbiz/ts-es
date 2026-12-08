// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/messaging/EventHandlerDslTest.kt
import { describe, expect, it } from 'vitest';
import {
  type CounterCreated,
  type CounterDecremented,
  type CounterEvent,
  CounterId,
  type CounterIncremented,
} from '../../../testing/fixtures/counter.ts';
import {
  type DomainError,
  type EventEnvelope,
  type EventHandler,
  either,
  eventEnvelope,
  eventHandler,
  type OptimisticLockError,
  type Raise,
} from '../../src/index.ts';

const id = CounterId.generate();
const created: CounterCreated = { type: 'CounterCreated', counterId: id, initialValue: 0 };
const incremented: CounterIncremented = { type: 'CounterIncremented', counterId: id, amount: 1 };
const decremented: CounterDecremented = { type: 'CounterDecremented', counterId: id, amount: 1 };

const envelopeOf = <E extends CounterEvent>(payload: E): EventEnvelope<E> =>
  eventEnvelope({ payload, aggregateId: id, aggregateType: 'Counter' });

/** raise を either で供給し、エラーならテストを失敗させる */
const handleOrFail = async (
  handler: EventHandler<CounterEvent>,
  envelope: EventEnvelope<CounterEvent>,
) => {
  const result = await either((raise: Raise<DomainError>) => handler.handle(raise, envelope));
  if (!result.ok)
    expect.fail(`ハンドラーが予期せず raise しました: ${JSON.stringify(result.error)}`);
};

describe('eventHandler', () => {
  describe('canHandle', () => {
    it('登録済みイベントタイプに対して true を返す', () => {
      const handler = eventHandler<CounterEvent>(({ onEvent }) => {
        onEvent('CounterCreated', () => {});
        onEvent('CounterIncremented', () => {});
      });

      expect(handler.canHandle(created)).toBe(true);
      expect(handler.canHandle(incremented)).toBe(true);
    });

    it('未登録イベントタイプに対して false を返す', () => {
      const handler = eventHandler<CounterEvent>(({ onEvent }) => {
        onEvent('CounterCreated', () => {});
      });

      expect(handler.canHandle(decremented)).toBe(false);
    });
  });

  describe('on(エンベロープ付き)', () => {
    it('イベントとエンベロープの両方がハンドラーに渡される', async () => {
      let capturedEvent: CounterCreated | undefined;
      let capturedEnvelope: EventEnvelope<CounterCreated> | undefined;
      const handler = eventHandler<CounterEvent>(({ on }) => {
        on('CounterCreated', (_raise, event, envelope) => {
          capturedEvent = event;
          capturedEnvelope = envelope;
        });
      });
      const event: CounterCreated = { type: 'CounterCreated', counterId: id, initialValue: 42 };
      const envelope = envelopeOf(event);

      await handleOrFail(handler, envelope);

      expect(capturedEvent).toBe(event);
      expect(capturedEnvelope).toBe(envelope);
    });

    it('envelope.occurredAt にアクセスできる', async () => {
      let capturedTime: Date | undefined;
      const handler = eventHandler<CounterEvent>(({ on }) => {
        on('CounterCreated', (_raise, _event, envelope) => {
          capturedTime = envelope.occurredAt;
        });
      });
      const envelope = envelopeOf(created);

      await handleOrFail(handler, envelope);

      expect(capturedTime).toBe(envelope.occurredAt);
    });
  });

  describe('onEvent(イベントのみ)', () => {
    it('イベントのみがハンドラーに渡される', async () => {
      let capturedEvent: CounterIncremented | undefined;
      const handler = eventHandler<CounterEvent>(({ onEvent }) => {
        onEvent('CounterIncremented', (_raise, event) => {
          capturedEvent = event;
        });
      });
      const event: CounterIncremented = { type: 'CounterIncremented', counterId: id, amount: 5 };

      await handleOrFail(handler, envelopeOf(event));

      expect(capturedEvent).toBe(event);
    });
  });

  describe('handle', () => {
    it('複数のイベントタイプを正しくルーティングする', async () => {
      const handled: string[] = [];
      const handler = eventHandler<CounterEvent>(({ onEvent }) => {
        onEvent('CounterCreated', (_raise, event) => {
          handled.push(`created:${event.initialValue}`);
        });
        onEvent('CounterIncremented', (_raise, event) => {
          handled.push(`incremented:${event.amount}`);
        });
        onEvent('CounterDecremented', (_raise, event) => {
          handled.push(`decremented:${event.amount}`);
        });
      });

      await handleOrFail(handler, envelopeOf(created));
      await handleOrFail(
        handler,
        envelopeOf({ type: 'CounterIncremented', counterId: id, amount: 3 }),
      );
      await handleOrFail(handler, envelopeOf(decremented));

      expect(handled).toEqual(['created:0', 'incremented:3', 'decremented:1']);
    });

    it('未登録のイベントは無視される', async () => {
      const handled: string[] = [];
      const handler = eventHandler<CounterEvent>(({ onEvent }) => {
        onEvent('CounterCreated', () => {
          handled.push('created');
        });
      });

      await handleOrFail(handler, envelopeOf(created));
      await handleOrFail(handler, envelopeOf(incremented));

      expect(handled).toEqual(['created']);
    });
  });

  describe('構築時の検証', () => {
    it('同じイベントタイプを重複登録すると例外が投げられる', () => {
      expect(() =>
        eventHandler<CounterEvent>(({ on, onEvent }) => {
          onEvent('CounterCreated', () => {});
          on('CounterCreated', () => {});
        }),
      ).toThrow(/CounterCreated/);
    });
  });

  describe('空のハンドラー', () => {
    it('ハンドラーが登録されていない場合、canHandle は常に false を返す', () => {
      const handler = eventHandler<CounterEvent>(() => {});

      expect(handler.canHandle(created)).toBe(false);
    });

    it('ハンドラーが登録されていない場合、handle は例外なく無視する', async () => {
      const handler = eventHandler<CounterEvent>(() => {});

      await handleOrFail(handler, envelopeOf(created));
    });
  });

  describe('非同期処理と raise', () => {
    it('非同期のハンドラーの完了を待つ', async () => {
      let handled = false;
      const handler = eventHandler<CounterEvent>(({ onEvent }) => {
        onEvent('CounterCreated', async () => {
          await Promise.resolve();
          handled = true;
        });
      });

      await handleOrFail(handler, envelopeOf(created));

      expect(handled).toBe(true);
    });

    it('ハンドラー内の raise が呼び出し元の either へ伝播する', async () => {
      const handler = eventHandler<CounterEvent>(({ onEvent }) => {
        onEvent('CounterCreated', (raise, event) => {
          const error: OptimisticLockError = {
            type: 'OptimisticLockError',
            aggregateId: event.counterId,
            expectedVersion: 1,
            actualVersion: 2,
          };
          raise(error);
        });
      });

      const result = await either((raise: Raise<DomainError>) =>
        handler.handle(raise, envelopeOf(created)),
      );

      expect(result).toEqual({
        ok: false,
        error: {
          type: 'OptimisticLockError',
          aggregateId: id,
          expectedVersion: 1,
          actualVersion: 2,
        },
      });
    });
  });
});
