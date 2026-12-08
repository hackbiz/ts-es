-- サンプルアプリの Read Model(移植元: sample-app/src/main/kotlin/com/oghrk/sample/infrastructure/exposed/*Table.kt)
--
-- フレームワークのマイグレーション(@ts-es/postgres/migrations/V1__es_baseline.sql)の後に適用する。
-- 何度適用してもよいように、すべて IF NOT EXISTS で作る。

CREATE TABLE IF NOT EXISTS users (
    id           VARCHAR(36)  PRIMARY KEY,
    email        VARCHAR(255) NOT NULL,
    name         VARCHAR(50)  NOT NULL,
    bio          TEXT         NOT NULL,
    is_withdrawn BOOLEAN      NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ  NOT NULL,
    updated_at   TIMESTAMPTZ  NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS friend_requests (
    id           VARCHAR(36) PRIMARY KEY,
    from_user_id VARCHAR(36) NOT NULL,
    to_user_id   VARCHAR(36) NOT NULL,
    status       VARCHAR(20) NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL,
    updated_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_friend_requests_from_to ON friend_requests (from_user_id, to_user_id);
CREATE INDEX IF NOT EXISTS idx_friend_requests_to ON friend_requests (to_user_id);

-- 友達関係は (小さい ID, 大きい ID) の順で 1 行に正規化する
CREATE TABLE IF NOT EXISTS friendships (
    user_id_1  VARCHAR(36) NOT NULL,
    user_id_2  VARCHAR(36) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id_1, user_id_2)
);

CREATE TABLE IF NOT EXISTS diaries (
    id         VARCHAR(36)  PRIMARY KEY,
    author_id  VARCHAR(36)  NOT NULL,
    title      VARCHAR(100) NOT NULL,
    content    TEXT         NOT NULL,
    visibility VARCHAR(20)  NOT NULL,
    is_deleted BOOLEAN      NOT NULL,
    created_at TIMESTAMPTZ  NOT NULL,
    updated_at TIMESTAMPTZ  NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_diaries_author ON diaries (author_id);
