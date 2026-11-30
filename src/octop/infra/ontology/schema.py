"""Workspace ontology schema (versioned JSON, no OWL/RDF).

The ontology describes entity types, their key/display properties, allowed
properties and relations. It is intentionally small: application tables stay
the authority for their own fields.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from octop.infra.errors import ErrorCode, OctopError

PROPERTY_TYPES = frozenset(
    {"string", "integer", "decimal", "date", "boolean", "enum", "entity_ref"}
)
CARDINALITIES = frozenset({"one_to_one", "many_to_one", "one_to_many", "many_to_many"})
ONTOLOGY_STATUSES = ("draft", "active", "retired")


def invalid(reason: str) -> OctopError:
    return OctopError(ErrorCode.ONTOLOGY_INVALID, reason)


@dataclass(frozen=True)
class PropertySpec:
    key: str
    type: str
    required: bool = False
    values: tuple[str, ...] = ()
    pii: str | None = None
    shared_pii: bool = False
    entity_type: str | None = None
    label: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class TypeSpec:
    key: str
    key_property: str
    display_property: str
    properties: dict[str, PropertySpec]
    label: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class RelationSpec:
    key: str
    from_types: tuple[str, ...]
    to_types: tuple[str, ...]
    cardinality: str = "many_to_many"
    label: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Ontology:
    version: int
    types: dict[str, TypeSpec]
    relations: dict[str, RelationSpec]

    def type(self, type_key: str) -> TypeSpec:
        spec = self.types.get(type_key)
        if spec is None:
            raise OctopError(
                ErrorCode.ENTITY_TYPE_INVALID,
                f"unknown entity type: {type_key!r}",
            )
        return spec

    def relation(self, relation_key: str) -> RelationSpec:
        spec = self.relations.get(relation_key)
        if spec is None:
            raise OctopError(
                ErrorCode.ENTITY_RELATION_INVALID,
                f"unknown relation: {relation_key!r}",
            )
        return spec

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "types": {
                key: {
                    "label": dict(spec.label),
                    "key_property": spec.key_property,
                    "display_property": spec.display_property,
                    "properties": {
                        prop_key: {
                            "type": prop.type,
                            **({"required": True} if prop.required else {}),
                            **({"values": list(prop.values)} if prop.values else {}),
                            **({"pii": prop.pii} if prop.pii else {}),
                            **({"shared_pii": True} if prop.shared_pii else {}),
                            **({"entity_type": prop.entity_type} if prop.entity_type else {}),
                            **({"label": dict(prop.label)} if prop.label else {}),
                        }
                        for prop_key, prop in spec.properties.items()
                    },
                }
                for key, spec in self.types.items()
            },
            "relations": {
                key: {
                    "label": dict(spec.label),
                    "from": list(spec.from_types),
                    "to": list(spec.to_types),
                    "cardinality": spec.cardinality,
                }
                for key, spec in self.relations.items()
            },
        }


def _labels(raw: Any) -> dict[str, str]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise invalid("label must be an object")
    return {
        str(key): str(value)
        for key, value in raw.items()
        if isinstance(value, str) and value.strip()
    }


def _property(key: str, raw: Any) -> PropertySpec:
    if not isinstance(raw, dict):
        raise invalid(f"property {key!r} must be an object")
    ptype = str(raw.get("type") or "").strip()
    if ptype not in PROPERTY_TYPES:
        raise invalid(f"property {key!r} has unsupported type {ptype!r}")
    values = raw.get("values") or ()
    if ptype == "enum":
        if not isinstance(values, (list, tuple)) or not values:
            raise invalid(f"enum property {key!r} requires values")
        values = tuple(str(value) for value in values)
    elif values:
        raise invalid(f"property {key!r} only uses values when type=enum")
    entity_type = raw.get("entity_type")
    if ptype == "entity_ref" and not str(entity_type or "").strip():
        raise invalid(f"entity_ref property {key!r} requires entity_type")
    return PropertySpec(
        key=key,
        type=ptype,
        required=bool(raw.get("required", False)),
        values=values,
        pii=str(raw.get("pii")) if raw.get("pii") else None,
        shared_pii=bool(raw.get("shared_pii", False)),
        entity_type=str(entity_type) if entity_type else None,
        label=_labels(raw.get("label")),
    )


def parse_ontology(raw: Any, *, expected_version: int | None = None) -> Ontology:
    """Parse and structurally validate one ontology JSON object."""
    if not isinstance(raw, dict):
        raise invalid("ontology must be an object")
    raw_version = raw.get("version")
    if raw_version is None:
        raise invalid("version must be a positive integer")
    try:
        version = int(raw_version)
    except (TypeError, ValueError) as exc:
        raise invalid("version must be a positive integer") from exc
    if version < 1:
        raise invalid("version must be a positive integer")
    if expected_version is not None and version != expected_version:
        raise invalid(f"version {version} does not match column {expected_version}")

    types_raw = raw.get("types")
    if not isinstance(types_raw, dict) or not types_raw:
        raise invalid("types must be a non-empty object")
    types: dict[str, TypeSpec] = {}
    for type_key, type_raw in types_raw.items():
        key = str(type_key).strip()
        if not key or not isinstance(type_raw, dict):
            raise invalid(f"invalid type {type_key!r}")
        properties_raw = type_raw.get("properties")
        if not isinstance(properties_raw, dict) or not properties_raw:
            raise invalid(f"type {key!r} requires properties")
        properties = {
            str(prop_key): _property(str(prop_key), prop_raw)
            for prop_key, prop_raw in properties_raw.items()
        }
        key_property = str(type_raw.get("key_property") or "").strip()
        if key_property not in properties:
            raise invalid(f"type {key!r} key_property is not a property")
        display_property = str(type_raw.get("display_property") or "").strip()
        if display_property and display_property not in properties:
            raise invalid(f"type {key!r} display_property is not a property")
        if not properties[key_property].required:
            raise invalid(f"type {key!r} key_property must be required")
        types[key] = TypeSpec(
            key=key,
            key_property=key_property,
            display_property=display_property or key_property,
            properties=properties,
            label=_labels(type_raw.get("label")),
        )

    relations_raw = raw.get("relations") or {}
    if not isinstance(relations_raw, dict):
        raise invalid("relations must be an object")
    relations: dict[str, RelationSpec] = {}
    for relation_key, relation_raw in relations_raw.items():
        key = str(relation_key).strip()
        if not key or not isinstance(relation_raw, dict):
            raise invalid(f"invalid relation {relation_key!r}")
        from_types = relation_raw.get("from")
        to_types = relation_raw.get("to")
        if not isinstance(from_types, list) or not from_types:
            raise invalid(f"relation {key!r} requires from types")
        if not isinstance(to_types, list) or not to_types:
            raise invalid(f"relation {key!r} requires to types")
        cardinality = str(relation_raw.get("cardinality") or "many_to_many")
        if cardinality not in CARDINALITIES:
            raise invalid(f"relation {key!r} has invalid cardinality")
        clean_from = tuple(str(item) for item in from_types)
        clean_to = tuple(str(item) for item in to_types)
        for type_key in (*clean_from, *clean_to):
            if type_key not in types:
                raise invalid(f"relation {key!r} references unknown type {type_key!r}")
        relations[key] = RelationSpec(
            key=key,
            from_types=clean_from,
            to_types=clean_to,
            cardinality=cardinality,
            label=_labels(relation_raw.get("label")),
        )
    return Ontology(version=version, types=types, relations=relations)


__all__ = [
    "CARDINALITIES",
    "ONTOLOGY_STATUSES",
    "Ontology",
    "PROPERTY_TYPES",
    "PropertySpec",
    "RelationSpec",
    "TypeSpec",
    "invalid",
    "parse_ontology",
]
