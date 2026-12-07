"""Ontology validation: property values, entity keys, relations, versions."""

from __future__ import annotations

from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology.schema import Ontology, PropertySpec, TypeSpec


def _property_error(property_key: str, reason: str) -> OctopError:
    return OctopError(
        ErrorCode.ENTITY_PROPERTY_INVALID,
        f"invalid entity property {property_key!r}: {reason}",
        details={"property": property_key, "reason": reason},
    )


def _enum_error(property_key: str, value: Any) -> OctopError:
    return OctopError(
        ErrorCode.ENTITY_ENUM_INVALID,
        f"invalid enum value for {property_key!r}",
        details={"property": property_key, "value": value},
    )


def normalize_property_value(spec: PropertySpec, value: Any) -> Any:
    """Coerce a JSON value to the ontology's canonical representation."""
    if value is None:
        return None
    ptype = spec.type
    if ptype == "string":
        if not isinstance(value, str):
            raise _property_error(spec.key, "expected a string")
        return value.strip()
    if ptype == "enum":
        text = str(value).strip()
        if text not in spec.values:
            raise _enum_error(spec.key, value)
        return text
    if ptype == "integer":
        if isinstance(value, bool):
            raise _property_error(spec.key, "expected an integer")
        try:
            return int(value)
        except (TypeError, ValueError) as exc:
            raise _property_error(spec.key, "expected an integer") from exc
    if ptype == "decimal":
        try:
            number = Decimal(str(value))
        except (InvalidOperation, ValueError) as exc:
            raise _property_error(spec.key, "expected a decimal") from exc
        if not number.is_finite():
            raise _property_error(spec.key, "expected a finite decimal")
        number = number.normalize()
        if number == 0:
            return "0"
        return format(number, "f")
    if ptype == "boolean":
        if not isinstance(value, bool):
            raise _property_error(spec.key, "expected a boolean")
        return value
    if ptype == "date":
        text = str(value).strip()
        try:
            date.fromisoformat(text)
        except ValueError as exc:
            raise _property_error(spec.key, "expected an ISO date") from exc
        return text
    if ptype == "entity_ref":
        if not isinstance(value, str) or not value.strip():
            raise _property_error(spec.key, "expected an entity id")
        return value.strip()
    raise _property_error(spec.key, f"unsupported type {ptype!r}")


def normalize_entity_key(spec: TypeSpec, key_value: Any) -> str:
    """Return the canonical natural key used by the partial unique index."""
    normalized = normalize_property_value(spec.properties[spec.key_property], key_value)
    if normalized is None:
        raise _property_error(spec.key_property, "key is required")
    if isinstance(normalized, str):
        return " ".join(normalized.split()).casefold()
    return str(normalized)


def validate_properties(
    ontology: Ontology,
    type_key: str,
    values: dict[str, Any],
    *,
    partial: bool = False,
) -> dict[str, Any]:
    """Validate an entity's shared properties against its type."""
    spec = ontology.type(type_key)
    unknown = set(values) - set(spec.properties)
    if unknown:
        raise _property_error(sorted(unknown)[0], "unknown property")
    clean: dict[str, Any] = {}
    for key, prop in spec.properties.items():
        if key not in values:
            if prop.required and not partial:
                raise _property_error(key, "required property is missing")
            continue
        normalized = normalize_property_value(prop, values[key])
        if normalized is None:
            if prop.required and not partial:
                raise _property_error(key, "required property is missing")
            continue
        clean[key] = normalized
    return clean


def canonical_name(ontology: Ontology, type_key: str, properties: dict[str, Any]) -> str:
    spec = ontology.type(type_key)
    display = spec.display_property
    value = properties.get(display)
    if value is None:
        value = properties.get(spec.key_property, "")
    return str(value or "").strip()


def relation_targets(
    ontology: Ontology,
    relation_key: str,
    src_type: str,
    dst_type: str,
) -> None:
    relation = ontology.relation(relation_key)
    if src_type not in relation.from_types:
        raise OctopError(
            ErrorCode.ENTITY_RELATION_INVALID,
            f"relation {relation_key!r} does not allow source type {src_type!r}",
        )
    if dst_type not in relation.to_types:
        raise OctopError(
            ErrorCode.ENTITY_RELATION_INVALID,
            f"relation {relation_key!r} does not allow target type {dst_type!r}",
        )


def breaking_changes(old: Ontology, new: Ontology) -> list[str]:
    """Return human-readable reasons a version cannot replace *old* safely."""
    changes: list[str] = []
    removed_types = set(old.types) - set(new.types)
    changes.extend(f"type {key!r} removed" for key in sorted(removed_types))
    for key in sorted(set(old.types) & set(new.types)):
        before = old.types[key]
        after = new.types[key]
        if before.key_property != after.key_property:
            changes.append(f"type {key!r} key_property changed")
        for prop_key, prop in before.properties.items():
            replacement = after.properties.get(prop_key)
            if replacement is None:
                changes.append(f"type {key!r} property {prop_key!r} removed")
                continue
            if replacement.type != prop.type:
                changes.append(f"type {key!r} property {prop_key!r} type changed")
            if not prop.required and replacement.required:
                changes.append(f"type {key!r} property {prop_key!r} became required")
        for prop_key, prop in after.properties.items():
            if prop_key not in before.properties and prop.required:
                changes.append(f"type {key!r} added required property {prop_key!r}")
    removed_relations = set(old.relations) - set(new.relations)
    changes.extend(f"relation {key!r} removed" for key in sorted(removed_relations))
    for key in sorted(set(old.relations) & set(new.relations)):
        before_relation = old.relations[key]
        after_relation = new.relations[key]
        if before_relation.cardinality != after_relation.cardinality:
            changes.append(f"relation {key!r} cardinality changed")
        if before_relation.from_types != after_relation.from_types:
            changes.append(f"relation {key!r} source types changed")
        if before_relation.to_types != after_relation.to_types:
            changes.append(f"relation {key!r} target types changed")
    return changes


__all__ = [
    "breaking_changes",
    "canonical_name",
    "normalize_entity_key",
    "normalize_property_value",
    "relation_targets",
    "validate_properties",
]
