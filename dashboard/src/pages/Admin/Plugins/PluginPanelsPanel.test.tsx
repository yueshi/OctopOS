import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { pluginsApi, type InstalledPlugin } from "../../../api/modules/plugins";
import { PluginPanelsPanel } from "./PluginPanelsPanel";

vi.mock("../../../api/modules/plugins", () => ({
  pluginsApi: { list: vi.fn() },
}));

const plugins: InstalledPlugin[] = [
  {
    id: "expert-workbench-app",
    name: "专家工作台插件",
    enabled: true,
    icon: "monitor",
    apps: [
      {
        key: "app:expert-workbench-app:workbench",
        permission: "plugin_app:expert-workbench-app:workbench",
        plugin_id: "expert-workbench-app",
        app_id: "workbench",
        name: "Expert Workbench",
        labels: { zh: "专家工作台", en: "Expert Workbench" },
        description: "",
        icon: "monitor",
        mode: "iframe",
        entry: "ui/workbench/index.html",
        entry_url:
          "/api/plugins/expert-workbench-app/ui/workbench/index.html",
        asset_base_url: "/api/plugins/expert-workbench-app/ui/",
      },
    ],
  },
  {
    id: "suite",
    name: "Suite",
    enabled: false,
    apps: [
      {
        key: "app:suite:kanban",
        permission: "plugin_app:suite:kanban",
        plugin_id: "suite",
        app_id: "kanban",
        name: "Kanban",
        mode: "iframe",
        entry: "ui/kanban/index.html",
        entry_url: "/api/plugins/suite/ui/kanban/index.html",
        asset_base_url: "/api/plugins/suite/ui/",
      },
    ],
  },
];

describe("PluginPanelsPanel", () => {
  beforeEach(() => {
    vi.mocked(pluginsApi.list).mockReset();
    vi.mocked(pluginsApi.list).mockResolvedValue(plugins);
  });

  it("lists panels from every installed plugin and greys out disabled plugins", async () => {
    render(
      <MemoryRouter>
        <PluginPanelsPanel />
      </MemoryRouter>,
    );

    expect(await screen.findByText("专家工作台")).toBeInTheDocument();
    expect(screen.getByText("Kanban")).toBeInTheDocument();
    expect(screen.getByText("专家工作台插件")).toBeInTheDocument();
    expect(
      screen.getByText("plugin_app:expert-workbench-app:workbench"),
    ).toBeInTheDocument();
    // Only the enabled plugin's panel links out.
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute(
      "href",
      "/apps/expert-workbench-app/workbench",
    );
    expect(screen.getAllByText("Plugin disabled").length).toBeGreaterThan(0);
  });

  it("shows the empty state when no plugin ships panels", async () => {
    vi.mocked(pluginsApi.list).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <PluginPanelsPanel />
      </MemoryRouter>,
    );

    expect(
      await screen.findByText(
        "Installed plugins don't provide any plugin panels yet.",
      ),
    ).toBeInTheDocument();
  });
});
