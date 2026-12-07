"""Ontology parsing, validation and breaking-change detection."""

from __future__ import annotations

import pytest

from octop.infra.errors import ErrorCode, OctopError
from octop.infra.ontology import (
    breaking_changes,
    normalize_entity_key,
    parse_ontology,
    validate_properties,
)
from octop.infra.ontology.schema import PropertySpec, TypeSpec

ONTOLOGY = {
    "version": 1,
    "types": {
        "customer": {
            "label": {"zh": "客户", "en": "Customer"},
            "key_property": "customer_no",
            "display_property": "name",
            "properties": {
                "customer_no": {"type": "string", "required": True},
                "name": {"type": "string", "required": True},
                "phone": {"type": "string", "pii": "phone", "shared_pii": True},
                "level": {"type": "enum", "values": ["A", "B", "C"]},
            },
        },
        "order": {
            "key_property": "order_no",
            "properties": {
                "order_no": {"type": "string", "required": True},
                "amount": {"type": "decimal", "required": True},
            },
        },
    },
    "relations": {
        "placed_by": {
            "from": ["order"],
            "to": ["customer"],
            "cardinality": "many_to_one",
        }
    },
}


def test_parse_and_normalize() -> None:
    ontology = parse_ontology(ONTOLOGY)
    customer = ontology.type("customer")
    assert customer.key_property == "customer_no"
    assert normalize_entity_key(customer, "  ACME-01 ") == "acme-01"
    clean = validate_properties(
        ontology,
        "customer",
        {"customer_no": " ACME-01 ", "name": "Acme", "level": "A"},
    )
    assert clean["customer_no"] == "ACME-01"
    assert clean["level"] == "A"


def test_decimal_key_normalization_is_canonical() -> None:
    spec = TypeSpec(
        key="invoice",
        key_property="amount",
        display_property="amount",
        properties={"amount": PropertySpec(key="amount", type="decimal")},
    )
    assert normalize_entity_key(spec, "10.50") == "10.5"
    assert normalize_entity_key(spec, "1e1") == "10"
    assert normalize_entity_key(spec, "-0.00") == "0"


def test_required_key_and_enum_errors() -> None:
    ontology = parse_ontology(ONTOLOGY)
    with pytest.raises(OctopError) as exc:
        validate_properties(ontology, "customer", {"name": "Acme"})
    assert exc.value.code is ErrorCode.ENTITY_PROPERTY_INVALID
    with pytest.raises(OctopError) as exc:
        validate_properties(
            ontology,
            "customer",
            {"customer_no": "A1", "name": "Acme", "level": "Z"},
        )
    assert exc.value.code is ErrorCode.ENTITY_ENUM_INVALID
    with pytest.raises(OctopError) as exc:
        validate_properties(ontology, "customer", {"customer_no": "A1", "name": "A", "x": 1})
    assert exc.value.code is ErrorCode.ENTITY_PROPERTY_INVALID


def test_invalid_ontology_is_rejected() -> None:
    bad = {
        "version": 1,
        "types": {
            "customer": {
                "key_property": "missing",
                "properties": {"name": {"type": "string"}},
            }
        },
    }
    with pytest.raises(OctopError) as exc:
        parse_ontology(bad)
    assert exc.value.code is ErrorCode.ONTOLOGY_INVALID
    relation_bad = {
        **ONTOLOGY,
        "relations": {"bad": {"from": ["order"], "to": ["nope"]}},
    }
    with pytest.raises(OctopError):
        parse_ontology(relation_bad)


def test_breaking_changes_detects_key_and_type_removal() -> None:
    before = parse_ontology(ONTOLOGY)
    changed = {
        **ONTOLOGY,
        "version": 2,
        "types": {
            **ONTOLOGY["types"],
            "customer": {
                **ONTOLOGY["types"]["customer"],
                "key_property": "name",
            },
        },
    }
    after = parse_ontology(changed)
    changes = breaking_changes(before, after)
    assert any("key_property" in change for change in changes)
