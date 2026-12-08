export {
  type Aggregate,
  type AggregateDefinition,
  type Awe,
  andThen,
  defineAggregate,
  expectedVersion,
} from './aggregate/aggregate.ts';
export {
  type AggregateId,
  type AggregateIdFactory,
  defineAggregateId,
  type InvalidAggregateIdFormat,
} from './aggregate/aggregate-id.ts';
export {
  type Command,
  CommandId,
  type CommandMetadata,
  type CommandResult,
  commandMetadata,
  createCommand,
  toEventMetadata,
} from './command/command.ts';
export {
  type CommandBus,
  type CommandBusError,
  type CommandBusMiddleware,
  type CommandHandler,
  type HandlerNotFound,
  type SimpleCommandBusBuilder,
  simpleCommandBusBuilder,
  withMiddleware,
} from './command/command-bus.ts';
export { createCommandBusSagaCommandDispatcher } from './command/command-bus-saga-command-dispatcher.ts';
export { createEventDispatchMiddleware } from './command/event-dispatch-middleware.ts';
export {
  type CommandError,
  type CommandIdempotencyStore,
  createIdempotencyMiddleware,
  type DuplicateCommand,
} from './command/idempotency.ts';
export { type CommandLogger, createLoggingCommandBus } from './command/logging-command-bus.ts';
export type {
  AggregateNotFound,
  DeserializationError,
  DomainError,
  EventStoreError,
  OptimisticLockError,
  PersistenceError,
  SerializationError,
  ValidationError,
} from './error/domain-error.ts';
export {
  type Err,
  either,
  ensure,
  ensureNotNull,
  type Ok,
  type Raise,
  type Result,
} from './error/raise.ts';
export {
  asCausationMetadata,
  type EventEnvelope,
  type EventMetadata,
  eventEnvelope,
  eventMetadata,
} from './event/envelope.ts';
export {
  type DomainEvent,
  defineEvent,
  type EventDefinition,
  type EventOf,
  type EventSchema,
} from './event/event.ts';
export type { Logger } from './logger.ts';
export type { AsyncEventHandler } from './messaging/async-event-handler.ts';
export {
  type ConsumedEventHandler,
  createEventConsumer,
  type DlqConfig,
  type ErrorStrategy,
  type EventConsumer,
  type EventConsumerConfig,
  type MessageHandler,
} from './messaging/event-consumer.ts';
export { dispatchAwe, type EventDispatcher } from './messaging/event-dispatcher.ts';
export {
  type EventHandler,
  type EventHandlerBuilder,
  eventHandler,
} from './messaging/event-handler.ts';
export type { EventPublisher, PublishMessage } from './messaging/event-publisher.ts';
export {
  type EventSubscriber,
  type ReceivedMessage,
  receivedMessage,
} from './messaging/event-subscriber.ts';
export {
  type OutboxEntry,
  type OutboxStatus,
  outboxEntry,
} from './messaging/outbox/outbox-entry.ts';
export {
  createOutboxRelay,
  type OutboxRelay,
  type OutboxRelayConfig,
} from './messaging/outbox/outbox-relay.ts';
export type { OutboxStore } from './messaging/outbox/outbox-store.ts';
export type { PublishMode } from './messaging/publish-mode.ts';
export {
  createAggregateTypeTopicResolver,
  createEventTypeTopicResolver,
  createSingleTopicResolver,
  type TopicResolver,
} from './messaging/topic-resolver.ts';
export type { Instrumentation } from './observability/instrumentation.ts';
export type { ProjectionCheckpoint } from './projection/projection-checkpoint.ts';
export {
  createProjectionManager,
  type ProjectionManager,
  type ProjectionManagerConfig,
  type ProjectionStatus,
} from './projection/projection-manager.ts';
export {
  defineProjector,
  defineStoredEventProjector,
  type Projector,
  type StoredEventProjector,
} from './projection/projector.ts';
export {
  createEventSourcedRepository,
  createTimeTravelRepository,
  type EventSourcedRepository,
  type RepositoryOptions,
  type TimeTravelRepository,
} from './repository/repository.ts';
export {
  createSnapshotAwareRepository,
  type SnapshotAwareRepository,
  type SnapshotAwareRepositoryOptions,
} from './repository/snapshot-aware-repository.ts';
export {
  defineSaga,
  type Saga,
  type SagaCommand,
  type SagaError,
  type SagaState,
  type SagaStatus,
  SagaTransition,
  sagaError,
} from './saga/saga.ts';
export {
  createSagaCommandDelivery,
  createSagaCommandWorker,
  type SagaCommandDelivery,
  type SagaCommandDispatcher,
  type SagaCommandWorker,
  type SagaCommandWorkerConfig,
} from './saga/saga-command-delivery.ts';
export {
  type PendingSagaCommand,
  type PendingSagaCommandStatus,
  pendingSagaCommand,
  type SagaCommandSerializer,
  type SagaCommandStore,
} from './saga/saga-command-store.ts';
export {
  createSagaManager,
  type SagaManager,
  type SagaManagerConfig,
} from './saga/saga-manager.ts';
export type { SagaStateEnvelope, SagaStateSerializer, SagaStore } from './saga/saga-store.ts';
export { createEventSerializer, type EventSerializer } from './store/event-serializer.ts';
export type { AppendResult, EventStore, StoredEvent } from './store/event-store.ts';
export { jsonPayloadCodec, type PayloadCodec } from './store/payload-codec.ts';
export type { SnapshotHandler } from './store/snapshot/snapshot-handler.ts';
export {
  type SnapshotRequest,
  type SnapshotRequestStatus,
  type SnapshotRequestStore,
  snapshotRequest,
} from './store/snapshot/snapshot-request.ts';
export {
  createSnapshotWorker,
  type SnapshotWorker,
  type SnapshotWorkerConfig,
} from './store/snapshot/snapshot-worker.ts';
export {
  type AggregateSnapshot,
  aggregateSnapshot,
  type SnapshotSerializer,
  type SnapshotStore,
} from './store/snapshot-store.ts';
export {
  alwaysSnapshotStrategy,
  eventCountSnapshotStrategy,
  neverSnapshotStrategy,
  type SnapshotConfig,
  type SnapshotStrategy,
} from './store/snapshot-strategy.ts';
export {
  type EventUpcaster,
  type JsonObject,
  type JsonValue,
  jsonObjectUpcaster,
} from './store/versioning/event-upcaster.ts';
export {
  createEventUpcasterChain,
  type EventUpcasterChain,
} from './store/versioning/event-upcaster-chain.ts';
export {
  createVersionedEventSerializer,
  type VersionedEventSerializer,
} from './store/versioning/versioned-event-serializer.ts';
export {
  type InvalidValue,
  type PlainValueFactory,
  type StringValueFactory,
  type StringValueOptions,
  stringValue,
  type ValidatedValueFactory,
  type Value,
  value,
} from './value/value.ts';
