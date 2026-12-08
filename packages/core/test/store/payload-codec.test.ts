// 移植元: framework/src/jvmTest/kotlin/kotlin/com/oghrk/es/store/PayloadCodecTest.kt(JSON の範囲)
import { describe, expect, it } from 'vitest';
import { jsonPayloadCodec } from '../../src/index.ts';

describe('jsonPayloadCodec', () => {
  const dto = { name: 'alice', count: 7 };

  it('UTF-8 の JSON バイト列を生成し round-trip できる', () => {
    const encoded = jsonPayloadCodec.encode(dto);

    expect(new TextDecoder().decode(encoded)).toBe('{"name":"alice","count":7}');
    expect(jsonPayloadCodec.decode(encoded)).toEqual(dto);
  });

  it('非 ASCII 文字を UTF-8 で往復できる', () => {
    const value = { name: '日記 📔' };

    expect(jsonPayloadCodec.decode(jsonPayloadCodec.encode(value))).toEqual(value);
  });

  it('Set は JSON 配列として書き込む', () => {
    const encoded = jsonPayloadCodec.encode({ tags: new Set(['a', 'b']) });

    expect(new TextDecoder().decode(encoded)).toBe('{"tags":["a","b"]}');
  });

  it('UTF-8 として不正なバイト列は例外を投げる', () => {
    expect(() => jsonPayloadCodec.decode(new Uint8Array([0x7b, 0xff, 0x7d]))).toThrow();
  });
});
