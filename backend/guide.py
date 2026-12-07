import math
import sqlite3
from uuid import uuid4

from .db import Database
from .errors import ServiceError
from .models import Location, NarrationInput, PointInput, PointUpdate


EARTH_RADIUS_M = 6_371_008.8
MAX_LOCATION_ERROR_M = 50
POINT_DETAILS = """SELECT p.*, n.title AS narration_title, n.text AS narration_text, n.motion AS narration_motion
    FROM points p LEFT JOIN narrations n ON p.id = n.point_id"""


def _distance_m(fix: Location, point: sqlite3.Row) -> float:
    lat1, lat2 = math.radians(fix.latitude), math.radians(point["latitude"])
    lon_delta = math.radians(point["longitude"] - fix.longitude)
    haversine = math.sin((lat2 - lat1) / 2)**2 + math.cos(lat1) * math.cos(lat2) * math.sin(lon_delta / 2)**2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(min(1.0, max(0.0, haversine))))


def _narration(row: sqlite3.Row) -> dict:
    return {
        "point_id": row["id"], "title": row["narration_title"],
        "text": row["narration_text"], "motion": row["narration_motion"],
    }


def _detail(row: sqlite3.Row) -> dict:
    fields = ("id", "name", "latitude", "longitude", "radius_m", "priority", "revision")
    return {field: row[field] for field in fields} | {
        "coordinate_system": "WGS84",
        "published": bool(row["published"]),
        "narration": _narration(row) if row["narration_title"] is not None else None,
    }


def _point_not_found() -> ServiceError:
    return ServiceError(404, "POINT_NOT_FOUND", "该点位不可用。")


def _ensure_revision(row: sqlite3.Row, revision: int) -> None:
    if row["revision"] != revision:
        raise ServiceError(409, "EDIT_CONFLICT", "点位或讲解稿已更新，请重新打开该点位后编辑。")


class Guide:
    def __init__(self, database: Database):
        self.database = database

    @staticmethod
    def _point(connection: sqlite3.Connection, point_id: str) -> sqlite3.Row:
        row = connection.execute(POINT_DETAILS + " WHERE p.id = ?", (point_id,)).fetchone()
        if row is None:
            raise _point_not_found()
        return row

    def admin_points(self) -> list[dict]:
        with self.database.read() as connection:
            return [_detail(row) for row in connection.execute(POINT_DETAILS + " ORDER BY p.name, p.id")]

    def admin_point(self, point_id: str) -> dict:
        with self.database.read() as connection:
            return _detail(self._point(connection, point_id))

    def create_point(self, point: PointInput) -> dict:
        point_id = uuid4().hex
        with self.database.write() as connection:
            connection.execute(
                "INSERT INTO points (id, name, latitude, longitude, radius_m, priority) VALUES (?, ?, ?, ?, ?, ?)",
                (point_id, point.name, point.latitude, point.longitude, point.radius_m, point.priority),
            )
            return _detail(self._point(connection, point_id))

    def update_point(self, point_id: str, point: PointUpdate) -> dict:
        with self.database.write() as connection:
            current = self._point(connection, point_id)
            _ensure_revision(current, point.revision)
            if point.published and not (current["narration_text"] or "").strip():
                raise ServiceError(422, "NARRATION_REQUIRED", "请先保存讲解稿，再发布点位。")
            connection.execute(
                """UPDATE points SET name = ?, latitude = ?, longitude = ?, radius_m = ?, priority = ?,
                          published = ?, revision = revision + 1 WHERE id = ?""",
                (point.name, point.latitude, point.longitude, point.radius_m, point.priority, point.published, point_id),
            )
            return _detail(self._point(connection, point_id))

    def save_narration(self, point_id: str, narration: NarrationInput) -> dict:
        with self.database.write() as connection:
            _ensure_revision(self._point(connection, point_id), narration.revision)
            connection.execute(
                """INSERT INTO narrations (point_id, title, text, motion) VALUES (?, ?, ?, ?)
                    ON CONFLICT(point_id) DO UPDATE SET title = excluded.title, text = excluded.text, motion = excluded.motion""",
                (point_id, narration.title, narration.text, narration.motion),
            )
            connection.execute("UPDATE points SET revision = revision + 1 WHERE id = ?", (point_id,))
        return {"point_id": point_id, **narration.model_dump(exclude={"revision"}), "revision": narration.revision + 1}

    def public_points(self) -> list[dict]:
        with self.database.read() as connection:
            return [dict(row) for row in connection.execute("SELECT id, name FROM points WHERE published = 1 ORDER BY name, id")]

    def match(self, fix: Location) -> dict:
        if fix.accuracy_m > MAX_LOCATION_ERROR_M:
            return {"status": "inaccurate", "point_id": None}
        with self.database.read() as connection:
            points = connection.execute("SELECT * FROM points WHERE published = 1").fetchall()
        matches = []
        for point in points:
            distance = _distance_m(fix, point)
            if distance <= point["radius_m"]:
                matches.append((-point["priority"], distance, point["id"]))
        if matches:
            return {"status": "matched", "point_id": min(matches)[2]}
        return {"status": "outside", "point_id": None}

    def _published_point(self, point_id: str) -> sqlite3.Row:
        with self.database.read() as connection:
            point = self._point(connection, point_id)
        if not point["published"] or point["narration_title"] is None:
            raise _point_not_found()
        return point

    def public_point_name(self, point_id: str) -> str:
        return self._published_point(point_id)["name"]

    def public_narration(self, point_id: str) -> dict:
        return _narration(self._published_point(point_id)) | {"audio_url": f"/api/v1/mobile/points/{point_id}/narration/audio"}
