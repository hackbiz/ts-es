// 移植元: framework/src/jvmMain/kotlin/com/oghrk/es/observability/metrics/MetricsCommandBusMiddleware.kt
import {
  type Command,
  type CommandBus,
  type CommandBusMiddleware,
  type CommandResult,
  type DomainError,
  either,
  type Raise,
} from '@ts-es/core';
import { durationHistogram, type MetricsOptions } from './metrics-options.ts';

/**
 * メトリクスを記録するコマンドバスのミドルウェア
 *
 * - `{prefix}.command.dispatched`: ディスパッチされたコマンド数
 * - `{prefix}.command.duration`: 所要時間(outcome = success / error)
 * - `{prefix}.command.failed`: raise されたコマンド数(error_type 属性はエラーの `type`)
 *
 * command 属性はコマンドの `type`(移植元はコマンドのクラス名)。
 */
export function createMetricsCommandBusMiddleware(options: MetricsOptions): CommandBusMiddleware {
  const { meter, prefix, tags = {} } = options;
  const dispatched = meter.createCounter(`${prefix}.command.dispatched`);
  const duration = durationHistogram(meter, `${prefix}.command.duration`);
  const failed = meter.createCounter(`${prefix}.command.failed`);

  return {
    intercept: async <R extends CommandResult>(
      raise: Raise<DomainError>,
      command: Command<string, R>,
      next: CommandBus,
    ) => {
      const attributes = { ...tags, command: command.type };
      dispatched.add(1, attributes);
      const stop = duration.start();
      const result = await either<DomainError, R>((inner) => next.dispatch(inner, command));
      if (!result.ok) {
        stop({ ...attributes, outcome: 'error' });
        failed.add(1, { ...attributes, error_type: result.error.type });
        return raise(result.error);
      }
      stop({ ...attributes, outcome: 'success' });
      return result.value;
    },
  };
}
