import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useBookmarks } from "../hooks/useBookmarks";
import type { AppBindings } from "../utils/webmcpTools";

/**
 * Exposes the app to in-browser AI agents through WebMCP (document.modelContext).
 * Renders nothing, and does nothing in browsers without WebMCP.
 */
export function WebMcpTools() {
  const navigate = useNavigate();
  const { bookmarks, setBookmark } = useBookmarks();

  // The tools are registered once and read the current router and bookmarks
  // through this ref, rather than being re-registered on every change.
  const latest = useRef({ navigate, bookmarks });
  useEffect(() => {
    latest.current = { navigate, bookmarks };
  });

  useEffect(() => {
    const modelContext = document.modelContext;
    if (!modelContext) return;

    const controller = new AbortController();
    const app: AppBindings = {
      navigate: (path) => latest.current.navigate(path),
      bookmarks: () => latest.current.bookmarks,
      setBookmark,
    };

    // Loaded on demand so that browsers without WebMCP never download the tools.
    const registered = import("../utils/webmcpTools").then(
      ({ createWebMcpTools, registerWebMcpTools }) => {
        if (controller.signal.aborted) return;
        return registerWebMcpTools(modelContext, createWebMcpTools(app), controller.signal);
      },
    );
    // Absent before Chrome 160; tells agents to wait for the import above.
    modelContext.waitForToolsUntil?.(registered);

    return () => controller.abort();
  }, [setBookmark]);

  return null;
}
