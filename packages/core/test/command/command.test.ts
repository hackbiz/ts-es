// 移植元:
// - framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/command/SimpleCommandTest.kt
// - framework/src/commonMain/kotlin/com/oghrk/es/command/Command.kt(CommandMetadata.toEventMetadata)
// SimpleCommandTest のうち data class の equals / copy に関するケースは TypeScript に対応する概念がないため移植しない
import { describe, expect, it } from 'vitest';
import { CounterId } from '../../../testing/fixtures/counter.ts';
import {
  type CreateCounterCommand,
  createCounterCommand,
} from '../../../testing/fixtures/counter-commands.ts';
import { CommandId, commandMetadata, createCommand, toEventMetadata } from '../../src/index.ts';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('CommandId', () => {
  it('generate は UUIDv7 を返す', () => {
    expect(CommandId.generate()).toMatch(UUID_V7);
  });

  it('unsafeFrom は UUID 文字列を小文字に正規化して受け取る', () => {
    expect(CommandId.unsafeFrom('0190A8B4-4C3E-7A10-8E4B-0123456789AB')).toBe(
      '0190a8b4-4c3e-7a10-8e4b-0123456789ab',
    );
  });

  it('unsafeFrom は UUID として解釈できない値で例外を投げる', () => {
    expect(() => CommandId.unsafeFrom('not-a-uuid')).toThrow(/not-a-uuid/);
  });
});

describe('createCommand', () => {
  it('commandId と metadata を構築時に一度だけ生成する', () => {
    const command = createCommand<CreateCounterCommand>({
      type: 'CreateCounter',
      counterId: CounterId.generate(),
      initialValue: 0,
    });

    expect(command.commandId).toMatch(UUID_V7);
    expect(command.commandId).toBe(command.commandId);
    expect(command.metadata).toBe(command.metadata);
    expect(command.metadata.additionalData).toEqual({});
  });

  it('異なるインスタンスは異なる commandId を持つ', () => {
    expect(createCounterCommand().commandId).not.toBe(createCounterCommand().commandId);
  });

  it('commandId と metadata は指定した値を使う(再送時に同じ commandId を渡すため)', () => {
    const commandId = CommandId.generate();
    const metadata = commandMetadata({ correlationId: 'corr-1' });

    const command = createCounterCommand({ commandId, metadata });

    expect(command.commandId).toBe(commandId);
    expect(command.metadata).toBe(metadata);
  });
});

describe('commandMetadata', () => {
  it('指定しないフィールドは timestamp = 現在時刻、additionalData = {} で補う', () => {
    const before = Date.now();

    const metadata = commandMetadata({ userId: 'user-1' });

    expect(metadata.userId).toBe('user-1');
    expect(metadata.correlationId).toBeUndefined();
    expect(metadata.timestamp.getTime()).toBeGreaterThanOrEqual(before);
    expect(metadata.additionalData).toEqual({});
  });
});

describe('toEventMetadata', () => {
  it('correlationId / userId / additionalData を継承し、causationId を commandId にする', () => {
    const command = createCounterCommand({
      metadata: commandMetadata({
        correlationId: 'corr-1',
        causationId: 'event-0',
        userId: 'user-1',
        additionalData: { tenant: 't-1' },
      }),
    });

    const metadata = toEventMetadata(command);

    expect(metadata.correlationId).toBe('corr-1');
    expect(metadata.causationId).toBe(command.commandId);
    expect(metadata.userId).toBe('user-1');
    expect(metadata.additionalData).toEqual({ tenant: 't-1' });
  });

  it('correlationId が未設定なら commandId で新しく開始する', () => {
    const command = createCounterCommand();

    const metadata = toEventMetadata(command);

    expect(metadata.correlationId).toBe(command.commandId);
    expect(metadata.causationId).toBe(command.commandId);
    expect(metadata.userId).toBeUndefined();
  });
});
