import { waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../test/render";
import { WebMcpTools } from "../WebMcpTools";

function installModelContext() {
  const registered = new Map<string, AbortSignal | undefined>();
  const modelContext = {
    registerTool: vi.fn(
      async (tool: { name: string }, options?: { signal?: AbortSignal }) =>
        void registered.set(tool.name, options?.signal),
    ),
    waitForToolsUntil: vi.fn(),
  };
  Object.defineProperty(document, "modelContext", { value: modelContext, configurable: true });
  return { modelContext, registered };
}

afterEach(() => {
  Reflect.deleteProperty(document, "modelContext");
});

describe("WebMcpTools", () => {
  it("registers the tools and announces the pending registration", async () => {
    const { modelContext, registered } = installModelContext();

    renderWithProviders(<WebMcpTools />);

    await waitFor(() => expect(registered.has("search_summits")).toBe(true));
    expect(modelContext.waitForToolsUntil).toHaveBeenCalledWith(expect.any(Promise));
  });

  it("unregisters the tools on unmount", async () => {
    const { registered } = installModelContext();

    const { unmount } = renderWithProviders(<WebMcpTools />);
    await waitFor(() => expect(registered.size).toBeGreaterThan(0));
    unmount();

    for (const signal of registered.values()) expect(signal?.aborted).toBe(true);
  });

  it("does nothing in browsers without WebMCP", () => {
    expect(() => renderWithProviders(<WebMcpTools />)).not.toThrow();
  });
});
