"""Device tool catalog and per-thread offering."""

from octop.infra.agents.device_tools import (
    DeviceTools,
    device_specs,
    device_tool_names,
    remember_device_tools,
    thread_device_tools,
)


def test_catalog_and_phone_offering() -> None:
    names = device_tool_names()
    assert "device_calendar_events" in names
    assert "device_sms_compose" in names

    remember_device_tools("thread-device", ["device_calendar_events", "unknown_tool"])
    try:
        assert thread_device_tools("thread-device") == frozenset({"device_calendar_events"})
    finally:
        remember_device_tools("thread-device", None)
    assert thread_device_tools("thread-device") == frozenset()


def test_middleware_mounts_every_spec() -> None:
    middleware = DeviceTools()
    assert len(middleware.tools) == len(device_specs())
    assert {tool.name for tool in middleware.tools} == set(device_tool_names())
