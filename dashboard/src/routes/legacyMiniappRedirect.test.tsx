import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { LegacyMiniappRedirect } from "./index";

function Probe() {
  const location = useLocation();
  return (
    <div data-testid="probe">
      {location.pathname + location.search + location.hash}
    </div>
  );
}

function renderAt(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/apps" element={<LegacyMiniappRedirect />} />
        <Route
          path="/apps/boards/:boardId"
          element={<LegacyMiniappRedirect />}
        />
        <Route path="/apps/:appId" element={<LegacyMiniappRedirect />} />
        <Route path="/miniapps/*" element={<Probe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("LegacyMiniappRedirect", () => {
  it("maps old /apps MiniApp URLs to /miniapps and keeps search/hash", () => {
    renderAt("/apps/all?share=1#top");
    expect(screen.getByTestId("probe").textContent).toBe(
      "/miniapps/all?share=1#top",
    );
  });

  it("maps the bare gallery and board routes", () => {
    const first = renderAt("/apps");
    expect(screen.getByTestId("probe").textContent).toBe("/miniapps");
    first.unmount();

    renderAt("/apps/boards/b1");
    expect(screen.getByTestId("probe").textContent).toBe("/miniapps/boards/b1");
  });

  it("maps a single-segment app id with its query", () => {
    renderAt("/apps/app_1?tab=tasks");
    expect(screen.getByTestId("probe").textContent).toBe(
      "/miniapps/app_1?tab=tasks",
    );
  });
});
