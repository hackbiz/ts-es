// 移植元: framework/src/commonMain/kotlin/com/oghrk/es/core/event/EventEnvelope.kt / DomainEvent.kt
// asCausationMetadata の挙動は framework/src/jvmTest/**/messaging/EventDispatcherAweTest.kt も参照
import { describe, expect, it } from 'vitest';
import { type CounterEvent, CounterId } from '../../../testing/fixtures/counter.ts';
import { asCausationMetadata, eventEnvelope, eventMetadata } from '../../src/index.ts';

const id = CounterId.generate();
const payload: CounterEvent = { type: 'CounterIncremented', counterId: id, amount: 1 };

describe('eventMetadata', () => {
  it('指定しないフィールドは timestamp = 現在時刻、additionalData = {} で補う', () => {
    const before = Date.now();
    const metadata = eventMetadata({ correlationId: 'corr-1' });

    expect(metadata).toEqual({
      correlationId: 'corr-1',
      timestamp: expect.any(Date),
      additionalData: {},
    });
    expect(metadata.timestamp.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('eventEnvelope', () => {
  it('eventId(UUIDv7)・occurredAt・metadata を既定値で補う', () => {
    const before = Date.now();
    const envelope = eventEnvelope({ payload, aggregateId: id, aggregateType: 'Counter' });

    expect(envelope.eventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
    expect(envelope.occurredAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(envelope.metadata).toEqual({ timestamp: expect.any(Date), additionalData: {} });
    expect(envelope).toMatchObject({ payload, aggregateId: id, aggregateType: 'Counter' });
  });

  it('指定した値をそのまま使う', () => {
    const metadata = eventMetadata({ userId: 'user-1' });
    const occurredAt = new Date('2024-01-01T00:00:00Z');

    const envelope = eventEnvelope({
      payload,
      aggregateId: id,
      aggregateType: 'Counter',
      eventId: 'event-1',
      occurredAt,
      metadata,
    });

    expect(envelope).toEqual({
      eventId: 'event-1',
      occurredAt,
      metadata,
      payload,
      aggregateId: id,
      aggregateType: 'Counter',
    });
  });
});

describe('asCausationMetadata', () => {
  it('correlationId と userId / additionalData を引き継ぎ、causationId を受信イベントの eventId にする', () => {
    const envelope = eventEnvelope({
      payload,
      aggregateId: id,
      aggregateType: 'Counter',
      metadata: eventMetadata({
        correlationId: 'corr-1',
        causationId: 'cause-0',
        userId: 'user-1',
        additionalData: { key: 'value' },
      }),
    });

    expect(asCausationMetadata(envelope)).toEqual({
      correlationId: 'corr-1',
      causationId: envelope.eventId,
      userId: 'user-1',
      timestamp: expect.any(Date),
      additionalData: { key: 'value' },
    });
  });

  it('correlationId が未設定なら受信イベントの eventId で新しく開始する', () => {
    const envelope = eventEnvelope({ payload, aggregateId: id, aggregateType: 'Counter' });

    expect(asCausationMetadata(envelope)).toEqual({
      correlationId: envelope.eventId,
      causationId: envelope.eventId,
      timestamp: expect.any(Date),
      additionalData: {},
    });
  });
});
