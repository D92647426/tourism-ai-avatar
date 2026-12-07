from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, StringConstraints


ID_PATTERN = r"^[a-z0-9][a-z0-9-]{0,63}$"
ResourceId = Annotated[str, StringConstraints(pattern=ID_PATTERN)]
NonEmptyName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
SpeechText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
Revision = Annotated[int, Field(ge=1, strict=True)]
Latitude = Annotated[float, Field(ge=-90, le=90, allow_inf_nan=False, strict=True)]
Longitude = Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False, strict=True)]


class Login(BaseModel):
    username: NonEmptyName
    password: Annotated[str, StringConstraints(min_length=1, max_length=512)]


class Location(BaseModel):
    latitude: Latitude
    longitude: Longitude
    coordinate_system: Literal["WGS84"]
    accuracy_m: Annotated[float, Field(ge=0, allow_inf_nan=False, strict=True)]


class PointInput(BaseModel):
    name: NonEmptyName
    latitude: Latitude
    longitude: Longitude
    coordinate_system: Literal["WGS84"]
    radius_m: Annotated[float, Field(gt=0, allow_inf_nan=False, strict=True)]
    priority: Annotated[int, Field(ge=-2147483648, le=2147483647, strict=True)] = 0


class PointUpdate(PointInput):
    published: Annotated[bool, Field(strict=True)]
    revision: Revision


class NarrationInput(BaseModel):
    title: NonEmptyName
    text: SpeechText
    motion: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)] | None = None
    revision: Revision


class DocumentInput(BaseModel):
    title: NonEmptyName
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24000)]
    source_url: HttpUrl | None = None
    point_ids: list[ResourceId] = Field(default_factory=list)


class DocumentUpdate(DocumentInput):
    revision: Revision


class ChatInput(BaseModel):
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    point_id: ResourceId | None = None


class SynthesisInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: SpeechText
