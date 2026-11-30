"""Workspace ontology / Entity Center domain."""

from octop.infra.ontology.schema import (
    Ontology,
    PropertySpec,
    RelationSpec,
    TypeSpec,
    parse_ontology,
)
from octop.infra.ontology.validator import (
    breaking_changes,
    canonical_name,
    normalize_entity_key,
    normalize_property_value,
    relation_targets,
    validate_properties,
)

__all__ = [
    "Ontology",
    "PropertySpec",
    "RelationSpec",
    "TypeSpec",
    "breaking_changes",
    "canonical_name",
    "normalize_entity_key",
    "normalize_property_value",
    "parse_ontology",
    "relation_targets",
    "validate_properties",
]
