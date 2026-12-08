-- Event Sourcing Framework baseline schema (PostgreSQL)
--
-- 移植元: framework-jdbc/src/main/resources/com/oghrk/es/migration/postgresql/V1__es_baseline.sql
-- Kotlin 版とデータ互換のため、スキーマは移植元と揃える(CDC 用の cdc_offsets は除く)。
-- Flyway の命名規約(V1__*.sql)に準拠しており、マイグレーションツールでそのまま適用できる。
--
-- 注意: TIMESTAMP(タイムゾーンなし)には UTC の時刻を保存する。イベントペイロード内の時刻は
-- ISO-8601 文字列で保存されるため、occurred_at カラムの精度はインデックス・時刻範囲クエリにのみ影響する。

-- ============================================================
-- Event Store
-- ============================================================

CREATE TABLE IF NOT EXISTS events (
    event_id VARCHAR(36) PRIMARY KEY,
    aggregate_id VARCHAR(36) NOT NULL,
    aggregate_type VARCHAR(255) NOT NULL,
    event_type VARCHAR(255) NOT NULL,
    payload bytea NOT NULL,
    metadata bytea NOT NULL,
    occurred_at TIMESTAMP NOT NULL,
    global_position BIGINT NOT NULL,
    aggregate_version BIGINT NOT NULL,
    event_schema_version INT DEFAULT 1 NOT NULL
);
CREATE INDEX events_aggregate_id ON events (aggregate_id);
CREATE INDEX events_aggregate_type ON events (aggregate_type);
ALTER TABLE events ADD CONSTRAINT idx_events_aggregate_version UNIQUE (aggregate_id, aggregate_version);
ALTER TABLE events ADD CONSTRAINT idx_events_global_position UNIQUE (global_position);

-- globalPosition 採番用の1行カウンタ
CREATE TABLE IF NOT EXISTS event_global_sequence (
    id INT PRIMARY KEY,
    "value" BIGINT NOT NULL
);

-- ============================================================
-- Transactional Outbox
-- ============================================================

CREATE TABLE IF NOT EXISTS outbox (
    seq BIGSERIAL PRIMARY KEY,
    id VARCHAR(36) NOT NULL,
    aggregate_id VARCHAR(36) NOT NULL,
    aggregate_type VARCHAR(255) NOT NULL,
    event_type VARCHAR(255) NOT NULL,
    payload bytea NOT NULL,
    metadata bytea NOT NULL,
    topic VARCHAR(255) NOT NULL,
    partition_key VARCHAR(255) NOT NULL,
    status VARCHAR(20) DEFAULT 'PENDING' NOT NULL,
    retry_count INT DEFAULT 0 NOT NULL,
    created_at TIMESTAMP NOT NULL,
    processed_at TIMESTAMP NULL,
    error_message TEXT NULL,
    next_retry_at TIMESTAMP NULL,
    claimed_by VARCHAR(255) NULL,
    claimed_until TIMESTAMP NULL
);
ALTER TABLE outbox ADD CONSTRAINT idx_outbox_id UNIQUE (id);
CREATE INDEX outbox_aggregate_id ON outbox (aggregate_id);
CREATE INDEX outbox_aggregate_type ON outbox (aggregate_type);
CREATE INDEX outbox_status ON outbox (status);
CREATE INDEX idx_outbox_status_seq ON outbox (status, seq);

-- ============================================================
-- Snapshot
-- ============================================================

CREATE TABLE IF NOT EXISTS snapshots (
    aggregate_id VARCHAR(36),
    aggregate_type VARCHAR(255),
    "version" BIGINT NOT NULL,
    "state" bytea NOT NULL,
    created_at TIMESTAMP NOT NULL,
    CONSTRAINT pk_snapshots PRIMARY KEY (aggregate_id, aggregate_type)
);
CREATE INDEX idx_snapshots_type ON snapshots (aggregate_type);

CREATE TABLE IF NOT EXISTS snapshot_requests (
    id VARCHAR(36) NOT NULL,
    aggregate_id VARCHAR(36),
    aggregate_type VARCHAR(255),
    aggregate_version BIGINT NOT NULL,
    status VARCHAR(20) NOT NULL,
    retry_count INT DEFAULT 0 NOT NULL,
    created_at TIMESTAMP NOT NULL,
    processed_at TIMESTAMP NULL,
    error_message TEXT NULL,
    CONSTRAINT pk_snapshot_requests PRIMARY KEY (aggregate_id, aggregate_type)
);
CREATE INDEX idx_snapshot_req_status_created ON snapshot_requests (status, created_at);

-- ============================================================
-- Projection
-- ============================================================

CREATE TABLE IF NOT EXISTS projection_checkpoints (
    projector_id VARCHAR(255) PRIMARY KEY,
    last_position BIGINT NOT NULL,
    updated_at TIMESTAMP NOT NULL
);

-- ============================================================
-- Saga
-- ============================================================

CREATE TABLE IF NOT EXISTS saga_states (
    saga_id VARCHAR(36),
    saga_type VARCHAR(255),
    status VARCHAR(20) DEFAULT 'STARTED' NOT NULL,
    current_step VARCHAR(255) NOT NULL,
    "data" bytea NOT NULL,
    started_at TIMESTAMP NOT NULL,
    timeout_at TIMESTAMP NULL,
    correlation_id VARCHAR(36) NULL,
    updated_at TIMESTAMP NOT NULL,
    "version" BIGINT DEFAULT 1 NOT NULL,
    CONSTRAINT pk_saga_states PRIMARY KEY (saga_id, saga_type)
);
CREATE INDEX idx_saga_states_status ON saga_states (saga_type, status);
CREATE INDEX idx_saga_states_timeout ON saga_states (saga_type, timeout_at);
CREATE INDEX idx_saga_states_correlation ON saga_states (saga_type, correlation_id);

CREATE TABLE IF NOT EXISTS saga_pending_commands (
    seq BIGSERIAL PRIMARY KEY,
    id VARCHAR(36) NOT NULL,
    saga_type VARCHAR(255) NOT NULL,
    saga_id VARCHAR(36) NOT NULL,
    command_type VARCHAR(255) NOT NULL,
    command_id VARCHAR(36) NOT NULL,
    payload bytea NOT NULL,
    status VARCHAR(20) DEFAULT 'PENDING' NOT NULL,
    retry_count INT DEFAULT 0 NOT NULL,
    created_at TIMESTAMP NOT NULL,
    processed_at TIMESTAMP NULL,
    error_message TEXT NULL
);
ALTER TABLE saga_pending_commands ADD CONSTRAINT idx_saga_pending_commands_id UNIQUE (id);
CREATE INDEX idx_saga_pending_commands_status_seq ON saga_pending_commands (status, seq);

-- ============================================================
-- Command Idempotency
-- ============================================================

CREATE TABLE IF NOT EXISTS command_idempotency (
    command_id VARCHAR(36) PRIMARY KEY,
    processed_at TIMESTAMP NOT NULL
);
