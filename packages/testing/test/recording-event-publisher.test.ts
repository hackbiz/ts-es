// 移植元: framework-test-support/src/main/kotlin/com/oghrk/es/testfixtures/RecordingEventPublisher.kt
// (移植元に専用テストはない。EventPublisher として振る舞いを検証する)
import { describe, expect, it } from 'vitest';
import { createRecordingEventPublisher } from '../src/index.ts';

const payload = new TextEncoder().encode('{}');

describe('RecordingEventPublisher', () => {
  it('publish したメッセージを publish 順に記録する', async () => {
    const publisher = createRecordingEventPublisher();

    await publisher.publish('counter-events', 'id-1', payload, { eventType: 'CounterCreated' });
    await publisher.publish('counter-events', 'id-2', payload);

    expect(publisher.published).toEqual([
      { topic: 'counter-events', key: 'id-1', payload, headers: { eventType: 'CounterCreated' } },
      { topic: 'counter-events', key: 'id-2', payload },
    ]);
  });

  it('publishBatch のメッセージを順に記録する', async () => {
    const publisher = createRecordingEventPublisher();
    await publisher.publish('a', 'k0', payload);

    await publisher.publishBatch([
      { topic: 'b', key: 'k1', payload },
      { topic: 'c', key: 'k2', payload },
    ]);

    expect(publisher.published.map((message) => message.key)).toEqual(['k0', 'k1', 'k2']);
  });

  it('published はその時点の記録のコピーを返す', async () => {
    const publisher = createRecordingEventPublisher();
    const before = publisher.published;

    await publisher.publish('a', 'k', payload);

    expect(before).toEqual([]);
    expect(publisher.published).toHaveLength(1);
  });

  it('close しても記録は残る', async () => {
    const publisher = createRecordingEventPublisher();
    await publisher.publish('a', 'k', payload);

    await publisher.close();

    expect(publisher.published).toHaveLength(1);
  });
});
