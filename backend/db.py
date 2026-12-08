import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path


SCHEMA_V1 = (
    """CREATE TABLE points (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        radius_m REAL NOT NULL CHECK (radius_m > 0),
        priority INTEGER NOT NULL,
        published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1))
    )""",
    """CREATE TABLE narrations (
        point_id TEXT PRIMARY KEY REFERENCES points(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        motion TEXT
    )""",
    """CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        source_url TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        index_signature TEXT
    )""",
    """CREATE TABLE document_points (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        point_id TEXT NOT NULL REFERENCES points(id) ON DELETE CASCADE,
        PRIMARY KEY (document_id, point_id)
    )""",
    """CREATE TABLE chunks (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        text TEXT NOT NULL,
        vector TEXT NOT NULL,
        PRIMARY KEY (document_id, position)
    )""",
    "CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
)

MODEL_PROFILES_SCHEMA = """CREATE TABLE model_profiles (
    capability TEXT PRIMARY KEY,
    base_url TEXT NOT NULL,
    encrypted_key BLOB NOT NULL,
    model TEXT NOT NULL,
    protocol TEXT NOT NULL,
    voice TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision > 0)
)"""


class Database:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "tourism.sqlite3"

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("PRAGMA foreign_keys = ON")
            yield connection
        finally:
            connection.close()

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        with self.read() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                yield connection
                connection.commit()
            except BaseException:
                connection.rollback()
                raise

    def initialize(self, demo_data: bool) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.read() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
        with self.write() as connection:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version not in (0, 1, 2, 3):
                raise RuntimeError(f"不支持的数据库版本 {version}。")
            if version == 0:
                for statement in SCHEMA_V1:
                    connection.execute(statement)
            if version < 2:
                connection.execute("ALTER TABLE points ADD COLUMN revision INTEGER NOT NULL DEFAULT 1")
            if version < 3:
                connection.execute(MODEL_PROFILES_SCHEMA)
                connection.execute("PRAGMA user_version = 3")
            if demo_data and not connection.execute("SELECT 1 FROM metadata WHERE key = 'demo-seeded'").fetchone():
                _seed(connection)


def _seed(connection: sqlite3.Connection) -> None:
    connection.executemany(
        "INSERT INTO points (id, name, latitude, longitude, radius_m, priority, published) VALUES (?, ?, ?, ?, ?, ?, 1)",
        (
            ("demo-pavilion", "示例展亭", 39.8754, 116.4753, 55, 0),
            ("demo-garden", "示例花园", 39.8764, 116.4766, 50, 0),
        ),
    )
    connection.executemany(
        "INSERT INTO narrations (point_id, title, text, motion) VALUES (?, ?, ?, ?)",
        (
            ("demo-pavilion", "欢迎来到示例展亭", "这里是示例展亭。想接着游览的话，请沿右侧步道前往示例花园。", "speak"),
            ("demo-garden", "欢迎来到示例花园", "这里是示例花园。请沿游览步道行走，在休息区短暂停留。", "speak"),
        ),
    )
    connection.executemany(
        "INSERT INTO documents (id, title, body) VALUES (?, ?, ?)",
        (
            ("demo-route", "示例景区导览手册 · 展亭到花园", "从示例展亭出发，沿展亭右侧步道步行即可到达示例花园。"),
            ("demo-garden-guide", "示例景区导览手册 · 花园游览", "示例花园设有休息区。游客可沿游览步道行走，并在休息区短暂停留。"),
        ),
    )
    connection.executemany(
        "INSERT INTO document_points (document_id, point_id) VALUES (?, ?)",
        (("demo-route", "demo-pavilion"), ("demo-garden-guide", "demo-garden")),
    )
    connection.execute("INSERT INTO metadata (key, value) VALUES ('demo-seeded', '1')")
