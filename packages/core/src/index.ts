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
export {
  createEventSourcedRepository,
  createTimeTravelRepository,
  type EventSourcedRepository,
  type RepositoryOptions,
  type TimeTravelRepository,
} from './repository/repository.ts';
export { createEventSerializer, type EventSerializer } from './store/event-serializer.ts';
export type { AppendResult, EventStore, StoredEvent } from './store/event-store.ts';
export { jsonPayloadCodec, type PayloadCodec } from './store/payload-codec.ts';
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
