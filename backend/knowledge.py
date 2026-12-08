import json
import math
import re
import sqlite3
from dataclasses import dataclass
from threading import Lock
from uuid import uuid4

from .db import Database
from .errors import ServiceError, provider_explanation
from .models import DocumentInput, DocumentUpdate
from .providers import CloudProviders, ProviderError


CHUNK_SIZE = 420
CHUNK_OVERLAP = 45
EVIDENCE_LIMIT = 3
POINT_SCORE_BONUS = 0.06
EMBEDDING_SIGNATURE_KEY = "active-embedding-signature"
DOCUMENT_DETAILS = """SELECT d.*, (
    SELECT json_group_array(p.point_id) FROM document_points p WHERE p.document_id = d.id
) AS point_ids FROM documents d"""


@dataclass(frozen=True)
class Evidence:
    id: str
    document_id: str
    title: str
    text: str

    def for_model(self) -> dict[str, str]:
        return {"id": self.id, "title": self.title, "text": self.text}

    def source(self) -> dict[str, str]:
        return {"document_id": self.document_id, "title": self.title, "excerpt": self.text}


def _chunks(body: str) -> list[str]:
    cleaned = body.replace("\r\n", "\n").replace("\r", "\n")
    segments = []
    for paragraph in re.split(r"\n[ \t]*\n", cleaned):
        paragraph = paragraph.strip()
        if not paragraph:
            continue
        for start in range(0, max(len(paragraph) - CHUNK_OVERLAP, 1), CHUNK_SIZE - CHUNK_OVERLAP):
            segments.append(paragraph[start:start + CHUNK_SIZE])
    return segments


def _normalize(vector: list[float]) -> list[float]:
    if not vector or any(not isinstance(value, (float, int)) or not math.isfinite(value) for value in vector):
        raise ValueError("invalid embedding values")
    magnitude = math.hypot(*vector)
    if magnitude == 0 or not math.isfinite(magnitude):
        raise ValueError("invalid embedding magnitude")
    return [value / magnitude for value in vector]


def _detail(row: sqlite3.Row, include_body: bool = True) -> dict:
    fields = ("id", "title", "source_url", "revision", "body") if include_body else ("id", "title", "source_url", "revision")
    return {field: row[field] for field in fields} | {"point_ids": json.loads(row["point_ids"])}


def _document_changed() -> ServiceError:
    return ServiceError(409, "EDIT_CONFLICT", "知识条目在处理期间已变更，请刷新后重试。")


class Knowledge:
    def __init__(
        self, database: Database, cloud: CloudProviders, signature: str, minimum_score: float,
        *, reindex_lock: Lock | None = None,
    ):
        self.database = database
        self.cloud = cloud
        self.signature = signature
        self.minimum_score = minimum_score
        self._reindex_lock = reindex_lock if reindex_lock is not None else Lock()

    @staticmethod
    def _find(connection: sqlite3.Connection, document_id: str) -> sqlite3.Row:
        row = connection.execute(DOCUMENT_DETAILS + " WHERE d.id = ?", (document_id,)).fetchone()
        if row is None:
            raise ServiceError(404, "DOCUMENT_NOT_FOUND", "该知识条目不存在。")
        return row

    @staticmethod
    def _point_ids(connection: sqlite3.Connection, selected: list[str]) -> list[str]:
        if not selected:
            return []
        point_ids = sorted(set(selected))
        known = {row[0] for row in connection.execute("SELECT id FROM points")}
        if any(point_id not in known for point_id in point_ids):
            raise ServiceError(422, "POINT_NOT_FOUND", "关联点位包含不存在的记录。")
        return point_ids

    def _vectors(self, texts: list[str]) -> list[list[float]]:
        vectors = [_normalize(vector) for vector in self.cloud.embed(texts)]
        if len(vectors) != len(texts) or len({len(vector) for vector in vectors}) > 1:
            raise ValueError("unexpected embedding shape")
        return vectors

    def _index_vectors(self, texts: list[str]) -> list[list[float]]:
        try:
            return self._vectors(texts) if texts else []
        except ProviderError as error:
            raise ServiceError(503, "INDEX_UNAVAILABLE", f"无法生成知识索引。{provider_explanation(error.kind)}") from None
        except ValueError:
            raise ServiceError(503, "INDEX_UNAVAILABLE", "向量接口返回了无效的向量。") from None

    def _replace_chunks(self, connection: sqlite3.Connection, document_id: str, parts: list[str], vectors: list[list[float]]) -> None:
        connection.execute("DELETE FROM chunks WHERE document_id = ?", (document_id,))
        connection.executemany(
            "INSERT INTO chunks (document_id, position, text, vector) VALUES (?, ?, ?, ?)",
            ((document_id, offset, part, json.dumps(vector, separators=(",", ":"))) for offset, (part, vector) in enumerate(zip(parts, vectors, strict=True))),
        )
        connection.execute("UPDATE documents SET index_signature = ? WHERE id = ?", (self.signature, document_id))

    def _require_current_embedding(self, connection: sqlite3.Connection) -> None:
        row = connection.execute("SELECT value FROM metadata WHERE key = ?", (EMBEDDING_SIGNATURE_KEY,)).fetchone()
        if row is not None and row["value"] != self.signature:
            raise ServiceError(409, "EMBEDDING_CONFIG_CHANGED", "向量模型在处理期间已更新，请重新保存资料或重建索引。")

    def list_documents(self) -> list[dict]:
        with self.database.read() as connection:
            return [_detail(row, include_body=False) for row in connection.execute(DOCUMENT_DETAILS + " ORDER BY d.title, d.id")]

    def get_document(self, document_id: str) -> dict:
        with self.database.read() as connection:
            return _detail(self._find(connection, document_id))

    def save(self, data: DocumentInput, document_id: str | None = None) -> dict:
        revision = data.revision if isinstance(data, DocumentUpdate) else None
        with self.database.read() as connection:
            if document_id and self._find(connection, document_id)["revision"] != revision:
                raise _document_changed()
            point_ids = self._point_ids(connection, data.point_ids)

        parts = _chunks(data.body)
        vectors = self._index_vectors([f"{data.title}\n{text}" for text in parts])
        url = str(data.source_url) if data.source_url is not None else None
        with self.database.write() as connection:
            self._require_current_embedding(connection)
            if document_id:
                result = connection.execute(
                    "UPDATE documents SET title = ?, body = ?, source_url = ?, revision = revision + 1 WHERE id = ? AND revision = ?",
                    (data.title, data.body, url, document_id, revision),
                )
                if result.rowcount != 1:
                    raise _document_changed()
            else:
                document_id = uuid4().hex
                connection.execute(
                    "INSERT INTO documents (id, title, body, source_url) VALUES (?, ?, ?, ?)",
                    (document_id, data.title, data.body, url),
                )
            connection.execute("DELETE FROM document_points WHERE document_id = ?", (document_id,))
            connection.executemany(
                "INSERT INTO document_points (document_id, point_id) VALUES (?, ?)",
                ((document_id, point_id) for point_id in point_ids),
            )
            self._replace_chunks(connection, document_id, parts, vectors)
            return _detail(self._find(connection, document_id))

    def delete(self, document_id: str) -> None:
        with self.database.write() as connection:
            self._find(connection, document_id)
            connection.execute("DELETE FROM documents WHERE id = ?", (document_id,))

    def reindex(self, *, pending_only: bool = False) -> int:
        if not self._reindex_lock.acquire(blocking=False):
            raise ServiceError(409, "INDEX_IN_PROGRESS", "正在建立知识索引，请稍后刷新。")
        try:
            return self._reindex(pending_only)
        finally:
            self._reindex_lock.release()

    def _reindex(self, pending_only: bool) -> int:
        query = "SELECT id, title, body, revision, index_signature FROM documents"
        if pending_only:
            query += " WHERE index_signature IS NULL"
        query += " ORDER BY id"
        with self.database.read() as connection:
            documents = connection.execute(query).fetchall()
        if not documents:
            return 0
        parts = [_chunks(document["body"]) for document in documents]
        vectors = iter(self._index_vectors([
            f"{document['title']}\n{text}"
            for document, document_parts in zip(documents, parts, strict=True)
            for text in document_parts
        ]))
        with self.database.write() as connection:
            self._require_current_embedding(connection)
            if connection.execute(query).fetchall() != documents:
                raise _document_changed()
            for document, document_parts in zip(documents, parts, strict=True):
                self._replace_chunks(connection, document["id"], document_parts, [next(vectors) for _ in document_parts])
        return len(documents)

    def index_status(self) -> dict:
        with self.database.read() as connection:
            count, pending = connection.execute(
                "SELECT COUNT(*), SUM(CASE WHEN index_signature IS NOT ? THEN 1 ELSE 0 END) FROM documents",
                (self.signature,),
            ).fetchone()
        if self._reindex_lock.locked():
            state = "indexing"
        elif not count:
            state = "empty"
        else:
            state = "requires_reindex" if pending else "ready"
        return {"state": state, "document_count": count}

    def retrieve(self, question: str, point_id: str | None) -> list[Evidence]:
        with self.database.read() as connection:
            rows = connection.execute(
                """SELECT d.id, d.title, d.index_signature, c.position, c.text, c.vector,
                          EXISTS (SELECT 1 FROM document_points p WHERE d.id = p.document_id AND p.point_id = ?) AS nearby
                     FROM documents d LEFT JOIN chunks c ON d.id = c.document_id""",
                (point_id,),
            ).fetchall()
        if not rows:
            return []
        if any(row["index_signature"] != self.signature or row["vector"] is None for row in rows):
            if self._reindex_lock.locked():
                raise ServiceError(503, "CHAT_UNAVAILABLE", "知识索引正在建立，请稍后重试。")
            raise ServiceError(503, "CHAT_UNAVAILABLE", "知识库索引需要更新，请在管理端重新索引。")
        try:
            [query] = self._vectors([question])
            ranked = []
            for row in rows:
                vector = json.loads(row["vector"])
                score = math.fsum(a * b for a, b in zip(query, vector, strict=True))
                if score >= self.minimum_score:
                    ranked.append((-(score + POINT_SCORE_BONUS * row["nearby"]), row["id"], row["position"], row))
        except ProviderError as error:
            raise ServiceError(503, "CHAT_UNAVAILABLE", provider_explanation(error.kind)) from None
        except (TypeError, ValueError):
            raise ServiceError(503, "CHAT_UNAVAILABLE", "向量索引与当前模型不匹配，请在管理端重新索引。") from None
        return [
            Evidence(f"{document_id}:{position}", document_id, row["title"], row["text"])
            for _, document_id, position, row in sorted(ranked)[:EVIDENCE_LIMIT]
        ]
